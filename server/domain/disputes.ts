/* What a payment dispute means on the ledger, and the artist's share of one. Pure: the rows are written and
   the money moved by services/disputeRecovery. */

export type DisputeOutcome = "won" | "lost" | "ended";

export interface DisputeMeta {
  disputeId: string;
  status?: string;
  reason?: string;
  /** The payment that was disputed (its ledger row). */
  originalLedgerId?: number;
  /** The whole amount the client disputed, booking fee included. */
  disputedCents?: number;
  /** Only on a closing row. "ended" is an enquiry the bank closed without taking anything. */
  outcome?: DisputeOutcome;
  /** When Stripe sent the event this outcome came from, so an older one arriving late changes nothing. */
  eventAt?: number;
  /** Only on closing rows written since the artist bears a lost dispute. */
  recovery?: "due" | "done";
  takenCents?: number;
  /** Money that was taken back and then returned, because the dispute was won after all. */
  returned?: boolean;
  attempts?: number;
  nextAttemptAt?: string | null;
  lastError?: string | null;
}

export function readDisputeMeta(
  text: string | null | undefined
): DisputeMeta | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value.disputeId === "string" ? value : null;
  } catch {
    return null;
  }
}

/** A dispute row that is money really taken back from the artist. */
export const isTakenBack = (row: {
  transactionType: string;
  amountCents: number;
  payoutStatus?: string | null;
}) =>
  row.transactionType === "dispute" &&
  Number(row.amountCents) < 0 &&
  row.payoutStatus !== "held";

/** cents * num / den, exact when nothing is converted, else rounded down. */
export const scaled = (cents: number, num: number, den: number) =>
  num === den ? cents : den > 0 ? Math.floor((cents * num) / den) : 0;

/**
 * The artist's share of a lost amount, in the charge's currency: the part of what they received that the
 * lost amount is of the charge, and never more than they still have of the payment after its refunds and
 * reversals.
 */
export function artistDisputeShare(input: {
  chargeCents: number;
  /** Tattoi's fees on the charge: booking fee plus plan fee. */
  feeCents: number;
  /** Fees Tattoi has already handed back. */
  feeRefundedCents: number;
  /** What has already been reversed from the artist (refunds and other reversals). */
  reversedCents: number;
  lostCents: number;
}): number {
  const { chargeCents, feeCents } = input;
  if (chargeCents <= 0) return 0;
  const lost = Math.min(chargeCents, Math.max(0, input.lostCents));
  const received = Math.max(0, chargeCents - feeCents);
  const left =
    chargeCents - input.reversedCents - (feeCents - input.feeRefundedCents);
  return Math.max(0, Math.min(scaled(received, lost, chargeCents), left));
}
