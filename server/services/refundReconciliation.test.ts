// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { reconcileChargeRefund } from "./refundReconciliation";
import { appointments } from "../../drizzle/schema";
function fixture() {
  const rows: any[] = [];
  let booking = {
    id: 1,
    totalPaidAmountCents: 10000,
    totalExpectedAmountCents: 30000,
  };
  const update = vi.fn((data: any) => {
    Object.assign(booking, data);
    return { where: async () => undefined };
  });
  const insert = vi.fn(async (row: any) => {
    rows.push(row);
  });
  const db = {
    query: {
      paymentLedger: {
        findFirst: async () => ({
          artistId: "artist",
          clientId: "client",
          bookingId: 1,
          amountCents: 10000,
          platformFeeCents: 200,
          artistFeeCents: 100,
          transactionType: "deposit",
          paymentMethod: "card",
        }),
      },
      sessionPlans: { findFirst: async () => null },
    },
    select: () => ({
      from: (table: unknown) => ({
        where: () =>
          table === appointments
            ? { for: async () => [booking] }
            : Promise.resolve(rows),
      }),
    }),
    update: () => ({ set: update }),
    insert: () => ({ values: insert }),
  };
  return { db: db as any, rows, booking, update, insert };
}
const charge = (amount: number) =>
  ({
    id: "ch_test",
    payment_intent: "pi_test",
    amount_refunded: amount,
  }) as any;
describe("cumulative refund reconciliation", () => {
  it("records a later fee-only refund without reducing the booking twice", async () => {
    const f = fixture();
    await reconcileChargeRefund(f.db, charge(10000));
    expect(f.booking.totalPaidAmountCents).toBe(0);
    await reconcileChargeRefund(f.db, charge(10200));
    expect(f.rows.map(r => [r.amountCents, r.platformFeeCents])).toEqual([
      [-10000, 0],
      [0, -200],
    ]);
    expect(f.update).toHaveBeenCalledTimes(1);
  });
  it("records confirmed artist-fee reversals once even when fee notification arrives later", async () => {
    const f = fixture();
    await reconcileChargeRefund(f.db, charge(10200), 0);
    expect(f.rows[0].artistFeeCents).toBe(0);
    await reconcileChargeRefund(f.db, charge(10200), 150);
    expect(f.rows[1]).toMatchObject({ amountCents: 0, artistFeeCents: -50 });
    await reconcileChargeRefund(f.db, charge(10200), 300);
    expect(f.rows[2]).toMatchObject({ amountCents: 0, artistFeeCents: -50 });
    await reconcileChargeRefund(f.db, charge(10200), 150);
    await reconcileChargeRefund(f.db, charge(10200), 300);
    expect(f.rows).toHaveLength(3);
    expect(f.update).toHaveBeenCalledTimes(1);
  });
  it("ignores repeated and out-of-order cumulative totals", async () => {
    const f = fixture();
    await reconcileChargeRefund(f.db, charge(7000));
    await reconcileChargeRefund(f.db, charge(2000));
    await reconcileChargeRefund(f.db, charge(7000));
    expect(f.rows).toHaveLength(1);
    expect(f.booking.totalPaidAmountCents).toBe(3000);
    expect(f.booking).toMatchObject({ remainingBalanceCents: 27000 });
  });
});

describe("the refund of a deposit that booked nothing", () => {
  it("writes only the refund ledger row: no sitting to change", async () => {
    const { memoryDb } = await import("./testing/memoryDb");
    const m = memoryDb({
      payment_ledger: [
        {
          id: 1,
          bookingId: null,
          artistId: "artist",
          clientId: "ben",
          transactionType: "deposit",
          amountCents: 20000,
          platformFeeCents: 400,
          artistFeeCents: 0,
          stripePaymentId: "pi_9",
          paymentMethod: "card",
          metadata: JSON.stringify({ unfulfilled: true, reason: "slot_taken" }),
        },
      ],
      sessionPlans: [
        { id: 9, artistId: "artist", clientId: "ben", status: "refunded", stripeSessionId: "pi_9" },
      ],
      sessionPlanItems: [
        { id: 2, sessionPlanId: 9, depositCents: 20000, appointmentId: null },
      ],
      appointments: [{ id: 70, artistId: "artist", totalPaidAmountCents: 20000 }],
    });
    const refund = {
      id: "ch_pi_9",
      payment_intent: "pi_9",
      amount: 20400,
      amount_refunded: 20400,
    } as any;
    await reconcileChargeRefund(m.db, refund, 400);
    // a second notification of the same refund adds nothing
    await reconcileChargeRefund(m.db, refund, 400);
    expect(m.log.filter(l => l.op === "update")).toEqual([]);
    const refunds = m.tables.payment_ledger.filter(
      r => r.transactionType === "refund"
    );
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      bookingId: null,
      amountCents: -20000,
      platformFeeCents: -400,
      stripePaymentId: "pi_9",
    });
    expect(m.tables.appointments[0].totalPaidAmountCents).toBe(20000);
  });
});
