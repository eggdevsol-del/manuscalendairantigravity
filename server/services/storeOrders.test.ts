// @vitest-environment node
/** A seller's own store, from checkout to refund: who is told, what is stored, and who may do it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb, type MemoryDb } from "./testing/memoryDb";

const m = vi.hoisted(() => ({
  db: null as any,
  mail: [] as any[],
  mailFails: false,
}));
vi.mock("./appointmentService", () => ({ createProcedureLog: vi.fn() }));
vi.mock("./core", async original => ({
  ...(await original<typeof import("./core")>()),
  getDb: async () => m.db,
  withDatabaseTransaction: (work: any) => m.db.transaction(work),
}));
// The receipt is tested on its own. Here every delivery reaches the handler, in a transaction.
vi.mock("./webhookProcessing", () => ({
  processWebhookOnce: (_event: unknown, handle: (db: any) => unknown) =>
    m.db.transaction(handle),
}));
// The queue is tested on its own (queueEmail.test.ts). Here it keeps what it was asked for.
vi.mock("./queueEmail", () => ({
  alreadyQueued: async (_db: unknown, _type: string, key: string) =>
    m.mail.some(e => e.dedupeKey === key),
  queueEmail: async (_db: unknown, email: any) => {
    if (m.mailFails) throw new Error("queue is down");
    m.mail.push(email);
    return "queued";
  },
}));
vi.mock("./artistRefund", () => ({
  previewArtistRefund: vi.fn(),
  requestArtistRefund: vi.fn(),
}));

import { storefrontRouter } from "../routers/storefront";
import { previewArtistRefund, requestArtistRefund } from "./artistRefund";
import { reconcileChargeRefund } from "./refundReconciliation";
import { storeOrderEmails } from "./storeOrderAlerts";
import { handleStripeWebhook, stripe } from "./stripe";

const ADDRESS = {
  line1: "12 Smith St",
  city: "Fitzroy",
  state: "VIC",
  postal_code: "3065",
  country: "AU",
};
const order = (over = {}) => ({
  id: 5,
  artistId: "seller",
  clientId: null,
  currency: "aud",
  status: "pending",
  totalAmountCents: 5500,
  platformFeeCents: 500,
  artistFeeCents: 110,
  shippingCostCents: 500,
  fulfillmentMethod: "delivery",
  stripeCheckoutSessionId: "cs_1",
  stripePaymentIntentId: null,
  shippingAddress: null,
  buyerName: null,
  buyerEmail: null,
  buyerPhone: null,
  carrier: null,
  trackingNumber: null,
  dispatchedAt: null,
  createdAt: new Date(),
  ...over,
});
/** An order that has been paid, with everything the seller may see. */
const paidOrder = (over = {}) =>
  order({
    status: "paid",
    stripePaymentIntentId: "pi_1",
    shippingAddress: JSON.stringify({ name: "Sam Buyer", address: ADDRESS }),
    buyerName: "Sam Buyer",
    buyerEmail: "sam@buyer.test",
    buyerPhone: "0400111222",
    ...over,
  });
const merchant = (over = {}) => ({
  id: 7,
  userId: "seller",
  businessName: "Ink House",
  country: "AU",
  status: "active",
  stripeAccountId: "acct_1",
  lowStockThreshold: 5,
  shopifyDomain: null,
  shopifyToken: null,
  ...over,
});
const product = (over = {}) => ({
  id: 2,
  artistId: "seller",
  ownerType: "merchant",
  title: "Needles",
  priceCents: 1000,
  shippingCents: 100,
  inventoryCount: 10,
  fulfillmentType: "delivery",
  isActive: 1,
  ...over,
});

let db: MemoryDb;
function open(seed: Record<string, any[]> = {}) {
  db = memoryDb({
    users: [
      { id: "seller", role: "merchant", email: "seller@store.test" },
      { id: "other", role: "merchant", email: "other@store.test" },
      { id: "buyer", role: "client", email: "buyer@login.test" },
    ],
    merchants: [merchant()],
    orders: [order()],
    orderItems: [
      {
        id: 1,
        orderId: 5,
        productId: 2,
        variantId: null,
        seminarId: null,
        productName: "Needles",
        quantity: 5,
        priceAtPurchaseCents: 1000,
      },
    ],
    products: [product()],
    ...seed,
  });
  // the one relation these paths read that memoryDb does not join
  const { query } = db.db;
  db.db.query = new Proxy(query, {
    get: (target: any, key: string) => {
      const table = target[key];
      if (key !== "products") return table;
      const join = (row: any) =>
        row && {
          ...row,
          variants: (db.tables.productVariants ?? []).filter(
            v => v.productId === row.id
          ),
        };
      return {
        findFirst: async (q: any) => join(await table.findFirst(q)),
        findMany: async (q: any) =>
          (await table.findMany({ ...q, where: plain(q.where) })).map(join),
      };
    },
  });
  m.db = db.db;
}
const plain = (where: any) => (typeof where === "function" ? undefined : where);

const pushes = () =>
  (db.tables.notification_outbox ?? [])
    .filter(row => row.eventType === "push_message")
    .map(row => JSON.parse(row.payloadJson));
const pushTypes = () => pushes().map(p => `${p.data.type}:${p.targetUserId}`);
const mailKinds = () => m.mail.map(e => e.kind);
const theOrder = () => db.tables.orders[0];

async function deliver(event: unknown) {
  vi.spyOn(stripe.webhooks, "constructEvent").mockReturnValue(event as any);
  const res = {
    status: vi.fn().mockReturnThis(),
    send: vi.fn(),
    json: vi.fn(),
  };
  await handleStripeWebhook(
    { headers: { "stripe-signature": "sig" }, body: Buffer.from("") } as any,
    res as any
  );
  return res.status.mock.calls.at(-1)?.[0];
}
const paid = (over = {}) => ({
  id: "evt_paid",
  type: "checkout.session.completed",
  data: {
    object: {
      id: "cs_1",
      mode: "payment",
      payment_status: "paid",
      payment_intent: "pi_1",
      amount_total: 6000,
      payment_method_types: ["card"],
      customer_details: {
        name: "Sam Buyer",
        email: "sam@buyer.test",
        phone: "0400111222",
        address: ADDRESS,
      },
      metadata: {
        type: "store_order",
        orderId: "5",
        platformFeeCents: "500",
        artistFeeCents: "110",
        stockReserved: "1",
      },
      ...over,
    },
  },
});
const as = (id: string | null, role = "merchant") =>
  storefrontRouter.createCaller({
    user: id ? { id, role } : null,
    req: {},
    res: {},
  } as any);

beforeEach(() => {
  vi.restoreAllMocks();
  m.mail = [];
  m.mailFails = false;
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  open();
});
afterEach(() => vi.unstubAllEnvs());

describe("when an order is paid", () => {
  it("tells the seller and the buyer once, however often Stripe sends it", async () => {
    expect(await deliver(paid())).toBe(200);
    expect(await deliver(paid())).toBe(200);
    expect(theOrder().status).toBe("paid");
    expect(mailKinds()).toEqual([
      "store_order_paid_email",
      "store_order_buyer_email",
    ]);
    // a guest has no account to alert
    expect(pushTypes()).toEqual(["store_order_paid:seller"]);
    expect(db.tables.payment_ledger).toHaveLength(1);
  });
  it("alerts a signed-in buyer too, and leaves the ledger row's client empty", async () => {
    open({ orders: [order({ clientId: "buyer" })] });
    await deliver(paid());
    expect(pushTypes()).toEqual([
      "store_order_paid:seller",
      "store_order_confirmed:buyer",
    ]);
    expect(db.tables.payment_ledger[0].clientId).toBeNull();
  });
  it("queues only the order's number, and no contact details in an alert", async () => {
    open({ orders: [order({ clientId: "buyer" })] });
    await deliver(paid());
    for (const email of m.mail) expect(email.ids).toEqual({ orderId: 5 });
    expect(JSON.stringify([m.mail, pushes()])).not.toMatch(
      /Smith St|sam@buyer|0400111222/
    );
  });
  it("tells nobody when the amount is wrong", async () => {
    expect(await deliver(paid({ amount_total: 5999 }))).not.toBe(200);
    expect(theOrder().status).toBe("pending");
    expect(m.mail).toEqual([]);
    expect(pushes()).toEqual([]);
  });
  it("keeps the payment when an email cannot be queued", async () => {
    m.mailFails = true;
    expect(await deliver(paid())).toBe(200);
    expect(theOrder().status).toBe("paid");
    expect(db.tables.payment_ledger).toHaveLength(1);
    expect(pushTypes()).toEqual(["store_order_paid:seller"]);
  });
  it("sends an artist to their own orders page, with no low-stock alert", async () => {
    open({
      users: [{ id: "seller", role: "artist", email: "a@b.test" }],
      merchants: [],
      products: [product({ ownerType: "artist", inventoryCount: 0 })],
    });
    await deliver(paid());
    expect(pushes().map(p => p.url)).toEqual(["/store-orders?order=5"]);
    expect(mailKinds()).not.toContain("low_stock_email");
  });
});

describe("low stock", () => {
  // the order took 5 when its checkout opened, so 4 left means it went from 9 to 4
  it("is told once, by the order that crosses the line", async () => {
    open({ products: [product({ inventoryCount: 4 })] });
    await deliver(paid());
    expect(mailKinds()).toContain("low_stock_email");
    expect(pushTypes()).toContain("low_stock:seller");
  });
  it("is not told again by an order that starts below the line", async () => {
    // -1 left before this order's own 5 are added back: it started at 4
    open({ products: [product({ inventoryCount: -1 })] });
    await deliver(paid());
    expect(mailKinds()).not.toContain("low_stock_email");
  });
  it("does not count what another open checkout is only holding", async () => {
    const item = {
      variantId: null,
      seminarId: null,
      productId: 2,
      productName: "Needles",
      priceAtPurchaseCents: 1000,
    };
    open({
      products: [product({ inventoryCount: 4 })],
      orders: [order(), order({ id: 6, stripeCheckoutSessionId: "cs_2" })],
      orderItems: [
        { ...item, id: 1, orderId: 5, quantity: 5 },
        { ...item, id: 2, orderId: 6, quantity: 3 },
      ],
    });
    await deliver(paid());
    expect(mailKinds()).not.toContain("low_stock_email");
  });
});

describe("the emails", () => {
  it("give the seller the address, the Supplier fee and what they receive", async () => {
    open({ orders: [paidOrder()] });
    const email = await storeOrderEmails.store_order_paid_email(m.db, {
      orderId: 5,
    });
    expect(email!.body).toContain("Sam Buyer\n12 Smith St\nFitzroy VIC 3065");
    expect(email!.body).toContain("Supplier fee (2%): A$1.10");
    expect(email!.body).toContain("You receive: A$53.90");
    expect(email!.replyTo).toBe("sam@buyer.test");
    expect(email!.button!.url).toMatch(/\/merchant\/orders\?order=5$/);
  });
  it("give a guest a link that opens without an account", async () => {
    open({ orders: [paidOrder()] });
    const email = await storeOrderEmails.store_order_buyer_email(m.db, {
      orderId: 5,
    });
    expect(email!.button!.url).toMatch(/\/order\/5\?session_id=cs_1$/);
    expect(email!.body).toContain("Total charged: A$60.00");
  });
  it("are not sent once the order was refunded", async () => {
    open({ orders: [paidOrder({ status: "cancelled" })] });
    const ids = { orderId: 5 };
    expect(await storeOrderEmails.store_order_paid_email(m.db, ids)).toBeNull();
    expect(
      await storeOrderEmails.store_order_buyer_email(m.db, ids)
    ).toBeNull();
    expect(await storeOrderEmails.store_order_sent_email(m.db, ids)).toBeNull();
  });
});

describe("sending an order", () => {
  beforeEach(() => open({ orders: [paidOrder({ clientId: "buyer" })] }));

  it("saves the tracking and tells the buyer once", async () => {
    const sent = { orderId: 5, carrier: "Sendle", trackingNumber: "S1" };
    await as("seller").dispatchOrder(sent);
    await as("seller").dispatchOrder(sent);
    await as("seller").updateOrderStatus({ orderId: 5, status: "fulfilled" });
    expect(theOrder()).toMatchObject({
      status: "fulfilled",
      carrier: "Sendle",
      trackingNumber: "S1",
      dispatchedAt: expect.any(Date),
    });
    expect(mailKinds()).toEqual(["store_order_sent_email"]);
    expect(pushTypes()).toEqual(["store_order_sent:buyer"]);
  });
  it("needs no tracking, and tells the buyer when it is added later", async () => {
    await as("seller").dispatchOrder({ orderId: 5 });
    await as("seller").dispatchOrder({ orderId: 5, trackingNumber: "S2" });
    // clearing it is not news
    await as("seller").dispatchOrder({ orderId: 5, trackingNumber: "" });
    expect(theOrder().trackingNumber).toBeNull();
    expect(m.mail.map(e => e.ids.update)).toEqual([0, 1]);
  });
  it("still works for older apps", async () => {
    await as("seller").updateOrderStatus({ orderId: 5, status: "fulfilled" });
    expect(theOrder().status).toBe("fulfilled");
    expect(mailKinds()).toEqual(["store_order_sent_email"]);
  });
  it("refuses another seller's order, and one that is unpaid or refunded", async () => {
    await expect(
      as("other").dispatchOrder({ orderId: 5 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const status of ["pending", "cancelled"]) {
      theOrder().status = status;
      await expect(
        as("seller").dispatchOrder({ orderId: 5 })
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect(m.mail).toEqual([]);
  });
});

describe("refunds", () => {
  const ledger = {
    id: 9,
    artistId: "seller",
    clientId: null,
    bookingId: null,
    amountCents: 5500,
    platformFeeCents: 500,
    artistFeeCents: 110,
    transactionType: "store_order",
    stripePaymentId: "pi_1",
    metadata: null,
  };
  const charge = (refunded: number) =>
    ({
      id: "ch_1",
      payment_intent: "pi_1",
      amount: 6000,
      amount_refunded: refunded,
    }) as any;
  const seed = (over = {}) =>
    open({ orders: [paidOrder(over)], payment_ledger: [ledger] });

  it("put unsent stock back and tell the buyer once, wherever they were made", async () => {
    seed({ clientId: "buyer" });
    await reconcileChargeRefund(m.db, charge(6000));
    await reconcileChargeRefund(m.db, charge(6000));
    expect(theOrder().status).toBe("cancelled");
    expect(db.tables.products[0].inventoryCount).toBe(15);
    expect(mailKinds()).toEqual(["store_order_refunded_email"]);
    expect(pushTypes()).toEqual(["store_order_refunded:buyer"]);
  });
  it("leave stock alone once the order was sent", async () => {
    seed({ status: "fulfilled" });
    await reconcileChargeRefund(m.db, charge(6000));
    expect(db.tables.products[0].inventoryCount).toBe(10);
    expect(mailKinds()).toEqual(["store_order_refunded_email"]);
  });
  it("tell the buyer only what is still to come after an earlier part", async () => {
    seed({ clientId: "buyer" });
    await reconcileChargeRefund(m.db, charge(2000));
    await reconcileChargeRefund(m.db, charge(6000));
    expect(pushes().map(p => p.body)).toEqual([
      "A$40.00 for order #5 from Ink House is being refunded to your card.",
    ]);
    const email = await storeOrderEmails.store_order_refunded_email(
      m.db,
      m.mail[0].ids
    );
    expect(email!.body).toContain("A$40.00 is going back to the card");
    expect(email!.body).toContain("The other A$20.00 was refunded earlier.");
  });
  it("can be sent again once Stripe says an earlier one came back", async () => {
    seed({ status: "cancelled" });
    const left = (amountCents: number) =>
      vi.mocked(previewArtistRefund).mockResolvedValue({
        amountCents,
        currency: "aud",
        alreadyRefundedCents: 6000 - amountCents,
      } as any);
    vi.mocked(requestArtistRefund).mockReset().mockResolvedValue({
      status: "succeeded",
      amountCents: 6000,
      currency: "aud",
    } as any);
    left(0);
    await expect(
      as("seller").refundPreview({ orderId: 5 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("already been refunded"),
    });
    left(6000);
    expect(await as("seller").refundPreview({ orderId: 5 })).toMatchObject({
      amountCents: 6000,
      again: true,
      fromSellerCents: null,
    });
    await as("seller").refundOrder({ orderId: 5, expectedAmountCents: 6000 });
    expect(requestArtistRefund).toHaveBeenCalledWith("seller", 9, 6000);
  });
  it("in part leave the order open", async () => {
    seed();
    await reconcileChargeRefund(m.db, charge(1000));
    expect(theOrder().status).toBe("paid");
    expect(m.mail).toEqual([]);
  });
  it("show what comes out of the seller's balance, then go through the one refund service", async () => {
    seed();
    vi.mocked(previewArtistRefund).mockResolvedValue({
      amountCents: 6000,
      currency: "aud",
      alreadyRefundedCents: 0,
    } as any);
    vi.mocked(requestArtistRefund).mockResolvedValue({
      status: "succeeded",
      amountCents: 6000,
      currency: "aud",
    } as any);
    expect(await as("seller").refundPreview({ orderId: 5 })).toMatchObject({
      amountCents: 6000,
      fromSellerCents: 5390,
      sent: false,
    });
    await as("seller").refundOrder({ orderId: 5, expectedAmountCents: 6000 });
    expect(requestArtistRefund).toHaveBeenCalledWith("seller", 9, 6000);
  });
  it("are refused for another seller's order and one never paid", async () => {
    seed();
    vi.mocked(requestArtistRefund).mockReset();
    await expect(
      as("other").refundOrder({ orderId: 5, expectedAmountCents: 6000 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    Object.assign(theOrder(), {
      status: "cancelled",
      stripePaymentIntentId: null,
    });
    await expect(
      as("seller").refundOrder({ orderId: 5, expectedAmountCents: 6000 })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(requestArtistRefund).not.toHaveBeenCalled();
  });
});

describe("reading orders", () => {
  it("shows a guest the order, and never the name, address, email or phone", async () => {
    open({
      orders: [
        paidOrder({
          status: "fulfilled",
          carrier: "Sendle",
          trackingNumber: "S1",
        }),
      ],
    });
    const seen = await as(null).getOrderStatus({
      orderId: 5,
      sessionId: "cs_1",
    });
    expect(seen).toMatchObject({
      sellerName: "Ink House",
      carrier: "Sendle",
      trackingNumber: "S1",
      items: [{ name: "Needles", quantity: 5, priceCents: 1000 }],
    });
    expect(JSON.stringify(seen)).not.toMatch(
      /Sam Buyer|Smith St|3065|sam@buyer|0400111222/
    );
    await expect(
      as(null).getOrderStatus({ orderId: 5, sessionId: "cs_wrong" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("keeps refunded orders and drops checkouts nobody paid for", async () => {
    open({
      orders: [
        paidOrder({ id: 1, status: "cancelled" }),
        order({ id: 2, status: "cancelled" }),
        order({ id: 3 }),
        paidOrder({ id: 4 }),
      ],
      orderItems: [],
    });
    const seen = await as("seller").getOrders();
    expect(
      seen.map(o => [o.id, o.refunded]).sort((a, b) => +a[0] - +b[0])
    ).toEqual([
      [1, true],
      [4, false],
    ]);
  });
});

describe("a supplier's checkout", () => {
  const cart = {
    items: [{ productId: 2, quantity: 1 }],
    fulfillmentMethod: "delivery" as const,
  };
  const account = (charges_enabled: boolean) =>
    vi
      .spyOn(stripe.accounts, "retrieve")
      .mockResolvedValue({ charges_enabled } as any);
  const session = () =>
    vi.spyOn(stripe.checkout.sessions, "create").mockResolvedValue({
      id: "cs_new",
      client_secret: "secret",
      url: null,
    } as any);

  it("delivers to Australia and New Zealand only", async () => {
    account(true);
    const create = session();
    await as(null).createStorefrontCheckout(cart);
    expect(create.mock.calls[0][0]).toMatchObject({
      shipping_address_collection: { allowed_countries: ["AU", "NZ"] },
    });
  });
  it("is refused while Stripe will not take their payments, even when published", async () => {
    account(false);
    const create = session();
    await expect(as(null).createStorefrontCheckout(cart)).rejects.toMatchObject(
      { code: "PRECONDITION_FAILED" }
    );
    expect(create).not.toHaveBeenCalled();
    expect(db.tables.products[0].inventoryCount).toBe(10);
  });
  it("asks the buyer to try again when Stripe cannot be reached", async () => {
    vi.spyOn(stripe.accounts, "retrieve").mockRejectedValue(new Error("down"));
    await expect(as(null).createStorefrontCheckout(cart)).rejects.toMatchObject(
      { code: "SERVICE_UNAVAILABLE" }
    );
  });
});
