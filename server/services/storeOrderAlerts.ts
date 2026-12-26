/**
 * Who hears about an order in a seller's own Tattoi store, and what they are told.
 *
 * The tell... functions queue pushes and emails through the caller's transaction, holding the order's
 * row lock, so each event is announced once and only if it commits. A push goes from a person to
 * themselves: it is about their own sale or purchase, so a block between two people never hides it. No
 * push carries an address, an email address or a phone number.
 *
 * The emails are written when they are sent (outboxHandlers.ts), so each says what is true then. One
 * that no longer applies, such as "new order" for an order already refunded, is not sent.
 */
import { and, eq, gte, inArray, ne } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { trackingLink } from "../../shared/carriers";
import { deliveryLines } from "../../shared/deliveryAddress";
import { SUPPLIER_FEE_PERCENT } from "../../shared/feeWords";
import { SUPPORT_EMAIL } from "../../shared/support";
import { queuePush, type NotifyDb } from "./notify";
import {
  usableAddress,
  type EmailBuilders,
  type StoreOrderEmailKind,
} from "./outboxHandlers";
import { alertSafely } from "./paymentAlerts";
import { queueEmail } from "./queueEmail";
import { hasShopifyConnection } from "./shopifyAccess";

type Order = typeof schema.orders.$inferSelect;
type OrderItem = typeof schema.orderItems.$inferSelect;
type Merchant = typeof schema.merchants.$inferSelect;

/** "A$1,200.00" or "NZ$1,200.00" */
export function moneyText(cents: number, currency?: string | null): string {
  const code = (currency || "aud").toLowerCase();
  const sign =
    code === "aud" ? "A$" : code === "nzd" ? "NZ$" : `${code.toUpperCase()} $`;
  return `${sign}${(cents / 100).toLocaleString("en-AU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

const appUrl = () =>
  process.env.APP_URL || process.env.VITE_APP_URL || "https://www.tattoi.app";

export type StoreSeller = {
  userId: string;
  name: string;
  /** Set for a supplier's store; null for an artist's shop. */
  merchant: Merchant | null;
  /** Where a new order email goes, when it is not the account's own address. */
  businessEmail: string | null;
};

/** Whose store an order is in, under the name its buyers see. */
export async function storeSellerOf(
  db: NotifyDb,
  sellerId: string
): Promise<StoreSeller> {
  const merchant = await db.query.merchants.findFirst({
    where: eq(schema.merchants.userId, sellerId),
  });
  if (merchant)
    return {
      userId: sellerId,
      name: merchant.businessName,
      merchant,
      businessEmail: null,
    };
  const settings = await db.query.artistSettings.findFirst({
    where: eq(schema.artistSettings.userId, sellerId),
  });
  const user =
    settings?.businessName || settings?.displayName
      ? null
      : await db.query.users.findFirst({
          where: eq(schema.users.id, sellerId),
        });
  return {
    userId: sellerId,
    name:
      settings?.businessName ||
      settings?.displayName ||
      user?.name ||
      "the store",
    merchant: null,
    businessEmail: usableAddress(settings?.businessEmail),
  };
}

const ordersPage = (seller: StoreSeller, orderId: number) =>
  `${seller.merchant ? "/merchant/orders" : "/store-orders"}?order=${orderId}`;

/** The buyer's own page for the order. A guest's holds the checkout id, which is what proves it is theirs. */
function buyerPage(order: Order): string | null {
  if (order.clientId) return `/purchases?order=${order.id}`;
  return order.stripeCheckoutSessionId
    ? `/order/${order.id}?session_id=${encodeURIComponent(order.stripeCheckoutSessionId)}`
    : null;
}

async function loadOrder(db: NotifyDb, orderId: number) {
  const order = await db.query.orders.findFirst({
    where: eq(schema.orders.id, orderId),
  });
  if (!order) return null;
  const items = await db.query.orderItems.findMany({
    where: eq(schema.orderItems.orderId, orderId),
  });
  return { order, items, seller: await storeSellerOf(db, order.artistId) };
}

/** "Cartridge needles", "3 × Cartridge needles" or "5 items". */
function itemsText(items: readonly OrderItem[]): string {
  const count = items.reduce((sum, item) => sum + item.quantity, 0);
  if (items.length === 1 && items[0].productName)
    return count === 1
      ? items[0].productName
      : `${count} × ${items[0].productName}`;
  return `${count} ${count === 1 ? "item" : "items"}`;
}

/** An order of event places only: nothing is sent and nothing is collected. */
const eventsOnly = (items: readonly OrderItem[]) =>
  items.length > 0 && items.every(item => !!item.seminarId);

/* ---------------------------------------------------------------- telling people */

/**
 * A store order was just paid: the seller hears of it, the buyer gets a confirmation, and a supplier is
 * told if it left something running low. Call it once, in the transaction that recorded the payment.
 */
export async function tellStoreOrderPaid(db: NotifyDb, orderId: number) {
  let found: Awaited<ReturnType<typeof loadOrder>> = null;
  await alertSafely("store order paid", async () => {
    found = await loadOrder(db, orderId);
  });
  if (!found) return;
  const { order, items, seller } = found as NonNullable<
    Awaited<ReturnType<typeof loadOrder>>
  >;
  // each on its own, so one that fails never stops the next
  await alertSafely("store order: seller alert", () =>
    queuePush(db, {
      toUserId: seller.userId,
      fromUserId: seller.userId,
      title: `New order #${order.id}`,
      body: `${order.buyerName?.trim() || "A customer"} ordered ${itemsText(items)}, ${moneyText(order.totalAmountCents, order.currency)}.`,
      url: ordersPage(seller, order.id),
      data: { type: "store_order_paid", orderId: order.id },
    })
  );
  await alertSafely("store order: seller email", () =>
    queueEmail(db, {
      kind: "store_order_paid_email",
      ids: { orderId: order.id },
      dedupeKey: `order-${order.id}-paid`,
      toUserId: seller.userId,
    })
  );
  await alertSafely("store order: buyer email", () =>
    queueEmail(db, {
      kind: "store_order_buyer_email",
      ids: { orderId: order.id },
      dedupeKey: `order-${order.id}-buyer`,
      toOrderId: order.id,
    })
  );
  const { clientId } = order;
  if (clientId)
    await alertSafely("store order: buyer alert", () =>
      queuePush(db, {
        toUserId: clientId,
        fromUserId: clientId,
        title: "Order confirmed",
        body: `Your payment went through and ${seller.name} has your order #${order.id}.`,
        url: `/purchases?order=${order.id}`,
        data: { type: "store_order_confirmed", orderId: order.id },
      })
    );
  if (seller.merchant)
    await alertSafely("store order: low stock", () =>
      tellLowStock(db, order, items, seller.merchant!)
    );
}

type LowProduct = { title: string; left: number };
const leftText = (p: LowProduct) =>
  p.left <= 0 ? `${p.title} is sold out` : `${p.title}: ${p.left} left`;

/** How long an unpaid checkout can still be holding stock: Stripe closes it after 30 minutes. */
const HOLD_MS = 2 * 60 * 60 * 1000;

/** Stock on hand for each product of an order, all options together, as the Products page counts it. */
async function stockOf(db: NotifyDb, items: readonly OrderItem[]) {
  const ids = [
    ...new Set(items.map(i => i.productId).filter((id): id is number => !!id)),
  ];
  const products = ids.length
    ? await db.query.products.findMany({
        where: inArray(schema.products.id, ids),
        with: { variants: true },
      })
    : [];
  return products
    .filter(p => p.ownerType === "merchant" && p.isActive)
    .map(p => ({
      id: p.id,
      title: p.title,
      left: p.variants.length
        ? p.variants.reduce((sum, v) => sum + v.inventoryCount, 0)
        : p.inventoryCount,
    }));
}

/**
 * Tells a supplier about each product this order took from their low-stock line to below it. Stock comes
 * off when a checkout opens, so places held by other unpaid checkouts are added back first: each payment
 * then sees the count it alone moved, and exactly one of them crosses the line.
 */
async function tellLowStock(
  db: NotifyDb,
  order: Order,
  items: readonly OrderItem[],
  merchant: Merchant
) {
  const stock = await stockOf(db, items);
  if (!stock.length) return;
  const held = await db
    .select({
      productId: schema.orderItems.productId,
      quantity: schema.orderItems.quantity,
    })
    .from(schema.orderItems)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.orderItems.orderId))
    .where(
      and(
        inArray(
          schema.orderItems.productId,
          stock.map(p => p.id)
        ),
        eq(schema.orders.status, "pending"),
        ne(schema.orders.id, order.id),
        gte(schema.orders.createdAt, new Date(Date.now() - HOLD_MS))
      )
    );
  const total = (
    rows: readonly { productId: number | null; quantity: number }[],
    id: number
  ) =>
    rows.reduce(
      (sum, row) => sum + (row.productId === id ? row.quantity : 0),
      0
    );
  const line = merchant.lowStockThreshold ?? 5;
  const low = stock.filter(p => {
    const after = p.left + total(held, p.id);
    return after < line && after + total(items, p.id) >= line;
  });
  if (!low.length) return;
  await alertSafely("low stock alert", () =>
    queuePush(db, {
      toUserId: merchant.userId,
      fromUserId: merchant.userId,
      title: "Running low",
      body: `${leftText(low[0])}${low.length > 1 ? `, and ${low.length - 1} more ${low.length === 2 ? "product is" : "products are"} low` : ""}.`,
      url: "/merchant/products",
      data: { type: "low_stock", orderId: order.id },
    })
  );
  await queueEmail(db, {
    kind: "low_stock_email",
    ids: { orderId: order.id },
    dedupeKey: `order-${order.id}-low-stock`,
    toUserId: merchant.userId,
  });
}

const READY = {
  delivery: "on its way",
  pickup: "ready to collect",
  digital: "ready",
} as const;

/**
 * The seller marked an order as sent, or (`update`) changed its tracking number: the buyer is told. The
 * caller decides, under the order's lock, that this is new.
 */
export async function tellStoreOrderSent(
  db: NotifyDb,
  orderId: number,
  update = false
) {
  await alertSafely("store order sent", async () => {
    const found = await loadOrder(db, orderId);
    // a place at an event is not sent or collected
    if (!found || eventsOnly(found.items)) return;
    const { order, seller } = found;
    await alertSafely("store order sent: buyer email", () =>
      queueEmail(db, {
        kind: "store_order_sent_email",
        ids: { orderId, update: update ? 1 : 0 },
        dedupeKey: update
          ? `order-${orderId}-tracking-${Date.now()}`
          : `order-${orderId}-sent`,
        toOrderId: orderId,
      })
    );
    if (order.clientId)
      await queuePush(db, {
        toUserId: order.clientId,
        fromUserId: order.clientId,
        title: update
          ? "Tracking updated"
          : order.fulfillmentMethod === "delivery"
            ? "Order sent"
            : "Order ready",
        body: update
          ? `Your order #${orderId} from ${seller.name} has a new tracking number.`
          : `Your order #${orderId} from ${seller.name} is ${READY[order.fulfillmentMethod]}.`,
        url: `/purchases?order=${orderId}`,
        data: { type: "store_order_sent", orderId },
      });
  });
}

/**
 * The last of the payment is going back to the buyer: `amountCents` now, and any earlier part before. Call
 * it once, when the order first closes for that.
 */
export async function tellStoreOrderRefunded(
  db: NotifyDb,
  orderId: number,
  amountCents: number
) {
  await alertSafely("store order refunded", async () => {
    const found = await loadOrder(db, orderId);
    if (!found) return;
    const { order, seller } = found;
    await alertSafely("store order refunded: buyer email", () =>
      queueEmail(db, {
        kind: "store_order_refunded_email",
        ids: { orderId, amountCents },
        dedupeKey: `order-${orderId}-refunded`,
        toOrderId: orderId,
      })
    );
    if (order.clientId)
      await queuePush(db, {
        toUserId: order.clientId,
        fromUserId: order.clientId,
        title: "Refund on its way",
        body: `${moneyText(amountCents, order.currency)} for order #${orderId} from ${seller.name} is being refunded to your card.`,
        url: `/purchases?order=${orderId}`,
        data: { type: "store_order_refunded", orderId },
      });
  });
}

/* ---------------------------------------------------------------- the emails */

const itemLines = (
  items: readonly OrderItem[],
  currency: string,
  skuOf?: Map<number, string | null>
) =>
  items.map(item => {
    const sku = item.variantId ? skuOf?.get(item.variantId) : null;
    return `- ${item.quantity} x ${item.productName || "Item"}${sku ? ` (SKU ${sku})` : ""}: ${moneyText(item.priceAtPurchaseCents * item.quantity, currency)}`;
  });
const itemsTotal = (items: readonly OrderItem[]) =>
  items.reduce((sum, i) => sum + i.priceAtPurchaseCents * i.quantity, 0);
/** Lines and groups, without the ones that do not apply. */
const text = (lines: (string | null | false | undefined)[]) =>
  lines.filter((l): l is string => typeof l === "string").join("\n");
const seeOrder = (order: Order) => {
  const page = buyerPage(order);
  return page
    ? { button: { label: "See your order", url: `${appUrl()}${page}` } }
    : {};
};
const HELP = `Need help with this order? Email ${SUPPORT_EMAIL} and quote the order number.`;

export const storeOrderEmails: EmailBuilders<StoreOrderEmailKind> = {
  /** To the seller. Holds the buyer's contact and address, which the seller needs to send the order. */
  store_order_paid_email: async (db, ids) => {
    const found = await loadOrder(db, Number(ids.orderId));
    // refunded, or already sent, while this waited
    if (!found || found.order.status !== "paid") return null;
    const { order, items, seller } = found;
    const money = (cents: number) => moneyText(cents, order.currency);
    const variantIds = items
      .map(i => i.variantId)
      .filter((id): id is number => !!id);
    const variants = variantIds.length
      ? await db
          .select({
            id: schema.productVariants.id,
            sku: schema.productVariants.sku,
          })
          .from(schema.productVariants)
          .where(inArray(schema.productVariants.id, variantIds))
      : [];
    const address = deliveryLines(order.shippingAddress, order.buyerName);
    const buyer = [
      order.buyerName,
      usableAddress(order.buyerEmail),
      order.buyerPhone,
    ].filter((v): v is string => !!v?.trim());
    const fee = seller.merchant
      ? `Supplier fee (${SUPPLIER_FEE_PERCENT})`
      : "Artist fee";
    const events = eventsOnly(items);
    return {
      ...(seller.businessEmail ? { to: seller.businessEmail } : {}),
      ...(usableAddress(order.buyerEmail)
        ? { replyTo: usableAddress(order.buyerEmail)! }
        : {}),
      button: {
        label: "Open the order",
        url: `${appUrl()}${ordersPage(seller, order.id)}`,
      },
      subject: `New order #${order.id} in ${seller.name}`,
      body: text([
        `Order #${order.id} has been paid.`,
        "",
        "Items:",
        ...itemLines(
          items,
          order.currency,
          new Map(variants.map(v => [v.id, v.sku]))
        ),
        "",
        order.shippingCostCents > 0 &&
          `Delivery: ${money(order.shippingCostCents)}`,
        `Order total: ${money(order.totalAmountCents)}`,
        order.artistFeeCents > 0 && `${fee}: ${money(order.artistFeeCents)}`,
        `You receive: ${money(order.totalAmountCents - order.artistFeeCents)}`,
        "",
        ...(events
          ? []
          : order.fulfillmentMethod === "delivery"
            ? address
              ? ["Send to:", ...address, ""]
              : [
                  "No delivery address was recorded. Ask the buyer before you send anything.",
                  "",
                ]
            : order.fulfillmentMethod === "pickup"
              ? ["The buyer will collect this order.", ""]
              : ["This is a digital order.", ""]),
        ...(buyer.length ? ["Buyer:", ...buyer, ""] : []),
        !events &&
          `When it ${order.fulfillmentMethod === "delivery" ? "has gone, mark it as sent" : "is ready, mark it as ready"} in Tattoi.`,
        ...(seller.merchant && hasShopifyConnection(seller.merchant)
          ? [
              "",
              "This order is not in your Shopify store. If you send orders from Shopify, add it there yourself.",
            ]
          : []),
        "",
        "Use the buyer’s details for this order only.",
      ]),
    };
  },

  store_order_buyer_email: async (db, ids) => {
    const found = await loadOrder(db, Number(ids.orderId));
    if (!found || !["paid", "fulfilled"].includes(found.order.status))
      return null;
    const { order, items, seller } = found;
    const money = (cents: number) => moneyText(cents, order.currency);
    return {
      ...seeOrder(order),
      subject: `Your order #${order.id} from ${seller.name}`,
      body: text([
        `Your payment went through and ${seller.name} has your order.`,
        "",
        `Order number: #${order.id}`,
        "",
        "Items:",
        ...itemLines(items, order.currency),
        "",
        `Items total: ${money(itemsTotal(items))}`,
        order.fulfillmentMethod === "delivery" &&
          `Delivery: ${order.shippingCostCents > 0 ? money(order.shippingCostCents) : "Free"}`,
        order.platformFeeCents > 0 &&
          `Booking fee: ${money(order.platformFeeCents)}`,
        `Total charged: ${money(order.totalAmountCents + order.platformFeeCents)}`,
        "",
        HELP,
      ]),
    };
  },

  store_order_sent_email: async (db, ids) => {
    const found = await loadOrder(db, Number(ids.orderId));
    if (!found || found.order.status !== "fulfilled") return null;
    const { order, items, seller } = found;
    const update = Number(ids.update) === 1;
    const link = trackingLink(order.carrier, order.trackingNumber);
    const state = READY[order.fulfillmentMethod];
    return {
      ...seeOrder(order),
      subject: update
        ? `New tracking number for order #${order.id}`
        : `Your order #${order.id} is ${state}`,
      body: text([
        update
          ? `${seller.name} changed the tracking number for your order #${order.id}.`
          : `Your order #${order.id} from ${seller.name} is ${state}.`,
        "",
        ...items.map(i => `- ${i.quantity} x ${i.productName || "Item"}`),
        "",
        order.carrier && `Carrier: ${order.carrier}`,
        order.trackingNumber && `Tracking number: ${order.trackingNumber}`,
        link && `Follow it: ${link}`,
        ...(order.carrier || order.trackingNumber ? [""] : []),
        HELP,
      ]),
    };
  },

  store_order_refunded_email: async (db, ids) => {
    const found = await loadOrder(db, Number(ids.orderId));
    // a cancelled order with no payment was never paid, so nothing is going back
    if (
      !found ||
      found.order.status !== "cancelled" ||
      !found.order.stripePaymentIntentId
    )
      return null;
    const { order, seller } = found;
    const paid = order.totalAmountCents + order.platformFeeCents;
    const now = Number(ids.amountCents) || paid;
    return {
      ...seeOrder(order),
      subject: `Refund for order #${order.id}`,
      body: text([
        `Your order #${order.id} from ${seller.name} is being refunded.`,
        "",
        `${moneyText(now, order.currency)} is going back to the card you paid with. Refunds usually show within 5 to 10 business days.`,
        now < paid &&
          `The other ${moneyText(paid - now, order.currency)} was refunded earlier.`,
        "",
        HELP,
      ]),
    };
  },

  low_stock_email: async (db, ids) => {
    const found = await loadOrder(db, Number(ids.orderId));
    if (!found?.seller.merchant) return null;
    const line = found.seller.merchant.lowStockThreshold ?? 5;
    const low = (await stockOf(db, found.items)).filter(p => p.left < line);
    if (!low.length) return null;
    return {
      subject:
        low.length === 1
          ? `Running low: ${low[0].title}`
          : `${low.length} products are running low`,
      body: text([
        `These products now have fewer than ${line} left in your Tattoi store:`,
        "",
        ...low.map(p => `- ${leftText(p)}`),
        "",
        "Add stock when you have more.",
      ]),
      button: {
        label: "Open products",
        url: `${appUrl()}/merchant/products`,
      },
    };
  },
};
