import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
} from "drizzle-orm";
import {
  artistSettings,
  merchants,
  notificationOutbox,
  supplierOrders,
  supplierProductVariants,
  suppliers,
  users,
} from "../../drizzle/schema";
import { createShopifyDraftOrder } from "./shopifyDraftOrder";
import { emailAvailable, sendEmail } from "./email";
import { getDb, withDatabaseTransaction } from "./core";
import { queuePush } from "./notify";
import { alertSafely } from "./paymentAlerts";
import type { DraftOrderFulfilment } from "./shopifyAdminApi";
import { withinSupplierEmailWindow } from "../../shared/supplierOrderSend";
import { deliveryLines } from "../../shared/deliveryAddress";
import { SUPPORT_EMAIL } from "../../shared/support";
import {
  OUTBOX_MAX_ATTEMPTS,
  OutboxNotSent,
  usableAddress,
} from "./outboxHandlers";
import {
  getShopifyAccess,
  hasShopifyConnection,
  ShopifyConnectionError,
  shopifyOrderHandoffEnabled,
  type ShopifyMerchant,
} from "./shopifyAccess";

export { deliveryLines };

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/* ---------------------------------------------------------------- fulfilment states */

/**
 * Where a paid supply order is after the hand-off (lane b9-supplier-fulfilment). It only moves
 * forward: a stale read from a store never undoes 'shipped' or 'delivered'.
 */
export type FulfilmentStatus = "with_supplier" | "shipped" | "delivered";
const RANK: Record<string, number> = {
  with_supplier: 1,
  shipped: 2,
  delivered: 3,
};
export const fulfilmentRank = (status: string | null | undefined) =>
  (status && RANK[status]) || 0;

/** The outbox event that emails a paid order to a supplier without a connected store. */
export const SUPPLIER_ORDER_EMAIL = "supplier_order_email";
export const SHOPIFY_SUPPLIER_ORDER = "shopify_supplier_order";

/* ---------------------------------------------------------------- the hand-off */

/**
 * The supplier's own Tattoi account when they have one, and the address their orders are emailed to: the
 * account's, else the contact address on the listing.
 */
async function supplierContact(
  db: any,
  supplier?: {
    merchantId?: number | null;
    contactEmail?: string | null;
  } | null
) {
  const merchant: typeof merchants.$inferSelect | undefined =
    supplier?.merchantId
      ? await db.query.merchants.findFirst({
          where: eq(merchants.id, supplier.merchantId),
        })
      : undefined;
  const account = merchant
    ? await db.query.users.findFirst({ where: eq(users.id, merchant.userId) })
    : undefined;
  return {
    merchant,
    email:
      usableAddress(account?.email) ?? usableAddress(supplier?.contactEmail),
  };
}

/** A draft order is made in a supplier's Shopify store only when that is switched on and connected. */
const handsOffToShopify = (
  merchant?: Parameters<typeof hasShopifyConnection>[0]
) => shopifyOrderHandoffEnabled() && hasShopifyConnection(merchant);

/**
 * Queues the hand-off for an order the webhook has just recorded as paid, inside the webhook's
 * transaction:
 * - a supplier with a Tattoi account is emailed the order. With SHOPIFY_ORDER_HANDOFF on, one with a
 *   connected Shopify store gets a draft order there instead;
 * - otherwise, a supplier with a contact email is emailed the order, only when the artist has turned
 *   on artistSettings.emailSupplierOrders (off by default, so nothing leaves Tattoi until they do);
 * - otherwise, or while email is off, nothing is queued, and the artist tells the supplier themselves.
 * A supplier with a Tattoi account is also alerted in the app, unless its store gets the draft order.
 * Returns the hand-off that was queued, if any.
 */
export async function queueSupplierHandOff(
  db: any,
  order: {
    id: number;
    artistId: string;
    supplier?: {
      merchantId?: number | null;
      contactEmail?: string | null;
    } | null;
    items?: { quantity: number }[];
  }
): Promise<"shopify" | "email" | null> {
  const payloadJson = JSON.stringify({ orderId: order.id });
  if (order.supplier?.merchantId) {
    const { merchant, email } = await supplierContact(db, order.supplier);
    if (handsOffToShopify(merchant)) {
      await db
        .insert(notificationOutbox)
        .values({ eventType: SHOPIFY_SUPPLIER_ORDER, payloadJson });
      return "shopify";
    }
    const emailing = !!email && emailAvailable();
    if (emailing)
      await db
        .insert(notificationOutbox)
        .values({ eventType: SUPPLIER_ORDER_EMAIL, payloadJson });
    if (merchant)
      await alertSafely("supply order: supplier alert", () =>
        alertSupplier(db, order, merchant.userId, emailing)
      );
    return emailing ? "email" : null;
  }
  if (!order.supplier?.contactEmail?.trim() || !emailAvailable()) return null;
  const settings = await db.query.artistSettings.findFirst({
    where: eq(artistSettings.userId, order.artistId),
  });
  if (Number(settings?.emailSupplierOrders) !== 1) return null;
  await db
    .insert(notificationOutbox)
    .values({ eventType: SUPPLIER_ORDER_EMAIL, payloadJson });
  return "email";
}

/** Supply orders have no page in the supplier's app, so the alert says where the details come from. */
async function alertSupplier(
  db: any,
  order: { id: number; artistId: string; items?: { quantity: number }[] },
  supplierUserId: string,
  emailing: boolean
) {
  const [artist, settings] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, order.artistId) }),
    db.query.artistSettings.findFirst({
      where: eq(artistSettings.userId, order.artistId),
    }),
  ]);
  const name =
    settings?.businessName?.trim() || artist?.name?.trim() || "An artist";
  const count = (order.items ?? []).reduce((sum, i) => sum + i.quantity, 0);
  const what = count
    ? `${count} ${count === 1 ? "item" : "items"}`
    : "supplies";
  await queuePush(db, {
    toUserId: supplierUserId,
    fromUserId: supplierUserId,
    title: `New supply order #${order.id}`,
    body: `${name} ordered ${what} from you. ${
      emailing
        ? "We are emailing you the details."
        : "We can’t email you the details right now, so we asked them to contact you."
    }`,
    url: "/dashboard",
    data: { type: "supply_order_paid", supplierOrderId: order.id },
  });
}

export async function fulfilSupplierOrder(db: Db, orderId: number) {
  if (!Number.isInteger(orderId) || orderId <= 0)
    throw new Error("Invalid supplier order.");
  const [locked] = await db
    .select()
    .from(supplierOrders)
    .where(eq(supplierOrders.id, orderId))
    .for("update");
  if (!locked) throw new Error("Supplier order not found.");
  if (locked.shopifyDraftOrderId || locked.status === "refunded") return;
  if (locked.status !== "paid") throw new Error("Supplier order is not paid.");
  const order = await db.query.supplierOrders.findFirst({
    where: eq(supplierOrders.id, orderId),
    with: { items: true, supplier: true },
  });
  if (!order?.supplier?.merchantId)
    throw new Error("Supplier merchant is unavailable.");
  const { merchant } = await supplierContact(db, order.supplier);
  if (!merchant || !handsOffToShopify(merchant)) {
    // Queued while draft orders were on, or before the store was disconnected: email it instead. An old
    // one was arranged some other way by now, so the supplier must not get it as a second order.
    if (!withinSupplierEmailWindow(locked.createdAt, Date.now()))
      throw new OutboxNotSent("this order is too old to pass on");
    if (!locked.supplierNotifiedAt) await queueSupplierEmailOnce(db, orderId);
    return;
  }
  const access = await getShopifyAccess(merchant).catch(error => {
    // our key cannot open what is saved, so no retry will help: email the order instead
    if (error instanceof ShopifyConnectionError && error.problem === "locked")
      return null;
    throw error;
  });
  if (!access) {
    if (!locked.supplierNotifiedAt) await queueSupplierEmailOnce(db, orderId);
    return;
  }
  const artist = await db.query.users.findFirst({
    where: eq(users.id, order.artistId),
  });
  const shipping = order.shippingAddress
    ? JSON.parse(order.shippingAddress)
    : null;
  const address = shipping?.address || shipping;
  const name = shipping?.name || order.shippingName || artist?.name || "";
  const draft = await createShopifyDraftOrder(
    access.domain,
    access.token,
    {
      lineItems: order.items.map(item => ({
        shopifyVariantId: item.shopifyVariantId || "",
        quantity: item.quantity,
      })),
      shippingAddress: address
        ? {
            first_name: name.split(" ")[0],
            last_name: name.split(" ").slice(1).join(" "),
            address1: address.line1 || address.address1 || "",
            address2: address.line2 || address.address2,
            city: address.city || "",
            province: address.state || address.province || "",
            zip: address.postal_code || address.zip || "",
            country: address.country || "",
          }
        : undefined,
      note: `Tattoi supplier order ${orderId}. Artist: ${artist?.name || "Unknown"}. Payment recorded in Tattoi.`,
      email: artist?.email || undefined,
      retryTag: `tattoi-supplier-order-${orderId}`,
    }
  );
  await db
    .update(supplierOrders)
    .set({
      shopifyDraftOrderId: draft.draftOrderId,
      shopifyDraftOrderName: draft.draftOrderName,
      // the store has it now; an artist who already said it arrived keeps 'delivered'
      ...(fulfilmentRank(locked.fulfilmentStatus) === 0
        ? { fulfilmentStatus: "with_supplier" as const }
        : {}),
    })
    .where(eq(supplierOrders.id, orderId));
}

/* ---------------------------------------------------------------- the supplier email */

/**
 * The email a supplier receives for one paid order. Plain text; no prices, no card details. The artist
 * paid Tattoi, not the supplier, and nothing here pays the supplier, so it says so.
 */
export function supplierOrderEmail(input: {
  orderId: number;
  supplierName: string;
  artistName: string;
  artistEmail: string | null;
  items: {
    productTitle: string;
    variantTitle: string | null;
    sku: string | null;
    quantity: number;
  }[];
  delivery: string[];
}) {
  const option = (v: string | null) => (v && v !== "Default Title" ? v : "");
  const lines = input.items.map(item => {
    const extra = [option(item.variantTitle), item.sku ? `SKU ${item.sku}` : ""]
      .filter(Boolean)
      .join(", ");
    return `- ${item.quantity} x ${item.productTitle}${extra ? ` (${extra})` : ""}`;
  });
  const contact = input.artistEmail
    ? `For anything about this order, contact ${input.artistName} at ${input.artistEmail}.`
    : `For anything about this order, contact ${input.artistName}.`;
  return {
    subject: `Order #${input.orderId} from ${input.artistName} via Tattoi`,
    body: [
      `Hello ${input.supplierName},`,
      "",
      `${input.artistName} has placed this order and paid Tattoi for it. Tattoi has not paid you for it. If you don’t know how you will be paid, email ${SUPPORT_EMAIL} before you send anything.`,
      "",
      `Tattoi order number: #${input.orderId}`,
      "",
      "Items:",
      ...lines,
      "",
      "Please send to:",
      ...input.delivery,
      "",
      contact,
      "",
      "Tattoi shares these details only so you can send this order. Please keep them private and use them for this order only.",
    ].join("\n"),
  };
}

/**
 * Emails one paid order to its supplier (outbox event 'supplier_order_email'). Runs once per order:
 * the order row is locked, an order already emailed (supplierNotifiedAt), not paid, already marked
 * arrived by the artist, or already a draft in the supplier's own store is left alone, and the
 * provider's idempotency key is the order's.
 * On success the order is marked with_supplier. A missing delivery address throws, so the outbox
 * retries once the checkout's address is recorded.
 */
export async function notifySupplierByEmail(db: any, orderId: number) {
  if (!Number.isInteger(orderId) || orderId <= 0)
    throw new Error("Invalid supplier order.");
  const [locked] = await db
    .select()
    .from(supplierOrders)
    .where(eq(supplierOrders.id, orderId))
    .for("update");
  if (!locked || locked.supplierNotifiedAt || locked.status !== "paid")
    return "skipped" as const;
  // the artist already has the goods: emailing now would have the supplier send them again
  if (locked.fulfilmentStatus === "delivered") return "skipped" as const;
  // a supplier with its own store already has the order as a draft; never send it twice
  if (locked.shopifyDraftOrderId) return "skipped" as const;
  const order = await db.query.supplierOrders.findFirst({
    where: eq(supplierOrders.id, orderId),
    with: { items: true, supplier: true },
  });
  const { email: to } = await supplierContact(db, order?.supplier);
  if (!order || !to) return "skipped" as const;
  const delivery = deliveryLines(locked.shippingAddress, locked.shippingName);
  if (!delivery)
    throw new Error("The delivery address for this order is not recorded yet.");
  const [artist, settings] = await Promise.all([
    db.query.users.findFirst({ where: eq(users.id, locked.artistId) }),
    db.query.artistSettings.findFirst({
      where: eq(artistSettings.userId, locked.artistId),
    }),
  ]);
  const variantIds = order.items
    .map((item: any) => item.variantId)
    .filter((id: unknown): id is number => Number.isInteger(id));
  const variants: { id: number; sku: string | null }[] = variantIds.length
    ? await db
        .select({
          id: supplierProductVariants.id,
          sku: supplierProductVariants.sku,
        })
        .from(supplierProductVariants)
        .where(inArray(supplierProductVariants.id, variantIds))
    : [];
  const skuOf = new Map(variants.map(v => [v.id, v.sku]));
  const email = supplierOrderEmail({
    orderId,
    supplierName: order.supplier.name || "there",
    artistName:
      settings?.businessName?.trim() ||
      artist?.name?.trim() ||
      "A Tattoi artist",
    artistEmail:
      settings?.businessEmail?.trim() || artist?.email?.trim() || null,
    items: order.items.map((item: any) => ({
      productTitle: item.productTitle,
      variantTitle: item.variantTitle ?? null,
      sku: (item.variantId && skuOf.get(item.variantId)) || null,
      quantity: item.quantity,
    })),
    delivery,
  });
  // a reply goes to the artist, whose address the email already shows
  const replyTo =
    usableAddress(settings?.businessEmail) ?? usableAddress(artist?.email);
  const message = { to, ...email, ...(replyTo ? { replyTo } : {}) };
  await sendEmail(message, `supplier-order-${orderId}`);
  await db
    .update(supplierOrders)
    .set({
      supplierNotifiedAt: new Date(),
      ...(fulfilmentRank(locked.fulfilmentStatus) === 0
        ? { fulfilmentStatus: "with_supplier" as const }
        : {}),
    })
    .where(
      and(
        eq(supplierOrders.id, orderId),
        isNull(supplierOrders.supplierNotifiedAt)
      )
    );
  return "sent" as const;
}

/* ---------------------------------------------------------------- artist actions */

const NOT_FOUND = "This order could not be found.";

/** Locks one of the artist's own orders; another artist's order reads as not found. */
async function lockOwnOrder(tx: any, artistId: string, orderId: number) {
  const [order] = await tx
    .select()
    .from(supplierOrders)
    .where(eq(supplierOrders.id, orderId))
    .for("update");
  if (!order || order.artistId !== artistId)
    throw new TRPCError({ code: "NOT_FOUND", message: NOT_FOUND });
  return order as typeof supplierOrders.$inferSelect;
}

/**
 * "Email this order to <supplier>": queues the same outbox event as the paid webhook, for the artist's
 * own paid order with a supplier that has an email address and was not emailed yet. Under the order's
 * row lock; a second tap while one is queued queues nothing more. Refused for an order the artist
 * marked arrived, and for one older than SUPPLIER_EMAIL_WINDOW_DAYS (shared/supplierOrderSend.ts): those
 * were arranged some other way, and the supplier must never get them as a second order.
 */
export async function sendOrderToSupplier(
  tx: any,
  artistId: string,
  orderId: number,
  now: Date = new Date()
): Promise<{ queued: boolean }> {
  const order = await lockOwnOrder(tx, artistId, orderId);
  if (order.status !== "paid")
    throw new TRPCError({
      code: "CONFLICT",
      message: "Only a paid order can be sent to the supplier.",
    });
  if (order.fulfilmentStatus === "delivered")
    throw new TRPCError({
      code: "CONFLICT",
      message: "You marked this order as arrived, so there is nothing to send.",
    });
  const [supplier] = await tx
    .select({
      name: suppliers.name,
      contactEmail: suppliers.contactEmail,
      merchantId: suppliers.merchantId,
    })
    .from(suppliers)
    .where(eq(suppliers.id, order.supplierId));
  const name = supplier?.name || "This supplier";
  const { merchant, email } = await supplierContact(tx, supplier);
  if (order.shopifyDraftOrderId || handsOffToShopify(merchant))
    throw new TRPCError({
      code: "CONFLICT",
      message: `${name} gets this order through their own store, so there is nothing to email.`,
    });
  if (!email)
    throw new TRPCError({
      code: "CONFLICT",
      message: `${name} has no email address in Tattoi. Contact them yourself.`,
    });
  if (order.supplierNotifiedAt) return { queued: false };
  if (!emailAvailable())
    throw new TRPCError({
      code: "CONFLICT",
      message: `Tattoi cannot send email right now. Contact ${name} yourself.`,
    });
  if (!withinSupplierEmailWindow(order.createdAt, +now))
    throw new TRPCError({
      code: "CONFLICT",
      message: `This order is too old to send from Tattoi. Contact ${name} yourself.`,
    });
  if (!deliveryLines(order.shippingAddress, order.shippingName))
    throw new TRPCError({
      code: "CONFLICT",
      message: `The delivery address for this order is not recorded, so contact ${name} yourself.`,
    });
  return { queued: await queueSupplierEmailOnce(tx, order.id) };
}

/** A row the worker will still pick up. */
const stillWaiting = or(
  eq(notificationOutbox.status, "pending"),
  and(
    eq(notificationOutbox.status, "failed"),
    lt(notificationOutbox.attemptCount, OUTBOX_MAX_ATTEMPTS)
  )
);

/**
 * What Tattoi is doing about telling the supplier of a paid order they have not been told about:
 * waiting, the order is queued for them; off, Tattoi cannot send email now; null, nothing is on its way.
 */
export type SupplierEmailState = "waiting" | "off" | null;

/** Adds supplierEmail to each of an artist's orders, so the page never promises an email that is not coming. */
export async function withSupplierEmailState<
  T extends {
    id: number;
    status: string | null;
    createdAt: string | Date | null;
    supplierNotifiedAt: string | Date | null;
  },
>(
  db: Pick<Db, "select">,
  orders: T[],
  now: Date = new Date()
): Promise<(T & { supplierEmail: SupplierEmailState })[]> {
  const untold = orders.filter(o => o.status === "paid" && !o.supplierNotifiedAt);
  const recent = untold.filter(o =>
    withinSupplierEmailWindow(o.createdAt, +now)
  );
  const payloadOf = (id: number) => JSON.stringify({ orderId: id });
  const off = !emailAvailable();
  const rows =
    off || !recent.length
      ? []
      : await db
          .select({ payloadJson: notificationOutbox.payloadJson })
          .from(notificationOutbox)
          .where(
            and(
              inArray(notificationOutbox.eventType, [
                SUPPLIER_ORDER_EMAIL,
                SHOPIFY_SUPPLIER_ORDER,
              ]),
              inArray(
                notificationOutbox.payloadJson,
                recent.map(o => payloadOf(o.id))
              ),
              stillWaiting
            )
          );
  const waiting = new Set(rows.map(r => r.payloadJson));
  const untoldIds = new Set(untold.map(o => o.id));
  return orders.map(o => ({
    ...o,
    supplierEmail: !untoldIds.has(o.id)
      ? null
      : off
        ? "off"
        : waiting.has(payloadOf(o.id))
          ? "waiting"
          : null,
  }));
}

/** Queues the supplier's email unless one is still waiting. Call it under the order's row lock. */
async function queueSupplierEmailOnce(
  tx: any,
  orderId: number
): Promise<boolean> {
  if (!emailAvailable()) throw new OutboxNotSent("email is off");
  const payloadJson = JSON.stringify({ orderId });
  const [waiting] = await tx
    .select({ id: notificationOutbox.id })
    .from(notificationOutbox)
    .where(
      and(
        eq(notificationOutbox.eventType, SUPPLIER_ORDER_EMAIL),
        eq(notificationOutbox.payloadJson, payloadJson),
        stillWaiting
      )
    )
    .limit(1);
  if (waiting) return false;
  await tx
    .insert(notificationOutbox)
    .values({ eventType: SUPPLIER_ORDER_EMAIL, payloadJson });
  return true;
}

/**
 * "Arrived": the artist says their own paid order has arrived. This is how orders from suppliers
 * without a connected store reach 'delivered'. Under the order's row lock; marking it again changes
 * nothing.
 */
export async function markSupplierOrderDelivered(
  tx: any,
  artistId: string,
  orderId: number,
  now: Date = new Date()
): Promise<{ fulfilmentStatus: FulfilmentStatus; deliveredAt: Date }> {
  const order = await lockOwnOrder(tx, artistId, orderId);
  if (order.status !== "paid")
    throw new TRPCError({
      code: "CONFLICT",
      message: "Only a paid order can be marked as arrived.",
    });
  if (order.fulfilmentStatus === "delivered")
    return {
      fulfilmentStatus: "delivered",
      deliveredAt: order.deliveredAt ?? now,
    };
  await tx
    .update(supplierOrders)
    .set({ fulfilmentStatus: "delivered", deliveredAt: now })
    .where(eq(supplierOrders.id, orderId));
  return { fulfilmentStatus: "delivered", deliveredAt: now };
}

/* ---------------------------------------------------------------- Shopify tracking */

/** How far back paid orders are still tracked. */
export const TRACK_WINDOW_DAYS = 45;
/**
 * An order is read again once its last read is this old. The step runs hourly and the scheduler may
 * start it up to half a minute early, so a little under an hour keeps each order on an hourly read.
 */
export const RECHECK_MS = 55 * 60 * 1000;
export const TRACK_BATCH = 50;

/** A tracking link is kept only when it is a plain web address. */
export function safeTrackingUrl(url: string | null | undefined) {
  if (!url || url.length > 2000) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

const dateOf = (v: string | null | undefined) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isFinite(+d) ? d : null;
};

export type FulfilmentRead = {
  fulfilmentStatus: FulfilmentStatus;
  shopifyOrderId: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  trackingCompany: string | null;
  shippedAt: Date | null;
  estimatedDeliveryAt: Date | null;
  deliveredAt: Date | null;
};

/**
 * What a store's draft says, as a fulfilment state: no order yet is with_supplier; a successful
 * fulfilment is shipped, with its tracking; every successful fulfilment delivered on a fully
 * fulfilled order is delivered. Null when the store no longer has the draft (nothing to learn).
 */
export function fulfilmentFromShopify(
  read: DraftOrderFulfilment
): FulfilmentRead | null {
  if (!read.found) return null;
  const empty: FulfilmentRead = {
    fulfilmentStatus: "with_supplier",
    shopifyOrderId: null,
    trackingNumber: null,
    trackingUrl: null,
    trackingCompany: null,
    shippedAt: null,
    estimatedDeliveryAt: null,
    deliveredAt: null,
  };
  if (!read.order) return empty;
  const shopifyOrderId = read.order.id.split("/").pop() || read.order.id;
  // only a fulfilment that went through: cancelled, failed or still-open ones have not shipped
  const live = read.order.fulfillments.filter(
    f => f.status.toUpperCase() === "SUCCESS"
  );
  if (!live.length) return { ...empty, shopifyOrderId };
  const tracked = live.find(f => f.tracking?.number || f.tracking?.url);
  const times = (pick: (f: (typeof live)[number]) => string | null) =>
    live
      .map(f => dateOf(pick(f)))
      .filter((d): d is Date => !!d)
      .sort((a, b) => +a - +b);
  const shipped = times(f => f.createdAt);
  const estimates = times(f => f.estimatedDeliveryAt);
  const delivered = times(f => f.deliveredAt);
  const allDelivered =
    read.order.displayFulfillmentStatus?.toUpperCase() === "FULFILLED" &&
    live.every(f => dateOf(f.deliveredAt));
  return {
    fulfilmentStatus: allDelivered ? "delivered" : "shipped",
    shopifyOrderId,
    trackingNumber: tracked?.tracking?.number?.slice(0, 255) ?? null,
    trackingUrl: safeTrackingUrl(tracked?.tracking?.url),
    trackingCompany: tracked?.tracking?.company?.slice(0, 100) ?? null,
    shippedAt: shipped[0] ?? null,
    estimatedDeliveryAt: estimates[estimates.length - 1] ?? null,
    deliveredAt: allDelivered
      ? (delivered[delivered.length - 1] ?? null)
      : null,
  };
}

/**
 * The columns a read changes on a locked order, forward only: the state never goes back, values
 * already known are never cleared, and an order the artist marked delivered keeps that.
 */
export function forwardFulfilment(
  current: {
    fulfilmentStatus: string | null;
    shopifyOrderId?: string | null;
    shippedAt?: Date | null;
    deliveredAt?: Date | null;
  },
  read: FulfilmentRead
) {
  const set: Partial<typeof supplierOrders.$inferInsert> = {};
  const now = fulfilmentRank(current.fulfilmentStatus);
  const next = fulfilmentRank(read.fulfilmentStatus);
  if (next > now) set.fulfilmentStatus = read.fulfilmentStatus;
  if (read.shopifyOrderId && read.shopifyOrderId !== current.shopifyOrderId)
    set.shopifyOrderId = read.shopifyOrderId;
  if (next >= RANK.shipped) {
    if (read.trackingNumber) set.trackingNumber = read.trackingNumber;
    if (read.trackingUrl) set.trackingUrl = read.trackingUrl;
    if (read.trackingCompany) set.trackingCompany = read.trackingCompany;
    if (read.shippedAt && !current.shippedAt) set.shippedAt = read.shippedAt;
    if (read.estimatedDeliveryAt && now < RANK.delivered)
      set.estimatedDeliveryAt = read.estimatedDeliveryAt;
  }
  if (next === RANK.delivered && now < RANK.delivered && !current.deliveredAt)
    set.deliveredAt = read.deliveredAt ?? new Date();
  return set;
}

/** Merchants whose missing read_orders scope was already logged by this server. */
const loggedNoScope = new Set<number>();

/** For tests. */
export function resetTrackingLog() {
  loggedNoScope.clear();
}

/**
 * How long one run may keep starting reads. The step shares the scheduler's tick with the five-minute
 * booking and money steps, so a slow or hanging store must never hold it for long; orders not reached
 * stay due and are read next hour.
 */
export const TRACK_BUDGET_MS = 60 * 1000;

type Merchant = ShopifyMerchant;

/**
 * The hourly tracking step. Picks up to 50 paid orders handed to a supplier's store in the last 45
 * days that are with the supplier or shipped and were not read in the last hour, claims each with a
 * conditional UPDATE of fulfilmentCheckedAt (so two servers never read the same order), reads the
 * store outside any lock, then applies what it learnt under the order's row lock, forward only.
 *
 * It is bounded so it never holds the scheduler's tick: it starts no new order once TRACK_BUDGET_MS
 * has passed (each read's own timeout is cut to what is left), and a store that times out, cannot be
 * reached, answers 5xx, rate-limits or cannot read orders is not called again in the same run. That
 * store's other orders are still claimed, without a read, so they go to the back of the queue and one
 * store that is down cannot take every place in the next batch. A store whose token cannot read
 * orders is noted once; any other failure waits for the next hour. Returns counts for the log.
 */
export async function pollSupplierTracking(
  now: Date = new Date(),
  options: { budgetMs?: number } = {}
) {
  const db = await getDb();
  if (!db) return { checked: 0, changed: 0 };
  const {
    readDraftOrderFulfilment,
    ShopifyAccessDeniedError,
    ShopifyUnavailableError,
  } = await import("./shopifyAdminApi");
  const started = Date.now();
  const budgetMs = options.budgetMs ?? TRACK_BUDGET_MS;
  const left = () => budgetMs - (Date.now() - started);
  const staleBefore = new Date(+now - RECHECK_MS);
  const stale = or(
    isNull(supplierOrders.fulfilmentCheckedAt),
    lt(supplierOrders.fulfilmentCheckedAt, staleBefore)
  );
  const due = await db
    .select({
      id: supplierOrders.id,
      supplierId: supplierOrders.supplierId,
      shopifyDraftOrderId: supplierOrders.shopifyDraftOrderId,
    })
    .from(supplierOrders)
    .where(
      and(
        eq(supplierOrders.status, "paid"),
        inArray(supplierOrders.fulfilmentStatus, ["with_supplier", "shipped"]),
        isNotNull(supplierOrders.shopifyDraftOrderId),
        gte(
          supplierOrders.createdAt,
          new Date(+now - TRACK_WINDOW_DAYS * 86400000)
        ),
        stale
      )
    )
    .orderBy(asc(supplierOrders.fulfilmentCheckedAt), asc(supplierOrders.id))
    .limit(TRACK_BATCH);
  // each supplier's store, looked up once a run
  const storeOf = new Map<number, Merchant | null>();
  const store = async (supplierId: number) => {
    if (!storeOf.has(supplierId)) {
      const supplier = await db.query.suppliers.findFirst({
        where: eq(suppliers.id, supplierId),
      });
      const merchant = supplier?.merchantId
        ? await db.query.merchants.findFirst({
            where: eq(merchants.id, supplier.merchantId),
          })
        : undefined;
      storeOf.set(supplierId, merchant ?? null);
    }
    return storeOf.get(supplierId) ?? null;
  };
  // stores not to call again this run: not answering, or not allowed to read orders
  const leftAlone = new Set<number>();
  let checked = 0;
  let changed = 0;
  for (const row of due) {
    if (left() <= 0) break;
    try {
      const merchant = await store(row.supplierId);
      const [claim] = (await db
        .update(supplierOrders)
        .set({ fulfilmentCheckedAt: now })
        .where(and(eq(supplierOrders.id, row.id), stale))) as any;
      if (Number(claim?.affectedRows) !== 1) continue;
      if (
        !merchant ||
        !hasShopifyConnection(merchant) ||
        !row.shopifyDraftOrderId ||
        leftAlone.has(merchant.id)
      )
        continue;
      checked++;
      let read;
      try {
        const access = await getShopifyAccess(merchant);
        read = await readDraftOrderFulfilment(
          access.domain,
          access.token,
          row.shopifyDraftOrderId,
          { timeoutMs: Math.max(1000, left()) }
        );
      } catch (error) {
        if (error instanceof ShopifyAccessDeniedError) {
          leftAlone.add(merchant.id);
          if (!loggedNoScope.has(merchant.id)) {
            loggedNoScope.add(merchant.id);
            console.warn(
              `[SupplierTracking] Store for merchant ${merchant.id} cannot read orders (read_orders scope); tracking is skipped for it.`
            );
          }
          continue;
        }
        if (
          error instanceof ShopifyUnavailableError ||
          error instanceof ShopifyConnectionError
        ) {
          leftAlone.add(merchant.id);
          console.error(
            `[SupplierTracking] Store for merchant ${merchant.id} is not answering; its orders are tried again next hour.`,
            error.message
          );
          continue;
        }
        throw error;
      }
      const found = fulfilmentFromShopify(read);
      if (!found) continue;
      const wrote = await withDatabaseTransaction(async tx => {
        const [locked] = await tx
          .select()
          .from(supplierOrders)
          .where(eq(supplierOrders.id, row.id))
          .for("update");
        // refunded or otherwise changed since it was picked: leave it
        if (!locked || locked.status !== "paid") return false;
        const set = forwardFulfilment(locked, found);
        if (!Object.keys(set).length) return false;
        await tx
          .update(supplierOrders)
          .set(set)
          .where(eq(supplierOrders.id, row.id));
        return true;
      });
      if (wrote) changed++;
    } catch (error) {
      console.error(
        `[SupplierTracking] Order ${row.id} could not be read; it is tried again next hour.`,
        error instanceof Error ? error.message : "unknown"
      );
    }
  }
  return { checked, changed };
}
