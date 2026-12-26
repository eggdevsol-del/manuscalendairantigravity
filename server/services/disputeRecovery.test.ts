// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as schema from "../../drizzle/schema";

const state = vi.hoisted(() => ({
  db: null as any,
  processed: new Set<string>(),
  /** The one ledger row's lock: the next transaction waits for the last to end, as FOR UPDATE does. */
  lastTx: Promise.resolve() as Promise<void>,
  async lockRow() {
    const before = state.lastTx;
    let release!: () => void;
    state.lastTx = new Promise<void>(done => (release = done));
    await before;
    return release;
  },
}));
vi.mock("./appointmentService", () => ({ createProcedureLog: vi.fn() }));
vi.mock("./core", async original => ({
  ...(await original<typeof import("./core")>()),
  getDb: async () => state.db,
  withDatabaseTransaction: async (work: (db: any) => unknown) => {
    const release = await state.lockRow();
    // a transaction that throws leaves the ledger as it was
    const before = structuredClone(rows);
    try {
      return await work(state.db);
    } catch (error) {
      rows = before;
      throw error;
    } finally {
      release();
    }
  },
}));
vi.mock("./safety", () => ({ messagingBlocked: async () => false }));
// The receipt wrapper is tested on its own; here it remembers each event id, as its receipt row does.
vi.mock("./webhookProcessing", () => ({
  processWebhookOnce: async (
    event: { id: string },
    handle: (db: any) => unknown
  ) => {
    if (state.processed.has(event.id)) return;
    await handle(state.db);
    state.processed.add(event.id);
  },
}));
import { artistDisputeShare } from "../domain/disputes";
import {
  RECOVERY_STARTS,
  retryDelayMs,
  settleDispute,
  settleDueDisputes,
} from "./disputeRecovery";
import { handleStripeWebhook, stripe } from "./stripe";

const dialect = new MySqlDialect();
let rows: any[] = [];
let outbox: { eventType: string; payload: any }[] = [];
let failNextSave = false;
/** Who took the payment, and the store order it was for, when it was a store's. */
let seller: any;
let storeOrder: any;

/** The rows a condition asks for, by the values in it: enough for the few queries used here. */
function find(where: any) {
  const { sql, params } = dialect.sqlToQuery(where);
  return rows.filter(r => {
    if (sql.includes(" like "))
      return (
        r.transactionType === "dispute" &&
        (r.metadata || "").includes('"recovery":"due"')
      );
    if (sql.includes("`payment_ledger`.`id` ="))
      return r.id === params[params.length - 1];
    return (
      params.includes(r.stripePaymentId) && params.includes(r.transactionType)
    );
  });
}
function database() {
  state.db = {
    query: {
      paymentLedger: {
        findFirst: async ({ where }: any) => structuredClone(find(where)[0]),
        findMany: async ({ where }: any) => structuredClone(find(where)),
      },
      supplierOrders: { findFirst: async () => undefined },
    },
    select: () => {
      let table: unknown;
      let found: any[] = [];
      const q: any = {
        from: (t: unknown) => ((table = t), q),
        where: (w: any) => {
          found =
            table === schema.paymentLedger
              ? structuredClone(find(w))
              : table === schema.users
                ? [seller]
                : table === schema.orders && storeOrder
                  ? [storeOrder]
                  : [];
          return q;
        },
        limit: () => q,
        for: () => q,
        then: (ok: any, no: any) => Promise.resolve(found).then(ok, no),
      };
      return q;
    },
    insert: (table: unknown) => ({
      values: async (v: any) => {
        if (table === schema.paymentLedger)
          rows.push({ id: rows.length + 1, ...v });
        else
          outbox.push({
            eventType: v.eventType,
            payload: JSON.parse(v.payloadJson),
          });
      },
    }),
    update: () => ({
      set: (values: any) => ({
        where: async (w: any) => {
          if (failNextSave) {
            failNextSave = false;
            throw new Error("Connection lost");
          }
          for (const r of find(w)) Object.assign(r, values);
        },
      }),
    }),
  };
}

/* ------------------------------------------------ a small Stripe that keeps its books */
let dispute: any;
let charge: any;
let transfer: any;
let reversals: any[];
let sentBack: any[];
let refuse: string | null;
const list = (items: any[]) => ({
  async *[Symbol.asyncIterator]() {
    yield* items;
  },
});
const reverse = vi.fn();
const send = vi.fn();
const artistHas = () =>
  transfer.amount -
  transfer.amount_reversed -
  (charge.application_fee.amount - charge.application_fee.amount_refunded) +
  sentBack.reduce((sum, t) => sum + t.amount, 0);

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("RESEND_API_KEY", "test");
  vi.stubEnv("EMAIL_FROM", "Tattoi <hi@x.test>");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  state.processed.clear();
  outbox = [];
  failNextSave = false;
  seller = { name: "Priya Shah", email: "artist@example.com", role: "artist" };
  storeOrder = null;
  refuse = null;
  // A$200 deposit, A$6.80 booking fee, A$4 plan fee: the artist received A$196
  rows = [
    {
      id: 1,
      artistId: "artist",
      clientId: "client",
      bookingId: 7,
      transactionType: "deposit",
      amountCents: 20000,
      platformFeeCents: 680,
      artistFeeCents: 400,
      stripePaymentId: "pi_1",
      stripeConnectAccountId: "acct_artist",
      payoutStatus: "pending",
      metadata: null,
    },
  ];
  database();
  dispute = {
    id: "dp_1",
    charge: "ch_1",
    payment_intent: "pi_1",
    amount: 20680,
    currency: "aud",
    reason: "fraudulent",
    status: "needs_response",
    balance_transactions: [{ amount: -20680, currency: "aud", fee: 2500 }],
  };
  transfer = {
    id: "tr_1",
    amount: 20680,
    amount_reversed: 0,
    currency: "aud",
    destination: "acct_artist",
  };
  charge = {
    id: "ch_1",
    amount: 20680,
    amount_refunded: 0,
    application_fee_amount: 1080,
    application_fee: { amount: 1080, amount_refunded: 0 },
    payment_intent: "pi_1",
    transfer,
  };
  reversals = [];
  sentBack = [];
  reverse.mockReset().mockImplementation(async (_id, params) => {
    if (refuse) throw new Error(refuse);
    if (params.amount > transfer.amount - transfer.amount_reversed)
      throw new Error("Too much");
    transfer.amount_reversed += params.amount;
    reversals.push({ amount: params.amount, metadata: params.metadata });
  });
  send.mockReset().mockImplementation(async params => {
    if (refuse) throw new Error(refuse);
    sentBack.push({ ...params, amount_reversed: 0 });
  });
  vi.spyOn(stripe.disputes, "retrieve").mockImplementation((async () =>
    structuredClone(dispute)) as any);
  vi.spyOn(stripe.charges, "retrieve").mockImplementation((async () =>
    structuredClone(charge)) as any);
  vi.spyOn(stripe.transfers, "listReversals").mockImplementation((() =>
    list(reversals)) as any);
  vi.spyOn(stripe.transfers, "list").mockImplementation((() =>
    list(sentBack)) as any);
  vi.spyOn(stripe.transfers, "createReversal").mockImplementation(
    reverse as any
  );
  vi.spyOn(stripe.transfers, "create").mockImplementation(send as any);
});

let eventNo = 0;
let clock = RECOVERY_STARTS + 1000;
async function deliver(
  type: string,
  over: Record<string, unknown> = {},
  event: Record<string, unknown> = {}
) {
  Object.assign(dispute, over);
  const sent = {
    id: `evt_${++eventNo}`,
    type,
    created: ++clock,
    data: { object: structuredClone(dispute) },
    ...event,
  };
  vi.spyOn(stripe.webhooks, "constructEvent").mockReturnValue(sent as any);
  const res = { status: vi.fn().mockReturnThis(), send: vi.fn() };
  await handleStripeWebhook(
    { headers: { "stripe-signature": "sig" }, body: Buffer.from("") } as any,
    res as any
  );
  expect(res.status).toHaveBeenLastCalledWith(200);
  await settle();
  return sent;
}
/** Lets the work the webhook started after its answer finish. */
const settle = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};
const opened = () => deliver("charge.dispute.created");
const lost = (over = {}) =>
  deliver("charge.dispute.closed", { status: "lost", ...over });
const closing = () => {
  const row = rows.find(
    r => r.transactionType === "dispute" && r.metadata.includes('"outcome"')
  );
  return row && { ...row, meta: JSON.parse(row.metadata) };
};
/** A refund as reconcileChargeRefund writes it. */
const refundRow = (
  amountCents: number,
  platformFeeCents: number,
  artistFeeCents: number
) =>
  rows.push({
    id: rows.length + 1,
    artistId: "artist",
    transactionType: "refund",
    amountCents,
    platformFeeCents,
    artistFeeCents,
    stripePaymentId: "pi_1",
    metadata: null,
  });
const told = () =>
  outbox.filter(o => o.eventType === "push_message").map(o => o.payload.title);

describe("a lost dispute", () => {
  it("takes nothing while it is open, then the artist's share once, with no fee refund", async () => {
    await opened();
    expect(reverse).not.toHaveBeenCalled();
    expect(rows[1]).toMatchObject({ amountCents: 19600, payoutStatus: "held" });

    await lost();
    expect(reverse).toHaveBeenCalledTimes(1);
    const [id, params, options] = reverse.mock.calls[0];
    expect(id).toBe("tr_1");
    expect(params).toMatchObject({
      amount: 19600,
      metadata: { disputeId: "dp_1" },
    });
    expect(params).not.toHaveProperty("refund_application_fee");
    expect(options.idempotencyKey).toContain("dp_1");
    // the artist is left with nothing from this payment, and not below it
    expect(artistHas()).toBe(0);
    expect(closing()).toMatchObject({
      amountCents: -19600,
      payoutStatus: "paid",
      artistId: "artist",
    });
    // nothing is held any more
    expect(rows.some(r => r.payoutStatus === "held")).toBe(false);
  });

  it("is taken once however often and in whatever order the events come", async () => {
    const closed = await lost();
    await deliver("charge.dispute.closed", {}, closed);
    await lost();
    await opened();
    await deliver("charge.dispute.funds_withdrawn");
    await settleDueDisputes();
    expect(reverse).toHaveBeenCalledTimes(1);
    expect(rows.filter(r => r.transactionType === "dispute")).toHaveLength(1);
    expect(told()).toEqual(["Dispute lost"]);
  });

  it("is not taken twice when Stripe answered but the ledger was not saved", async () => {
    await opened();
    reverse.mockImplementationOnce(async (_id, params) => {
      transfer.amount_reversed += params.amount;
      reversals.push({ amount: params.amount, metadata: params.metadata });
      failNextSave = true;
    });
    await lost();
    expect(closing()).toMatchObject({ payoutStatus: "held" });
    await settleDueDisputes();
    expect(reverse).toHaveBeenCalledTimes(1);
    expect(closing()).toMatchObject({
      amountCents: -19600,
      payoutStatus: "paid",
    });
  });

  it("is taken once when two servers settle it at the same moment", async () => {
    refuse = "Insufficient funds";
    await lost();
    refuse = null;
    const later = new Date(Date.now() + retryDelayMs(1) + 1000);
    const { id } = closing()!;
    expect(
      await Promise.all([settleDispute(id, later), settleDispute(id, later)])
    ).toEqual(["settled", "skipped"]);
    expect(reversals).toHaveLength(1);
    expect(artistHas()).toBe(0);
  });

  it("takes only what the artist still has after a refund", async () => {
    // half refunded: transfer and fee were reversed in proportion, and Stripe gave half the dispute back
    charge.amount_refunded = 10340;
    transfer.amount_reversed = 10340;
    charge.application_fee.amount_refunded = 540;
    // even when the whole charge was withdrawn
    await lost();
    expect(reverse.mock.calls[0][1].amount).toBe(9800);
    expect(artistHas()).toBe(0);
  });

  it("takes nothing from an artist whose payment was already reversed in full", async () => {
    transfer.amount_reversed = 20680;
    await lost();
    expect(reverse).not.toHaveBeenCalled();
    expect(closing()).toMatchObject({ amountCents: 0, payoutStatus: "paid" });
  });

  it("takes the matching share of a partial dispute", async () => {
    await lost({
      amount: 5170,
      balance_transactions: [{ amount: -5170, currency: "aud" }],
    });
    expect(reverse.mock.calls[0][1].amount).toBe(4900);
  });

  it("counts what Stripe put back of a lost dispute", async () => {
    await lost({
      balance_transactions: [
        { amount: -20680, currency: "aud" },
        { amount: 10340, currency: "aud" },
      ],
    });
    expect(reverse.mock.calls[0][1].amount).toBe(9800);
  });

  it("reverses in the transfer's own currency", async () => {
    Object.assign(transfer, { amount: 22748, currency: "nzd" });
    await lost();
    expect(reverse.mock.calls[0][1].amount).toBe(21560);
    expect(closing()).toMatchObject({ amountCents: -19600 });
  });
});

describe("a recovery Stripe refuses", () => {
  it("stays on the ledger with its reason, counts for nothing, and is tried again until it works", async () => {
    refuse = "Insufficient funds";
    await lost();
    const failed = closing()!;
    expect(failed).toMatchObject({ amountCents: -19600, payoutStatus: "held" });
    expect(failed.meta).toMatchObject({
      recovery: "due",
      attempts: 1,
      lastError: "Insufficient funds",
    });
    // not before its time
    await settleDueDisputes();
    expect(reverse).toHaveBeenCalledTimes(1);

    refuse = null;
    await settleDueDisputes(new Date(Date.now() + retryDelayMs(1) + 1000));
    expect(reverse).toHaveBeenCalledTimes(2);
    // a repeated key would only bring back the first refusal
    expect(reverse.mock.calls[1][2].idempotencyKey).not.toBe(
      reverse.mock.calls[0][2].idempotencyKey
    );
    expect(closing()).toMatchObject({
      amountCents: -19600,
      payoutStatus: "paid",
    });
  });

  it("never gives up: the wait grows to a day and stays there", () => {
    expect([1, 2, 5, 6, 400].map(n => retryDelayMs(n) / 3600000)).toEqual([
      1, 2, 16, 24, 24,
    ]);
  });
});

describe("a supplier's disputed order", () => {
  it("is told in its own currency, naming the buyer, with a link to the order", async () => {
    seller = { name: "Mo", email: "mo@store.test", role: "merchant" };
    storeOrder = { id: 5, buyerName: "Sam Buyer", currency: "nzd" };
    Object.assign(rows[0], {
      transactionType: "store_order",
      clientId: null,
      bookingId: null,
    });
    await opened();
    const push = outbox.find(o => o.eventType === "push_message")!.payload;
    expect(push.url).toBe("/merchant/orders?order=5");
    expect(push.body).toContain("Sam Buyer");
    expect(push.body).toContain("NZ$206.80");
    expect(push.body).not.toMatch(/(^|[^Z])A\$/);
    const email = outbox.find(o => o.eventType === "email")!.payload;
    expect(email.to).toBe("mo@store.test");
    expect(email.body).toContain("under Orders");
  });
  it("leaves an artist's words and link as they were", async () => {
    await opened();
    const push = outbox.find(o => o.eventType === "push_message")!.payload;
    expect(push.url).toBe("/money");
    expect(push.body).toContain("A$206.80");
  });
});

describe("a dispute that is won", () => {
  it("takes nothing", async () => {
    await opened();
    await deliver("charge.dispute.closed", { status: "won" });
    await deliver("charge.dispute.funds_reinstated");
    expect(reverse).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(closing()).toMatchObject({ amountCents: 0, payoutStatus: "paid" });
    expect(told()).toEqual(["Payment disputed", "Dispute won"]);
  });

  it("returns what was taken, once, when it is won after it was lost", async () => {
    const early = await lost();
    dispute.balance_transactions.push({ amount: 20680, currency: "aud" });
    await deliver("charge.dispute.closed", { status: "won" });
    await deliver("charge.dispute.funds_reinstated");
    // an older lost event sent again changes nothing
    await deliver(
      "charge.dispute.closed",
      {},
      { created: early.created, data: early.data }
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({
      amount: 19600,
      currency: "aud",
      destination: "acct_artist",
    });
    expect(artistHas()).toBe(19600);
    expect(closing()).toMatchObject({ amountCents: 0, payoutStatus: "paid" });
    expect(told()).toEqual(["Dispute lost", "Dispute won"]);
  });

  it("tells the artist when only the reinstated funds say it was won", async () => {
    await lost();
    await deliver("charge.dispute.funds_reinstated", { status: "won" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(told()).toEqual(["Dispute lost", "Dispute won"]);
  });

  it("does not treat a closed bank enquiry as lost", async () => {
    await deliver("charge.dispute.closed", { status: "warning_closed" });
    expect(reverse).not.toHaveBeenCalled();
    expect(told()).toEqual(["Dispute closed"]);
    expect(outbox[0].payload.body).toContain("You keep the money.");
  });

  it("does not say the artist keeps money that was refunded to the client", async () => {
    refundRow(-20000, -680, -400);
    await deliver("charge.dispute.closed", { status: "warning_closed" });
    expect(outbox[0].payload.body).toBe(
      "The bank closed its questions about the A$206.80 from Priya Shah. Nothing more is being taken from you."
    );
  });
});

describe("disputes this leaves alone", () => {
  const legacy = () =>
    rows.push({
      id: 2,
      artistId: "artist",
      transactionType: "dispute",
      amountCents: -20680,
      payoutStatus: "held",
      stripePaymentId: "ch_1",
      metadata: JSON.stringify({
        disputeId: "dp_1",
        outcome: "lost",
        status: "lost",
      }),
    });

  it("does nothing to one closed under the old rule, whatever Stripe sends", async () => {
    legacy();
    const before = structuredClone(rows);
    await opened();
    await lost();
    await deliver("charge.dispute.funds_withdrawn");
    await deliver("charge.dispute.closed", { status: "won" });
    expect(rows).toEqual(before);
    expect(outbox).toEqual([]);
    expect(reverse).not.toHaveBeenCalled();
  });

  it("does not take money for a close dated before this began, even if it was never recorded", async () => {
    await deliver(
      "charge.dispute.closed",
      { status: "lost" },
      { created: RECOVERY_STARTS - 1 }
    );
    expect(reverse).not.toHaveBeenCalled();
    expect(outbox).toEqual([]);
    expect(closing()).toMatchObject({ amountCents: 0, payoutStatus: "paid" });
  });

  it("ignores a dispute on the artist's own Stripe business", async () => {
    await deliver(
      "charge.dispute.closed",
      { status: "lost" },
      { account: "acct_artist" }
    );
    expect(rows).toHaveLength(1);
    expect(reverse).not.toHaveBeenCalled();
  });
});

describe("a lost payment that never went to a Stripe account", () => {
  // what Stripe has for a plain charge: no transfer, and no application fee at all
  beforeEach(() => {
    delete charge.transfer;
    charge.application_fee_amount = null;
    charge.application_fee = null;
    rows[0].stripeConnectAccountId = null;
  });

  it("comes off what is owed, less Tattoi's fees as the ledger has them", async () => {
    await lost();
    expect(reverse).not.toHaveBeenCalled();
    expect(closing()).toMatchObject({
      amountCents: -19600,
      payoutStatus: "pending",
    });
    // there is no Stripe balance to take it from
    expect(outbox[0].payload.body).toBe(
      "The bank sided with Priya Shah over A$206.80. Your share, A$196.00, is being taken off your earnings in Tattoi."
    );
  });

  it("counts earlier refunds, so the artist is never left owing for them", async () => {
    // half refunded: Stripe gave back no application fee, so no artist fee came back either
    charge.amount_refunded = 10340;
    refundRow(-10000, -340, 0);
    await lost();
    expect(closing()).toMatchObject({ amountCents: -9600 });
  });

  it("owes it again when the dispute is won after all", async () => {
    await lost();
    await deliver("charge.dispute.closed", { status: "won" });
    expect(send).not.toHaveBeenCalled();
    expect(closing()).toMatchObject({
      amountCents: 0,
      payoutStatus: "paid",
      meta: { returned: true },
    });
    expect(
      outbox.filter(o => o.eventType === "push_message")[1].payload.body
    ).toContain("counts towards your earnings again");
  });
});

it("tells the artist in plain words, by push and email, never the client", async () => {
  await opened();
  await lost();
  const push = outbox.filter(o => o.eventType === "push_message");
  expect(push.map(o => o.payload.targetUserId)).toEqual(["artist", "artist"]);
  expect(push[0].payload.body).toBe(
    "Priya Shah has asked their bank for A$206.80 back. A$196.00 of it is your share, and it shows as held until the bank decides. Nothing has been taken from you."
  );
  expect(push[1].payload.body).toBe(
    "The bank sided with Priya Shah over A$206.80. Your share, A$196.00, is being taken back from your Stripe balance."
  );
  expect(
    outbox.filter(o => o.eventType === "email").map(o => o.payload.subject)
  ).toEqual(["Payment disputed", "Dispute lost"]);
});

it("queues the push alone while email is off", async () => {
  vi.stubEnv("RESEND_API_KEY", "");
  await opened();
  expect(outbox.map(o => o.eventType)).toEqual(["push_message"]);
});

it("never works out more than the artist still has", () => {
  const base = {
    chargeCents: 20680,
    feeCents: 1080,
    feeRefundedCents: 0,
    reversedCents: 0,
    lostCents: 20680,
  };
  expect(artistDisputeShare(base)).toBe(19600);
  // a refund that kept Tattoi's fee left the artist with less
  expect(artistDisputeShare({ ...base, reversedCents: 10340 })).toBe(9260);
  expect(artistDisputeShare({ ...base, lostCents: 99999 })).toBe(19600);
  expect(artistDisputeShare({ ...base, lostCents: 0 })).toBe(0);
  expect(artistDisputeShare({ ...base, reversedCents: 20680 })).toBe(0);
});
