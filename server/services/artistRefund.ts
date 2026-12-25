import { SUPPORT_EMAIL } from "../../shared/support";
import { and, eq, inArray, or } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  clientOffers,
  paymentLedger,
  sessionPlans,
  sessionPlanItems,
  supplierOrders,
} from "../../drizzle/schema";
import {
  sittingRefundShare,
  sittingRefundsSoFar,
  type SittingRefundShare,
} from "../domain/refunds";
import { getDb, withDatabaseTransaction } from "./core";
import type { NotifyDb } from "./notify";
import { tellRefundSent } from "./refundNotice";
import { stripe } from "./stripe";

/** Refund states that mean money may still be on its way back to the client. */
const IN_FLIGHT = ["pending", "requires_action"];
/** Refund states that sent nothing: another refund may be asked for. */
const UNSUCCESSFUL = ["failed", "canceled"];
export const REFUND_ON_ITS_WAY = "A refund for this payment is already on its way.";

/**
 * Reads every refund of a charge, newest first. Refuses (CONFLICT) while one is pending or needs the
 * client's bank, so a second refund is never asked for while the first can still land. Returns the newest
 * refund Stripe turned down or cancelled, which keys a fresh attempt.
 */
export async function assertNoRefundInFlight(
  chargeId: string
): Promise<{ lastUnsuccessfulRefundId: string | null }> {
  let lastUnsuccessfulRefundId: string | null = null;
  let startingAfter: string | undefined;
  for (;;) {
    const page = await stripe.refunds.list({
      charge: chargeId,
      limit: 20,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    for (const refund of page.data) {
      if (IN_FLIGHT.includes(refund.status || ""))
        throw new TRPCError({ code: "CONFLICT", message: REFUND_ON_ITS_WAY });
      if (!lastUnsuccessfulRefundId && UNSUCCESSFUL.includes(refund.status || ""))
        lastUnsuccessfulRefundId = refund.id;
    }
    if (!page.has_more || !page.data.length) break;
    startingAfter = page.data[page.data.length - 1].id;
  }
  return { lastUnsuccessfulRefundId };
}

/**
 * Two taps in the same state share a key, so Stripe makes one refund. Once a refund is refunded, turned
 * down or cancelled the state (amount refunded, newest unsuccessful refund) moves on and so does the key.
 */
export function artistRefundIdempotencyKey(
  chargeId: string,
  alreadyRefundedCents: number,
  lastUnsuccessfulRefundId: string | null
): string {
  return `artist-refund:${chargeId}:${alreadyRefundedCents}:${lastUnsuccessfulRefundId || "none"}`;
}

export interface RefundPreviewOptions {
  /** Also work out this sitting's share of the charge (Cancel and refund of one sitting). */
  appointmentId?: number;
  /** Read inside a transaction (a cancel with refund reads under the sitting's lock). */
  handle?: NotifyDb;
  /**
   * While a refund of a deposit paid for several sittings is at Stripe but not yet on the ledger, the
   * share cannot be worked out. "refuse" (the default) refuses (CONFLICT, REFUND_STILL_RECORDING);
   * "flag" returns the preview with ledgerBehind set, for a cancel that first looks for its own refund.
   */
  whenLedgerBehind?: "refuse" | "flag";
}

export const REFUND_STILL_RECORDING =
  "A refund on this payment is still being recorded. Try again in a minute.";

/** One sitting's share of the charge, for Cancel and refund. */
export interface SittingSharePreview extends SittingRefundShare {
  appointmentId: number;
}

/**
 * Preview the whole original charge, including its fee and every bundled session. With `appointmentId`,
 * also the share of that sitting (`share`, `shareCents`): its deposit not yet refunded plus its part of
 * the booking fee, capped at what is left; null when the charge did not pay for that sitting. Pass
 * `handle` (or `{ handle }`) to read inside a transaction.
 */
export async function previewArtistRefund(
  artistId: string,
  ledgerId: number,
  options?: NotifyDb | RefundPreviewOptions
) {
  const opts: RefundPreviewOptions =
    options && ("query" in options || "select" in options)
      ? { handle: options as NotifyDb }
      : ((options as RefundPreviewOptions | undefined) ?? {});
  const db = opts.handle ?? (await getDb());
  if (!db) throw new Error("Database connection failed");
  const entry = await db.query.paymentLedger.findFirst({
    where: and(
      eq(paymentLedger.id, ledgerId),
      eq(paymentLedger.artistId, artistId)
    ),
  });
  if (!entry || entry.artistId !== artistId)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Transaction not found.",
    });
  if (
    !entry.stripePaymentId ||
    !["deposit", "balance", "store_order", "voucher_sale"].includes(entry.transactionType)
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This transaction cannot be refunded here.",
    });
  // A store_order row can be the artist's own purchase from a supplier: that is not theirs to refund.
  let supplyOrderId: unknown = null;
  try {
    supplyOrderId = entry.metadata ? JSON.parse(entry.metadata)?.supplierOrderId : null;
  } catch {}
  const supplyOrder =
    entry.transactionType === "store_order"
      ? supplyOrderId ||
        (await db.query.supplierOrders.findFirst({
          where: and(
            eq(supplierOrders.artistId, artistId),
            or(
              eq(supplierOrders.stripePaymentIntentId, entry.stripePaymentId),
              eq(supplierOrders.stripeCheckoutSessionId, entry.stripePaymentId)
            )
          ),
        }))
      : null;
  if (supplyOrder)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This is a supply order you paid for. The supplier handles its refunds.",
    });
  const payment = entry.stripePaymentId.startsWith("pi_")
    ? await stripe.paymentIntents.retrieve(entry.stripePaymentId)
    : null;
  const chargeId = payment
    ? typeof payment.latest_charge === "string"
      ? payment.latest_charge
      : payment.latest_charge?.id
    : entry.stripePaymentId.startsWith("ch_")
      ? entry.stripePaymentId
      : null;
  if (!chargeId)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This payment has no settled charge.",
    });
  const charge = await stripe.charges.retrieve(chargeId);
  const paymentId =
    typeof charge.payment_intent === "string"
      ? charge.payment_intent
      : charge.payment_intent?.id;
  if (!paymentId || !charge.paid || !charge.captured || charge.disputed)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This payment needs review in Stripe before it can be refunded.",
    });
  const originals = await db.query.paymentLedger.findMany({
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
  // The webhook reconciler expects one original base-amount entry per payment.
  // Refuse ambiguous historical records instead of refunding someone else's allocation.
  if (
    originals.length !== 1 ||
    originals[0].id !== entry.id ||
    entry.amountCents + entry.platformFeeCents !== charge.amount
  )
    throw new TRPCError({
      code: "CONFLICT",
      message:
        `We need to check this payment before it can be refunded. Email ${SUPPORT_EMAIL} and quote payment ${entry.id}.`,
    });
  if(entry.transactionType==="voucher_sale") {
    const gift=await db.query.clientOffers.findFirst({where:eq(clientOffers.purchasePaymentId,paymentId)});
    if(!gift||gift.reservedPlanId||gift.reservedBalanceId||gift.remainingValue<entry.amountCents-charge.amount_refunded)
      throw new TRPCError({code:"CONFLICT",message:"Some of this voucher has been used or is set aside for a booking, so it cannot be refunded here."});
  }
  const plan = await db.query.sessionPlans.findFirst({
    where: eq(sessionPlans.stripeSessionId, paymentId),
  });
  const items = plan
    ? await db.query.sessionPlanItems.findMany({
        where: eq(sessionPlanItems.sessionPlanId, plan.id),
      })
    : [];
  if (
    entry.transactionType === "deposit" &&
    !entry.bookingId &&
    (!items.length ||
      items.some(item => !item.appointmentId) ||
      items.reduce((sum, item) => sum + item.depositCents, 0) !==
        entry.amountCents)
  )
    throw new TRPCError({
      code: "CONFLICT",
      message:
        `We need to check this deposit’s sittings before it can be refunded. Email ${SUPPORT_EMAIL} and quote payment ${entry.id}.`,
    });
  const sittings: { id: number; weight: number }[] = entry.bookingId
    ? [{ id: entry.bookingId, weight: entry.amountCents }]
    : items
        .filter(item => typeof item.appointmentId === "number")
        .map(item => ({ id: item.appointmentId!, weight: item.depositCents }));
  let share: SittingSharePreview | null = null;
  let ledgerBehind = false;
  let ledgerRefundedCents: number | null = null;
  const sittingAt =
    opts.appointmentId === undefined
      ? -1
      : sittings.findIndex(s => s.id === opts.appointmentId);
  if (sittingAt >= 0) {
    // what earlier refunds already gave back for each sitting (the ledger's refund rows of this payment)
    const refunds = (
      await db.query.paymentLedger.findMany({
        where: and(
          or(
            eq(paymentLedger.stripePaymentId, paymentId),
            eq(paymentLedger.stripePaymentId, chargeId)
          ),
          eq(paymentLedger.transactionType, "refund")
        ),
      })
    ).filter(row => row.transactionType === "refund");
    const onlySitting = new Set(sittings.map(s => s.id)).size === 1;
    // The ledger's refund rows are written by charge.refunded only. Until they hold everything Stripe
    // has refunded, a sitting's earlier refunds may be missing from them: no share is worked out then
    // (a charge that paid for one sitting refunds what is left at Stripe, so it needs no ledger).
    const recordedCents = refunds.reduce(
      (sum, row) => sum - row.amountCents - (row.platformFeeCents || 0),
      0
    );
    ledgerRefundedCents = recordedCents;
    ledgerBehind =
      !onlySitting &&
      charge.amount_refunded < charge.amount &&
      recordedCents !== charge.amount_refunded;
    if (ledgerBehind && opts.whenLedgerBehind !== "flag")
      throw new TRPCError({ code: "CONFLICT", message: REFUND_STILL_RECORDING });
    const soFar = sittingRefundsSoFar(refunds, sittings);
    share = {
      appointmentId: sittings[sittingAt].id,
      ...sittingRefundShare({
        depositCents: sittings[sittingAt].weight,
        depositTotalCents: entry.amountCents,
        chargeAmountCents: charge.amount,
        artistFeeCents: entry.artistFeeCents || 0,
        alreadyRefundedBaseCents: soFar[sittingAt],
        recordedBaseCents: refunds.reduce((sum, row) => sum - row.amountCents, 0),
        chargeRefundedCents: charge.amount_refunded,
        onlySitting,
      }),
    };
  }
  return {
    chargeId,
    paymentId,
    amountCents: charge.amount - charge.amount_refunded,
    /** The asked sitting's share (Cancel and refund sends exactly this), or null. */
    shareCents: share?.shareCents ?? null,
    share,
    /** A refund is at Stripe but not yet on the ledger (only with whenLedgerBehind "flag"). */
    ledgerBehind,
    /** What the ledger's refund rows have recorded of the charge (base and fee), when a share was asked. */
    ledgerRefundedCents,
    /** The charge's base amount (every sitting's deposit), before the booking fee. */
    baseAmountCents: entry.amountCents,
    currency: charge.currency,
    alreadyRefundedCents: charge.amount_refunded,
    sessionCount: entry.bookingId ? 1 : items.length,
    /** The sittings the charge paid for. */
    appointmentIds: entry.bookingId
      ? [entry.bookingId]
      : items
          .map(item => item.appointmentId)
          .filter((id): id is number => typeof id === "number"),
    reverseTransfer: !!charge.transfer,
    refundApplicationFee: !!charge.application_fee,
  };
}

export async function requestArtistRefund(
  artistId: string,
  ledgerId: number,
  expectedAmountCents: number
) {
  const preview = await previewArtistRefund(artistId, ledgerId);
  // Asked first: Stripe counts a pending refund in amount_refunded until it fails, so while one is on its
  // way nothing seems left to refund. Never a second refund while one can still land; a refund Stripe
  // turned down may be asked for again.
  const { lastUnsuccessfulRefundId } = await assertNoRefundInFlight(
    preview.chargeId
  );
  if (preview.amountCents <= 0)
    throw new TRPCError({
      code: "CONFLICT",
      message: "This payment has already been refunded. Refresh the history.",
    });
  if (preview.amountCents !== expectedAmountCents)
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "The refundable amount changed. Review the latest amount before continuing.",
    });
  const refund = await stripe.refunds.create(
    {
      charge: preview.chargeId,
      amount: preview.amountCents,
      ...(preview.reverseTransfer ? { reverse_transfer: true } : {}),
      ...(preview.refundApplicationFee ? { refund_application_fee: true } : {}),
      metadata: { artistId, ledgerId: String(ledgerId) },
    },
    {
      idempotencyKey: artistRefundIdempotencyKey(
        preview.chargeId,
        preview.alreadyRefundedCents,
        lastUnsuccessfulRefundId
      ),
    }
  );
  // The money is on its way whatever happens here: a message that fails is logged, never an error that
  // would read as a refund not sent.
  let told = false;
  if (!UNSUCCESSFUL.includes(refund.status || ""))
    try {
      told = await withDatabaseTransaction(tx =>
        tellRefundSent(tx, {
          refundId: refund.id,
          artistId,
          amountCents: refund.amount,
          appointmentIds: preview.appointmentIds,
        })
      );
    } catch (error) {
      console.error(
        `[artistRefund] Refund ${refund.id} was sent, but the client was not told`,
        error
      );
    }
  // charge.refunded is the only writer of refund ledger and booking adjustments.
  return {
    /** The client got a message (or an alert, with no conversation) about this refund just now. */
    told,
    success: refund.status === "succeeded",
    refundId: refund.id,
    status: refund.status,
    amountCents: refund.amount,
    currency: refund.currency,
  };
}

/* ------------------------------------------------------------------ Cancel and refund */

type ChargeRefund = {
  id: string;
  status?: string | null;
  amount: number;
  currency?: string;
  metadata?: Record<string, string> | null;
};

/** The refund a cancel of this sitting already sent on the charge (on its way or landed), or null.
 *  One Stripe turned down or cancelled does not count: nothing was sent. */
export async function cancelRefundSent(
  chargeId: string,
  appointmentId: number
): Promise<ChargeRefund | null> {
  let startingAfter: string | undefined;
  for (;;) {
    const page = await stripe.refunds.list({
      charge: chargeId,
      limit: 20,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    for (const refund of page.data as ChargeRefund[])
      if (
        refund.metadata?.cancelAppointmentId === String(appointmentId) &&
        !UNSUCCESSFUL.includes(refund.status || "")
      )
        return refund;
    if (!page.has_more || !page.data.length) return null;
    startingAfter = page.data[page.data.length - 1].id;
  }
}

/** One key per sitting, charge, state and amount: a repeated send makes one refund; a refund Stripe
 *  turned down moves the key on, so trying again really sends. */
export function cancelRefundIdempotencyKey(
  appointmentId: number,
  chargeId: string,
  alreadyRefundedCents: number,
  amountCents: number,
  lastUnsuccessfulRefundId: string | null
): string {
  // the amount too: a share depends on the ledger as well as on Stripe, and a key Stripe saw with
  // another amount would be refused for a day
  return `cancel-refund:${appointmentId}:${chargeId}:${alreadyRefundedCents}:${amountCents}:${lastUnsuccessfulRefundId || "none"}`;
}

export const CANCEL_REFUND_NOT_SENT =
  "Stripe could not send the refund, so nothing was cancelled. Try again in a minute.";
export const CANCEL_REFUND_DECLINED =
  "Stripe turned the refund down, so nothing was cancelled. Try again, or refund in Payments.";

export interface CancelRefundResult {
  refundId: string;
  /** Stripe's status: succeeded, or pending while the bank takes it. Both count as sent. */
  status: string;
  amountCents: number;
  currency: string;
}

/**
 * Sends the refund of a cancel, the last step of its transaction: checks again that no refund is on its
 * way, then asks Stripe for preview.amountCents (the sitting's share) with a key tied to this sitting. A Stripe fault
 * throws (CONFLICT), so the cancel rolls back; when the fault came after Stripe made the refund, the
 * refund is found by its metadata and counted as sent instead. The charge.refunded webhook writes the
 * ledger and the paid amounts, as for every refund.
 */
export async function sendCancelRefund(input: {
  artistId: string;
  ledgerId: number;
  appointmentId: number;
  preview: {
    chargeId: string;
    amountCents: number;
    currency: string;
    alreadyRefundedCents: number;
    reverseTransfer: boolean;
    refundApplicationFee: boolean;
  };
  /** Runs with the refund's idempotency key just before Stripe is asked (the cancel writes the
   *  refund's target sitting here, in its transaction). Throwing sends nothing. */
  beforeSend?: (idempotencyKey: string) => Promise<void>;
}): Promise<CancelRefundResult> {
  const { preview } = input;
  const { lastUnsuccessfulRefundId } = await assertNoRefundInFlight(
    preview.chargeId
  );
  const idempotencyKey = cancelRefundIdempotencyKey(
    input.appointmentId,
    preview.chargeId,
    preview.alreadyRefundedCents,
    preview.amountCents,
    lastUnsuccessfulRefundId
  );
  if (input.beforeSend) await input.beforeSend(idempotencyKey);
  let refund: ChargeRefund;
  try {
    refund = (await stripe.refunds.create(
      {
        charge: preview.chargeId,
        amount: preview.amountCents,
        ...(preview.reverseTransfer ? { reverse_transfer: true } : {}),
        ...(preview.refundApplicationFee
          ? { refund_application_fee: true }
          : {}),
        metadata: {
          artistId: input.artistId,
          ledgerId: String(input.ledgerId),
          cancelAppointmentId: String(input.appointmentId),
        },
      },
      { idempotencyKey }
    )) as ChargeRefund;
  } catch (error) {
    // the answer may have been lost after Stripe made the refund: look before saying nothing was sent
    const made = await cancelRefundSent(
      preview.chargeId,
      input.appointmentId
    ).catch(() => null);
    if (!made)
      throw new TRPCError({
        code: "CONFLICT",
        message: CANCEL_REFUND_NOT_SENT,
        cause: error,
      });
    refund = made;
  }
  if (UNSUCCESSFUL.includes(refund.status || ""))
    throw new TRPCError({ code: "CONFLICT", message: CANCEL_REFUND_DECLINED });
  return {
    refundId: refund.id,
    status: refund.status || "pending",
    amountCents: refund.amount,
    currency: refund.currency || preview.currency,
  };
}
