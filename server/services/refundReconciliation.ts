import type Stripe from "stripe";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import {
  clientOffers,
  refundTargets,
  offerApplications,
  offerBalanceCheckouts,
  conversations,
  paymentLedger,
  appointments,
  sessionPlans,
  sessionPlanItems,
  orders,
  orderItems,
  seminars,
} from "../../drizzle/schema";
import {
  allocateRefund,
  baseOfRefund,
  sittingRefundsSoFar,
  type SittingAllocation,
} from "../domain/refunds";
import type { getDb } from "./core";
import { queuePush } from "./notify";
import { alertSafely, audText, payerName } from "./paymentAlerts";
// ./stripe loads this module too (the webhook): only read inside functions, so the cycle is safe
import { stripe } from "./stripe";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/**
 * Splits one refund's new base amount between the sittings a payment paid for:
 *   1. a sitting a cancel refunded (refund_targets with appliedCents < amountCents, oldest first) takes
 *      it first, up to its target and its deposit not yet refunded;
 *   2. what is left goes in session order, each sitting up to its deposit not yet refunded, as before.
 * When targets took this refund and only a cent or so per target is left, that remainder is rounding
 * between the cancel's share and the cumulative split: it is never put on a sitting nobody cancelled
 * (it would mark a booked sitting refunded). It is returned as `unallocatedCents`, recorded with the
 * booking fee, and the next cumulative refund (whose share is worked out from what was recorded) picks
 * it up. Pure: `soFar` is what earlier refunds gave back for each sitting (sittingRefundsSoFar).
 */
export function splitRefundBySitting(
  deltaCents: number,
  sittings: readonly { id: number; weight: number }[],
  soFar: readonly number[],
  targets: readonly {
    id: number;
    appointmentId: number;
    amountCents: number;
    appliedCents: number;
  }[]
): {
  cents: number[];
  applied: { id: number; cents: number }[];
  unallocatedCents: number;
} {
  const room = sittings.map((s, i) => Math.max(0, s.weight - (soFar[i] || 0)));
  const cents = sittings.map(() => 0);
  const applied: { id: number; cents: number }[] = [];
  let left = Math.max(0, deltaCents);
  for (const target of targets) {
    if (left <= 0) break;
    const i = sittings.findIndex(s => s.id === target.appointmentId);
    if (i < 0) continue;
    const give = Math.min(
      left,
      Math.max(0, target.amountCents - target.appliedCents),
      room[i]
    );
    if (give <= 0) continue;
    cents[i] += give;
    room[i] -= give;
    left -= give;
    applied.push({ id: target.id, cents: give });
  }
  if (applied.length && left > 0 && left <= applied.length)
    return { cents, applied, unallocatedCents: left };
  const capacity = room.reduce((a, b) => a + b, 0);
  const rest = allocateRefund(Math.min(left, capacity), room);
  return {
    cents: cents.map((c, i) => c + rest[i]),
    applied,
    unallocatedCents: 0,
  };
}

/** Refund states that sent nothing. */
const UNSUCCESSFUL = ["failed", "canceled"];

export type StripeRefundLike = {
  id: string;
  amount: number;
  status?: string | null;
  created?: number;
  metadata?: Record<string, string> | null;
};

type RefundLister = Pick<typeof stripe, "refunds">;

/** Every refund of a charge, as Stripe lists them (newest first). Pass the caller's Stripe client when
 *  it has one (this module and ./stripe load each other). */
export async function listChargeRefunds(
  chargeId: string,
  client: RefundLister = stripe
): Promise<StripeRefundLike[]> {
  const out: StripeRefundLike[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const page = await client.refunds.list({
      charge: chargeId,
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    out.push(...(page.data as StripeRefundLike[]));
    if (!page.has_more || !page.data.length) return out;
    startingAfter = page.data[page.data.length - 1].id;
  }
}

export interface CancelRefundBase {
  refundId: string;
  appointmentId: number;
  /** The base this refund adds to the charge's cumulative split. */
  baseCents: number;
  /** The charge's cumulative refunded total once this refund is counted. */
  endCents: number;
}

/**
 * The refunds a cancel made (Stripe metadata cancelAppointmentId), in the order Stripe made them, with
 * the base each one adds to the cumulative split. Stripe's own metadata is the lasting record of which
 * sitting a cancel's refund was for, even when the cancel's transaction (and its refund_targets row)
 * rolled back after Stripe had made the refund.
 */
export function cancelRefundBases(
  refunds: readonly StripeRefundLike[],
  baseAmountCents: number,
  chargeAmountCents: number
): CancelRefundBase[] {
  // Stripe lists newest first: oldest first here, by creation time, ties in Stripe's order
  const ordered = refunds
    .map((refund, at) => ({ refund, at }))
    .filter(({ refund }) => !UNSUCCESSFUL.includes(refund.status || ""))
    .sort(
      (a, b) =>
        (a.refund.created ?? 0) - (b.refund.created ?? 0) || b.at - a.at
    );
  const out: CancelRefundBase[] = [];
  let end = 0;
  for (const { refund } of ordered) {
    const start = end;
    end += Math.max(0, refund.amount || 0);
    const appointmentId = Number(refund.metadata?.cancelAppointmentId);
    if (!Number.isSafeInteger(appointmentId) || appointmentId <= 0) continue;
    out.push({
      refundId: refund.id,
      appointmentId,
      baseCents:
        baseOfRefund(end, baseAmountCents, chargeAmountCents) -
        baseOfRefund(start, baseAmountCents, chargeAmountCents),
      endCents: end,
    });
  }
  return out;
}

/** The refund_targets key of a target written from a Stripe refund's metadata. */
export const refundTargetKey = (refundId: string) => `refund:${refundId}`;

/**
 * Called inside the webhook transaction, which serializes cumulative charge events.
 *
 * Each cumulative refund total is split into base and booking fee in proportion to the original charge
 * (baseOfRefund: a full refund is exactly the base, as before). The base change lands on the sittings:
 * the payment's sitting rows are locked first (FOR UPDATE, in id order: a cancel holds its sitting's
 * row while it sends a refund), then refund_targets of the charge is read with a locking read, so a
 * target a cancel has just committed is seen. A targeted sitting takes the refund first; the rest goes
 * in session order. The refund ledger row records the split per sitting in its metadata.
 */
export async function reconcileChargeRefund(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  charge: Stripe.Charge,
  applicationFeeRefundedCents = 0,
  /** Lists the charge's refunds (Stripe's metadata names the sitting a cancel refunded). */
  refundsOf: (chargeId: string) => Promise<StripeRefundLike[]> = id =>
    listChargeRefunds(id)
) {
  const paymentId =
    typeof charge.payment_intent === "string"
      ? charge.payment_intent
      : charge.payment_intent?.id;
  if (!paymentId) throw new Error("Refund has no linked payment.");
  const original = await db.query.paymentLedger.findFirst({
    where: and(
      eq(paymentLedger.stripePaymentId, paymentId),
      inArray(paymentLedger.transactionType, [
        "deposit",
        "balance",
        "store_order",
        "voucher_sale",
      ])
    ),
  });
  if (!original)
    throw new Error("Original payment is not recorded yet; retry refund.");
  const priorRefunds = await db
    .select()
    .from(paymentLedger)
    .where(
      and(
        or(
          eq(paymentLedger.stripePaymentId, paymentId),
          eq(paymentLedger.stripePaymentId, charge.id)
        ),
        eq(paymentLedger.transactionType, "refund")
      )
    );
  const before = priorRefunds.reduce((sum, row) => sum - row.amountCents, 0);
  // split against what Stripe really charged: base plus booking fee for deposits and balances, the
  // amount itself for rows that already hold their fee (supplier and store orders)
  const chargeAmount =
    charge.amount || original.amountCents + original.platformFeeCents;
  const totalBaseRefund = baseOfRefund(
    charge.amount_refunded || 0,
    original.amountCents,
    chargeAmount
  );
  const delta = Math.max(0, totalBaseRefund - before);
  const previousFees = priorRefunds.reduce(
    (sum, row) => sum - row.platformFeeCents,
    0
  );
  // the fee is what the refunds gave back beyond the base recorded once this one is written (an older
  // row may have counted part of a booking fee as base: it is not counted twice)
  const feeDelta = Math.max(
    0,
    (charge.amount_refunded || 0) -
      Math.max(totalBaseRefund, before) -
      previousFees
  );
  // Stripe confirms the combined application-fee refund separately from the client refund.
  // Attribute that actual refund proportionally between the two original fee components.
  const originalArtistFee = original.artistFeeCents || 0;
  const combinedFee = original.platformFeeCents + originalArtistFee;
  const artistFeeReversed =
    combinedFee > 0
      ? Math.min(
          originalArtistFee,
          Math.round(
            (Math.min(combinedFee, applicationFeeRefundedCents) *
              originalArtistFee) /
              combinedFee
          )
        )
      : 0;
  const previousArtistFees = priorRefunds.reduce(
    (sum, row) => sum - (row.artistFeeCents || 0),
    0
  );
  const artistFeeDelta = Math.max(0, artistFeeReversed - previousArtistFees);
  if (delta > 0 || feeDelta > 0 || artistFeeDelta > 0) {
    let allocations: SittingAllocation[] = [];
    // rounding a cancel's share left over: recorded with the fee, picked up by the next refund
    let unallocated = 0;
    if(original.transactionType==="voucher_sale"&&delta>0) {
      const [gift]=await db.select().from(clientOffers).where(eq(clientOffers.purchasePaymentId,paymentId)).for("update");
      if(!gift)throw new Error("Refunded gift voucher is missing.");
      if(gift.reservedPlanId||gift.reservedBalanceId)throw new Error("Release the voucher checkout before reconciling this refund.");
      const unspent=Math.min(delta,gift.remainingValue);
      await db.update(clientOffers).set({remainingValue:gift.remainingValue-unspent}).where(eq(clientOffers.id,gift.id));
      if (delta > unspent) await tellSpentVoucherRefunded(db, gift, delta - unspent);
    }
    const plan = await db.query.sessionPlans.findFirst({
      where: eq(sessionPlans.stripeSessionId, paymentId),
    });
    const items = plan
      ? await db.query.sessionPlanItems.findMany({
          where: eq(sessionPlanItems.sessionPlanId, plan.id),
          orderBy: sessionPlanItems.id,
        })
      : [];
    const sittings = original.bookingId
      ? [{ id: original.bookingId, weight: original.amountCents }]
      : items
          .filter(item => item.appointmentId)
          .map(item => ({
            id: item.appointmentId!,
            weight: item.depositCents,
          }));
    if (delta > 0 && sittings.length) {
      ({ allocations, unallocated } = await landOnSittings(db, {
        chargeId: charge.id,
        delta,
        sittings,
        priorRefunds,
        depositRow: original.transactionType === "deposit",
        baseAmountCents: original.amountCents,
        chargeAmountCents: chargeAmount,
        refundsOf,
      }));
    }
    if (
      original.transactionType === "store_order" &&
      charge.amount_refunded >= charge.amount
    ) {
      const [order] = await db
        .select()
        .from(orders)
        .where(eq(orders.stripePaymentIntentId, paymentId))
        .for("update");
      if (order && order.status !== "cancelled") {
        await db
          .update(orders)
          .set({ status: "cancelled", updatedAt: new Date() })
          .where(eq(orders.id, order.id));
        const items = await db.query.orderItems.findMany({
          where: eq(orderItems.orderId, order.id),
        });
        for (const item of items) {
          if (!item.seminarId) continue;
          const [seminar] = await db
            .select()
            .from(seminars)
            .where(eq(seminars.id, item.seminarId))
            .for("update");
          if (seminar)
            await db
              .update(seminars)
              .set({
                ticketsSold: Math.max(0, seminar.ticketsSold - item.quantity),
              })
              .where(eq(seminars.id, seminar.id));
        }
      }
    }
    await db.insert(paymentLedger).values({
      artistId: original.artistId,
      clientId: original.clientId,
      bookingId: original.bookingId,
      transactionType: "refund",
      amountCents: -(delta - unallocated) || 0,
      platformFeeCents: -(feeDelta + unallocated) || 0,
      artistFeeCents: -artistFeeDelta || 0,
      stripePaymentId: paymentId,
      paymentMethod: original.paymentMethod,
      metadata: JSON.stringify({
        chargeId: charge.id,
        cumulativeBaseRefundCents: totalBaseRefund - unallocated,
        // what came off each sitting's paid amount, for payment history and later refunds
        allocations,
      }),
    });
  }
}

/**
 * Tells the artist a refunded voucher had already been spent: whose, which voucher and how much. It opens
 * the conversation with that client, else the one the voucher was used in, else Money.
 */
async function tellSpentVoucherRefunded(
  db: Db,
  gift: typeof clientOffers.$inferSelect,
  spentCents: number
) {
  await alertSafely("spent voucher refunded", async () => {
    let voucher = "";
    try {
      const rules = JSON.parse(gift.rulesJson);
      if (typeof rules?.name === "string") voucher = rules.name.trim();
    } catch {
      // a voucher whose rules cannot be read is still named by its client
    }
    const [thread] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.artistId, gift.artistId),
          eq(conversations.clientId, gift.clientId)
        )
      )
      .limit(1);
    const conversationId = thread?.id ?? (await redeemedIn(db, gift.id));
    const name = await payerName(db, gift.clientId);
    await queuePush(db, {
      toUserId: gift.artistId,
      fromUserId: gift.artistId,
      title: "Voucher refund needs review",
      body: `${name}’s voucher${voucher ? ` “${voucher}”` : ""} was refunded, but ${audText(spentCents)} of it was already spent. Check the bookings it paid for before refunding anything else.`,
      url: conversationId ? `/chat/${conversationId}` : "/money",
      data: { type: "voucher_refund_review", offerId: gift.id },
    });
  });
}

/** The conversation of a booking this voucher paid towards, or null. */
async function redeemedIn(db: Db, offerId: number): Promise<number | null> {
  const [balance] = await db
    .select({ bookingId: offerBalanceCheckouts.bookingId })
    .from(offerBalanceCheckouts)
    .where(
      and(
        eq(offerBalanceCheckouts.offerId, offerId),
        eq(offerBalanceCheckouts.status, "paid")
      )
    )
    .limit(1);
  if (balance) {
    const [booking] = await db
      .select({ conversationId: appointments.conversationId })
      .from(appointments)
      .where(eq(appointments.id, balance.bookingId))
      .limit(1);
    if (booking?.conversationId) return booking.conversationId;
  }
  const [used] = await db
    .select({ planId: offerApplications.planId })
    .from(offerApplications)
    .where(
      and(
        eq(offerApplications.offerId, offerId),
        eq(offerApplications.status, "redeemed")
      )
    )
    .limit(1);
  if (!used) return null;
  const [plan] = await db
    .select({ conversationId: sessionPlans.conversationId })
    .from(sessionPlans)
    .where(eq(sessionPlans.id, used.planId))
    .limit(1);
  return plan?.conversationId ?? null;
}

/**
 * Locks the sittings, then the charge's refund targets, and lands the base change on the sittings.
 * A refund a cancel made whose target did not save (its transaction rolled back after Stripe made the
 * refund) is given its target here from Stripe's metadata, so it still lands on the cancelled sitting.
 */
async function landOnSittings(
  db: Db,
  input: {
    chargeId: string;
    delta: number;
    sittings: { id: number; weight: number }[];
    priorRefunds: {
      amountCents: number;
      platformFeeCents: number;
      metadata: string | null;
    }[];
    depositRow: boolean;
    baseAmountCents: number;
    chargeAmountCents: number;
    refundsOf: (chargeId: string) => Promise<StripeRefundLike[]>;
  }
): Promise<{ allocations: SittingAllocation[]; unallocated: number }> {
  const ids = [...new Set(input.sittings.map(s => s.id))].sort((a, b) => a - b);
  // the sittings first, in id order: a cancel sending a refund holds its sitting's row until it commits
  const locked = await db
    .select()
    .from(appointments)
    .where(inArray(appointments.id, ids))
    .orderBy(asc(appointments.id))
    .for("update");
  // then a locking read, which sees a target the cancel has just committed
  const targets = await db
    .select()
    .from(refundTargets)
    .where(eq(refundTargets.chargeId, input.chargeId))
    .orderBy(asc(refundTargets.id))
    .for("update");
  if (ids.length > 1) {
    // what the ledger has already reconciled of the charge: refunds up to there have landed
    const reconciled = input.priorRefunds.reduce(
      (sum, row) => sum - row.amountCents - row.platformFeeCents,
      0
    );
    const made = cancelRefundBases(
      await input.refundsOf(input.chargeId),
      input.baseAmountCents,
      input.chargeAmountCents
    );
    for (const refund of made) {
      if (refund.endCents <= reconciled || !ids.includes(refund.appointmentId))
        continue;
      const key = refundTargetKey(refund.refundId);
      if (
        targets.some(
          t => t.stripeRefundId === refund.refundId || t.idempotencyKey === key
        )
      )
        continue;
      const row = {
        chargeId: input.chargeId,
        idempotencyKey: key,
        stripeRefundId: refund.refundId,
        appointmentId: refund.appointmentId,
        amountCents: refund.baseCents,
        appliedCents: 0,
      };
      const [result] = (await db
        .insert(refundTargets)
        .values(row)) as unknown as [{ insertId: number }];
      targets.push({
        ...row,
        id: Number(result.insertId),
        createdAt: null,
      } as (typeof targets)[number]);
    }
  }
  const soFar = sittingRefundsSoFar(input.priorRefunds, input.sittings);
  const split = splitRefundBySitting(
    input.delta,
    input.sittings,
    soFar,
    targets
  );
  for (const target of split.applied) {
    const row = targets.find(t => t.id === target.id)!;
    await db
      .update(refundTargets)
      .set({ appliedCents: row.appliedCents + target.cents })
      .where(eq(refundTargets.id, row.id));
  }
  const allocations: SittingAllocation[] = [];
  for (let i = 0; i < input.sittings.length; i++) {
    const change = split.cents[i];
    if (change <= 0) continue;
    const booking = locked.find(b => b.id === input.sittings[i].id);
    if (!booking) throw new Error("Refund booking is missing; review required.");
    const paid = Math.max(0, (booking.totalPaidAmountCents || 0) - change);
    // refunded only once nothing is left paid or the sitting is cancelled: a sitting still booked
    // with money left on it stays payable
    const cleared = paid <= 0 || booking.status === "cancelled";
    await db
      .update(appointments)
      .set({
        totalPaidAmountCents: paid,
        remainingBalanceCents: Math.max(
          0,
          (booking.totalExpectedAmountCents ?? (booking.price || 0) * 100) -
            paid
        ),
        ...(cleared
          ? {
              paymentStatus: "refunded" as const,
              clientPaid: 0,
              ...(input.depositRow ? { depositPaid: 0 } : {}),
            }
          : {}),
      })
      .where(eq(appointments.id, booking.id));
    // a sitting listed twice keeps its running total
    booking.totalPaidAmountCents = paid;
    allocations.push({ appointmentId: booking.id, cents: change });
  }
  return { allocations, unallocated: split.unallocatedCents };
}
