import { calculateTransactionFees, formatCents } from "./fees";

/**
 * What a client pays by card, in words: the amount and its booking fee together, worked out by the
 * same calculateTransactionFees the charge uses. The booking fee is the same on every plan, so the
 * artist's plan is not needed. Only for card payments: cash and bank transfers carry no booking fee.
 */

/** "A$1,551.00", as the Flow screens write it. */
const aud = (cents: number) =>
  `A${formatCents(cents).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;

/** The amount, its booking fee, and what the card is charged. Nothing to pay means no fee. */
export function cardTotal(amountCents: number) {
  if (amountCents <= 0) return { feeCents: 0, totalCents: 0 };
  const fees = calculateTransactionFees(amountCents, "free");
  return {
    feeCents: fees.platformFeeCents,
    totalCents: fees.clientTotalCents,
  };
}

/** "including the A$20.40 booking fee", for the payment of `amountCents`. */
export const includingFee = (amountCents: number) =>
  `including the ${aud(cardTotal(amountCents).feeCents)} booking fee`;

/** "A$620.40, including the A$20.40 booking fee". */
export const cardTotalWords = (amountCents: number) =>
  amountCents > 0
    ? `${aud(cardTotal(amountCents).totalCents)}, ${includingFee(amountCents)}`
    : aud(0);

/**
 * The balance in a sitting-day reminder. By card it is the full charge; when the artist takes no
 * card payments the client pays the balance itself, with no booking fee.
 */
export const balanceDueWords = (amountCents: number, byCard: boolean) =>
  byCard
    ? `Your balance by card is ${cardTotalWords(amountCents)}.`
    : `${aud(amountCents)} is due on the day.`;

/** The reminder on a lock screen, the same in the push and in the artist's preview of it. */
export const balanceReminderPush = (amountCents: number, byCard: boolean) =>
  byCard
    ? `${balanceDueWords(amountCents, true)} Tap to pay securely.`
    : `${balanceDueWords(amountCents, false)} Tap to see how to pay.`;
