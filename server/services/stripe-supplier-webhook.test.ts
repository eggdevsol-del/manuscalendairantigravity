// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";

const state = vi.hoisted(() => ({
  db: null as any,
  settings: null as any,
  merchant: null as any,
}));
vi.mock("./appointmentService", () => ({ createProcedureLog: vi.fn() }));
vi.mock("./core", async original => ({
  ...(await original<typeof import("./core")>()),
  getDb: async () => state.db,
}));
// The receipt/transaction wrapper is tested on its own; run the handler directly.
vi.mock("./webhookProcessing", () => ({
  processWebhookOnce: async (_event: unknown, handle: (db: any) => unknown) =>
    handle(state.db),
}));
import {
  createSupplierCheckoutSession,
  handleStripeWebhook,
  stripe,
  SUPPLIER_CHECKOUT_TTL_SECONDS,
} from "./stripe";

/** One supplier order; every update is applied to it so a retry sees the new state. */
function database(order: any) {
  const updates: { table: unknown; values: any }[] = [];
  const inserts: { table: unknown; values: any }[] = [];
  const locks: unknown[] = [];
  state.db = {
    query: new Proxy(
      {
        supplierOrders: { findFirst: async () => order && { ...order } },
        artistSettings: { findFirst: async () => state.settings ?? undefined },
        merchants: { findFirst: async () => state.merchant ?? undefined },
      } as Record<string, unknown>,
      {
        get: (known, table: string) =>
          known[table] ?? {
            findFirst: async () => undefined,
            findMany: async () => [],
          },
      }
    ),
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          // nobody has blocked anybody
          limit: async () => [],
          for: async () => {
            locks.push(table);
            return order ? [{ ...order }] : [];
          },
        }),
      }),
    }),
    update: (table: unknown) => ({
      set: (values: any) => ({
        where: async () => {
          updates.push({ table, values });
          if (order && table === schema.supplierOrders)
            Object.assign(order, values);
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: any) => void inserts.push({ table, values }),
    }),
  };
  return { updates, inserts, locks };
}

const pendingOrder = (over = {}) => ({
  id: 41,
  artistId: "artist",
  supplierId: 2,
  status: "pending",
  totalCents: 5300,
  shippingCents: 1000,
  platformFeeCents: 300,
  stripeCheckoutSessionId: "cs_live",
  supplier: { merchantId: 7 },
  items: [],
  ...over,
});

const expired = (sessionId = "cs_live", orderId = "41") => ({
  id: "evt_exp",
  type: "checkout.session.expired",
  data: {
    object: {
      id: sessionId,
      metadata: { type: "supplier_order", orderId, platformFeeCents: "300" },
    },
  },
});
const completed = (sessionId = "cs_live") => ({
  id: "evt_paid",
  type: "checkout.session.completed",
  data: {
    object: {
      id: sessionId,
      mode: "payment",
      payment_status: "paid",
      payment_intent: "pi_supply",
      amount_total: 5300,
      payment_method_types: ["card"],
      metadata: {
        type: "supplier_order",
        orderId: "41",
        platformFeeCents: "300",
      },
    },
  },
});

async function deliver(event: unknown, status = 200) {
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
  // Unless a case says so, it is handled, never a failure Stripe would retry.
  expect(res.status).toHaveBeenCalledWith(status);
  return res;
}
const orderWrites = (updates: { table: unknown; values: any }[]) =>
  updates.filter(u => u.table === schema.supplierOrders);
const ledgerRows = (inserts: { table: unknown; values: any }[]) =>
  inserts.filter(i => i.table === schema.paymentLedger);

beforeEach(() => {
  vi.restoreAllMocks();
  state.settings = null;
  // a connected Shopify store, with draft orders switched on
  state.merchant = {
    id: 7,
    userId: "supplier",
    shopifyDomain: "store.myshopify.com",
    shopifyToken: "fixture",
  };
  vi.stubEnv("SHOPIFY_ORDER_HANDOFF", "true");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  // email is on unless a test turns it off
  vi.stubEnv("RESEND_API_KEY", "fixture");
  vi.stubEnv("EMAIL_FROM", "Tattoi <hello@tattoi.test>");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("supplier checkout expiry", () => {
  it("closes an unpaid checkout as abandoned, under the order's row lock", async () => {
    const order = pendingOrder();
    const db = database(order);
    await deliver(expired());
    expect(db.locks).toContain(schema.supplierOrders);
    expect(orderWrites(db.updates)).toHaveLength(1);
    expect(orderWrites(db.updates)[0].values).toMatchObject({
      status: "abandoned",
    });
    expect(ledgerRows(db.inserts)).toEqual([]);
  });

  it("is idempotent: a repeated expiry changes nothing more", async () => {
    const order = pendingOrder();
    const db = database(order);
    await deliver(expired());
    await deliver(expired());
    expect(orderWrites(db.updates)).toHaveLength(1);
  });

  it("leaves a newer checkout alone when a superseded session expires", async () => {
    const order = pendingOrder({ stripeCheckoutSessionId: "cs_newer" });
    const db = database(order);
    await deliver(expired("cs_older"));
    expect(orderWrites(db.updates)).toEqual([]);
    expect(order.status).toBe("pending");
  });

  it("never undoes a recorded payment", async () => {
    const order = pendingOrder({ status: "paid" });
    const db = database(order);
    await deliver(expired());
    expect(orderWrites(db.updates)).toEqual([]);
  });

  it("ignores an expiry with no usable order id", async () => {
    const db = database(pendingOrder());
    await deliver(expired("cs_live", "not-a-number"));
    expect(orderWrites(db.updates)).toEqual([]);
  });
});

describe("a late payment after the checkout was abandoned", () => {
  it("still lands as paid with its ledger row and fulfilment", async () => {
    const order = pendingOrder({ status: "abandoned" });
    const db = database(order);
    await deliver(completed());
    expect(db.locks).toContain(schema.supplierOrders);
    expect(orderWrites(db.updates)[0].values).toMatchObject({
      status: "paid",
      stripePaymentIntentId: "pi_supply",
      stripeCheckoutSessionId: "cs_live",
    });
    expect(ledgerRows(db.inserts)).toHaveLength(1);
    expect(ledgerRows(db.inserts)[0].values).toMatchObject({
      artistId: "artist",
      transactionType: "store_order",
      amountCents: 5300,
      platformFeeCents: 300,
    });
    expect(
      db.inserts.some(
        i =>
          i.table === schema.notificationOutbox &&
          i.values.eventType === "shopify_supplier_order"
      )
    ).toBe(true);
  });

  it("records a retried payment only once", async () => {
    const order = pendingOrder({ status: "abandoned" });
    const db = database(order);
    await deliver(completed());
    await deliver(completed());
    expect(ledgerRows(db.inserts)).toHaveLength(1);
  });
});

describe("supplier checkout session", () => {
  it("closes after an hour and names the delivery rate", async () => {
    const create = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockResolvedValue({ id: "cs_new", client_secret: "secret" } as any);
    const before = Math.floor(Date.now() / 1000);
    await createSupplierCheckoutSession({
      orderId: 9,
      items: [{ productTitle: "Cartridges", priceCents: 4000, quantity: 1 }],
      supplierName: "Ink House",
      subtotalCents: 4000,
      platformFeeCents: 100,
      shippingCents: 1200,
      shippingRateName: "Standard",
      totalCents: 5300,
      currency: "AUD",
      artistEmail: "a@example.com",
    });
    const params = create.mock.calls[0][0] as any;
    expect(SUPPLIER_CHECKOUT_TTL_SECONDS).toBe(3600);
    expect(params.expires_at).toBeGreaterThanOrEqual(before + 3600);
    expect(params.expires_at).toBeLessThanOrEqual(before + 3602);
    expect(params.shipping_options[0].shipping_rate_data.display_name).toBe(
      "Standard"
    );
    expect(params.metadata).toMatchObject({
      type: "supplier_order",
      orderId: "9",
    });
  });

  it("shortens a long rate name to what Stripe accepts", async () => {
    const create = vi
      .spyOn(stripe.checkout.sessions, "create")
      .mockResolvedValue({ id: "cs_long", client_secret: "secret" } as any);
    const longName = "Express Post Australia-wide, tracked ".padEnd(255, "x");
    const session = (shippingRateName: string, shippingCents: number) =>
      createSupplierCheckoutSession({
        orderId: 9,
        items: [{ productTitle: "Cartridges", priceCents: 4000, quantity: 1 }],
        supplierName: "Ink House",
        subtotalCents: 4000,
        platformFeeCents: 0,
        shippingCents,
        shippingRateName,
        totalCents: 4000 + shippingCents,
        currency: "AUD",
        artistEmail: "a@example.com",
      });
    await session(longName, 1200);
    await session("   ", 0);
    const name = (call: number) =>
      (create.mock.calls[call][0] as any).shipping_options[0].shipping_rate_data
        .display_name;
    expect(name(0)).toHaveLength(100);
    expect(name(0)).toBe(longName.slice(0, 100));
    expect(name(1)).toBe("Free Shipping");
  });
});

// lane b9-supplier-fulfilment: what each paid branch hands to the supplier
const piSucceeded = () => ({
  id: "evt_pi",
  type: "payment_intent.succeeded",
  data: {
    object: {
      id: "pi_supply",
      amount_received: 5300,
      metadata: {
        type: "supplier_order",
        orderId: "41",
        platformFeeCents: "300",
      },
    },
  },
});
const handOffs = (inserts: { table: unknown; values: any }[]) =>
  inserts
    .filter(
      i =>
        i.table === schema.notificationOutbox &&
        i.values.eventType !== "push_message"
    )
    .map(i => [i.values.eventType, i.values.payloadJson]);
const emailSupplier = { merchantId: null, contactEmail: "orders@ink.test" };

describe.each([
  ["checkout.session.completed", completed],
  ["payment_intent.succeeded", piSucceeded],
])("the supplier hand-off on %s", (_name, event) => {
  it("sends a store supplier's order to its store", async () => {
    const db = database(pendingOrder());
    await deliver(event());
    expect(handOffs(db.inserts)).toEqual([
      ["shopify_supplier_order", '{"orderId":41}'],
    ]);
  });

  it("emails a store supplier instead, and makes no draft order, by default", async () => {
    vi.stubEnv("SHOPIFY_ORDER_HANDOFF", "");
    const db = database(
      pendingOrder({ supplier: { ...emailSupplier, merchantId: 7 } })
    );
    await deliver(event());
    expect(handOffs(db.inserts)).toEqual([
      ["supplier_order_email", '{"orderId":41}'],
    ]);
  });

  it("emails a supplier without a store when the artist turned it on", async () => {
    state.settings = { userId: "artist", emailSupplierOrders: 1 };
    const db = database(pendingOrder({ supplier: emailSupplier }));
    await deliver(event());
    expect(handOffs(db.inserts)).toEqual([
      ["supplier_order_email", '{"orderId":41}'],
    ]);
  });

  it("queues nothing with the switch off, keeping today's behaviour", async () => {
    state.settings = { userId: "artist", emailSupplierOrders: 0 };
    const db = database(pendingOrder({ supplier: emailSupplier }));
    await deliver(event());
    expect(handOffs(db.inserts)).toEqual([]);
    expect(ledgerRows(db.inserts)).toHaveLength(1);
  });

  it("queues nothing for a supplier with no store and no email", async () => {
    state.settings = { userId: "artist", emailSupplierOrders: 1 };
    const db = database(
      pendingOrder({ supplier: { merchantId: null, contactEmail: null } })
    );
    await deliver(event());
    expect(handOffs(db.inserts)).toEqual([]);
  });

  it("hands off once when the payment is delivered twice", async () => {
    state.settings = { userId: "artist", emailSupplierOrders: 1 };
    const db = database(pendingOrder({ supplier: emailSupplier }));
    await deliver(event());
    await deliver(event());
    expect(handOffs(db.inserts)).toHaveLength(1);
  });
});

describe("a payment that does not match the order", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockReturnValue(undefined));
  const refused = async (event: unknown, order = pendingOrder()) => {
    const db = database(order);
    await deliver(event, 500);
    expect(order.status).toBe("pending");
    expect(ledgerRows(db.inserts)).toEqual([]);
    expect(handOffs(db.inserts)).toEqual([]);
  };
  it("is refused for another checkout or the wrong amount", async () => {
    await refused(completed("cs_other"));
    const cheap = completed();
    cheap.data.object.amount_total = 50;
    await refused(cheap);
    const cheapIntent = piSucceeded();
    cheapIntent.data.object.amount_received = 50;
    await refused(cheapIntent);
  });
  it("counts what each line was charged, which currency rounding can move off the total", async () => {
    // 3 x 1333 is 3999, where the order's own subtotal rounded to 4000
    const items = [{ priceCents: 1333, quantity: 3 }];
    const order = pendingOrder({ items });
    const db = database(order);
    const event = completed();
    event.data.object.amount_total = 5299;
    await deliver(event);
    expect(order.status).toBe("paid");
    expect(ledgerRows(db.inserts)).toHaveLength(1);
  });
});

describe("the delivery address when the payment intent was recorded first", () => {
  const withAddress = () => {
    const e = completed();
    (e.data.object as any).collected_information = {
      shipping_details: {
        name: "Kai Nakamura",
        address: { line1: "12 Smith St", city: "Fitzroy", country: "AU" },
      },
    };
    return e;
  };

  it("keeps the checkout's address on the paid order, changing nothing else", async () => {
    const order = pendingOrder({
      status: "paid",
      stripePaymentIntentId: "pi_supply",
      shippingAddress: null,
    });
    const db = database(order);
    await deliver(withAddress());
    expect(orderWrites(db.updates)).toHaveLength(1);
    expect(orderWrites(db.updates)[0].values).toEqual({
      shippingAddress: expect.stringContaining("12 Smith St"),
      shippingName: "Kai Nakamura",
    });
    expect(ledgerRows(db.inserts)).toEqual([]);
    expect(handOffs(db.inserts)).toEqual([]);
  });

  it("never overwrites a stored address or another payment's order", async () => {
    const stored = pendingOrder({
      status: "paid",
      stripePaymentIntentId: "pi_supply",
      shippingAddress: '{"address":{"line1":"1 A St"}}',
    });
    let db = database(stored);
    await deliver(withAddress());
    expect(orderWrites(db.updates)).toEqual([]);
    db = database(
      pendingOrder({
        status: "paid",
        stripePaymentIntentId: "pi_other",
        shippingAddress: null,
      })
    );
    await deliver(withAddress());
    expect(orderWrites(db.updates)).toEqual([]);
  });
});
