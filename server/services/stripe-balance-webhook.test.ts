// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";

const state = vi.hoisted(() => ({ db: null as any }));
const closeOthers = vi.hoisted(() => vi.fn());
vi.mock("./appointmentService", () => ({ createProcedureLog: vi.fn() }));
vi.mock("./paymentRequestClose", () => ({
  closeOtherPaymentWays: closeOthers,
}));
vi.mock("./core", async original => ({
  ...(await original<typeof import("./core")>()),
  getDb: async () => state.db,
}));
// The receipt/transaction wrapper is tested on its own; run the handler directly.
vi.mock("./webhookProcessing", () => ({
  processWebhookOnce: async (_event: unknown, handle: (db: any) => unknown) =>
    handle(state.db),
}));
import { handleStripeWebhook, stripe } from "./stripe";
import { settleOfferBalance } from "./offerBalance";

/** A sitting and, for payment links, its request; records every write. */
function database(booking: any, request?: any) {
  const updates: { table: unknown; values: any }[] = [];
  const inserts: { table: unknown; values: any }[] = [];
  state.db = {
    // Any other lookup finds nothing.
    query: new Proxy(
      {
        appointments: { findFirst: async () => booking },
        paymentRequests: { findFirst: async () => request },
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
          for: async () => [booking],
          limit: async () => (table === schema.users ? [{ name: "Sam Hill" }] : []),
        }),
      }),
    }),
    update: (table: unknown) => ({
      set: (values: any) => ({
        where: async () => void updates.push({ table, values }),
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: any) => void inserts.push({ table, values }),
    }),
  };
  return { updates, inserts };
}

const sitting = (over = {}) => ({
  id: 7,
  artistId: "artist",
  clientId: "client",
  conversationId: 9,
  status: "completed",
  totalExpectedAmountCents: 100000,
  totalPaidAmountCents: 25000,
  remainingBalanceCents: 75000,
  openBalancePaymentId: "pi_1",
  ...over,
});

const succeeded = (metadata: Record<string, string>) => ({
  id: "evt_1",
  type: "payment_intent.succeeded",
  data: {
    object: {
      id: "pi_1",
      amount_received: 77550,
      created: 1_767_268_800,
      metadata,
    },
  },
});
const balance = {
  type: "balance",
  bookingId: "7",
  baseAmountCents: "75000",
  platformFeeCents: "2550",
  artistFeeCents: "1500",
  stripeConnectAccountId: "acct_artist",
  tier: "free",
};
const link = {
  type: "payment_request",
  requestId: "3",
  appointmentId: "7",
  baseAmountCents: "75000",
  platformFeeCents: "2550",
  artistFeeCents: "1500",
  stripeConnectAccountId: "acct_artist",
  tier: "free",
};

async function deliver(event: unknown) {
  vi.spyOn(stripe.webhooks, "constructEvent").mockReturnValue(event as any);
  const res = { status: vi.fn().mockReturnThis(), send: vi.fn() };
  await handleStripeWebhook(
    { headers: { "stripe-signature": "sig" }, body: Buffer.from("") } as any,
    res as any
  );
  return res;
}
const overpaidAlerts = (inserts: { table: unknown; values: any }[]) =>
  inserts.filter(
    i =>
      i.table === schema.notificationOutbox &&
      String(i.values.payloadJson).includes("payment_overpaid")
  );

/** Every alert queued, as the phone would show it. */
const alerts = (inserts: { table: unknown; values: any }[]) =>
  inserts
    .filter(i => i.table === schema.notificationOutbox)
    .map(i => JSON.parse(i.values.payloadJson));
/** The same payment as Checkout reports it. */
const completed = (metadata: Record<string, string>) => ({
  id: "evt_2",
  type: "checkout.session.completed",
  data: {
    object: {
      id: "cs_1",
      mode: "payment",
      payment_status: "paid",
      payment_intent: "pi_1",
      amount_total: 77550,
      metadata,
    },
  },
});

beforeEach(() => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  closeOthers.mockReset();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("balance payment webhook", () => {
  it("records the payment, clears the stored payment and closes other ways to pay", async () => {
    const db = database(sitting());
    await deliver(succeeded(balance));
    const sittingWrite = db.updates.find(u => u.table === schema.appointments);
    expect(sittingWrite?.values).toMatchObject({
      balancePaymentId: "pi_1",
      openBalancePaymentId: null,
      totalPaidAmountCents: 100000,
    });
    expect(closeOthers).toHaveBeenCalledWith(state.db, 7, "pi_1", 0);
    expect(overpaidAlerts(db.inserts)).toEqual([]);
  });

  it("keeps a different stored payment for closeOtherPaymentWays to handle", async () => {
    const db = database(sitting({ openBalancePaymentId: "pi_other" }));
    await deliver(succeeded(balance));
    const sittingWrite = db.updates.find(u => u.table === schema.appointments);
    expect(sittingWrite?.values).not.toHaveProperty("openBalancePaymentId");
    expect(closeOthers).toHaveBeenCalledWith(state.db, 7, "pi_1", 0);
  });

  it("still records money that was not owed, and tells the artist", async () => {
    const db = database(
      sitting({ totalPaidAmountCents: 100000, remainingBalanceCents: 0 })
    );
    await deliver(succeeded(balance));
    expect(db.inserts.some(i => i.table === schema.paymentLedger)).toBe(true);
    expect(overpaidAlerts(db.inserts)).toHaveLength(1);
  });
});

describe("payment link webhook", () => {
  it("does not alert for an ordinary on-time payment", async () => {
    const db = database(sitting({ openBalancePaymentId: null }), {
      id: 3,
      status: "pending",
    });
    await deliver(succeeded(link));
    expect(overpaidAlerts(db.inserts)).toEqual([]);
    expect(closeOthers).toHaveBeenCalledWith(state.db, 7, "pi_1", 0);
  });

  it("alerts the artist when the link had been closed by cash", async () => {
    const db = database(
      sitting({
        openBalancePaymentId: null,
        totalPaidAmountCents: 100000,
        remainingBalanceCents: 0,
      }),
      { id: 3, status: "cancelled" }
    );
    await deliver(succeeded(link));
    expect(overpaidAlerts(db.inserts)).toHaveLength(1);
  });
});

describe("the Payment received alert", () => {
  const request = { id: 3, status: "pending" };
  const received = {
    targetUserId: "artist",
    title: "Payment received",
    body: "Sam Hill paid A$750.00.",
    url: "/chat/9",
    data: { type: "payment_received", appointmentId: 7 },
  };

  it.each([
    ["My booking or the morning reminder", succeeded(balance)],
    ["an older balance checkout", completed(balance)],
    ["the artist's link", completed(link)],
    ["the artist's link, by its payment", succeeded(link)],
  ])("is the same, once, for a balance paid from %s", async (_from, event) => {
    const db = database(sitting(), request);
    await deliver(event);
    expect(alerts(db.inserts)).toEqual([received]);
  });

  it("is replaced by one alert to check a payment that was not owed", async () => {
    const db = database(sitting({ totalPaidAmountCents: 100000 }), request);
    await deliver(completed(link));
    expect(alerts(db.inserts)).toMatchObject([
      {
        title: "Check this payment",
        body: expect.stringContaining("Sam Hill paid A$750.00 by card"),
        url: "/money",
      },
    ]);
  });

  it("never fails the payment it is about", async () => {
    const db = database(sitting(), request);
    const insert = state.db.insert;
    state.db.insert = (table: unknown) => {
      if (table === schema.notificationOutbox) throw new Error("outbox down");
      return insert(table);
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await deliver(succeeded(balance));
    expect(res.status).toHaveBeenCalledWith(200);
    expect(db.inserts.some(i => i.table === schema.paymentLedger)).toBe(true);
    quiet.mockRestore();
  });
});

describe("a balance paid while offers are on", () => {
  const quote = {
    totalCents: 77550,
    cashCents: 75000,
    creditCents: 0,
    discountCents: 0,
    platformFeeCents: 2550,
    artistFeeCents: 1500,
    destination: "acct_artist",
    tier: "free",
    original: { paid: 25000, expected: 100000 },
  };
  const payment = {
    id: "pi_1",
    status: "succeeded",
    currency: "aud",
    transfer_data: { destination: "acct_artist" },
  };

  /** The checkout opened for the sitting, with the offer rows it reads under lock. */
  function checkout(over: any, offer?: any) {
    const db = database(sitting());
    const record = {
      id: 5,
      bookingId: 7,
      clientId: "client",
      status: "reserved",
      paymentId: "pi_1",
      offerId: null,
      requestId: null,
      quoteJson: JSON.stringify({ ...quote, ...over.quote }),
      ...over.record,
    };
    state.db.query = {
      offerBalanceCheckouts: { findFirst: async () => record },
    };
    state.db.select = () => ({
      from: (table: unknown) => ({
        where: () => ({
          for: async () =>
            table === schema.offerBalanceCheckouts
              ? [record]
              : table === schema.clientOffers
                ? [offer]
                : [sitting()],
          limit: async () =>
            table === schema.users ? [{ name: "Sam Hill" }] : [],
        }),
      }),
    });
    return { db, record };
  }
  const voucher = {
    id: 4,
    reservedBalanceId: 5,
    clientId: "client",
    transferTo: null,
    remainingValue: 75000,
    rulesJson: JSON.stringify({
      name: "Gift",
      kind: "voucher",
      valueType: "fixed",
      value: 75000,
      currency: "AUD",
      expiresAt: null,
      sittingFrom: null,
      sittingUntil: null,
    }),
  };

  it("says what was paid and no offer when none was used, and nothing when it repeats", async () => {
    const { db, record } = checkout({});
    await settleOfferBalance(state.db, 5, {
      ...payment,
      amount_received: 77550,
    } as any);
    expect(alerts(db.inserts)).toMatchObject([
      { title: "Payment received", body: "Sam Hill paid A$750.00." },
    ]);
    record.status = "paid";
    await settleOfferBalance(state.db, 5, payment as any);
    expect(alerts(db.inserts)).toHaveLength(1);
  });

  it("names the offer only when one was used", async () => {
    const { db } = checkout(
      {
        quote: { cashCents: 50000, creditCents: 25000, totalCents: 51700 },
        record: { offerId: 4 },
      },
      voucher
    );
    await settleOfferBalance(state.db, 5, {
      ...payment,
      amount_received: 51700,
    } as any);
    expect(alerts(db.inserts)).toMatchObject([
      {
        title: "Payment received",
        body: "Sam Hill paid A$500.00 and used an offer for A$250.00.",
      },
    ]);
  });

  it("does not claim money came in when the offer covered it all", async () => {
    const { db } = checkout(
      {
        quote: { cashCents: 0, creditCents: 75000, totalCents: 0 },
        record: { offerId: 4, paymentId: null },
      },
      voucher
    );
    await settleOfferBalance(state.db, 5, null, "client");
    expect(alerts(db.inserts)).toMatchObject([
      {
        title: "Balance settled",
        body: "Sam Hill used an offer for the A$750.00 balance.",
      },
    ]);
  });
});
