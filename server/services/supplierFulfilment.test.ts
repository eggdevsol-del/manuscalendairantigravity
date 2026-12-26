// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { OutboxNotSent } from "./outboxHandlers";
import { renderWhere } from "./whereTestKit";

const m = vi.hoisted(() => ({
  db: null as any,
  emailOff: false,
  email: vi.fn(),
  read: vi.fn(),
  draft: vi.fn(),
}));
vi.mock("./core", () => ({
  getDb: async () => m.db,
  withDatabaseTransaction: async (work: (tx: unknown) => unknown) => work(m.db),
}));
vi.mock("./email", () => ({
  sendEmail: m.email,
  emailAvailable: () => !m.emailOff,
}));
vi.mock("./shopifyDraftOrder", () => ({ createShopifyDraftOrder: m.draft }));
vi.mock("./shopifyAdminApi", () => {
  class ShopifyAccessDeniedError extends Error {}
  class ShopifyUnavailableError extends Error {}
  return {
    readDraftOrderFulfilment: m.read,
    sanitizeShopDomain: (domain: string) => domain,
    ShopifyAccessDeniedError,
    ShopifyUnavailableError,
  };
});

import {
  SUPPLIER_ORDER_EMAIL,
  deliveryLines,
  forwardFulfilment,
  fulfilSupplierOrder,
  fulfilmentFromShopify,
  markSupplierOrderDelivered,
  notifySupplierByEmail,
  pollSupplierTracking,
  queueSupplierHandOff,
  resetTrackingLog,
  safeTrackingUrl,
  TRACK_BUDGET_MS,
  sendOrderToSupplier,
  supplierOrderEmail,
  withSupplierEmailState,
} from "./supplierFulfilment";
import {
  ShopifyAccessDeniedError,
  ShopifyUnavailableError,
} from "./shopifyAdminApi";

const ADDRESS = JSON.stringify({
  name: "Kai Nakamura",
  address: {
    line1: "12 Smith St",
    line2: "Unit 3",
    city: "Fitzroy",
    state: "VIC",
    postal_code: "3065",
    country: "AU",
  },
});

/** The clock the artist's actions run on: two days after the order was made. */
const today = new Date("2027-01-05T02:00:00Z");

type World = {
  order: any;
  supplier: any;
  merchant: any;
  settings: any;
  artist: any;
  /** The supplier's own Tattoi account, when the supplier has one. */
  account: any;
  variants: any[];
  outbox: any[];
  due: any[];
  /** affectedRows the next claims report, in order; 1 once these run out. */
  claims: number[];
  /** Status the locked read reports, to stand in for a change made by another transaction. */
  lockedStatus?: string;
};

/** One supplier order and what surrounds it; every write is applied so a rerun sees it. */
function world(over: Partial<World> = {}) {
  const w: World = {
    order: {
      id: 41,
      artistId: "artist",
      supplierId: 2,
      status: "paid",
      // two days before the clock the artist's actions use
      createdAt: new Date("2027-01-03T02:00:00Z"),
      shippingAddress: ADDRESS,
      shippingName: "Kai Nakamura",
      shopifyDraftOrderId: null,
      supplierNotifiedAt: null,
      fulfilmentStatus: null,
      deliveredAt: null,
      shippedAt: null,
      shopifyOrderId: null,
      items: [
        {
          productTitle: "Cartridges",
          variantTitle: "RL3",
          variantId: 11,
          quantity: 2,
          shopifyVariantId: "11",
        },
        {
          productTitle: "Film",
          variantTitle: "Default Title",
          variantId: null,
          quantity: 1,
          shopifyVariantId: "12",
        },
      ],
    },
    supplier: {
      id: 2,
      name: "Northside Supply",
      contactEmail: "orders@northside.test",
      merchantId: null,
    },
    merchant: null,
    settings: {
      userId: "artist",
      emailSupplierOrders: 1,
      businessName: "Kai Ink",
    },
    artist: { id: "artist", name: "Kai Nakamura", email: "kai@example.test" },
    account: { id: "supplier-user", email: "account@store.test" },
    variants: [{ id: 11, sku: "RL3-20" }],
    outbox: [],
    due: [],
    claims: [],
    ...over,
  };
  const updates: { table: unknown; values: any }[] = [];
  const locks: unknown[] = [];
  const rowsOf = (table: unknown, locked: boolean) => {
    if (table === schema.supplierOrders)
      return locked
        ? w.order
          ? [
              {
                ...w.order,
                ...(w.lockedStatus ? { status: w.lockedStatus } : {}),
              },
            ]
          : []
        : w.due;
    if (table === schema.supplierProductVariants) return w.variants;
    if (table === schema.suppliers) return w.supplier ? [w.supplier] : [];
    if (table === schema.notificationOutbox)
      return w.outbox.filter(
        o =>
          o.status === "pending" ||
          (o.status === "failed" && (o.attemptCount ?? 0) < 5)
      );
    return [];
  };
  const chain = (table: unknown) => {
    let locked = false;
    const c: any = {
      where: () => c,
      orderBy: () => c,
      limit: () => c,
      for: () => {
        locked = true;
        locks.push(table);
        return c;
      },
      then: (ok: any, fail: any) =>
        Promise.resolve()
          .then(() => rowsOf(table, locked))
          .then(ok, fail),
    };
    return c;
  };
  m.db = {
    query: {
      supplierOrders: {
        findFirst: async () =>
          w.order && { ...w.order, supplier: w.supplier ?? null },
      },
      suppliers: { findFirst: async () => w.supplier ?? undefined },
      merchants: { findFirst: async () => w.merchant ?? undefined },
      users: {
        findFirst: async (q: any) =>
          renderWhere(q.where).params.includes("supplier-user")
            ? w.account
            : w.artist,
      },
      artistSettings: { findFirst: async () => w.settings ?? undefined },
    },
    select: () => ({ from: (table: unknown) => chain(table) }),
    update: (table: unknown) => ({
      set: (values: any) => ({
        where: async () => {
          updates.push({ table, values });
          if (
            table === schema.supplierOrders &&
            Object.keys(values).length === 1 &&
            "fulfilmentCheckedAt" in values
          ) {
            const affectedRows = w.claims.length ? w.claims.shift()! : 1;
            if (affectedRows && w.order) Object.assign(w.order, values);
            return [{ affectedRows }];
          }
          if (table === schema.supplierOrders && w.order)
            Object.assign(w.order, values);
          return [{ affectedRows: 1 }];
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: any) => {
        if (table === schema.notificationOutbox)
          w.outbox.push({ ...values, status: "pending", attemptCount: 0 });
      },
    }),
  };
  const orderWrites = () =>
    updates.filter(u => u.table === schema.supplierOrders);
  return { w, updates, locks, orderWrites };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetTrackingLog();
  m.emailOff = false;
  m.email.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // off unless a test turns it on, as it is by default
  vi.stubEnv("SHOPIFY_ORDER_HANDOFF", "");
});
afterEach(() => vi.unstubAllEnvs());

const CONNECTED = {
  id: 7,
  userId: "supplier-user",
  shopifyDomain: "store.myshopify.com",
  shopifyToken: "t",
};
const UNCONNECTED = { ...CONNECTED, shopifyDomain: null, shopifyToken: null };

describe("a supplier with a Tattoi account", () => {
  const supplier = { id: 2, name: "Store", merchantId: 7, contactEmail: null };
  const order = { id: 41, artistId: "artist", supplier };

  it("is emailed the order, never given a draft order, while hand-off is off", async () => {
    // connected or not, and whatever the artist's own switch says
    for (const merchant of [CONNECTED, UNCONNECTED]) {
      const { w } = world({ supplier, merchant, settings: null });
      expect(await queueSupplierHandOff(m.db, order)).toBe("email");
      expect(w.outbox.map(o => o.eventType)).toEqual([
        SUPPLIER_ORDER_EMAIL,
        "push_message",
      ]);
    }
  });
  it("is emailed, not left with a job that must fail, when it has no Shopify store", async () => {
    vi.stubEnv("SHOPIFY_ORDER_HANDOFF", "true");
    const { w } = world({ supplier, merchant: UNCONNECTED });
    expect(await queueSupplierHandOff(m.db, order)).toBe("email");
    expect(w.outbox.map(o => o.eventType)).toEqual([
      SUPPLIER_ORDER_EMAIL,
      "push_message",
    ]);
  });
  it("is alerted in the app, with no contact details, even with no email to send to", async () => {
    const { w } = world({
      supplier,
      merchant: UNCONNECTED,
      account: { id: "supplier-user", email: null },
    });
    const items = [{ quantity: 2 }, { quantity: 1 }];
    expect(await queueSupplierHandOff(m.db, { ...order, items })).toBeNull();
    expect(w.outbox.map(o => o.eventType)).toEqual(["push_message"]);
    const push = JSON.parse(w.outbox[0].payloadJson);
    expect(push).toMatchObject({
      targetUserId: "supplier-user",
      title: "New supply order #41",
      body: "Kai Ink ordered 3 items from you. We can’t email you the details right now, so we asked them to contact you.",
    });
    expect(w.outbox[0].payloadJson).not.toMatch(/Smith St|kai@example/);
  });
  it("gets the email at its account address, with replies going to the artist", async () => {
    world({ supplier, merchant: UNCONNECTED });
    expect(await notifySupplierByEmail(m.db, 41)).toBe("sent");
    expect(m.email.mock.calls[0][0]).toMatchObject({
      to: "account@store.test",
      replyTo: "kai@example.test",
    });
  });
  it("turns a job queued before the switch went off into one email", async () => {
    const { w } = world({ supplier, merchant: CONNECTED });
    w.order.createdAt = new Date();
    await fulfilSupplierOrder(m.db, 41);
    await fulfilSupplierOrder(m.db, 41);
    expect(m.draft).not.toHaveBeenCalled();
    expect(w.outbox.map(o => o.eventType)).toEqual([SUPPLIER_ORDER_EMAIL]);
  });
  it("is emailed when its saved Shopify key can no longer be opened", async () => {
    vi.stubEnv("SHOPIFY_ORDER_HANDOFF", "true");
    const { w } = world({
      supplier,
      merchant: { ...CONNECTED, shopifyToken: "enc:v1:from-another-key" },
    });
    w.order.createdAt = new Date();
    await fulfilSupplierOrder(m.db, 41);
    expect(m.draft).not.toHaveBeenCalled();
    expect(w.outbox.map(o => o.eventType)).toEqual([SUPPLIER_ORDER_EMAIL]);
  });
  it("never passes on an old order", async () => {
    const { w } = world({ supplier, merchant: CONNECTED });
    w.order.createdAt = new Date("2020-01-01T00:00:00Z");
    await expect(fulfilSupplierOrder(m.db, 41)).rejects.toBeInstanceOf(
      OutboxNotSent
    );
    expect(w.outbox).toEqual([]);
  });
  it("is never told it has been paid", () => {
    const { body } = supplierOrderEmail({
      orderId: 3,
      supplierName: "Ink House",
      artistName: "Kai",
      artistEmail: null,
      items: [],
      delivery: ["Kai"],
    });
    expect(body).toContain("Tattoi has not paid you for it");
  });
});

describe("the hand-off the paid webhook queues", () => {
  const order = (supplier: any) => ({ id: 41, artistId: "artist", supplier });

  it("sends a store supplier's order to its store when hand-off is on", async () => {
    vi.stubEnv("SHOPIFY_ORDER_HANDOFF", "true");
    const { w } = world({ merchant: CONNECTED });
    expect(await queueSupplierHandOff(m.db, order({ merchantId: 7 }))).toBe(
      "shopify"
    );
    expect(w.outbox).toEqual([
      expect.objectContaining({
        eventType: "shopify_supplier_order",
        payloadJson: '{"orderId":41}',
      }),
    ]);
  });

  it("emails a supplier without a store only when the artist turned it on", async () => {
    const { w } = world();
    expect(
      await queueSupplierHandOff(
        m.db,
        order({ merchantId: null, contactEmail: "orders@northside.test" })
      )
    ).toBe("email");
    expect(w.outbox).toEqual([
      expect.objectContaining({
        eventType: SUPPLIER_ORDER_EMAIL,
        payloadJson: '{"orderId":41}',
      }),
    ]);
  });

  it("queues nothing with the switch off, or never set", async () => {
    for (const settings of [{ emailSupplierOrders: 0 }, null]) {
      const { w } = world({ settings });
      expect(
        await queueSupplierHandOff(
          m.db,
          order({ merchantId: null, contactEmail: "orders@northside.test" })
        )
      ).toBeNull();
      expect(w.outbox).toEqual([]);
    }
  });

  it("queues nothing for a supplier with no store and no email", async () => {
    const { w } = world();
    for (const supplier of [
      { merchantId: null, contactEmail: null },
      { merchantId: null, contactEmail: "   " },
      null,
    ])
      expect(await queueSupplierHandOff(m.db, order(supplier))).toBeNull();
    expect(w.outbox).toEqual([]);
  });
});

describe("emailing the supplier", () => {
  it("sends once, to the supplier, with the items, the address and the artist's contact", async () => {
    const { w, locks } = world();
    expect(await notifySupplierByEmail(m.db, 41)).toBe("sent");
    expect(locks[0]).toBe(schema.supplierOrders);
    expect(m.email).toHaveBeenCalledTimes(1);
    const [payload, key] = m.email.mock.calls[0];
    expect(key).toBe("supplier-order-41");
    expect(payload.to).toBe("orders@northside.test");
    expect(payload.subject).toBe("Order #41 from Kai Ink via Tattoi");
    expect(payload.body).toContain("Tattoi order number: #41");
    expect(payload.body).toContain("- 2 x Cartridges (RL3, SKU RL3-20)");
    expect(payload.body).toContain("- 1 x Film\n");
    expect(payload.body).toContain(
      "Kai Nakamura\n12 Smith St\nUnit 3\nFitzroy VIC 3065\nAU"
    );
    expect(payload.body).toContain("contact Kai Ink at kai@example.test");
    // nothing about money or the card
    expect(payload.body).not.toMatch(/\$|card|price/i);
    expect(w.order.supplierNotifiedAt).toBeInstanceOf(Date);
    expect(w.order.fulfilmentStatus).toBe("with_supplier");
  });

  it("is a no-op on a rerun", async () => {
    const { orderWrites } = world();
    await notifySupplierByEmail(m.db, 41);
    expect(await notifySupplierByEmail(m.db, 41)).toBe("skipped");
    expect(m.email).toHaveBeenCalledTimes(1);
    expect(orderWrites()).toHaveLength(1);
  });

  it("sends nothing for an order that is not paid, gone, or already with a store", async () => {
    world({ lockedStatus: "refunded" });
    expect(await notifySupplierByEmail(m.db, 41)).toBe("skipped");
    world({ order: null });
    expect(await notifySupplierByEmail(m.db, 41)).toBe("skipped");
    const { w } = world();
    w.order.shopifyDraftOrderId = "99";
    expect(await notifySupplierByEmail(m.db, 41)).toBe("skipped");
    world({
      supplier: { name: "Quiet", merchantId: null, contactEmail: null },
    });
    expect(await notifySupplierByEmail(m.db, 41)).toBe("skipped");
    expect(m.email).not.toHaveBeenCalled();
  });

  it("sends nothing for an order the artist already marked arrived", async () => {
    const { w, orderWrites } = world();
    w.order.fulfilmentStatus = "delivered";
    expect(await notifySupplierByEmail(m.db, 41)).toBe("skipped");
    expect(m.email).not.toHaveBeenCalled();
    expect(orderWrites()).toEqual([]);
    expect(w.order.fulfilmentStatus).toBe("delivered");
    expect(w.order.supplierNotifiedAt).toBeNull();
  });

  it("sends nothing when Arrived lands while the event waits in the outbox", async () => {
    // queued while the order was paid and not yet arrived; the artist taps Arrived before the worker runs
    const { w } = world();
    await sendOrderToSupplier(m.db, "artist", 41, today);
    expect(w.outbox).toHaveLength(1);
    await markSupplierOrderDelivered(m.db, "artist", 41, today);
    expect(await notifySupplierByEmail(m.db, 41)).toBe("skipped");
    expect(m.email).not.toHaveBeenCalled();
  });

  it("waits for the delivery address instead of sending without one", async () => {
    const { w } = world();
    w.order.shippingAddress = null;
    await expect(notifySupplierByEmail(m.db, 41)).rejects.toThrow(
      "delivery address"
    );
    expect(m.email).not.toHaveBeenCalled();
    expect(w.order.supplierNotifiedAt).toBeNull();
  });

  it("lets a provider failure reach the outbox, leaving the order unmarked for the retry", async () => {
    const { w } = world();
    m.email.mockRejectedValueOnce(new Error("down"));
    await expect(notifySupplierByEmail(m.db, 41)).rejects.toThrow("down");
    expect(w.order.supplierNotifiedAt).toBeNull();
    await notifySupplierByEmail(m.db, 41);
    // the same provider key on the retry, so the supplier gets one email
    expect(m.email.mock.calls.map(c => c[1])).toEqual([
      "supplier-order-41",
      "supplier-order-41",
    ]);
  });

  it("reads the address the checkout stored", () => {
    expect(deliveryLines(null)).toBeNull();
    expect(deliveryLines("not json")).toBeNull();
    expect(
      deliveryLines(JSON.stringify({ address: { city: "X" } }))
    ).toBeNull();
    expect(
      deliveryLines(
        JSON.stringify({ address: { line1: "1 A St", city: "Perth" } }),
        "Sam"
      )
    ).toEqual(["Sam", "1 A St", "Perth"]);
  });

  it("writes plain words with no blank contact", () => {
    const email = supplierOrderEmail({
      orderId: 3,
      supplierName: "Ink House",
      artistName: "Kai",
      artistEmail: null,
      items: [
        { productTitle: "Ink", variantTitle: null, sku: null, quantity: 1 },
      ],
      delivery: ["Kai", "1 A St"],
    });
    expect(email.body).toContain("For anything about this order, contact Kai.");
    expect(email.body).toContain("- 1 x Ink\n");
  });
});

describe("while email is off", () => {
  beforeEach(() => void (m.emailOff = true));
  const emails = (w: World) =>
    w.outbox.filter(o => o.eventType === SUPPLIER_ORDER_EMAIL);

  it("queues no supplier email that would never go", async () => {
    const store = { id: 2, name: "Store", merchantId: 7, contactEmail: null };
    for (const [over, supplier] of [
      [{ supplier: store, merchant: UNCONNECTED }, store],
      [{}, { contactEmail: "orders@northside.test" }],
    ] as const) {
      const { w } = world(over);
      expect(
        await queueSupplierHandOff(m.db, { id: 41, artistId: "artist", supplier })
      ).toBeNull();
      expect(emails(w)).toEqual([]);
    }
    const { w } = world({ supplier: store, merchant: CONNECTED });
    w.order.createdAt = new Date();
    await expect(fulfilSupplierOrder(m.db, 41)).rejects.toThrow(
      "Not sent: email is off"
    );
    expect(emails(w)).toEqual([]);
  });

  it("tells the artist to contact the supplier instead of saying it is being sent", async () => {
    const { w } = world();
    await expect(
      sendOrderToSupplier(m.db, "artist", 41, today)
    ).rejects.toThrow(
      "Tattoi cannot send email right now. Contact Northside Supply yourself."
    );
    expect(w.outbox).toEqual([]);
  });
});

describe("what the artist's orders say about the supplier's email", () => {
  const states = async () =>
    (
      await withSupplierEmailState(
        m.db,
        [
          { id: 41, status: "paid", supplierNotifiedAt: null },
          { id: 42, status: "paid", supplierNotifiedAt: null },
          { id: 43, status: "paid", supplierNotifiedAt: today },
          { id: 44, status: "pending", supplierNotifiedAt: null },
        ].map(o => ({ ...o, createdAt: today })),
        today
      )
    ).map(o => o.supplierEmail);

  it("is waiting only while a queued email can still go", async () => {
    const { w } = world();
    const queued = {
      eventType: SUPPLIER_ORDER_EMAIL,
      payloadJson: '{"orderId":41}',
      status: "pending",
      attemptCount: 0,
    };
    w.outbox.push(queued);
    expect(await states()).toEqual(["waiting", null, null, null]);
    w.outbox[0] = { ...queued, status: "failed", attemptCount: 5 };
    expect(await states()).toEqual([null, null, null, null]);
  });

  it("is off for every untold paid order while email is off", async () => {
    m.emailOff = true;
    world();
    expect(await states()).toEqual(["off", "off", null, null]);
  });
});

describe("the artist's own actions", () => {
  it("queues the email once for their paid order, and not again while it waits", async () => {
    const { w, locks } = world();
    expect(await sendOrderToSupplier(m.db, "artist", 41, today)).toEqual({
      queued: true,
    });
    expect(locks[0]).toBe(schema.supplierOrders);
    expect(await sendOrderToSupplier(m.db, "artist", 41, today)).toEqual({
      queued: false,
    });
    expect(w.outbox).toHaveLength(1);
    expect(w.outbox[0]).toMatchObject({
      eventType: SUPPLIER_ORDER_EMAIL,
      payloadJson: '{"orderId":41}',
    });
  });

  it("queues again after the last attempt gave up, and never once sent", async () => {
    const { w } = world();
    w.outbox.push({
      eventType: SUPPLIER_ORDER_EMAIL,
      payloadJson: '{"orderId":41}',
      status: "failed",
      attemptCount: 5,
    });
    expect(await sendOrderToSupplier(m.db, "artist", 41, today)).toEqual({
      queued: true,
    });
    w.order.supplierNotifiedAt = new Date();
    expect(await sendOrderToSupplier(m.db, "artist", 41, today)).toEqual({
      queued: false,
    });
    expect(w.outbox).toHaveLength(2);
  });

  it("queues regardless of the automatic switch: the tap is the artist's say-so", async () => {
    const { w } = world({ settings: { emailSupplierOrders: 0 } });
    await sendOrderToSupplier(m.db, "artist", 41, today);
    expect(w.outbox).toHaveLength(1);
  });

  it("refuses another artist's order as not found", async () => {
    world();
    await expect(
      sendOrderToSupplier(m.db, "someone", 41, today)
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      markSupplierOrderDelivered(m.db, "someone", 41)
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses calmly when there is nothing to send", async () => {
    vi.stubEnv("SHOPIFY_ORDER_HANDOFF", "true");
    for (const [over, words] of [
      [{ lockedStatus: "pending" }, "Only a paid order"],
      [
        {
          supplier: { name: "Store", merchantId: 7, contactEmail: "a@b.test" },
          merchant: CONNECTED,
        },
        "through their own store",
      ],
      [
        { supplier: { name: "Quiet", merchantId: null, contactEmail: null } },
        "Quiet has no email address",
      ],
    ] as const) {
      world(over as any);
      await expect(
        sendOrderToSupplier(m.db, "artist", 41, today)
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining(words),
      });
    }
    const { w } = world();
    w.order.shippingAddress = null;
    await expect(
      sendOrderToSupplier(m.db, "artist", 41, today)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("delivery address"),
    });
    expect(w.outbox).toEqual([]);
  });

  it("refuses an order the artist marked arrived: the supplier would send it again", async () => {
    const { w } = world();
    w.order.fulfilmentStatus = "delivered";
    await expect(
      sendOrderToSupplier(m.db, "artist", 41, today)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "You marked this order as arrived, so there is nothing to send.",
    });
    expect(w.outbox).toEqual([]);
  });

  it("refuses an order older than the send window, such as one paid before this shipped", async () => {
    const { w } = world();
    const fourteenDays = 14 * 86400000;
    // exactly at the edge it still sends
    w.order.createdAt = new Date(+today - fourteenDays);
    expect(await sendOrderToSupplier(m.db, "artist", 41, today)).toEqual({
      queued: true,
    });
    for (const createdAt of [
      new Date(+today - fourteenDays - 1),
      new Date("2026-03-02T00:00:00Z"),
      null,
      "not a date",
    ]) {
      const fresh = world();
      fresh.w.order.createdAt = createdAt;
      await expect(
        sendOrderToSupplier(m.db, "artist", 41, today)
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message:
          "This order is too old to send from Tattoi. Contact Northside Supply yourself.",
      });
      expect(fresh.w.outbox).toEqual([]);
    }
    expect(w.outbox).toHaveLength(1);
  });

  it("still answers a retry calmly for an old order already emailed", async () => {
    const { w } = world();
    w.order.createdAt = new Date("2026-03-02T00:00:00Z");
    w.order.supplierNotifiedAt = new Date("2026-03-02T01:00:00Z");
    expect(await sendOrderToSupplier(m.db, "artist", 41, today)).toEqual({
      queued: false,
    });
    expect(w.outbox).toEqual([]);
  });

  it("marks their paid order arrived, once", async () => {
    const { w, orderWrites } = world();
    const at = new Date("2027-01-05T02:00:00Z");
    expect(await markSupplierOrderDelivered(m.db, "artist", 41, at)).toEqual({
      fulfilmentStatus: "delivered",
      deliveredAt: at,
    });
    expect(w.order).toMatchObject({
      fulfilmentStatus: "delivered",
      deliveredAt: at,
    });
    const later = new Date("2027-01-06T02:00:00Z");
    expect(await markSupplierOrderDelivered(m.db, "artist", 41, later)).toEqual(
      { fulfilmentStatus: "delivered", deliveredAt: at }
    );
    expect(orderWrites()).toHaveLength(1);
  });

  it("needs a paid order to mark arrived", async () => {
    for (const status of ["pending", "abandoned", "refunded", "failed"]) {
      const { orderWrites } = world({ lockedStatus: status });
      await expect(
        markSupplierOrderDelivered(m.db, "artist", 41)
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(orderWrites()).toEqual([]);
    }
  });
});

describe("the store's draft order", () => {
  beforeEach(() => vi.stubEnv("SHOPIFY_ORDER_HANDOFF", "true"));
  it("marks the order with the supplier once the draft exists", async () => {
    const { w } = world({
      supplier: { id: 2, name: "Store", merchantId: 7 },
      merchant: {
        id: 7,
        shopifyDomain: "store.myshopify.com",
        shopifyToken: "t",
      },
    });
    m.draft.mockResolvedValue({ draftOrderId: "900", draftOrderName: "#D9" });
    await fulfilSupplierOrder(m.db, 41);
    expect(w.order).toMatchObject({
      shopifyDraftOrderId: "900",
      fulfilmentStatus: "with_supplier",
    });
  });

  it("keeps an order the artist already marked delivered", async () => {
    const { w } = world({
      supplier: { id: 2, name: "Store", merchantId: 7 },
      merchant: {
        id: 7,
        shopifyDomain: "store.myshopify.com",
        shopifyToken: "t",
      },
    });
    w.order.fulfilmentStatus = "delivered";
    m.draft.mockResolvedValue({ draftOrderId: "900", draftOrderName: "#D9" });
    await fulfilSupplierOrder(m.db, 41);
    expect(w.order.fulfilmentStatus).toBe("delivered");
  });
});

const read = (over: any = {}) => ({
  found: true,
  draftStatus: "COMPLETED",
  order: {
    id: "gid://shopify/Order/555",
    displayFulfillmentStatus: "FULFILLED",
    fulfillments: [],
    ...over,
  },
});
const fulfilment = (over: any = {}) => ({
  status: "SUCCESS",
  createdAt: "2027-01-03T01:00:00Z",
  deliveredAt: null,
  estimatedDeliveryAt: null,
  tracking: {
    number: "AP123",
    url: "https://auspost.test/AP123",
    company: "Australia Post",
  },
  ...over,
});

describe("reading tracking from the store", () => {
  it("maps each state", () => {
    expect(
      fulfilmentFromShopify({ found: false, draftStatus: null, order: null })
    ).toBeNull();
    expect(
      fulfilmentFromShopify({ found: true, draftStatus: "OPEN", order: null })
    ).toMatchObject({
      fulfilmentStatus: "with_supplier",
      shopifyOrderId: null,
    });
    expect(
      fulfilmentFromShopify(read({ displayFulfillmentStatus: "UNFULFILLED" }))
    ).toMatchObject({
      fulfilmentStatus: "with_supplier",
      shopifyOrderId: "555",
    });
    expect(
      fulfilmentFromShopify(
        read({
          displayFulfillmentStatus: "FULFILLED",
          fulfillments: [
            fulfilment({ estimatedDeliveryAt: "2027-01-07T00:00:00Z" }),
          ],
        })
      )
    ).toMatchObject({
      fulfilmentStatus: "shipped",
      trackingNumber: "AP123",
      trackingUrl: "https://auspost.test/AP123",
      trackingCompany: "Australia Post",
      shippedAt: new Date("2027-01-03T01:00:00Z"),
      estimatedDeliveryAt: new Date("2027-01-07T00:00:00Z"),
      deliveredAt: null,
    });
    expect(
      fulfilmentFromShopify(
        read({
          fulfillments: [fulfilment({ deliveredAt: "2027-01-06T05:00:00Z" })],
        })
      )
    ).toMatchObject({
      fulfilmentStatus: "delivered",
      deliveredAt: new Date("2027-01-06T05:00:00Z"),
    });
  });

  it("is not delivered while part of the order is still to ship", () => {
    expect(
      fulfilmentFromShopify(
        read({
          displayFulfillmentStatus: "PARTIALLY_FULFILLED",
          fulfillments: [fulfilment({ deliveredAt: "2027-01-06T05:00:00Z" })],
        })
      )?.fulfilmentStatus
    ).toBe("shipped");
  });

  it("ignores cancelled or failed fulfilments and unsafe links", () => {
    expect(
      fulfilmentFromShopify(
        read({
          displayFulfillmentStatus: "UNFULFILLED",
          fulfillments: [
            fulfilment({ status: "CANCELLED" }),
            fulfilment({ status: "ERROR" }),
          ],
        })
      )?.fulfilmentStatus
    ).toBe("with_supplier");
    expect(safeTrackingUrl("javascript:alert(1)")).toBeNull();
    expect(safeTrackingUrl("ftp://x.test/a")).toBeNull();
    expect(safeTrackingUrl("https://x.test/a")).toBe("https://x.test/a");
  });

  it("only moves forward and never clears what is known", () => {
    const shipped = fulfilmentFromShopify(
      read({
        fulfillments: [fulfilment()],
        displayFulfillmentStatus: "PARTIALLY_FULFILLED",
      })
    )!;
    const withSupplier = fulfilmentFromShopify({
      found: true,
      draftStatus: "OPEN",
      order: null,
    })!;
    expect(
      forwardFulfilment({ fulfilmentStatus: "with_supplier" }, shipped)
    ).toMatchObject({ fulfilmentStatus: "shipped", trackingNumber: "AP123" });
    // a stale read never undoes shipped or delivered
    expect(
      forwardFulfilment(
        { fulfilmentStatus: "shipped", shopifyOrderId: "555" },
        withSupplier
      )
    ).toEqual({});
    const fromDelivered = forwardFulfilment(
      {
        fulfilmentStatus: "delivered",
        shopifyOrderId: "555",
        deliveredAt: new Date(),
      },
      shipped
    );
    expect(fromDelivered.fulfilmentStatus).toBeUndefined();
    expect(fromDelivered.estimatedDeliveryAt).toBeUndefined();
    expect(fromDelivered.trackingNumber).toBe("AP123");
  });
});

describe("the hourly tracking poll", () => {
  const store = () =>
    world({
      supplier: { id: 2, name: "Store", merchantId: 7 },
      merchant: {
        id: 7,
        shopifyDomain: "store.myshopify.com",
        shopifyToken: "t",
      },
      due: [{ id: 41, supplierId: 2, shopifyDraftOrderId: "900" }],
    });
  const now = new Date("2027-01-05T03:00:00Z");

  it("claims each order, reads its store and records shipped with tracking", async () => {
    const { w, locks } = store();
    w.order.shopifyDraftOrderId = "900";
    w.order.fulfilmentStatus = "with_supplier";
    m.read.mockResolvedValue(
      read({
        fulfillments: [fulfilment()],
        displayFulfillmentStatus: "FULFILLED",
      })
    );
    expect(await pollSupplierTracking(now)).toEqual({ checked: 1, changed: 1 });
    expect(m.read).toHaveBeenCalledWith("store.myshopify.com", "t", "900", {
      timeoutMs: expect.any(Number),
    });
    expect(locks).toContain(schema.supplierOrders);
    expect(w.order).toMatchObject({
      fulfilmentStatus: "shipped",
      trackingNumber: "AP123",
      fulfilmentCheckedAt: now,
      shopifyOrderId: "555",
    });
  });

  it("skips an order another server claimed first", async () => {
    const { w } = store();
    w.claims = [0];
    expect(await pollSupplierTracking(now)).toEqual({ checked: 0, changed: 0 });
    expect(m.read).not.toHaveBeenCalled();
  });

  it("leaves an order refunded since it was picked", async () => {
    const { w } = store();
    w.order.fulfilmentStatus = "with_supplier";
    w.lockedStatus = "refunded";
    m.read.mockResolvedValue(read({ fulfillments: [fulfilment()] }));
    expect(await pollSupplierTracking(now)).toEqual({ checked: 1, changed: 0 });
    expect(w.order.fulfilmentStatus).toBe("with_supplier");
  });

  it("tolerates a store that cannot read orders, says so once, and stops asking it this run", async () => {
    const { w, orderWrites } = store();
    w.due = [
      { id: 41, supplierId: 2, shopifyDraftOrderId: "900" },
      { id: 41, supplierId: 2, shopifyDraftOrderId: "900" },
    ];
    m.read.mockRejectedValue(new ShopifyAccessDeniedError("no scope"));
    expect(await pollSupplierTracking(now)).toEqual({ checked: 1, changed: 0 });
    expect(m.read).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledTimes(1);
    // both are marked as checked, so neither is asked again within the hour
    expect(orderWrites()).toHaveLength(2);
    expect(w.order.fulfilmentCheckedAt).toEqual(now);
    expect(w.order.fulfilmentStatus).toBeNull();
    // a later run asks again, and does not log again
    await pollSupplierTracking(new Date(+now + 3600000));
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("goes on to the next order when one order cannot be read", async () => {
    const { w } = store();
    w.order.fulfilmentStatus = "with_supplier";
    w.due = [
      { id: 41, supplierId: 2, shopifyDraftOrderId: "900" },
      { id: 41, supplierId: 2, shopifyDraftOrderId: "900" },
    ];
    m.read
      .mockRejectedValueOnce(new Error("Shopify could not read this order."))
      .mockResolvedValueOnce(read({ fulfillments: [fulfilment()] }));
    expect(await pollSupplierTracking(now)).toEqual({ checked: 2, changed: 1 });
    expect(w.order.fulfilmentStatus).toBe("shipped");
  });

  /**
   * Orders across several stores. The mock database cannot read drizzle conditions, so each test
   * answers the supplier and store lookups in the order the poll makes them.
   */
  const stores = (dueRows: { id: number; supplierId: number }[]) => {
    const it = store();
    it.w.order.fulfilmentStatus = "with_supplier";
    it.w.due = dueRows.map(r => ({ ...r, shopifyDraftOrderId: `${r.id}` }));
    return it;
  };

  it("stops calling a store that is not answering for the rest of the run, and moves on to others", async () => {
    const rows = [
      { id: 1, supplierId: 7 },
      { id: 2, supplierId: 7 },
      { id: 3, supplierId: 7 },
      { id: 4, supplierId: 8 },
    ];
    const { orderWrites } = stores(rows);
    let lookup = 0;
    const order = [7, 8];
    m.db.query.suppliers.findFirst = vi.fn(async () => {
      const id = order[lookup];
      return { id, name: `Store ${id}`, merchantId: id };
    });
    m.db.query.merchants.findFirst = vi.fn(async () => {
      const id = order[lookup++];
      return { id, shopifyDomain: `s${id}.myshopify.com`, shopifyToken: "t" };
    });
    m.read.mockImplementation(async (domain: string) => {
      if (domain === "s7.myshopify.com")
        throw new ShopifyUnavailableError("timed out");
      return read({ fulfillments: [fulfilment()] });
    });
    expect(await pollSupplierTracking(now)).toEqual({ checked: 2, changed: 1 });
    // one call to the hanging store, then the other store's order
    expect(m.read.mock.calls.map(c => c[0])).toEqual([
      "s7.myshopify.com",
      "s8.myshopify.com",
    ]);
    // each store is looked up once a run
    expect(m.db.query.suppliers.findFirst).toHaveBeenCalledTimes(2);
    // every order is claimed: the hanging store's go to the back of the queue for next hour
    expect(
      orderWrites().filter(u => "fulfilmentCheckedAt" in u.values)
    ).toHaveLength(4);
  });

  it("starts no new read once its time is used up, leaving the rest due for next hour", async () => {
    vi.useFakeTimers({ now: +now, toFake: ["Date"] });
    try {
      const rows = Array.from({ length: 20 }, (_, n) => ({
        id: n + 1,
        supplierId: n + 1,
      }));
      const { orderWrites } = stores(rows);
      let lookup = 0;
      m.db.query.suppliers.findFirst = vi.fn(async () => {
        const id = ++lookup;
        return { id, name: `Store ${id}`, merchantId: id };
      });
      m.db.query.merchants.findFirst = vi.fn(async () => ({
        id: lookup,
        shopifyDomain: `s${lookup}.myshopify.com`,
        shopifyToken: "t",
      }));
      // every store hangs until the read's own timeout: 8 s at most (DRAFT_ORDER_READ_TIMEOUT_MS), and
      // never longer than the poll's time left
      const timeouts: number[] = [];
      m.read.mockImplementation(
        async (_d: string, _t: string, _id: string, opts: any) => {
          timeouts.push(opts.timeoutMs);
          vi.setSystemTime(Date.now() + Math.min(opts.timeoutMs, 8000));
          throw new ShopifyUnavailableError("timed out");
        }
      );
      const started = Date.now();
      await pollSupplierTracking(now);
      const spent = Date.now() - started;
      expect(spent).toBeLessThanOrEqual(TRACK_BUDGET_MS + 1000);
      // each read is given no more than the time left, with a floor of one second
      timeouts.forEach((t, n) =>
        expect(t).toBe(Math.max(1000, TRACK_BUDGET_MS - n * 8000))
      );
      expect(m.read.mock.calls.length).toBe(8);
      // orders not reached were not claimed, so they are still due
      expect(
        orderWrites().filter(u => "fulfilmentCheckedAt" in u.values).length
      ).toBe(m.read.mock.calls.length);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes a shorter budget when asked", async () => {
    const { w } = store();
    w.order.fulfilmentStatus = "with_supplier";
    w.due = [{ id: 41, supplierId: 2, shopifyDraftOrderId: "900" }];
    expect(await pollSupplierTracking(now, { budgetMs: 0 })).toEqual({
      checked: 0,
      changed: 0,
    });
    expect(m.read).not.toHaveBeenCalled();
  });

  it("does nothing without a database", async () => {
    m.db = null;
    expect(await pollSupplierTracking(now)).toEqual({ checked: 0, changed: 0 });
  });
});
