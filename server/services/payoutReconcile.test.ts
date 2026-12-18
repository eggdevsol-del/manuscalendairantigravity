// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq, is, SQL } from "drizzle-orm";
import { artistSettings, paymentLedger } from "../../drizzle/schema";
import { createLedgerDb } from "../routers/payouts-ledger.testkit";

const m = vi.hoisted(() => ({
  db: null as any,
  stripe: {
    payouts: { retrieve: vi.fn() },
    balanceTransactions: { list: vi.fn() },
    transfers: { retrieve: vi.fn() },
    charges: { retrieve: vi.fn() },
  },
}));
vi.mock("./stripe", () => ({ stripe: m.stripe }));
vi.mock("./core", () => ({
  getDb: async () => m.db,
  withDatabaseTransaction: async (run: (db: unknown) => unknown) => run(m.db),
}));

import { reconcilePayout } from "./payoutReconcile";

const ARRIVAL = Date.UTC(2026, 11, 18) / 1000; // Fri 18 Dec, as Stripe sends it
const ARRIVAL_STAMP = "2026-12-18 00:00:00";

let ledger: any[];
let settings: any[];
let locks: string[];
let writes: number;

/** The payouts test kit's in-memory MySQL, with the row lock and UPDATE this job uses. */
function mount() {
  const kit = createLedgerDb({
    tables: [
      { table: paymentLedger, rows: ledger },
      { table: artistSettings, rows: settings },
    ],
  });
  const select = (fields: Record<string, unknown>) => {
    const builder = kit.db.select(fields) as any;
    builder.for = (mode: string) => {
      locks.push(mode);
      return builder;
    };
    return builder;
  };
  m.db = {
    select,
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: async (condition: unknown) => {
          expect(table).toBe(paymentLedger);
          writes++;
          const hits: { id: number }[] = await kit.db
            .select({ id: paymentLedger.id })
            .from(paymentLedger)
            .where(condition as SQL);
          for (const { id } of hits) {
            const row = ledger.find(r => r.id === id);
            const next: Record<string, unknown> = {};
            for (const [key, value] of Object.entries(values))
              next[key] = is(value, SQL)
                ? (
                    await kit.db
                      .select({ v: value })
                      .from(paymentLedger)
                      .where(eq(paymentLedger.id, id))
                  )[0].v
                : value;
            Object.assign(row, next);
          }
        },
      }),
    }),
  };
}

const row = (id: number, o: Record<string, unknown> = {}) => ({
  id,
  artistId: "me",
  clientId: "c1",
  transactionType: "deposit",
  amountCents: 10000,
  platformFeeCents: 340,
  artistFeeCents: 200,
  stripePaymentId: `pi_${id}`,
  stripeConnectAccountId: "acct_me",
  payoutStatus: "pending",
  paymentMethod: "card",
  metadata: null,
  createdAt: "2026-12-10 10:00:00",
  stripePayoutId: null,
  payoutArrivalDate: null,
  payoutPaidAt: null,
  ...o,
});

const payout = (o: Record<string, unknown> = {}) => ({
  id: "po_1",
  object: "payout",
  automatic: true,
  status: "in_transit",
  arrival_date: ARRIVAL,
  reconciliation_status: "completed",
  ...o,
});
const listing = (txns: unknown[]) => ({
  async *[Symbol.asyncIterator]() {
    yield* txns;
  },
});

/** Payout po_1 on acct_me carries pi_1 (expanded py_), pi_2 (py_ by id) and one foreign transfer. */
function stripeCarries() {
  m.stripe.payouts.retrieve.mockResolvedValue(payout());
  m.stripe.balanceTransactions.list.mockImplementation(() =>
    listing([
      { type: "payout", source: "po_1" },
      { type: "payment", source: { id: "py_1", source_transfer: "tr_1" } },
      { type: "payment", source: "py_2" },
      { type: "payment", source: { id: "py_9", source_transfer: "tr_9" } },
      { type: "payment_refund", source: { id: "pyr_1" } },
    ])
  );
  m.stripe.transfers.retrieve.mockImplementation(async (id: string) =>
    id === "tr_1"
      ? {
          destination: "acct_me",
          source_transaction: {
            object: "charge",
            id: "ch_1",
            payment_intent: "pi_1",
          },
        }
      : id === "tr_2"
        ? { destination: "acct_me", source_transaction: "ch_2" }
        : // a transfer to someone else's account is never followed
          {
            destination: "acct_other",
            source_transaction: {
              object: "charge",
              id: "ch_9",
              payment_intent: "pi_3",
            },
          }
  );
  m.stripe.charges.retrieve.mockImplementation(async (id: string) =>
    id === "py_2"
      ? { id: "py_2", source_transfer: "tr_2" }
      : id === "ch_2"
        ? { id: "ch_2", payment_intent: "pi_2" }
        : null
  );
}

const linkOf = (id: number) => {
  const r = ledger.find(x => x.id === id)!;
  return [r.stripePayoutId, r.payoutArrivalDate, r.payoutPaidAt];
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  locks = [];
  writes = 0;
  settings = [
    { userId: "me", stripeConnectAccountId: "acct_me" },
    { userId: "other", stripeConnectAccountId: "acct_other" },
  ];
  ledger = [
    row(1),
    row(2, { transactionType: "balance" }),
    // another artist's row with the very same PaymentIntent
    row(3, {
      artistId: "other",
      stripePaymentId: "pi_1",
      stripeConnectAccountId: "acct_other",
    }),
    // the refund of pi_1 is not a payment the payout carried
    row(4, { transactionType: "refund", stripePaymentId: "pi_1" }),
    // a payment this payout does not carry
    row(5, { stripePaymentId: "pi_5" }),
    // taken through an earlier Connect account
    row(6, { stripePaymentId: "pi_2", stripeConnectAccountId: "acct_old" }),
    // a shop order is not linked (only sittings' deposits and balances are)
    row(7, { transactionType: "store_order", stripePaymentId: "pi_2" }),
  ];
  stripeCarries();
  mount();
});

describe("reconcilePayout", () => {
  it("follows payment, transfer and charge to link only this artist's own card rows", async () => {
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "linked",
      paymentIntents: 2,
    });
    expect(linkOf(1)).toEqual(["po_1", ARRIVAL_STAMP, null]);
    expect(linkOf(2)).toEqual(["po_1", ARRIVAL_STAMP, null]);
    for (const id of [3, 4, 5, 6, 7])
      expect(linkOf(id)).toEqual([null, null, null]);
    expect(m.stripe.payouts.retrieve).toHaveBeenNthCalledWith(
      1,
      "po_1",
      undefined,
      { stripeAccount: "acct_me" }
    );
    // the read made under the artist's row lock is short and never retried by the SDK, so a slow
    // Stripe cannot hold the artist's own settings saves past MySQL's lock wait
    expect(m.stripe.payouts.retrieve).toHaveBeenNthCalledWith(
      2,
      "po_1",
      undefined,
      { stripeAccount: "acct_me", timeout: 8000, maxNetworkRetries: 0 }
    );
    expect(m.stripe.balanceTransactions.list).toHaveBeenCalledWith(
      { payout: "po_1", limit: 100, expand: ["data.source"] },
      { stripeAccount: "acct_me" }
    );
    // the connected account's payment is read on that account; the transfer and charge on the platform
    expect(m.stripe.charges.retrieve).toHaveBeenCalledWith("py_2", undefined, {
      stripeAccount: "acct_me",
    });
    expect(m.stripe.charges.retrieve).toHaveBeenCalledWith("ch_2");
    expect(locks).toEqual(["update"]);
  });

  it("leaves another artist's identical PaymentIntent untouched, even on a payout of theirs", async () => {
    ledger.push(row(8, { artistId: "other", stripePaymentId: "pi_2" }));
    mount();
    await reconcilePayout(m.db, "acct_me", "po_1");
    expect(linkOf(3)).toEqual([null, null, null]);
    expect(linkOf(8)).toEqual([null, null, null]);
  });

  it("looks each transfer and charge up once per run", async () => {
    m.stripe.balanceTransactions.list.mockImplementation(() =>
      listing([
        { type: "payment", source: { id: "py_1", source_transfer: "tr_2" } },
        { type: "payment", source: { id: "py_1b", source_transfer: "tr_2" } },
      ])
    );
    await reconcilePayout(m.db, "acct_me", "po_1");
    expect(m.stripe.transfers.retrieve).toHaveBeenCalledTimes(1);
    expect(m.stripe.charges.retrieve).toHaveBeenCalledTimes(1);
  });

  it("sets payoutPaidAt once the payout is paid, and keeps it on a rerun", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T03:00:00Z"));
    await reconcilePayout(m.db, "acct_me", "po_1");
    expect(linkOf(1)[2]).toBeNull();
    m.stripe.payouts.retrieve.mockResolvedValue(payout({ status: "paid" }));
    await reconcilePayout(m.db, "acct_me", "po_1");
    expect(linkOf(1)).toEqual(["po_1", ARRIVAL_STAMP, "2026-12-18 03:00:00"]);
    vi.setSystemTime(new Date("2026-12-19T09:00:00Z"));
    await reconcilePayout(m.db, "acct_me", "po_1");
    expect(linkOf(1)[2]).toBe("2026-12-18 03:00:00");
    expect(linkOf(2)[2]).toBe("2026-12-18 03:00:00");
  });

  it("is a no-op when run again", async () => {
    await reconcilePayout(m.db, "acct_me", "po_1");
    const once = JSON.stringify(ledger);
    await reconcilePayout(m.db, "acct_me", "po_1");
    expect(JSON.stringify(ledger)).toBe(once);
  });

  it("follows a new arrival date Stripe gives the payout", async () => {
    await reconcilePayout(m.db, "acct_me", "po_1");
    m.stripe.payouts.retrieve.mockResolvedValue(
      payout({ arrival_date: ARRIVAL + 3 * 86400 })
    );
    await reconcilePayout(m.db, "acct_me", "po_1");
    expect(linkOf(1)[1]).toBe("2026-12-21 00:00:00");
  });

  it("clears the links of a failed or cancelled payout, and reads no transactions", async () => {
    for (const status of ["failed", "canceled"]) {
      ledger[0].stripePayoutId = "po_1";
      ledger[0].payoutArrivalDate = ARRIVAL_STAMP;
      ledger[0].payoutPaidAt = "2026-12-18 03:00:00";
      ledger[2].stripePayoutId = "po_1"; // another artist's row is not this artist's to clear
      ledger[4].stripePayoutId = "po_2"; // a different payout keeps its link
      m.stripe.payouts.retrieve.mockResolvedValue(payout({ status }));
      await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
        outcome: "cleared",
      });
      expect(linkOf(1)).toEqual([null, null, null]);
      expect(linkOf(3)[0]).toBe("po_1");
      expect(linkOf(5)[0]).toBe("po_2");
    }
    expect(m.stripe.balanceTransactions.list).not.toHaveBeenCalled();
    expect(locks).toEqual(["update", "update"]);
  });

  it("skips a manual payout and writes nothing", async () => {
    m.stripe.payouts.retrieve.mockResolvedValue(payout({ automatic: false }));
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "manual",
    });
    expect(m.stripe.balanceTransactions.list).not.toHaveBeenCalled();
    expect(writes).toBe(0);
  });

  it("never moves a row already linked to a different payout", async () => {
    ledger[0].stripePayoutId = "po_0";
    ledger[0].payoutArrivalDate = "2026-12-11 00:00:00";
    await reconcilePayout(m.db, "acct_me", "po_1");
    expect(linkOf(1)).toEqual(["po_0", "2026-12-11 00:00:00", null]);
    expect(linkOf(2)[0]).toBe("po_1");
  });

  it("unlinks a row the payout no longer carries", async () => {
    ledger[4].stripePayoutId = "po_1";
    ledger[4].payoutArrivalDate = ARRIVAL_STAMP;
    await reconcilePayout(m.db, "acct_me", "po_1");
    expect(linkOf(5)).toEqual([null, null, null]);
    expect(linkOf(1)[0]).toBe("po_1");
  });

  it("lets a failure read under the lock win over the status read before it", async () => {
    m.stripe.payouts.retrieve
      .mockResolvedValueOnce(payout())
      .mockResolvedValueOnce(payout({ status: "failed" }));
    ledger[0].stripePayoutId = "po_1";
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "cleared",
    });
    expect(linkOf(1)).toEqual([null, null, null]);
    expect(linkOf(2)).toEqual([null, null, null]);
  });

  it("writes nothing when the artist changed Connect account while Stripe was read", async () => {
    m.stripe.payouts.retrieve.mockImplementation(async () => {
      settings[0].stripeConnectAccountId = "acct_new";
      return payout();
    });
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "account_changed",
    });
    expect(writes).toBe(0);
  });

  it("does nothing for an account no artist holds, or one two artists claim", async () => {
    await expect(reconcilePayout(m.db, "acct_gone", "po_1")).resolves.toEqual({
      outcome: "no_artist",
    });
    settings.push({ userId: "twin", stripeConnectAccountId: "acct_me" });
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "no_artist",
    });
    expect(m.stripe.payouts.retrieve).not.toHaveBeenCalled();
    expect(writes).toBe(0);
  });

  it("throws on a Stripe error so the outbox retries, having written nothing", async () => {
    m.stripe.transfers.retrieve.mockRejectedValue(new Error("rate limited"));
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).rejects.toThrow(
      "rate limited"
    );
    expect(writes).toBe(0);
    expect(locks).toEqual([]);
  });

  it("refuses a job without a Connect account or payout", async () => {
    await expect(reconcilePayout(m.db, "", "po_1")).rejects.toThrow();
    await expect(reconcilePayout(m.db, "acct_me", "tr_1")).rejects.toThrow();
    expect(m.stripe.payouts.retrieve).not.toHaveBeenCalled();
  });

  it("links nothing when no payment resolves, and clears stale links to the payout", async () => {
    m.stripe.balanceTransactions.list.mockImplementation(() =>
      listing([
        { type: "payment", source: { id: "py_x", source_transfer: null } },
      ])
    );
    ledger[0].stripePayoutId = "po_1";
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "linked",
      paymentIntents: 0,
    });
    expect(ledger.every(r => r.stripePayoutId === null)).toBe(true);
  });
});

describe("reconcilePayout while Stripe is still reconciling the payout", () => {
  it("writes nothing and reads no transactions from a list that may be partial", async () => {
    // a row this payout does not carry stays linked: even the unlink waits for the full list
    ledger[4].stripePayoutId = "po_1";
    ledger[4].payoutArrivalDate = ARRIVAL_STAMP;
    m.stripe.payouts.retrieve.mockResolvedValue(
      payout({ reconciliation_status: "in_progress" })
    );
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "reconciling",
    });
    expect(m.stripe.balanceTransactions.list).not.toHaveBeenCalled();
    expect(writes).toBe(0);
    expect(locks).toEqual([]);
    expect(linkOf(5)).toEqual(["po_1", ARRIVAL_STAMP, null]);
  });

  it("links every payment once reconciliation is complete", async () => {
    m.stripe.payouts.retrieve.mockResolvedValue(
      payout({ reconciliation_status: "in_progress" })
    );
    await reconcilePayout(m.db, "acct_me", "po_1");
    expect(linkOf(1)[0]).toBeNull();
    m.stripe.payouts.retrieve.mockResolvedValue(payout());
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "linked",
      paymentIntents: 2,
    });
    expect(linkOf(1)).toEqual(["po_1", ARRIVAL_STAMP, null]);
    expect(linkOf(2)).toEqual(["po_1", ARRIVAL_STAMP, null]);
  });

  it("writes nothing when the read under the lock is not yet reconciled", async () => {
    m.stripe.payouts.retrieve
      .mockResolvedValueOnce(payout())
      .mockResolvedValueOnce(payout({ reconciliation_status: "in_progress" }));
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "reconciling",
    });
    expect(writes).toBe(0);
  });
});

describe("reconcilePayout for a failed payout whose account the artist no longer holds", () => {
  const linkedToPo1 = () => {
    for (const r of [ledger[0], ledger[1]]) {
      r.stripePayoutId = "po_1";
      r.payoutArrivalDate = ARRIVAL_STAMP;
      r.payoutPaidAt = "2026-12-18 03:00:00";
    }
  };

  it("clears the links after the artist reconnected another account", async () => {
    linkedToPo1();
    settings[0].stripeConnectAccountId = "acct_new";
    m.stripe.payouts.retrieve.mockResolvedValue(payout({ status: "failed" }));
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "cleared",
    });
    expect(linkOf(1)).toEqual([null, null, null]);
    expect(linkOf(2)).toEqual([null, null, null]);
    expect(locks).toEqual(["update"]);
  });

  it("clears the links after the account was removed from the artist", async () => {
    linkedToPo1();
    settings[0].stripeConnectAccountId = null;
    m.stripe.payouts.retrieve.mockResolvedValue(payout({ status: "canceled" }));
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "cleared",
    });
    expect(linkOf(1)).toEqual([null, null, null]);
    expect(linkOf(2)).toEqual([null, null, null]);
  });

  it("links nothing for an account no artist holds when the payout did not fail", async () => {
    linkedToPo1();
    settings[0].stripeConnectAccountId = "acct_new";
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "no_artist",
    });
    expect(writes).toBe(0);
    expect(m.stripe.balanceTransactions.list).not.toHaveBeenCalled();
  });
});

describe("reconcilePayout after a payout failed and the next one returned its money", () => {
  // po_1 carried pi_1 and pi_2 and failed; po_2 carries one payout_failure transaction for it
  beforeEach(() => {
    m.stripe.payouts.retrieve.mockImplementation(async (id: string) =>
      id === "po_1"
        ? payout({ status: "failed" })
        : payout({ id, status: "paid", arrival_date: ARRIVAL + 7 * 86400 })
    );
    const carried = [
      { type: "payment", source: { id: "py_1", source_transfer: "tr_1" } },
      { type: "payment", source: "py_2" },
    ];
    m.stripe.balanceTransactions.list.mockImplementation(
      ({ payout: id }: { payout: string }) =>
        listing(
          id === "po_1"
            ? carried
            : id === "po_2"
              ? [
                  { type: "payout", source: "po_2" },
                  // Stripe expands the source to the failed payout
                  {
                    type: "payout_failure",
                    source: { id: "po_1", object: "payout" },
                  },
                ]
              : []
        )
    );
  });
  const NEXT_STAMP = "2026-12-25 00:00:00";

  it("links the returned payments to the next payout when the failure was processed first", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T02:00:00Z"));
    for (const r of [ledger[0], ledger[1]]) {
      r.stripePayoutId = "po_1";
      r.payoutArrivalDate = ARRIVAL_STAMP;
    }
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "cleared",
    });
    expect(linkOf(1)).toEqual([null, null, null]);
    await expect(reconcilePayout(m.db, "acct_me", "po_2")).resolves.toEqual({
      outcome: "linked",
      paymentIntents: 2,
    });
    expect(m.stripe.balanceTransactions.list).toHaveBeenCalledWith(
      { payout: "po_1", limit: 100, expand: ["data.source"] },
      { stripeAccount: "acct_me" }
    );
    expect(linkOf(1)).toEqual(["po_2", NEXT_STAMP, "2026-12-25 02:00:00"]);
    expect(linkOf(2)).toEqual(["po_2", NEXT_STAMP, "2026-12-25 02:00:00"]);
    for (const id of [3, 4, 5, 6, 7])
      expect(linkOf(id)).toEqual([null, null, null]);
  });

  it("moves rows still linked to the failed payout when the next payout is processed first", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T02:00:00Z"));
    // po_1 was paid before it bounced, so its rows carry its paid time
    for (const r of [ledger[0], ledger[1]]) {
      r.stripePayoutId = "po_1";
      r.payoutArrivalDate = ARRIVAL_STAMP;
      r.payoutPaidAt = "2026-12-18 03:00:00";
    }
    await reconcilePayout(m.db, "acct_me", "po_2");
    // the new payout's own paid time, never the bounced one's
    expect(linkOf(1)).toEqual(["po_2", NEXT_STAMP, "2026-12-25 02:00:00"]);
    expect(linkOf(2)).toEqual(["po_2", NEXT_STAMP, "2026-12-25 02:00:00"]);
    // the failure job, arriving late, leaves them on the payout that paid them
    await expect(reconcilePayout(m.db, "acct_me", "po_1")).resolves.toEqual({
      outcome: "cleared",
    });
    expect(linkOf(1)[0]).toBe("po_2");
    expect(linkOf(2)[0]).toBe("po_2");
  });

  it("never moves a row linked to a payout that did not fail", async () => {
    ledger[0].stripePayoutId = "po_0";
    ledger[0].payoutArrivalDate = "2026-12-11 00:00:00";
    await reconcilePayout(m.db, "acct_me", "po_2");
    expect(linkOf(1)).toEqual(["po_0", "2026-12-11 00:00:00", null]);
    expect(linkOf(2)[0]).toBe("po_2");
  });

  it("follows each failed payout once, however the failures point at each other", async () => {
    m.stripe.balanceTransactions.list.mockImplementation(
      ({ payout: id }: { payout: string }) =>
        listing([
          { type: "payout_cancel", source: id === "po_2" ? "po_1" : "po_2" },
          { type: "payout_failure", source: id },
          { type: "payout_failure", source: "tr_not_a_payout" },
        ])
    );
    await expect(reconcilePayout(m.db, "acct_me", "po_2")).resolves.toEqual({
      outcome: "linked",
      paymentIntents: 0,
    });
    expect(m.stripe.balanceTransactions.list).toHaveBeenCalledTimes(2);
  });

  it("stops following failed payouts past a small depth", async () => {
    // po_9 carries po_8's failure, which carried po_7's, and so on
    m.stripe.payouts.retrieve.mockResolvedValue(payout({ id: "po_9" }));
    m.stripe.balanceTransactions.list.mockImplementation(
      ({ payout: id }: { payout: string }) =>
        listing([
          { type: "payout_failure", source: `po_${Number(id.slice(3)) - 1}` },
        ])
    );
    await reconcilePayout(m.db, "acct_me", "po_9");
    expect(
      m.stripe.balanceTransactions.list.mock.calls.map(c => c[0].payout)
    ).toEqual(["po_9", "po_8", "po_7", "po_6"]);
  });
});
