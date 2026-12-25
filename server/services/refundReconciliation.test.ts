// @vitest-environment node
import { beforeEach, describe, it, expect, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "../../drizzle/schema";

/* The charge's refunds as Stripe lists them (oldest first here; Stripe answers newest first). */
const stripeRefunds = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("./stripe", () => ({
  stripe: {
    refunds: {
      list: async () => ({ data: [...stripeRefunds].reverse(), has_more: false }),
    },
  },
}));

import {
  cancelRefundBases,
  reconcileChargeRefund,
  splitRefundBySitting,
} from "./refundReconciliation";
import { baseOfRefund, sittingRefundShare, sittingRefundsSoFar } from "../domain/refunds";
import { memoryDb } from "./testing/memoryDb";
import { fakeDatabase, type FakeDatabase } from "./whereTestKit";

beforeEach(() => {
  stripeRefunds.length = 0;
});

/* A deposit of A$100 for one sitting (booking fee A$2, plan fee A$1), and a plan deposit of A$100 paid
   for two sittings: sitting 5 (A$40) and sitting 6 (A$60). */

const single = () =>
  fakeDatabase(
    {
      payment_ledger: [
        {
          id: 1,
          artistId: "artist",
          clientId: "client",
          bookingId: 1,
          amountCents: 10000,
          platformFeeCents: 200,
          artistFeeCents: 100,
          transactionType: "deposit",
          stripePaymentId: "pi_test",
          paymentMethod: "card",
        },
      ],
      appointments: [
        { id: 1, totalPaidAmountCents: 10000, totalExpectedAmountCents: 30000 },
      ],
      sessionPlans: [],
      sessionPlanItems: [],
      refund_targets: [],
    },
    schema
  );

const plan = (targets: Record<string, unknown>[] = []) =>
  fakeDatabase(
    {
      payment_ledger: [
        {
          id: 1,
          artistId: "artist",
          clientId: "client",
          bookingId: null,
          amountCents: 10000,
          platformFeeCents: 200,
          artistFeeCents: 100,
          transactionType: "deposit",
          stripePaymentId: "pi_plan",
          paymentMethod: "card",
        },
      ],
      appointments: [
        { id: 5, totalPaidAmountCents: 4000, totalExpectedAmountCents: 20000 },
        { id: 6, totalPaidAmountCents: 6000, totalExpectedAmountCents: 30000 },
      ],
      sessionPlans: [{ id: 9, artistId: "artist", stripeSessionId: "pi_plan" }],
      sessionPlanItems: [
        { id: 1, sessionPlanId: 9, appointmentId: 5, depositCents: 4000 },
        { id: 2, sessionPlanId: 9, appointmentId: 6, depositCents: 6000 },
      ],
      refund_targets: targets,
    },
    schema
  );

const charge = (amount: number, paymentIntent = "pi_test") =>
  ({
    id: paymentIntent === "pi_test" ? "ch_test" : "ch_plan",
    payment_intent: paymentIntent,
    amount: 10200,
    amount_refunded: amount,
  }) as any;
const planCharge = (amount: number) => charge(amount, "pi_plan");

const refunds = (f: FakeDatabase) =>
  f.tables.payment_ledger.filter(r => r.transactionType === "refund");
const paid = (f: FakeDatabase, id: number) =>
  f.tables.appointments.find(a => a.id === id)?.totalPaidAmountCents;
const allocations = (row: Record<string, unknown>) =>
  JSON.parse(String(row.metadata)).allocations;
const target = (o: Record<string, unknown> = {}) => ({
  id: 1,
  chargeId: "ch_plan",
  idempotencyKey: "cancel-refund:6:ch_plan:0:none",
  stripeRefundId: "re_1",
  appointmentId: 6,
  amountCents: 6000,
  appliedCents: 0,
  ...o,
});

describe("cumulative refund reconciliation", () => {
  it("records a full refund as before: the whole base off the sitting, the whole fee as fee", async () => {
    const f = single();
    await reconcileChargeRefund(f.db, charge(10200), 300);
    expect(refunds(f).map(r => [r.amountCents, r.platformFeeCents])).toEqual([
      [-10000, -200],
    ]);
    expect(paid(f, 1)).toBe(0);
    expect(f.tables.appointments[0]).toMatchObject({
      remainingBalanceCents: 30000,
      paymentStatus: "refunded",
      depositPaid: 0,
    });
    expect(allocations(refunds(f)[0])).toEqual([
      { appointmentId: 1, cents: 10000 },
    ]);
  });

  it("splits a partial refund into base and fee in proportion, then records the rest once", async () => {
    const f = single();
    await reconcileChargeRefund(f.db, charge(10000));
    // 10000 of 10200 refunded: 9804 of it is base, 196 booking fee
    expect(paid(f, 1)).toBe(196);
    await reconcileChargeRefund(f.db, charge(10200));
    expect(refunds(f).map(r => [r.amountCents, r.platformFeeCents])).toEqual([
      [-9804, -196],
      [-196, -4],
    ]);
    expect(paid(f, 1)).toBe(0);
  });

  it("records confirmed artist-fee reversals once even when fee notification arrives later", async () => {
    const f = single();
    await reconcileChargeRefund(f.db, charge(10200), 0);
    expect(refunds(f)[0].artistFeeCents).toBe(0);
    await reconcileChargeRefund(f.db, charge(10200), 150);
    expect(refunds(f)[1]).toMatchObject({
      amountCents: 0,
      artistFeeCents: -50,
    });
    await reconcileChargeRefund(f.db, charge(10200), 300);
    expect(refunds(f)[2]).toMatchObject({
      amountCents: 0,
      artistFeeCents: -50,
    });
    await reconcileChargeRefund(f.db, charge(10200), 150);
    await reconcileChargeRefund(f.db, charge(10200), 300);
    expect(refunds(f)).toHaveLength(3);
    expect(paid(f, 1)).toBe(0);
  });

  it("ignores repeated and out-of-order cumulative totals", async () => {
    const f = single();
    await reconcileChargeRefund(f.db, charge(7000));
    await reconcileChargeRefund(f.db, charge(2000));
    await reconcileChargeRefund(f.db, charge(7000));
    expect(refunds(f)).toHaveLength(1);
    expect(refunds(f)[0]).toMatchObject({
      amountCents: -6863,
      platformFeeCents: -137,
    });
    expect(paid(f, 1)).toBe(3137);
    expect(f.tables.appointments[0]).toMatchObject({
      remainingBalanceCents: 26863,
    });
  });

  it("does not count a booking fee twice after an older row counted it as base", async () => {
    const f = single();
    // written before refunds were split: 10000 of 10200 all counted as base
    f.tables.payment_ledger.push({
      id: 2,
      artistId: "artist",
      bookingId: 1,
      transactionType: "refund",
      amountCents: -10000,
      platformFeeCents: 0,
      artistFeeCents: 0,
      stripePaymentId: "pi_test",
      metadata: JSON.stringify({ chargeId: "ch_test" }),
    });
    f.tables.appointments[0].totalPaidAmountCents = 0;
    await reconcileChargeRefund(f.db, charge(10000));
    expect(refunds(f)).toHaveLength(1);
    await reconcileChargeRefund(f.db, charge(10200));
    expect(refunds(f).map(r => [r.amountCents, r.platformFeeCents])).toEqual([
      [-10000, 0],
      [0, -200],
    ]);
  });
});

describe("a refund of one sitting of a plan deposit", () => {
  it("lands a targeted partial refund on the cancelled sitting only", async () => {
    const f = plan([target()]);
    // sitting 6's share: A$60 and its A$1.20 of the booking fee
    await reconcileChargeRefund(f.db, planCharge(6120), 0);
    expect(paid(f, 6)).toBe(0);
    expect(paid(f, 5)).toBe(4000);
    expect(f.tables.refund_targets[0].appliedCents).toBe(6000);
    const [row] = refunds(f);
    expect(row).toMatchObject({
      bookingId: null,
      amountCents: -6000,
      platformFeeCents: -120,
    });
    expect(allocations(row)).toEqual([{ appointmentId: 6, cents: 6000 }]);
    // the same notification again adds nothing
    await reconcileChargeRefund(f.db, planCharge(6120), 0);
    expect(refunds(f)).toHaveLength(1);
    expect(f.tables.refund_targets[0].appliedCents).toBe(6000);
    expect(paid(f, 5)).toBe(4000);
  });

  it("locks the sittings before it reads the refund targets", async () => {
    const f = plan([target()]);
    await f.transaction(tx => reconcileChargeRefund(tx, planCharge(6120), 0));
    expect(f.locks).toEqual(["appointments:update", "refund_targets:update"]);
  });

  it("waits for a cancel that is still sending its refund, then lands it on that sitting", async () => {
    const f = plan();
    let send!: () => void;
    const stripeAnswer = new Promise<void>(resolve => (send = resolve));
    let locked!: () => void;
    const holding = new Promise<void>(resolve => (locked = resolve));
    // the cancel: locks sitting 6, writes its target, then waits on Stripe before it commits
    const cancel = f.transaction(async tx => {
      await tx
        .select()
        .from(schema.appointments)
        .where(eq(schema.appointments.id, 6))
        .for("update");
      await tx
        .insert(schema.refundTargets)
        .values(target({ stripeRefundId: null }));
      locked();
      await stripeAnswer;
    });
    await holding;
    // charge.refunded arrives before the cancel has committed
    let settled = false;
    const webhook = f
      .transaction(tx => reconcileChargeRefund(tx, planCharge(6120), 0))
      .then(() => (settled = true));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(refunds(f)).toHaveLength(0);
    send();
    await cancel;
    await webhook;
    expect(paid(f, 6)).toBe(0);
    expect(paid(f, 5)).toBe(4000);
    expect(f.tables.refund_targets[0].appliedCents).toBe(6000);
  });

  it("splits a dashboard refund with no target in session order, with its proportional fee", async () => {
    const f = plan();
    await reconcileChargeRefund(f.db, planCharge(5100), 0);
    const [row] = refunds(f);
    expect(row).toMatchObject({ amountCents: -5000, platformFeeCents: -100 });
    expect(allocations(row)).toEqual([
      { appointmentId: 5, cents: 4000 },
      { appointmentId: 6, cents: 1000 },
    ]);
    expect(paid(f, 5)).toBe(0);
    expect(paid(f, 6)).toBe(5000);
  });

  it("lands a second cancel's refund on its own sitting, cumulatively", async () => {
    const f = plan([target()]);
    await reconcileChargeRefund(f.db, planCharge(6120), 0);
    f.tables.refund_targets.push(
      target({
        id: 2,
        appointmentId: 5,
        amountCents: 4000,
        idempotencyKey: "cancel-refund:5:ch_plan:6120:none",
        stripeRefundId: "re_2",
      })
    );
    await reconcileChargeRefund(f.db, planCharge(10200), 300);
    expect(refunds(f).map(r => [r.amountCents, r.platformFeeCents])).toEqual([
      [-6000, -120],
      [-4000, -80],
    ]);
    expect(allocations(refunds(f)[1])).toEqual([
      { appointmentId: 5, cents: 4000 },
    ]);
    expect(f.tables.refund_targets.map(t => t.appliedCents)).toEqual([
      6000, 4000,
    ]);
    expect([paid(f, 5), paid(f, 6)]).toEqual([0, 0]);
  });

  it("puts a later refund with no target on what each sitting still has", async () => {
    const f = plan([target()]);
    await reconcileChargeRefund(f.db, planCharge(6120), 0);
    // the rest refunded in the Stripe dashboard: sitting 6 has nothing left to give back
    await reconcileChargeRefund(f.db, planCharge(10200), 0);
    expect(allocations(refunds(f)[1])).toEqual([
      { appointmentId: 5, cents: 4000 },
    ]);
    expect([paid(f, 5), paid(f, 6)]).toEqual([0, 0]);
  });

  it("counts a refund recorded before per-sitting allocations as spread in session order", async () => {
    const f = plan([target({ appointmentId: 5, amountCents: 4000 })]);
    f.tables.payment_ledger.push({
      id: 2,
      artistId: "artist",
      bookingId: null,
      transactionType: "refund",
      amountCents: -3000,
      platformFeeCents: 0,
      artistFeeCents: 0,
      stripePaymentId: "pi_plan",
      metadata: JSON.stringify({ chargeId: "ch_plan" }),
    });
    f.tables.appointments[0].totalPaidAmountCents = 1000;
    // the earlier 3000 came off sitting 5: its target can only take the 1000 it still has
    await reconcileChargeRefund(f.db, planCharge(5100), 0);
    expect(allocations(refunds(f)[1])).toEqual([
      { appointmentId: 5, cents: 1000 },
      { appointmentId: 6, cents: 1000 },
    ]);
    expect(f.tables.refund_targets[0].appliedCents).toBe(1000);
  });
});

/* A plan deposit for several sittings (ids 11, 12, ...), each still booked and paid its deposit. */
const sittingsPlan = (deposits: number[], fee: number) =>
  fakeDatabase(
    {
      payment_ledger: [
        {
          id: 1,
          artistId: "artist",
          clientId: "client",
          bookingId: null,
          amountCents: deposits.reduce((a, b) => a + b, 0),
          platformFeeCents: fee,
          artistFeeCents: 0,
          transactionType: "deposit",
          stripePaymentId: "pi_plan",
          paymentMethod: "card",
        },
      ],
      appointments: deposits.map((d, i) => ({
        id: 11 + i,
        status: "confirmed",
        totalPaidAmountCents: d,
        totalExpectedAmountCents: d * 4,
        paymentStatus: "deposit_paid",
        depositPaid: 1,
        clientPaid: 1,
      })),
      sessionPlans: [{ id: 9, artistId: "artist", stripeSessionId: "pi_plan" }],
      sessionPlanItems: deposits.map((d, i) => ({
        id: i + 1,
        sessionPlanId: 9,
        appointmentId: 11 + i,
        depositCents: d,
      })),
      refund_targets: [],
    },
    schema
  );

/**
 * Cancel and refund of one sitting as cancelSittingWithRefund does it: the share from the ledger
 * (previewArtistRefund), its target, the sitting cancelled, Stripe's refund; then charge.refunded.
 */
async function cancelSitting(
  f: FakeDatabase,
  appointmentId: number,
  deposits: number[],
  fee: number
) {
  const D = deposits.reduce((a, b) => a + b, 0);
  const C = D + fee;
  const refunded = stripeRefunds.reduce((sum, r) => sum + Number(r.amount), 0);
  const rows = refunds(f);
  const sittings = deposits.map((d, i) => ({ id: 11 + i, weight: d }));
  const at = sittings.findIndex(x => x.id === appointmentId);
  const share = sittingRefundShare({
    depositCents: deposits[at],
    depositTotalCents: D,
    chargeAmountCents: C,
    artistFeeCents: 0,
    alreadyRefundedBaseCents: sittingRefundsSoFar(rows, sittings)[at],
    recordedBaseCents: rows.reduce((sum, r) => sum - Number(r.amountCents), 0),
    chargeRefundedCents: refunded,
    onlySitting: false,
  });
  const n = stripeRefunds.length + 1;
  f.tables.refund_targets.push({
    id: n,
    chargeId: "ch_plan",
    idempotencyKey: `cancel-refund:${appointmentId}:${n}`,
    stripeRefundId: `re_${n}`,
    appointmentId,
    amountCents: share.baseCents,
    appliedCents: 0,
  });
  f.tables.appointments.find(a => a.id === appointmentId)!.status = "cancelled";
  stripeRefunds.push({
    id: `re_${n}`,
    amount: share.shareCents,
    status: "succeeded",
    created: n,
    metadata: { cancelAppointmentId: String(appointmentId) },
  });
  await reconcileChargeRefund(
    f.db,
    {
      id: "ch_plan",
      payment_intent: "pi_plan",
      amount: C,
      amount_refunded: refunded + share.shareCents,
    } as any,
    0
  );
  return share;
}

const sittingOf = (f: FakeDatabase, id: number) =>
  f.tables.appointments.find(a => a.id === id)!;

describe("back-to-back cancels of one plan deposit", () => {
  it("lands each share exactly on its own sitting (deposits 1169, 1170, 5000 with a 22 cent fee)", async () => {
    const deposits = [1169, 1170, 5000];
    const f = sittingsPlan(deposits, 22);
    expect((await cancelSitting(f, 11, deposits, 22)).baseCents).toBe(1169);
    const second = await cancelSitting(f, 12, deposits, 22);
    // not 1170 + round(22 * 1170 / 7339) = 1174: the cumulative split must give exactly 1170 as base
    expect(second).toMatchObject({ shareCents: 1173, baseCents: 1170, feeCents: 3 });
    expect(refunds(f)[1]).toMatchObject({ amountCents: -1170, platformFeeCents: -3 });
    expect(allocations(refunds(f)[1])).toEqual([
      { appointmentId: 12, cents: 1170 },
    ]);
    // sitting 13 is still booked: untouched, still payable
    expect(sittingOf(f, 13)).toMatchObject({
      totalPaidAmountCents: 5000,
      paymentStatus: "deposit_paid",
      depositPaid: 1,
      clientPaid: 1,
    });
    await cancelSitting(f, 13, deposits, 22);
    expect(refunds(f).map(r => r.amountCents)).toEqual([-1169, -1170, -5000]);
    // the whole charge back: every base cent as base, every fee cent as fee
    expect(refunds(f).reduce((a, r) => a + Number(r.platformFeeCents), 0)).toBe(
      -22
    );
    expect(deposits.map((_, i) => paid(f, 11 + i))).toEqual([0, 0, 0]);
  });

  it("leaves the third sitting alone after two cancels (deposits 19346, 28469, 35854 with a 578 fee)", async () => {
    const deposits = [19346, 28469, 35854];
    const f = sittingsPlan(deposits, 578);
    await cancelSitting(f, 11, deposits, 578);
    expect((await cancelSitting(f, 12, deposits, 578)).shareCents).toBe(28665);
    expect(refunds(f).map(r => [r.amountCents, r.platformFeeCents])).toEqual([
      [-19346, -134],
      [-28469, -196],
    ]);
    expect(sittingOf(f, 13)).toMatchObject({
      totalPaidAmountCents: 35854,
      paymentStatus: "deposit_paid",
      depositPaid: 1,
    });
    expect(f.tables.refund_targets.map(t => t.appliedCents)).toEqual([
      19346, 28469,
    ]);
  });

  it("never touches a sitting nobody cancelled, over many plans and cancel orders", async () => {
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    for (let run = 0; run < 120; run++) {
      stripeRefunds.length = 0;
      const count = 2 + (next() % 4);
      const deposits = Array.from(
        { length: count },
        () => 1000 + (next() % 40000)
      );
      const D = deposits.reduce((a, b) => a + b, 0);
      const fee = Math.round(D * (0.03 + (next() % 3) / 100)) + 30;
      const f = sittingsPlan(deposits, fee);
      const order = deposits
        .map((_, i) => 11 + i)
        .sort(() => (next() % 2 ? 1 : -1));
      for (let k = 0; k < order.length; k++) {
        const share = await cancelSitting(f, order[k], deposits, fee);
        // exact: the whole base of the share on its sitting, no rounding left over
        expect(refunds(f).at(-1)).toMatchObject({
          amountCents: -share.baseCents,
          platformFeeCents: -share.feeCents,
        });
        expect(share.baseCents).toBe(deposits[order[k] - 11]);
        for (const id of order.slice(k + 1))
          expect(sittingOf(f, id)).toMatchObject({
            totalPaidAmountCents: deposits[id - 11],
            paymentStatus: "deposit_paid",
          });
        expect(paid(f, order[k])).toBe(0);
      }
      expect(refunds(f).reduce((a, r) => a - Number(r.amountCents), 0)).toBe(D);
      expect(
        refunds(f).reduce((a, r) => a - Number(r.platformFeeCents), 0)
      ).toBe(fee);
    }
  });

  it("records a cent of rounding beyond the target with the fee, never on a booked sitting", async () => {
    const deposits = [1169, 1170, 5000];
    const f = sittingsPlan(deposits, 22);
    await cancelSitting(f, 11, deposits, 22);
    // a share rounded on its own (1170 and round(22 * 1170 / 7339)): the cumulative base is 1171
    f.tables.refund_targets.push({
      id: 2,
      chargeId: "ch_plan",
      idempotencyKey: "cancel-refund:12:old",
      stripeRefundId: "re_2",
      appointmentId: 12,
      amountCents: 1170,
      appliedCents: 0,
    });
    stripeRefunds.push({
      id: "re_2",
      amount: 1174,
      status: "succeeded",
      created: 2,
      metadata: { cancelAppointmentId: "12" },
    });
    await reconcileChargeRefund(
      f.db,
      { id: "ch_plan", payment_intent: "pi_plan", amount: 7361, amount_refunded: 2347 } as any,
      0
    );
    expect(refunds(f)[1]).toMatchObject({ amountCents: -1170, platformFeeCents: -4 });
    expect(allocations(refunds(f)[1])).toEqual([{ appointmentId: 12, cents: 1170 }]);
    expect(sittingOf(f, 13)).toMatchObject({
      totalPaidAmountCents: 5000,
      paymentStatus: "deposit_paid",
      depositPaid: 1,
    });
    // the last sitting's share is worked out from what was recorded: it takes everything left exactly
    await cancelSitting(f, 13, deposits, 22);
    expect(refunds(f)[2]).toMatchObject({ amountCents: -5000 });
    expect(refunds(f).reduce((a, r) => a - Number(r.amountCents), 0)).toBe(7339);
  });
});

describe("a cancel's refund whose target did not save", () => {
  it("is landed on the cancelled sitting from Stripe's metadata, and its target written", async () => {
    // the cancel rolled back after Stripe made re_1 for sitting 6: no target, sitting 6 still booked
    const f = plan();
    stripeRefunds.push({
      id: "re_1",
      amount: 6120,
      status: "succeeded",
      created: 1,
      metadata: { cancelAppointmentId: "6" },
    });
    await reconcileChargeRefund(f.db, planCharge(6120), 0);
    expect([paid(f, 5), paid(f, 6)]).toEqual([4000, 0]);
    expect(allocations(refunds(f)[0])).toEqual([{ appointmentId: 6, cents: 6000 }]);
    expect(f.tables.refund_targets).toEqual([
      expect.objectContaining({
        chargeId: "ch_plan",
        idempotencyKey: "refund:re_1",
        stripeRefundId: "re_1",
        appointmentId: 6,
        amountCents: 6000,
        appliedCents: 6000,
      }),
    ]);
    // the same notification again writes nothing more
    await reconcileChargeRefund(f.db, planCharge(6120), 0);
    expect(f.tables.refund_targets).toHaveLength(1);
    expect(refunds(f)).toHaveLength(1);
  });

  it("does not write a target for a cancel's refund the ledger already landed", async () => {
    const f = plan();
    // re_1 landed before targets existed; a dashboard refund follows
    f.tables.payment_ledger.push({
      id: 2,
      artistId: "artist",
      bookingId: null,
      transactionType: "refund",
      amountCents: -6000,
      platformFeeCents: -120,
      artistFeeCents: 0,
      stripePaymentId: "pi_plan",
      metadata: JSON.stringify({
        chargeId: "ch_plan",
        allocations: [{ appointmentId: 6, cents: 6000 }],
      }),
    });
    f.tables.appointments[1].totalPaidAmountCents = 0;
    stripeRefunds.push(
      {
        id: "re_1",
        amount: 6120,
        status: "succeeded",
        created: 1,
        metadata: { cancelAppointmentId: "6" },
      },
      { id: "re_2", amount: 1020, status: "succeeded", created: 2, metadata: {} }
    );
    await reconcileChargeRefund(f.db, planCharge(7140), 0);
    expect(f.tables.refund_targets).toEqual([]);
    expect(allocations(refunds(f)[1])).toEqual([{ appointmentId: 5, cents: 1000 }]);
    // a partial refund of a sitting still booked leaves it payable
    expect(f.tables.appointments[0]).toMatchObject({ totalPaidAmountCents: 3000 });
    expect(f.tables.appointments[0].paymentStatus).toBeUndefined();
  });

  it("works out each cancel refund's base from the cumulative split, skipping refunds that sent nothing", () => {
    expect(
      cancelRefundBases(
        [
          // newest first, as Stripe lists them
          { id: "re_3", amount: 6120, status: "pending", created: 3, metadata: { cancelAppointmentId: "6" } },
          { id: "re_2", amount: 4080, status: "failed", created: 2, metadata: { cancelAppointmentId: "5" } },
          { id: "re_1", amount: 4080, status: "succeeded", created: 1, metadata: { cancelAppointmentId: "5" } },
        ],
        10000,
        10200
      )
    ).toEqual([
      { refundId: "re_1", appointmentId: 5, baseCents: 4000, endCents: 4080 },
      { refundId: "re_3", appointmentId: 6, baseCents: 6000, endCents: 10200 },
    ]);
  });
});

describe("refunds of charges whose amount holds the fee", () => {
  it("records a full refund of a supplier order as the whole amount, as before", async () => {
    const f = fakeDatabase(
      {
        payment_ledger: [
          {
            id: 1,
            artistId: "artist",
            clientId: "client",
            bookingId: null,
            amountCents: 11000,
            platformFeeCents: 1000,
            artistFeeCents: 0,
            transactionType: "store_order",
            stripePaymentId: "pi_order",
            paymentMethod: "card",
          },
        ],
        appointments: [],
        sessionPlans: [],
        sessionPlanItems: [],
        refund_targets: [],
        orders: [],
        order_items: [],
      },
      schema
    );
    await reconcileChargeRefund(
      f.db,
      { id: "ch_order", payment_intent: "pi_order", amount: 11000, amount_refunded: 11000 } as any,
      0
    );
    expect(refunds(f).map(r => [r.amountCents, r.platformFeeCents])).toEqual([
      [-11000, 0],
    ]);
    expect(baseOfRefund(11000, 11000, 11000)).toBe(11000);
    expect(baseOfRefund(5500, 11000, 11000)).toBe(5500);
    expect(baseOfRefund(5100, 10000, 10200)).toBe(5000);
  });
});

describe("splitRefundBySitting", () => {
  it("keeps a cent of rounding past the targets off the other sittings", () => {
    expect(
      splitRefundBySitting(
        6001,
        [
          { id: 5, weight: 4000 },
          { id: 6, weight: 6000 },
        ],
        [0, 0],
        [{ id: 1, appointmentId: 6, amountCents: 6000, appliedCents: 0 }]
      )
    ).toEqual({
      cents: [0, 6000],
      applied: [{ id: 1, cents: 6000 }],
      unallocatedCents: 1,
    });
  });

  const sittings = [
    { id: 5, weight: 4000 },
    { id: 6, weight: 6000 },
  ];
  it("gives a target first, then the rest in session order", () => {
    expect(
      splitRefundBySitting(
        7000,
        sittings,
        [0, 0],
        [{ id: 1, appointmentId: 6, amountCents: 6000, appliedCents: 0 }]
      )
    ).toEqual({
      cents: [1000, 6000],
      applied: [{ id: 1, cents: 6000 }],
      unallocatedCents: 0,
    });
  });
  it("never gives a sitting more than its deposit not yet refunded", () => {
    expect(
      splitRefundBySitting(
        9000,
        sittings,
        [4000, 0],
        [{ id: 1, appointmentId: 5, amountCents: 4000, appliedCents: 0 }]
      )
    ).toEqual({ cents: [0, 6000], applied: [], unallocatedCents: 0 });
  });
  it("skips a filled target and a target for a sitting the payment did not pay for", () => {
    expect(
      splitRefundBySitting(
        100,
        sittings,
        [0, 6000],
        [
          { id: 1, appointmentId: 6, amountCents: 6000, appliedCents: 6000 },
          { id: 2, appointmentId: 99, amountCents: 100, appliedCents: 0 },
        ]
      )
    ).toEqual({ cents: [100, 0], applied: [], unallocatedCents: 0 });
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

describe("a refunded voucher that was already spent", () => {
  const world = (over: Record<string, any[]> = {}) =>
    memoryDb({
      payment_ledger: [
        {
          id: 1,
          artistId: "artist",
          clientId: "client",
          bookingId: null,
          amountCents: 20000,
          platformFeeCents: 680,
          artistFeeCents: 0,
          transactionType: "voucher_sale",
          stripePaymentId: "pi_gift",
          paymentMethod: "card",
        },
      ],
      client_offers: [
        {
          id: 3,
          artistId: "artist",
          clientId: "client",
          rulesJson: JSON.stringify({ name: "Birthday A$200" }),
          remainingValue: 12000,
          purchasePaymentId: "pi_gift",
          reservedPlanId: null,
          reservedBalanceId: null,
        },
      ],
      users: [{ id: "client", name: "Sam Hill" }],
      conversations: [{ id: 11, artistId: "artist", clientId: "client" }],
      notification_outbox: [],
      ...over,
    });
  const refund = (memory: ReturnType<typeof world>) =>
    reconcileChargeRefund(memory.db, {
      id: "ch_gift",
      payment_intent: "pi_gift",
      amount: 20680,
      amount_refunded: 20680,
    } as any);
  const alerts = (memory: ReturnType<typeof world>) =>
    memory.tables.notification_outbox.map(r => JSON.parse(r.payloadJson));

  it("names the client, the voucher and what was spent, and opens their conversation", async () => {
    const memory = world();
    await refund(memory);
    expect(alerts(memory)).toEqual([
      expect.objectContaining({
        targetUserId: "artist",
        title: "Voucher refund needs review",
        body: "Sam Hill’s voucher “Birthday A$200” was refunded, but A$80.00 of it was already spent. Check the bookings it paid for before refunding anything else.",
        url: "/chat/11",
      }),
    ]);
    // Stripe repeats the event: the refund is already recorded, so nobody is told twice
    await refund(memory);
    expect(alerts(memory)).toHaveLength(1);
  });

  it("opens the conversation of the booking it was used on, else Money", async () => {
    const used = world({
      conversations: [],
      offer_balance_checkouts: [
        { id: 1, offerId: 3, bookingId: 5, status: "paid" },
      ],
      appointments: [{ id: 5, conversationId: 21 }],
    });
    await refund(used);
    expect(alerts(used)[0].url).toBe("/chat/21");
    const nowhere = world({ conversations: [] });
    await refund(nowhere);
    expect(alerts(nowhere)[0].url).toBe("/money");
  });
});
