// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const provider = vi.hoisted(() => ({
  checkout: { sessions: { retrieve: vi.fn(), expire: vi.fn() } },
  paymentIntents: { retrieve: vi.fn(), cancel: vi.fn(), search: vi.fn() },
}));
vi.mock("./stripe", () => ({ stripe: provider }));
const sitting = vi.hoisted(() => ({
  row: null as any,
  locked: [] as boolean[],
  writes: [] as unknown[],
  failWrite: false,
  /** When set, the database the lapsed-link job reads and the transaction each sitting runs in. */
  root: null as any,
  tx: null as any,
}));
const offers = vi.hoisted(() => ({ on: false, cancel: vi.fn() }));
vi.mock("./offerAvailability", () => ({ offersEnabled: () => offers.on }));
vi.mock("./offerBalance", () => ({ cancelOfferBalance: offers.cancel }));
vi.mock("./core", () => ({
  getDb: async () => sitting.root,
  withDatabaseTransaction: async (run: (tx: unknown) => unknown) =>
    sitting.tx
      ? sitting.tx(run)
      : run({
          query: { paymentLedger: { findFirst: async () => undefined } },
          select: () => ({
            from: () => ({
              where: () => ({
                for: async (mode: string) => {
                  sitting.locked.push(mode === "update");
                  return sitting.row ? [sitting.row] : [];
                },
              }),
            }),
          }),
          update: () => ({
            set: (values: unknown) => ({
              where: async () => {
                if (sitting.failWrite) throw new Error("database went away");
                sitting.writes.push(values);
              },
            }),
          }),
        }),
}));
import {
  closeOpenPaymentLinks,
  closeOtherPaymentWays,
  expireLapsedPaymentRequests,
  expireLapsedRequests,
  isStripeError,
  LAPSED_BATCH,
  LAPSED_RUN_LIMIT,
  lapsedCloseRefused,
  resetLapsedCursor,
  openBalanceIntent,
  paymentRequestLapsed,
  retirePaymentRequestCheckout,
} from "./paymentRequestClose";
import { TRPCError } from "@trpc/server";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { paidMoreThanOwed } from "../domain/paymentState";
import * as schema from "../../drizzle/schema";

/** A database holding a sitting's pending payment requests and its stored balance payment;
 *  records what is written back. */
function fakeDb(
  pending: {
    id: number;
    stripeCheckoutSessionId: string | null;
    amountCents?: number;
  }[],
  recorded = false,
  openBalancePaymentId: string | null = null
) {
  const updates: unknown[] = [];
  const locked: boolean[] = [];
  const db = {
    query: {
      paymentLedger: {
        findFirst: async () => (recorded ? { id: 1 } : undefined),
      },
    },
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          for: (mode: string) => {
            locked.push(mode === "update");
            return Promise.resolve(
              table === schema.appointments
                ? [{ openBalancePaymentId }]
                : pending
            );
          },
        }),
      }),
    }),
    update: () => ({
      set: (values: unknown) => ({
        where: () => {
          updates.push(values);
          return Promise.resolve();
        },
      }),
    }),
  };
  return { db, updates, locked };
}

beforeEach(() => {
  vi.resetAllMocks();
  offers.on = false;
  sitting.root = null;
  sitting.tx = null;
  resetLapsedCursor();
  provider.paymentIntents.search.mockReturnValue([]);
  // Stripe answers a cancel or expire with the updated object.
  provider.paymentIntents.cancel.mockResolvedValue({ status: "canceled" });
  provider.checkout.sessions.expire.mockResolvedValue({ status: "expired" });
});

describe("closeOpenPaymentLinks", () => {
  it("does nothing when the sitting has no open link", async () => {
    const f = fakeDb([]);
    await expect(closeOpenPaymentLinks(f.db, 7)).resolves.toBe(0);
    expect(f.updates).toEqual([]);
    expect(f.locked).toEqual([true, true]);
  });

  it("cancels a link the client never opened", async () => {
    const f = fakeDb([{ id: 1, stripeCheckoutSessionId: null }]);
    await expect(closeOpenPaymentLinks(f.db, 7)).resolves.toBe(1);
    expect(f.updates).toEqual([{ status: "cancelled" }]);
    expect(provider.checkout.sessions.retrieve).not.toHaveBeenCalled();
  });

  it("expires an open checkout before cancelling the link", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "open",
      payment_status: "unpaid",
    });
    const f = fakeDb([{ id: 1, stripeCheckoutSessionId: "cs_open" }]);
    await expect(closeOpenPaymentLinks(f.db, 7)).resolves.toBe(1);
    expect(provider.checkout.sessions.expire).toHaveBeenCalledWith("cs_open");
    expect(f.updates).toEqual([{ status: "cancelled" }]);
  });

  it("leaves an already expired checkout alone and still cancels the link", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "expired",
      payment_status: "unpaid",
    });
    const f = fakeDb([{ id: 1, stripeCheckoutSessionId: "cs_old" }]);
    await expect(closeOpenPaymentLinks(f.db, 7)).resolves.toBe(1);
    expect(provider.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(f.updates).toEqual([{ status: "cancelled" }]);
  });

  it("refuses when the client has just paid by card", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "complete",
      payment_status: "paid",
    });
    const f = fakeDb([{ id: 1, stripeCheckoutSessionId: "cs_paid" }]);
    await expect(closeOpenPaymentLinks(f.db, 7)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.updates).toEqual([]);
  });

  it("refuses when Stripe will not expire a checkout that completed a moment ago", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "open",
      payment_status: "unpaid",
    });
    provider.checkout.sessions.expire.mockRejectedValue(
      new Error("Only open sessions can be expired")
    );
    const f = fakeDb([{ id: 1, stripeCheckoutSessionId: "cs_race" }]);
    await expect(closeOpenPaymentLinks(f.db, 7)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.updates).toEqual([]);
  });

  it("cancels a payment intent the client has not paid", async () => {
    provider.paymentIntents.retrieve.mockResolvedValue({
      status: "requires_payment_method",
    });
    const f = fakeDb([{ id: 1, stripeCheckoutSessionId: "pi_open" }]);
    await expect(closeOpenPaymentLinks(f.db, 7)).resolves.toBe(1);
    expect(provider.paymentIntents.cancel).toHaveBeenCalledWith("pi_open");
  });

  it.each(["processing", "succeeded", "requires_capture"])(
    "refuses while a payment intent is %s",
    async status => {
      provider.paymentIntents.retrieve.mockResolvedValue({ status });
      const f = fakeDb([{ id: 1, stripeCheckoutSessionId: "pi_busy" }]);
      await expect(closeOpenPaymentLinks(f.db, 7)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect(provider.paymentIntents.cancel).not.toHaveBeenCalled();
      expect(f.updates).toEqual([]);
    }
  );

  it("refuses an unknown payment reference rather than guess", async () => {
    const f = fakeDb([{ id: 1, stripeCheckoutSessionId: "manual_123" }]);
    await expect(closeOpenPaymentLinks(f.db, 7)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.updates).toEqual([]);
  });

  it("closes every link when more than one is open", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "open",
      payment_status: "unpaid",
    });
    const f = fakeDb([
      { id: 1, stripeCheckoutSessionId: "cs_a" },
      { id: 2, stripeCheckoutSessionId: null },
    ]);
    await expect(closeOpenPaymentLinks(f.db, 7)).resolves.toBe(2);
    expect(provider.checkout.sessions.expire).toHaveBeenCalledTimes(1);
    expect(f.updates).toEqual([{ status: "cancelled" }]);
  });
});

describe("closeOpenPaymentLinks and balance links", () => {
  it("cancels the stored balance payment even before Stripe's search can see it", async () => {
    provider.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_stored",
      status: "requires_payment_method",
    });
    const f = fakeDb([], false, "pi_stored");
    await closeOpenPaymentLinks(f.db, 7);
    expect(provider.paymentIntents.cancel).toHaveBeenCalledWith("pi_stored");
    expect(f.updates).toEqual([{ openBalancePaymentId: null }]);
  });

  it("clears a stored payment Stripe no longer has, and lets cash through", async () => {
    provider.paymentIntents.retrieve.mockRejectedValue({
      code: "resource_missing",
    });
    const f = fakeDb([], false, "pi_test_mode");
    await expect(closeOpenPaymentLinks(f.db, 7)).resolves.toBe(0);
    expect(f.updates).toEqual([{ openBalancePaymentId: null }]);
  });

  it("refuses cash while the stored balance payment is going through", async () => {
    provider.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_stored",
      status: "processing",
    });
    const f = fakeDb([], false, "pi_stored");
    await expect(closeOpenPaymentLinks(f.db, 7)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.updates).toEqual([]);
  });

  const balance = (status: string, id = "pi_bal") => ({
    id,
    status,
    metadata: { type: "balance", bookingId: "7" },
  });

  it("searches this sitting's balance payments", async () => {
    await closeOpenPaymentLinks(fakeDb([]).db, 7);
    expect(provider.paymentIntents.search).toHaveBeenCalledWith({
      query: "metadata['bookingId']:'7'",
      limit: 100,
    });
  });

  it("cancels a balance link the client opened but has not paid", async () => {
    provider.paymentIntents.search.mockReturnValue([
      balance("requires_payment_method"),
    ]);
    await expect(closeOpenPaymentLinks(fakeDb([]).db, 7)).resolves.toBe(0);
    expect(provider.paymentIntents.cancel).toHaveBeenCalledWith("pi_bal");
  });

  it("ignores payments that are not balance links, and ones already cancelled", async () => {
    provider.paymentIntents.search.mockReturnValue([
      {
        id: "pi_dep",
        status: "requires_payment_method",
        metadata: { type: "deposit" },
      },
      balance("canceled"),
    ]);
    await closeOpenPaymentLinks(fakeDb([]).db, 7);
    expect(provider.paymentIntents.cancel).not.toHaveBeenCalled();
  });

  it("refuses while a balance payment is processing", async () => {
    provider.paymentIntents.search.mockReturnValue([balance("processing")]);
    const f = fakeDb([{ id: 1, stripeCheckoutSessionId: null }]);
    await expect(closeOpenPaymentLinks(f.db, 7)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.updates).toEqual([]);
  });

  it("refuses when a balance payment succeeded but is not recorded yet", async () => {
    provider.paymentIntents.search.mockReturnValue([balance("succeeded")]);
    await expect(closeOpenPaymentLinks(fakeDb([]).db, 7)).rejects.toMatchObject(
      {
        code: "CONFLICT",
      }
    );
  });

  it("allows cash after a balance payment that is already recorded", async () => {
    provider.paymentIntents.search.mockReturnValue([balance("succeeded")]);
    await expect(closeOpenPaymentLinks(fakeDb([], true).db, 7)).resolves.toBe(
      0
    );
  });
});

describe("paidMoreThanOwed", () => {
  const booking = {
    totalPaidAmountCents: 25000,
    totalExpectedAmountCents: 100000,
  };
  it("is false for an open link paying what is owed", () => {
    expect(paidMoreThanOwed({ status: "pending" }, booking, 75000)).toBe(false);
  });
  it("is true when the link had been closed", () => {
    expect(paidMoreThanOwed({ status: "cancelled" }, booking, 75000)).toBe(
      true
    );
  });
  it("is true when the sitting needed less than was paid", () => {
    const settled = { ...booking, totalPaidAmountCents: 100000 };
    expect(paidMoreThanOwed({ status: "pending" }, settled, 75000)).toBe(true);
  });
  it("is true when the link cannot be found", () => {
    expect(paidMoreThanOwed(undefined, booking, 75000)).toBe(true);
  });
});

describe("openBalanceIntent", () => {
  const made = { clientSecret: "sec_new", paymentIntentId: "pi_new" };
  let create: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    sitting.row = {
      status: "confirmed",
      paymentStatus: "deposit_paid",
      remainingBalanceCents: 30000,
      openBalancePaymentId: null,
    };
    sitting.locked = [];
    sitting.writes = [];
    sitting.failWrite = false;
    create = vi.fn().mockResolvedValue(made);
  });

  it("makes a payment under the sitting's lock and stores it", async () => {
    await expect(openBalanceIntent(7, 30000, 31020, create)).resolves.toEqual(
      made
    );
    expect(sitting.locked).toEqual([true]);
    expect(sitting.writes).toEqual([{ openBalancePaymentId: "pi_new" }]);
    expect(create.mock.calls[0][0]).toMatch(
      /^booking-7-balance-[0-9a-f-]{36}$/
    );
  });

  it("gives every attempt its own Stripe key, so a cancelled payment is never replayed", async () => {
    await openBalanceIntent(7, 30000, 31020, create);
    sitting.writes = [];
    await openBalanceIntent(7, 30000, 31020, create);
    expect(create.mock.calls[0][0]).not.toBe(create.mock.calls[1][0]);
  });

  it("makes nothing when cash was recorded first", async () => {
    sitting.row = {
      ...sitting.row,
      paymentStatus: "fully_paid",
      remainingBalanceCents: 0,
    };
    await expect(
      openBalanceIntent(7, 30000, 31020, create)
    ).resolves.toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("makes nothing when part was paid another way", async () => {
    sitting.row = { ...sitting.row, remainingBalanceCents: 10000 };
    await expect(
      openBalanceIntent(7, 30000, 31020, create)
    ).resolves.toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("reuses the stored payment while it is live and for the same amount", async () => {
    sitting.row = { ...sitting.row, openBalancePaymentId: "pi_old" };
    provider.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_old",
      status: "requires_payment_method",
      amount: 31020,
      client_secret: "sec_old",
    });
    await expect(openBalanceIntent(7, 30000, 31020, create)).resolves.toEqual({
      clientSecret: "sec_old",
      paymentIntentId: "pi_old",
    });
    expect(create).not.toHaveBeenCalled();
    expect(provider.paymentIntents.cancel).not.toHaveBeenCalled();
  });

  it("cancels a stored payment for another amount and makes a new one", async () => {
    sitting.row = { ...sitting.row, openBalancePaymentId: "pi_old" };
    provider.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_old",
      status: "requires_payment_method",
      amount: 36200,
      client_secret: "sec_old",
    });
    await expect(openBalanceIntent(7, 30000, 31020, create)).resolves.toEqual(
      made
    );
    expect(provider.paymentIntents.cancel).toHaveBeenCalledWith("pi_old");
    expect(sitting.writes).toEqual([{ openBalancePaymentId: "pi_new" }]);
  });

  it("makes a new one when the stored payment was cancelled", async () => {
    sitting.row = { ...sitting.row, openBalancePaymentId: "pi_old" };
    provider.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_old",
      status: "canceled",
      amount: 31020,
      client_secret: "sec_old",
    });
    await expect(openBalanceIntent(7, 30000, 31020, create)).resolves.toEqual(
      made
    );
  });

  it("makes a new one when Stripe no longer has the stored payment", async () => {
    sitting.row = { ...sitting.row, openBalancePaymentId: "pi_test_mode" };
    provider.paymentIntents.retrieve.mockRejectedValue({
      code: "resource_missing",
    });
    await expect(openBalanceIntent(7, 30000, 31020, create)).resolves.toEqual(
      made
    );
  });

  it("refuses with a message for the client while the stored payment is going through", async () => {
    sitting.row = { ...sitting.row, openBalancePaymentId: "pi_old" };
    provider.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_old",
      status: "processing",
      amount: 31020,
    });
    await expect(
      openBalanceIntent(7, 30000, 31020, create)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/before paying again/),
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("cancels a payment it made but could not store", async () => {
    sitting.failWrite = true;
    await expect(openBalanceIntent(7, 30000, 31020, create)).rejects.toThrow(
      "database went away"
    );
    expect(provider.paymentIntents.cancel).toHaveBeenCalledWith("pi_new");
  });
});

describe("closeOtherPaymentWays", () => {
  it("cancels the stored balance payment after a link was paid", async () => {
    provider.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_bal",
      status: "requires_payment_method",
    });
    const f = fakeDb([], false, "pi_bal");
    await closeOtherPaymentWays(f.db, 7, "pi_link", 0);
    expect(provider.paymentIntents.cancel).toHaveBeenCalledWith("pi_bal");
    expect(f.updates).toEqual([{ openBalancePaymentId: null }]);
  });

  it("leaves the balance payment alone when it is the one just paid", async () => {
    const f = fakeDb([], false, "pi_bal");
    await closeOtherPaymentWays(f.db, 7, "pi_bal", 0);
    expect(provider.paymentIntents.retrieve).not.toHaveBeenCalled();
    expect(f.updates).toEqual([]);
  });

  it("expires another open payment link after a balance payment", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({ status: "open" });
    const f = fakeDb([
      { id: 3, stripeCheckoutSessionId: "cs_link", amountCents: 20000 },
    ]);
    await closeOtherPaymentWays(f.db, 7, "pi_bal", 0);
    expect(provider.checkout.sessions.expire).toHaveBeenCalledWith("cs_link");
    expect(f.updates).toEqual([{ status: "cancelled" }]);
  });

  it("never throws, so a real payment is still recorded when Stripe fails", async () => {
    provider.paymentIntents.retrieve.mockRejectedValue(
      new Error("Stripe is down")
    );
    provider.checkout.sessions.retrieve.mockRejectedValue(
      new Error("Stripe is down")
    );
    const f = fakeDb(
      [{ id: 3, stripeCheckoutSessionId: "cs_link", amountCents: 20000 }],
      false,
      "pi_bal"
    );
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      closeOtherPaymentWays(f.db, 7, "pi_link", 0)
    ).resolves.toBeUndefined();
    quiet.mockRestore();
  });

  it("keeps a balance payment that has just succeeded, so cash still refuses until it is recorded", async () => {
    provider.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_bal",
      status: "succeeded",
    });
    const f = fakeDb([], false, "pi_bal");
    await closeOtherPaymentWays(f.db, 7, "pi_link", 0);
    expect(provider.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(f.updates).toEqual([]);
  });

  it("leaves a payment link that still fits what is owed", async () => {
    const f = fakeDb([
      { id: 3, stripeCheckoutSessionId: "cs_link", amountCents: 20000 },
    ]);
    await closeOtherPaymentWays(f.db, 7, "pi_bal", 20000);
    expect(provider.checkout.sessions.retrieve).not.toHaveBeenCalled();
    expect(f.updates).toEqual([]);
  });

  it("lets a database error through so the whole webhook rolls back and is retried", async () => {
    const f = fakeDb([], false, "pi_bal");
    f.db.select = () => {
      throw new Error("Deadlock found when trying to get lock");
    };
    await expect(closeOtherPaymentWays(f.db, 7, "pi_link", 0)).rejects.toThrow(
      /Deadlock/
    );
  });
});

const dialect = new MySqlDialect();
const NOW = new Date("2026-12-18T10:00:00Z");
const STORED_NOW = "2026-12-18 10:00:00";
type RequestRow = {
  id: number;
  status: "pending" | "paid" | "expired" | "cancelled";
  stripeCheckoutSessionId: string | null;
  expiresAt: string | null;
};

/**
 * A database holding one sitting's payment requests. Reads are answered the way MySQL would answer
 * the rendered query: pending rows at or before the time the query asks for. Writes are applied
 * only when their WHERE still matches, so a retry shows what really changes.
 */
function lapsedDb(
  rows: RequestRow[],
  options: { activeOffer?: { requestId: number | null } | null } = {}
) {
  const order: string[] = [];
  const reads: { sql: string; params: unknown[] }[] = [];
  const updates: { values: any; sql: string; params: unknown[] }[] = [];
  const db = {
    query: {
      offerBalanceCheckouts: {
        findFirst: async () => options.activeOffer ?? undefined,
      },
    },
    select: () => ({
      from: (table: unknown) => ({
        where: (condition: any) => {
          const query = dialect.sqlToQuery(condition);
          reads.push(query);
          return {
            for: async (mode: string) => {
              if (table === schema.appointments) {
                order.push(`appointment:${mode}`);
                return [{ id: 7 }];
              }
              order.push(`requests:${mode}`);
              const at = query.params.find(
                p => typeof p === "string" && /^\d{4}-\d\d-\d\d /.test(p)
              ) as string;
              return rows.filter(
                r =>
                  r.status === "pending" && !!r.expiresAt && r.expiresAt <= at
              );
            },
          };
        },
      }),
    }),
    update: () => ({
      set: (values: any) => ({
        where: async (condition: any) => {
          const query = dialect.sqlToQuery(condition);
          updates.push({ values, ...query });
          for (const row of rows)
            if (
              query.params.includes(row.id) &&
              (!query.params.includes("pending") || row.status === "pending")
            )
              Object.assign(row, values);
        },
      }),
    }),
  };
  return { db, order, reads, updates, rows };
}

const lapsedRow = (over: Partial<RequestRow> = {}): RequestRow => ({
  id: 1,
  status: "pending",
  stripeCheckoutSessionId: "cs_old",
  expiresAt: "2026-12-18 09:00:00",
  ...over,
});

describe("retirePaymentRequestCheckout", () => {
  it("closes nothing for a link the client never opened", async () => {
    await retirePaymentRequestCheckout({}, { stripeCheckoutSessionId: null });
    expect(provider.checkout.sessions.retrieve).not.toHaveBeenCalled();
  });

  it("refuses with the given words while the intent awaits capture", async () => {
    provider.paymentIntents.retrieve.mockResolvedValue({
      status: "requires_capture",
    });
    await expect(
      retirePaymentRequestCheckout(
        {},
        { stripeCheckoutSessionId: "pi_link" },
        { busy: "Going through.", unknown: "Unknown." }
      )
    ).rejects.toMatchObject({ code: "CONFLICT", message: "Going through." });
    expect(provider.paymentIntents.cancel).not.toHaveBeenCalled();
  });

  it("refuses a reference it did not make", async () => {
    await expect(
      retirePaymentRequestCheckout({}, { stripeCheckoutSessionId: "py_x" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("expireLapsedRequests", () => {
  it("marks a lapsed link expired after expiring its open checkout", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "open",
      payment_status: "unpaid",
    });
    const f = lapsedDb([lapsedRow()]);
    await expect(expireLapsedRequests(f.db, 7, NOW)).resolves.toBe(1);
    expect(f.reads[0].sql).toMatch(/`expiresAt` <= \?/);
    expect(f.reads[0].params).toEqual(
      expect.arrayContaining([7, "pending", STORED_NOW])
    );
    expect(f.order).toEqual(["requests:update"]);
    expect(provider.checkout.sessions.expire).toHaveBeenCalledWith("cs_old");
    expect(f.updates).toHaveLength(1);
    expect(f.updates[0].values).toEqual({ status: "expired" });
    // only while still pending, so a payment recorded meanwhile is never overwritten
    expect(f.updates[0].params).toEqual([1, "pending"]);
    expect(f.rows[0].status).toBe("expired");
  });

  it("refuses while a payment on the lapsed link is completing, and leaves it pending", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "complete",
      payment_status: "paid",
    });
    const f = lapsedDb([lapsedRow()]);
    const refusal = await expireLapsedRequests(f.db, 7, NOW).catch(e => e);
    expect(refusal).toBeInstanceOf(TRPCError);
    expect(refusal.code).toBe("CONFLICT");
    expect(refusal.message).toMatch(/going through/);
    expect(refusal.message).not.toMatch(/cs_|cash/);
    expect(provider.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(f.updates).toEqual([]);
    expect(f.rows[0].status).toBe("pending");
  });

  it("refuses when Stripe will not expire a checkout that completed a moment ago", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "open",
      payment_status: "unpaid",
    });
    provider.checkout.sessions.expire.mockRejectedValue(new Error("complete"));
    const f = lapsedDb([lapsedRow()]);
    await expect(expireLapsedRequests(f.db, 7, NOW)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.rows[0].status).toBe("pending");
  });

  it("leaves a link that is still within its 48 hours untouched", async () => {
    const f = lapsedDb([lapsedRow({ expiresAt: "2026-12-19 09:00:00" })]);
    await expect(expireLapsedRequests(f.db, 7, NOW)).resolves.toBe(0);
    expect(provider.checkout.sessions.retrieve).not.toHaveBeenCalled();
    expect(f.updates).toEqual([]);
    expect(f.rows[0].status).toBe("pending");
  });

  it("closes a link exactly at its expiry", async () => {
    const f = lapsedDb([
      lapsedRow({ expiresAt: STORED_NOW, stripeCheckoutSessionId: null }),
    ]);
    await expect(expireLapsedRequests(f.db, 7, NOW)).resolves.toBe(1);
  });

  it("cancels an unpaid payment intent behind a lapsed link", async () => {
    provider.paymentIntents.retrieve.mockResolvedValue({
      status: "requires_payment_method",
    });
    const f = lapsedDb([lapsedRow({ stripeCheckoutSessionId: "pi_link" })]);
    await expect(expireLapsedRequests(f.db, 7, NOW)).resolves.toBe(1);
    expect(provider.paymentIntents.cancel).toHaveBeenCalledWith("pi_link");
  });

  it("refuses while the intent behind a lapsed link is processing", async () => {
    provider.paymentIntents.retrieve.mockResolvedValue({
      status: "processing",
    });
    const f = lapsedDb([lapsedRow({ stripeCheckoutSessionId: "pi_link" })]);
    await expect(expireLapsedRequests(f.db, 7, NOW)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(f.updates).toEqual([]);
  });

  it("cancels an offer checkout opened for the lapsed link", async () => {
    offers.on = true;
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "expired",
    });
    const f = lapsedDb([lapsedRow()], { activeOffer: { requestId: 1 } });
    await expect(expireLapsedRequests(f.db, 7, NOW)).resolves.toBe(1);
    expect(offers.cancel).toHaveBeenCalledWith(f.db, 7);
    expect(provider.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(f.rows[0].status).toBe("expired");
  });

  it("leaves an offer checkout for another payment alone", async () => {
    offers.on = true;
    const f = lapsedDb([lapsedRow({ stripeCheckoutSessionId: null })], {
      activeOffer: { requestId: null },
    });
    await expect(expireLapsedRequests(f.db, 7, NOW)).resolves.toBe(1);
    expect(offers.cancel).not.toHaveBeenCalled();
  });

  it("does not look for offer checkouts while offers are off", async () => {
    const f = lapsedDb([lapsedRow({ stripeCheckoutSessionId: null })], {
      activeOffer: { requestId: 1 },
    });
    await expect(expireLapsedRequests(f.db, 7, NOW)).resolves.toBe(1);
    expect(offers.cancel).not.toHaveBeenCalled();
  });

  it("keeps the link pending when its offer payment is going through", async () => {
    offers.on = true;
    offers.cancel.mockRejectedValue(
      new TRPCError({
        code: "CONFLICT",
        message:
          "A payment is processing. Wait for confirmation before changing this sitting.",
      })
    );
    const f = lapsedDb([lapsedRow({ stripeCheckoutSessionId: null })], {
      activeOffer: { requestId: 1 },
    });
    await expect(expireLapsedRequests(f.db, 7, NOW)).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/processing/),
    });
    expect(f.updates).toEqual([]);
  });

  it("turns a Stripe failure while cancelling the offer checkout into a calm refusal", async () => {
    offers.on = true;
    offers.cancel.mockRejectedValue(
      Object.assign(new Error("Stripe: rate limited req_123"), {
        type: "StripeRateLimitError",
      })
    );
    const f = lapsedDb([lapsedRow({ stripeCheckoutSessionId: null })], {
      activeOffer: { requestId: 1 },
    });
    const refusal = await expireLapsedRequests(f.db, 7, NOW).catch(e => e);
    expect(refusal).toMatchObject({ code: "CONFLICT" });
    expect(refusal.message).not.toMatch(/req_|Stripe/);
  });

  it("lets a database fault while cancelling the offer checkout through as itself", async () => {
    offers.on = true;
    const fault = new Error("Deadlock found when trying to get lock");
    offers.cancel.mockRejectedValue(fault);
    const f = lapsedDb([lapsedRow({ stripeCheckoutSessionId: null })], {
      activeOffer: { requestId: 1 },
    });
    // not dressed as a refusal, so no caller carries on in a transaction MySQL rolled back
    await expect(expireLapsedRequests(f.db, 7, NOW)).rejects.toBe(fault);
    expect(lapsedCloseRefused(fault)).toBe(false);
    expect(f.updates).toEqual([]);
  });

  it("changes nothing more when run again", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "open",
      payment_status: "unpaid",
    });
    const f = lapsedDb([lapsedRow()]);
    await expireLapsedRequests(f.db, 7, NOW);
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "expired",
    });
    await expect(expireLapsedRequests(f.db, 7, NOW)).resolves.toBe(0);
    expect(provider.checkout.sessions.expire).toHaveBeenCalledTimes(1);
    expect(f.updates).toHaveLength(1);
  });

  it("never overwrites a link a payment closed in the meantime", async () => {
    const f = lapsedDb([lapsedRow({ stripeCheckoutSessionId: null })]);
    // the row is read as pending, then a webhook marks it paid before the write
    const select = f.db.select;
    f.db.select = () => {
      const chain = select();
      return {
        from: (table: unknown) => ({
          where: (condition: any) => ({
            for: async (mode: string) => {
              const rows = await chain.from(table).where(condition).for(mode);
              f.rows[0].status = "paid";
              return rows.map(r => ({ ...r, status: "pending" }));
            },
          }),
        }),
      };
    };
    await expireLapsedRequests(f.db, 7, NOW);
    expect(f.rows[0].status).toBe("paid");
  });
});

describe("expireLapsedPaymentRequests", () => {
  /** The job's database: the sittings with lapsed links, then one transaction per sitting. */
  function job(
    sittings: number[],
    dbs: Record<number, ReturnType<typeof lapsedDb>>
  ) {
    const asked: {
      sql: string;
      params: unknown[];
      order?: string;
      limit?: number;
    }[] = [];
    const queue: number[] = [];
    sitting.root = {
      selectDistinct: () => ({
        from: () => ({
          where: (condition: any) => ({
            orderBy: (order: any) => ({
              limit: async (n: number) => {
                const query = dialect.sqlToQuery(condition);
                asked.push({
                  ...query,
                  order: dialect.sqlToQuery(order).sql,
                  limit: n,
                });
                // as MySQL answers it: past the cursor, in id order, one page
                const after = Number(query.params[query.params.length - 1]);
                const page = [...sittings]
                  .sort((a, b) => a - b)
                  .filter(id => id > after)
                  .slice(0, n);
                queue.push(...page);
                return page.map(appointmentId => ({ appointmentId }));
              },
            }),
          }),
        }),
      }),
    };
    const ran: number[] = [];
    sitting.tx = async (run: (tx: unknown) => unknown) => {
      const id = queue.shift()!;
      ran.push(id);
      return run(dbs[id].db);
    };
    return { asked, ran };
  }

  it("does nothing without a database", async () => {
    await expect(expireLapsedPaymentRequests(NOW)).resolves.toEqual({
      expired: 0,
      failed: 0,
    });
  });

  it("closes each sitting's lapsed links in its own transaction, sitting lock first", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({ status: "open" });
    const a = lapsedDb([lapsedRow({ id: 1 })]);
    const b = lapsedDb([lapsedRow({ id: 2, stripeCheckoutSessionId: null })]);
    const j = job([7, 8], { 7: a, 8: b });
    await expect(expireLapsedPaymentRequests(NOW)).resolves.toEqual({
      expired: 2,
      failed: 0,
    });
    expect(j.asked[0].sql).toMatch(/`status` = \?.*`expiresAt` <= \?/);
    expect(j.asked[0].params).toEqual(["pending", STORED_NOW, 0]);
    expect(j.asked[0].sql).toMatch(/`appointmentId` > \?/);
    expect(j.asked[0].order).toMatch(/`appointmentId` asc/);
    expect(j.asked[0].limit).toBe(LAPSED_BATCH);
    expect(j.ran).toEqual([7, 8]);
    expect(a.order).toEqual(["appointment:update", "requests:update"]);
    expect(a.rows[0].status).toBe("expired");
    expect(b.rows[0].status).toBe("expired");
  });

  it("logs one sitting's Stripe failure, keeps its link pending and closes the rest", async () => {
    provider.checkout.sessions.retrieve.mockImplementation(
      async (id: string) => {
        if (id === "cs_broken") throw new Error("Stripe is down");
        return { status: "open" };
      }
    );
    const a = lapsedDb([
      lapsedRow({ id: 1, stripeCheckoutSessionId: "cs_broken" }),
    ]);
    const b = lapsedDb([lapsedRow({ id: 2 })]);
    job([7, 8], { 7: a, 8: b });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(expireLapsedPaymentRequests(NOW)).resolves.toEqual({
      expired: 1,
      failed: 1,
    });
    expect(quiet).toHaveBeenCalledTimes(1);
    expect(String(quiet.mock.calls[0][0])).toMatch(/sitting 7/);
    quiet.mockRestore();
    expect(a.rows[0].status).toBe("pending");
    expect(b.rows[0].status).toBe("expired");
  });

  it("keeps a link pending while its payment completes, for the webhook to record", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({
      status: "complete",
      payment_status: "paid",
    });
    const a = lapsedDb([lapsedRow()]);
    job([7], { 7: a });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(expireLapsedPaymentRequests(NOW)).resolves.toEqual({
      expired: 0,
      failed: 1,
    });
    quiet.mockRestore();
    expect(a.rows[0].status).toBe("pending");
  });
  it("walks past a full page of sittings that keep refusing to close a later one", async () => {
    // a reference this server did not make refuses every run
    const stuck = Array.from({ length: LAPSED_BATCH }, (_, i) => i + 1);
    const dbs: Record<number, ReturnType<typeof lapsedDb>> = {};
    for (const id of stuck)
      dbs[id] = lapsedDb([lapsedRow({ id, stripeCheckoutSessionId: "py_x" })]);
    dbs[500] = lapsedDb([
      lapsedRow({ id: 500, stripeCheckoutSessionId: null }),
    ]);
    const j = job([...stuck, 500], dbs);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(expireLapsedPaymentRequests(NOW)).resolves.toEqual({
      expired: 1,
      failed: LAPSED_BATCH,
    });
    quiet.mockRestore();
    expect(dbs[500].rows[0].status).toBe("expired");
    expect(dbs[1].rows[0].status).toBe("pending");
    // the second page starts after the last sitting of the first
    expect(j.asked.map(a => a.params[2])).toEqual([0, LAPSED_BATCH]);
  });

  it("stops at its limit and carries on from there next run", async () => {
    const stuck = Array.from({ length: LAPSED_RUN_LIMIT }, (_, i) => i + 1);
    const dbs: Record<number, ReturnType<typeof lapsedDb>> = {};
    for (const id of stuck)
      dbs[id] = lapsedDb([lapsedRow({ id, stripeCheckoutSessionId: "py_x" })]);
    const late = LAPSED_RUN_LIMIT + 1;
    dbs[late] = lapsedDb([
      lapsedRow({ id: late, stripeCheckoutSessionId: null }),
    ]);
    const j = job([...stuck, late], dbs);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(expireLapsedPaymentRequests(NOW)).resolves.toEqual({
      expired: 0,
      failed: LAPSED_RUN_LIMIT,
    });
    expect(dbs[late].rows[0].status).toBe("pending");
    j.ran.length = 0;
    await expect(expireLapsedPaymentRequests(NOW)).resolves.toEqual({
      expired: 1,
      failed: 0,
    });
    quiet.mockRestore();
    expect(j.ran).toEqual([late]);
    expect(dbs[late].rows[0].status).toBe("expired");
    // reached the end, so the run after starts from the first sitting again
    j.ran.length = 0;
    j.asked.length = 0;
    const again = vi.spyOn(console, "error").mockImplementation(() => {});
    await expireLapsedPaymentRequests(NOW);
    again.mockRestore();
    expect(j.asked[0].params[2]).toBe(0);
  });
});

describe("a full balance paid while a smaller link is open", () => {
  it("closes the smaller link once the full amount is in", async () => {
    provider.checkout.sessions.retrieve.mockResolvedValue({ status: "open" });
    const f = fakeDb([
      { id: 3, stripeCheckoutSessionId: "cs_small", amountCents: 5000 },
    ]);
    // nothing is owed after the full balance, so the 50 dollar link can no longer be paid
    await closeOtherPaymentWays(f.db, 7, "pi_full", 0);
    expect(provider.checkout.sessions.expire).toHaveBeenCalledWith("cs_small");
    expect(f.updates).toEqual([{ status: "cancelled" }]);
    // a late payment on the closed link is still recorded, and the artist is told it was more
    expect(
      paidMoreThanOwed(
        { status: "cancelled" },
        { totalPaidAmountCents: 20000, totalExpectedAmountCents: 20000 },
        5000
      )
    ).toBe(true);
  });
});

describe("paymentRequestLapsed", () => {
  it("is true from the stored expiry on, and never for a link without one", () => {
    expect(paymentRequestLapsed({ expiresAt: STORED_NOW }, NOW)).toBe(true);
    expect(
      paymentRequestLapsed({ expiresAt: "2026-12-18 10:00:01" }, NOW)
    ).toBe(false);
    expect(paymentRequestLapsed({ expiresAt: null }, NOW)).toBe(false);
    expect(paymentRequestLapsed({ expiresAt: "not a time" }, NOW)).toBe(false);
  });
});

describe("isStripeError and lapsedCloseRefused", () => {
  it("tells Stripe's errors and refusals from database faults", () => {
    const stripeError = Object.assign(new Error("timed out"), {
      type: "StripeConnectionError",
    });
    expect(isStripeError(stripeError)).toBe(true);
    expect(lapsedCloseRefused(stripeError)).toBe(true);
    expect(lapsedCloseRefused(new TRPCError({ code: "CONFLICT" }))).toBe(true);
    expect(isStripeError(new Error("ER_LOCK_DEADLOCK"))).toBe(false);
    expect(lapsedCloseRefused(new Error("ER_LOCK_DEADLOCK"))).toBe(false);
    expect(lapsedCloseRefused(null)).toBe(false);
  });
});
