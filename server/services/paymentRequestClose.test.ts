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
}));
vi.mock("./core", () => ({
  withDatabaseTransaction: async (run: (tx: unknown) => unknown) =>
    run({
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
  openBalanceIntent,
} from "./paymentRequestClose";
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
