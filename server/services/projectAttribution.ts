import { bookingProjectKey } from "../../shared/clientBookingGroups";
type Session = {
  id: number;
  sessionPlanId: number | null;
  depositPaymentId: string | null;
  balancePaymentId: string | null;
};
type Plan = { id: number; stripeSessionId: string | null };
export function paymentSessions<T extends Session>(
  entry: { bookingId: number | null; stripePaymentId: string | null },
  sessions: T[]
): T[] {
  return sessions.filter(
    s =>
      s.id === entry.bookingId ||
      (!!entry.stripePaymentId &&
        [s.depositPaymentId, s.balancePaymentId].includes(
          entry.stripePaymentId
        ))
  );
}
/** Only stable record/payment links establish project ownership; a shared conversation is not evidence. */
export function paymentProjectKeys(
  entry: { bookingId: number | null; stripePaymentId: string | null },
  sessions: Session[],
  plans: Plan[]
) {
  const paymentId = entry.stripePaymentId;
  return [
    ...new Set(
      paymentSessions(entry, sessions)
        .map(bookingProjectKey)
        .concat(
          plans
            .filter(p => !!paymentId && p.stripeSessionId === paymentId)
            .map(p => `plan:${p.id}`)
        )
    ),
  ];
}
export function briefProjectKeys(
  lead: { id: number; paymentId: string | null },
  plans: (Plan & { message?: { metadata: string | null } | null })[]
) {
  return plans
    .filter(p => {
      let metadata: Record<string, unknown> = {};
      try {
        metadata = JSON.parse(p.message?.metadata || "{}");
      } catch {}
      return (
        metadata?.leadId === lead.id ||
        (!!lead.paymentId && lead.paymentId === p.stripeSessionId)
      );
    })
    .map(p => `plan:${p.id}`);
}

/**
 * The plan fee really taken from the artist on each sitting's payments, less what refunds gave back, by
 * sitting id. It is read from the ledger, never worked out again: cash, bank transfers and imported
 * payments carry none, and a sitting with no payment row has none. A payment for several sittings is
 * split by their deposits (a refund by what came off each sitting), to the cent.
 *
 * A card deposit on an older quote or a deposit link is linked to no sitting: its note lists the
 * sittings it paid for, and a refund of it follows the deposit. One held for review, or
 * sent straight back because its quote could not be booked, paid for no sitting, so it is left out. `untraced` is true when a fee was taken but nothing says for which sitting:
 * the figures here are then too low to go by.
 */
export function sittingPlanFees<
  T extends Session & { depositAmount?: number | null },
>(
  history: readonly {
    type?: string | null;
    bookingId: number | null;
    stripePaymentId: string | null;
    artistFeeCents?: number | null;
    metadata?: string | null;
  }[],
  sessions: T[]
): { fees: Map<number, number>; untraced: boolean } {
  const fees = new Map<number, number>();
  let untraced = false;
  const shareOf = (s: T) => ({
    id: s.id,
    weight: Number(s.depositAmount) || 0,
  });
  for (const row of history) {
    const fee = Number(row.artistFeeCents) || 0;
    if (!fee) continue;
    let paidFor = paymentSessions(row, sessions).map(shareOf);
    const listed = noteOf(row.metadata).allocations;
    if (Array.isArray(listed) && listed.length)
      paidFor = listed.map(a => ({
        id: Number(a?.appointmentId),
        weight: Number(a?.cents) || 0,
      }));
    if (!paidFor.length) {
      const deposit =
        row.type === "refund" && row.stripePaymentId
          ? history.find(
              d =>
                d.type === "deposit" &&
                d.stripePaymentId === row.stripePaymentId
            )
          : row;
      const note = noteOf(deposit?.metadata);
      if (note.needsReview || note.unfulfilled) continue;
      const ids = Array.isArray(note.appointmentIds)
        ? note.appointmentIds.map(Number)
        : [];
      paidFor = sessions.filter(s => ids.includes(s.id)).map(shareOf);
      // a deposit for sittings no longer here is known: it is no part of the ones that are
      if (!ids.length) untraced = true;
    }
    const total = paidFor.reduce((sum, s) => sum + s.weight, 0);
    let before = 0;
    paidFor.forEach((s, i) => {
      // shares of a running total, so they always add up to the fee itself
      const at = (weight: number, count: number) =>
        Math.round(
          (fee * (total ? weight : count)) / (total || paidFor.length)
        );
      const cents = at(before + s.weight, i + 1) - at(before, i);
      before += s.weight;
      fees.set(s.id, (fees.get(s.id) || 0) + cents);
    });
  }
  return { fees, untraced };
}

/** A ledger row's note, or an empty one when it has none or it cannot be read. */
function noteOf(metadata: string | null | undefined): Record<string, any> {
  try {
    const note = JSON.parse(metadata || "{}");
    return note && typeof note === "object" ? note : {};
  } catch {
    return {};
  }
}

/**
 * The deposits of this conversation paid on an older quote or a deposit link, with their refunds, out
 * of the ledger rows of its two people that are linked to no sitting. Their note names the conversation.
 */
export function linkDepositRows<
  T extends {
    id: number;
    type: string | null;
    stripePaymentId: string | null;
    metadata: string | null;
  },
>(rows: readonly T[], conversationId: number): T[] {
  const deposits = rows.filter(
    r =>
      r.type === "deposit" &&
      Number(noteOf(r.metadata).conversationId) === conversationId
  );
  const paid = new Set(deposits.map(r => r.stripePaymentId).filter(Boolean));
  return rows.filter(
    r =>
      deposits.includes(r) ||
      (r.type === "refund" && paid.has(r.stripePaymentId))
  );
}
