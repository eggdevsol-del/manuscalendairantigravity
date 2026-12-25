// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as schema from "../../drizzle/schema";

const state = vi.hoisted(() => ({ db: null as any }));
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
import { handleStripeWebhook, stripe } from "./stripe";

const dialect = new MySqlDialect();

/** The disputed payment's ledger row and the artist's supplier orders; records every insert and lookup. */
function database(original: any, supplyOrder: any = null, refunds: any[] = []) {
  const inserts: { table: unknown; values: any }[] = [];
  const lookups: { params: unknown[] }[] = [];
  state.db = {
    query: new Proxy(
      {
        paymentLedger: {
          findFirst: async ({ where }: any) => {
            lookups.push({ params: dialect.sqlToQuery(where).params });
            return original;
          },
          findMany: async () => refunds,
        },
        supplierOrders: { findFirst: async () => supplyOrder },
      } as Record<string, unknown>,
      {
        get: (known, table: string) =>
          known[table] ?? {
            findFirst: async () => undefined,
            findMany: async () => [],
          },
      }
    ),
    insert: (table: unknown) => ({
      values: async (values: any) => void inserts.push({ table, values }),
    }),
    // no earlier rows of the dispute; the whole life of one is in disputeRecovery.test.ts
    select: () => {
      const rows: any = {
        from: () => rows,
        where: () => rows,
        limit: () => rows,
        for: () => rows,
        then: (resolve: any) => Promise.resolve([]).then(resolve),
      };
      return rows;
    },
  };
  return { inserts, lookups };
}

const deposit = (over = {}) => ({
  id: 41,
  artistId: "artist",
  clientId: "client",
  bookingId: 7,
  transactionType: "deposit",
  amountCents: 4000,
  stripePaymentId: "pi_1",
  metadata: null,
  ...over,
});

const disputeEvent = (
  type: "charge.dispute.created" | "charge.dispute.closed",
  over: Record<string, unknown> = {}
) => ({
  id: "evt_1",
  type,
  data: {
    object: {
      id: "dp_1",
      charge: "ch_1",
      payment_intent: "pi_1",
      amount: 4000,
      reason: "fraudulent",
      status: type === "charge.dispute.created" ? "needs_response" : "lost",
      ...over,
    },
  },
});

async function deliver(event: unknown) {
  vi.spyOn(stripe.webhooks, "constructEvent").mockReturnValue(event as any);
  const res = { status: vi.fn().mockReturnThis(), send: vi.fn() };
  await handleStripeWebhook(
    { headers: { "stripe-signature": "sig" }, body: Buffer.from("") } as any,
    res as any
  );
  return res;
}
const disputeRows = (inserts: { table: unknown; values: any }[]) =>
  inserts
    .filter(i => i.table === schema.paymentLedger)
    .map(i => i.values)
    .filter(v => v.transactionType === "dispute");

let retrieveCharge: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  retrieveCharge = vi.fn(async () => ({ id: "ch_1", payment_intent: "pi_1" }));
  vi.spyOn(stripe.charges, "retrieve").mockImplementation(
    retrieveCharge as any
  );
});

describe("dispute webhooks", () => {
  it("writes an opened dispute on the artist, client and sitting of the disputed payment", async () => {
    const db = database(deposit());
    await deliver(disputeEvent("charge.dispute.created"));
    expect(disputeRows(db.inserts)).toEqual([
      expect.objectContaining({
        artistId: "artist",
        clientId: "client",
        bookingId: 7,
        amountCents: 4000,
        payoutStatus: "held",
        stripePaymentId: "ch_1",
      }),
    ]);
    // found by the payment intent, or the charge on older rows, and only among the original payments
    expect(db.lookups[0].params).toEqual(
      expect.arrayContaining([
        "pi_1",
        "ch_1",
        "deposit",
        "balance",
        "store_order",
        "voucher_sale",
      ])
    );
    // the dispute names its payment, so Stripe is not asked again
    expect(retrieveCharge).not.toHaveBeenCalled();
  });

  it("holds the artist's share of the dispute, not the fees or what was refunded", async () => {
    const fees = { amountCents: 20000, platformFeeCents: 680 };
    let db = database(deposit({ ...fees, artistFeeCents: 400 }));
    await deliver(disputeEvent("charge.dispute.created", { amount: 20680 }));
    expect(disputeRows(db.inserts)[0].amountCents).toBe(19600);

    // half was refunded before: only the other half is still the artist's to hold
    db = database(deposit({ ...fees, artistFeeCents: 400 }), null, [
      { amountCents: -10000, platformFeeCents: -340, artistFeeCents: -200 },
    ]);
    await deliver(disputeEvent("charge.dispute.created", { amount: 20680 }));
    expect(disputeRows(db.inserts)[0].amountCents).toBe(9800);
  });

  it("writes a lost dispute on the same artist, taken off once", async () => {
    const db = database(deposit());
    await deliver(disputeEvent("charge.dispute.closed", { status: "lost" }));
    expect(disputeRows(db.inserts)).toEqual([
      expect.objectContaining({
        artistId: "artist",
        clientId: "client",
        bookingId: 7,
        amountCents: -4000,
        payoutStatus: "held",
      }),
    ]);
  });

  it("writes a won dispute on the same artist at zero", async () => {
    const db = database(deposit());
    await deliver(disputeEvent("charge.dispute.closed", { status: "won" }));
    expect(disputeRows(db.inserts)).toEqual([
      expect.objectContaining({
        artistId: "artist",
        amountCents: 0,
        payoutStatus: "paid",
      }),
    ]);
  });

  it("asks Stripe for the charge's payment when the dispute does not name it", async () => {
    const db = database(deposit());
    await deliver(
      disputeEvent("charge.dispute.created", { payment_intent: null })
    );
    expect(retrieveCharge).toHaveBeenCalledWith("ch_1");
    expect(db.lookups[0].params).toEqual(
      expect.arrayContaining(["pi_1", "ch_1"])
    );
    expect(disputeRows(db.inserts)[0]).toMatchObject({ artistId: "artist" });
  });

  it("leaves a dispute of the artist's own supply purchase off their takings", async () => {
    // marked by the webhook's metadata
    let db = database(
      deposit({
        transactionType: "store_order",
        clientId: null,
        bookingId: null,
        metadata: JSON.stringify({ supplierOrderId: 5 }),
      })
    );
    await deliver(disputeEvent("charge.dispute.created"));
    expect(disputeRows(db.inserts)[0]).not.toHaveProperty("artistId");

    // or found among the artist's supplier orders
    db = database(deposit({ transactionType: "store_order", clientId: null }), {
      id: 5,
      artistId: "artist",
      stripePaymentIntentId: "pi_1",
    });
    await deliver(disputeEvent("charge.dispute.closed"));
    expect(disputeRows(db.inserts)[0]).not.toHaveProperty("artistId");
  });

  it("still writes the dispute, with no artist, when the payment is not in the ledger", async () => {
    const db = database(undefined);
    await deliver(disputeEvent("charge.dispute.created"));
    const [row] = disputeRows(db.inserts);
    expect(row).toMatchObject({ amountCents: 4000, stripePaymentId: "ch_1" });
    expect(row).not.toHaveProperty("artistId");
  });

  it("keeps the artist's own shop sale disputed on them", async () => {
    const db = database(
      deposit({ transactionType: "store_order", bookingId: null })
    );
    await deliver(disputeEvent("charge.dispute.created"));
    expect(disputeRows(db.inserts)[0]).toMatchObject({
      artistId: "artist",
      clientId: "client",
    });
  });
});
