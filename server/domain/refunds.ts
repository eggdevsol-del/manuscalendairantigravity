/**
 * Tattoi Refund Rules Engine — Single Source of Truth
 *
 * Centralised refund logic per spec v2.2 §4.6.
 * Refund calculations live here, never in route handlers or UI.
 *
 * Rules:
 * - Client cancels: platform fee is NON-REFUNDABLE, artist fee reversed proportionally
 * - Artist cancels / no-show: FULL refund including platform fee (Australian Consumer Law)
 * - Partial refunds: proportional fee adjustment
 * - All refunds via Stripe to maintain ledger integrity
 */

import { roundCents, type PaymentTier, PAYMENT_TIERS } from "./fees";

// ─── Types ───────────────────────────────────────────────────

export type CancellationParty = "client" | "artist";

export interface RefundCalculation {
    /** Who initiated the cancellation */
    cancelledBy: CancellationParty;
    /** Original charge amount in cents (what client paid) */
    originalChargeCents: number;
    /** Original platform fee in cents */
    originalPlatformFeeCents: number;
    /** Original artist fee in cents */
    originalArtistFeeCents: number;
    /** Amount to refund to the client */
    clientRefundCents: number;
    /** Platform fee refund amount (0 for client-cancel, full for artist-cancel) */
    platformFeeRefundCents: number;
    /** Artist fee reversal amount */
    artistFeeReversalCents: number;
    /** Net amount Tattoi retains after refund */
    platformRetainsCents: number;
}

// ─── Full Refund ─────────────────────────────────────────────

/**
 * Calculate refund amounts for a full cancellation.
 *
 * @param originalChargeCents - The full amount the client was charged (including platform fee)
 * @param originalBaseAmountCents - The artist's rate portion (before platform fee was added)
 * @param originalPlatformFeeCents - The platform fee that was charged
 * @param originalArtistFeeCents - The artist fee that was deducted
 * @param cancelledBy - Who cancelled: 'client' or 'artist'
 */
export function calculateFullRefund(
    originalChargeCents: number,
    originalBaseAmountCents: number,
    originalPlatformFeeCents: number,
    originalArtistFeeCents: number,
    cancelledBy: CancellationParty
): RefundCalculation {
    if (cancelledBy === "artist") {
        // Artist cancels / no-show → full refund including platform fee
        // Australian Consumer Law: service not provided = full refund
        return {
            cancelledBy,
            originalChargeCents,
            originalPlatformFeeCents,
            originalArtistFeeCents,
            clientRefundCents: originalChargeCents, // Everything back
            platformFeeRefundCents: originalPlatformFeeCents,
            artistFeeReversalCents: originalArtistFeeCents,
            platformRetainsCents: 0,
        };
    }

    // Client cancels → platform fee is NON-REFUNDABLE
    const clientRefundCents = originalChargeCents - originalPlatformFeeCents;

    return {
        cancelledBy,
        originalChargeCents,
        originalPlatformFeeCents,
        originalArtistFeeCents,
        clientRefundCents, // Base amount only, no platform fee
        platformFeeRefundCents: 0, // Tattoi keeps the platform fee
        artistFeeReversalCents: originalArtistFeeCents, // Artist fee reversed
        platformRetainsCents: originalPlatformFeeCents,
    };
}

// ─── Partial Refund ──────────────────────────────────────────

/**
 * Calculate refund amounts for a partial refund.
 * Fees are adjusted proportionally to the refund percentage.
 *
 * @param originalChargeCents - Full client charge
 * @param originalBaseAmountCents - Artist's rate portion
 * @param originalPlatformFeeCents - Platform fee charged
 * @param originalArtistFeeCents - Artist fee deducted
 * @param refundPercentage - Percentage to refund (0-100)
 * @param cancelledBy - Who cancelled
 */
export function calculatePartialRefund(
    originalChargeCents: number,
    originalBaseAmountCents: number,
    originalPlatformFeeCents: number,
    originalArtistFeeCents: number,
    refundPercentage: number,
    cancelledBy: CancellationParty
): RefundCalculation {
    const ratio = refundPercentage / 100;

    if (cancelledBy === "artist") {
        // Artist partial refund: proportional everything
        const clientRefundCents = roundCents(originalChargeCents * ratio);
        const platformFeeRefundCents = roundCents(originalPlatformFeeCents * ratio);
        const artistFeeReversalCents = roundCents(originalArtistFeeCents * ratio);

        return {
            cancelledBy,
            originalChargeCents,
            originalPlatformFeeCents,
            originalArtistFeeCents,
            clientRefundCents,
            platformFeeRefundCents,
            artistFeeReversalCents,
            platformRetainsCents: originalPlatformFeeCents - platformFeeRefundCents,
        };
    }

    // Client partial refund: platform fee on the refunded portion is non-refundable
    const baseRefundCents = roundCents(originalBaseAmountCents * ratio);
    const artistFeeReversalCents = roundCents(originalArtistFeeCents * ratio);

    return {
        cancelledBy,
        originalChargeCents,
        originalPlatformFeeCents,
        originalArtistFeeCents,
        clientRefundCents: baseRefundCents, // Only the base portion, no fee refund
        platformFeeRefundCents: 0,
        artistFeeReversalCents,
        platformRetainsCents: originalPlatformFeeCents,
    };
}

/** Apply refunded cents in session order, with no negative allocations or rounding drift. */
export function allocateRefund(totalCents:number,weights:number[]):number[]{
  const sum=weights.reduce((a,b)=>a+b,0);
  if(!Number.isSafeInteger(totalCents)||totalCents<0||weights.some(w=>!Number.isSafeInteger(w)||w<0)||totalCents>sum)throw new Error('Invalid refund allocation.');
  let remaining=totalCents;
  return weights.map(weight=>{const amount=Math.min(weight,remaining);remaining-=amount;return amount;});
}

// ─── Per-sitting refunds ─────────────────────────────────────

/** One sitting's part of a refund, as the reconciler writes it in the refund ledger row's metadata. */
export interface SittingAllocation {
    appointmentId: number;
    cents: number;
}

/**
 * The per-sitting allocation a refund ledger row recorded, or null for a row written before refunds were
 * allocated per sitting (its base amount was spread in session order).
 */
export function readAllocations(metadata: string | null | undefined): SittingAllocation[] | null {
    if (!metadata) return null;
    try {
        const value = JSON.parse(metadata);
        if (!value || typeof value !== "object" || !Array.isArray(value.allocations)) return null;
        return value.allocations
            .filter(
                (a: unknown): a is SittingAllocation =>
                    !!a &&
                    typeof a === "object" &&
                    Number.isSafeInteger((a as SittingAllocation).appointmentId) &&
                    Number.isSafeInteger((a as SittingAllocation).cents)
            )
            .map((a: SittingAllocation) => ({ appointmentId: a.appointmentId, cents: a.cents }));
    } catch {
        return null;
    }
}

/**
 * How much base (before the booking fee) earlier refunds of one payment gave back for each sitting, in
 * the order of `sittings`. Rows that recorded their allocation count as recorded; older rows count as
 * the reconciler spread them then, in session order up to each sitting's deposit.
 */
export function sittingRefundsSoFar(
    refunds: readonly { amountCents: number; metadata?: string | null }[],
    sittings: readonly { id: number; weight: number }[]
): number[] {
    const weights = sittings.map(s => Math.max(0, s.weight));
    const total = weights.reduce((a, b) => a + b, 0);
    let legacy = 0;
    const out = sittings.map(() => 0);
    for (const row of refunds) {
        const allocations = readAllocations(row.metadata);
        if (!allocations) {
            legacy += Math.max(0, -row.amountCents);
            continue;
        }
        for (const a of allocations) {
            const i = sittings.findIndex(s => s.id === a.appointmentId);
            if (i >= 0) out[i] += Math.max(0, a.cents);
        }
    }
    const spread = allocateRefund(Math.min(legacy, total), weights);
    return out.map((cents, i) => Math.min(weights[i], cents + spread[i]));
}

/**
 * The cumulative base part of a payment's cumulative refunds: the refunded total split between base and
 * booking fee in proportion to the real charge. A refund of the whole charge gives back exactly the base
 * amount. `chargeAmountCents` is what Stripe charged: base plus booking fee for deposits and balances,
 * and the base itself for rows whose amount already holds the fee (supplier and store orders).
 */
export function baseOfRefund(
    refundedCents: number,
    baseAmountCents: number,
    chargeAmountCents: number
): number {
    const base = Math.max(0, baseAmountCents);
    if (chargeAmountCents <= 0 || refundedCents <= 0) return 0;
    if (refundedCents >= chargeAmountCents) return base;
    return Math.min(base, Math.round((refundedCents * base) / chargeAmountCents));
}

export interface SittingRefundShare {
    /** What the client gets back for this sitting: its deposit plus its part of the booking fee. */
    shareCents: number;
    /** The deposit part (what comes off the sitting's paid amount). */
    baseCents: number;
    /** The booking fee part. */
    feeCents: number;
    /** The artist (plan) fee given back to the artist with it. */
    artistFeeReversalCents: number;
    /** What comes off the artist's payout: the deposit part less the artist fee given back. */
    payoutReductionCents: number;
    /** True when the share is everything left of the charge (the charge paid for this sitting only). */
    wholeCharge: boolean;
}

/**
 * The refund of one cancelled sitting of a deposit (artist cancels: full refund of its share, booking
 * fee included, as calculateFullRefund). The sitting's deposit less what earlier refunds already gave
 * back for it, plus its part of the booking fee, capped at what is still refundable on the charge. A
 * charge that paid for this sitting alone refunds everything left.
 *
 * The share is chosen so the reconciler, which splits the charge's cumulative refunds with baseOfRefund,
 * records exactly this sitting's deposit as base: baseOfRefund(refunded + share) less the base already
 * recorded is the deposit owed, to the cent. Rounding each sitting's fee on its own instead lets the two
 * drift a cent apart from the second refund on, and that cent would land on a sitting still booked.
 */
export function sittingRefundShare(input: {
    /** This sitting's deposit (sessionPlanItems.depositCents, or the whole base for its own deposit). */
    depositCents: number;
    /** The charge's base amount: every sitting's deposit together (the ledger row's amountCents). */
    depositTotalCents: number;
    /** What Stripe charged (base plus booking fee). */
    chargeAmountCents: number;
    artistFeeCents: number;
    /** Base already refunded for this sitting (sittingRefundsSoFar). */
    alreadyRefundedBaseCents: number;
    /** Base the ledger's refund rows of this payment recorded so far (less their amountCents). */
    recordedBaseCents: number;
    /** What Stripe has refunded on the charge so far (amount_refunded). */
    chargeRefundedCents: number;
    /** The charge paid for this sitting alone. */
    onlySitting: boolean;
}): SittingRefundShare {
    const D = Math.max(0, input.depositTotalCents);
    const C = Math.max(D, input.chargeAmountCents);
    const refunded = Math.max(0, input.chargeRefundedCents);
    const recorded = Math.max(0, input.recordedBaseCents);
    const remaining = Math.max(0, C - refunded);
    const already = Math.max(0, input.alreadyRefundedBaseCents);
    // the base a refund of everything left would record
    const toFull = Math.max(0, D - recorded);
    let baseCents: number;
    let shareCents: number;
    if (input.onlySitting) {
        shareCents = remaining;
        // (its ledger may not hold the latest refund yet: Stripe's total counts too)
        baseCents =
            remaining > 0
                ? Math.min(D - Math.max(recorded, baseOfRefund(refunded, D, C)), Math.max(0, D - already))
                : 0;
    } else {
        const owed = Math.max(0, Math.min(input.depositCents, D) - already);
        const total = recorded + owed;
        if (owed <= 0 || D <= 0) {
            shareCents = 0;
            baseCents = 0;
        } else if (total >= D) {
            // the last of the deposit: everything left on the charge
            shareCents = remaining;
            baseCents = Math.min(owed, toFull);
        } else {
            // the cumulative refund whose base is exactly `total` (the rounding error is under half a cent)
            const needed = Math.max(0, Math.round((total * C) / D) - refunded);
            shareCents = Math.min(needed, remaining);
            // (total is under D, so this never reaches the whole charge; capped only for safety)
            baseCents = shareCents < needed ? Math.min(owed, toFull) : owed;
        }
    }
    baseCents = Math.max(0, Math.min(baseCents, shareCents));
    const artistFeeReversalCents =
        D > 0 ? Math.min(input.artistFeeCents, Math.round((Math.max(0, input.artistFeeCents) * baseCents) / D)) : 0;
    return {
        shareCents,
        baseCents,
        feeCents: shareCents - baseCents,
        artistFeeReversalCents,
        payoutReductionCents: baseCents - artistFeeReversalCents,
        wholeCharge: input.onlySitting,
    };
}
