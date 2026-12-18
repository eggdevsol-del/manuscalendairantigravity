/**
 * The words a client is sent about a no-show, when the artist chooses to send them. Shared by the
 * server, which sends them, and the artist's screen, which shows them before the artist chooses, so
 * the two never say different things.
 *
 * Nothing is refunded on a no-show: the artist keeps whatever was paid. The words say "deposit kept"
 * only when what was paid is no more than the deposit; a sitting paid beyond it says the amount paid
 * is kept, so the client never expects the rest back.
 */

/** What a no-show keeps: nothing was paid, only the deposit, or more than the deposit. */
export type NoShowKept = "nothing" | "deposit" | "paid";

/** What the artist keeps of a no-show, from what was paid and the deposit, both in cents. */
export function noShowKept(
  paidCents: number,
  depositCents: number
): NoShowKept {
  const paid = Number(paidCents) || 0;
  if (paid <= 0) return "nothing";
  const deposit = Number(depositCents) || 0;
  return deposit > 0 && paid <= deposit ? "deposit" : "paid";
}

/** The thread line the client sees. */
export function noShowLine(kept: NoShowKept): string {
  if (kept === "deposit") return "Marked as a no-show, deposit kept.";
  if (kept === "paid") return "Marked as a no-show. The amount paid is kept.";
  return "Marked as a no-show.";
}

/** The push the client gets, with the sitting's day and time on its own clock. */
export function noShowPushBody(when: string, kept: NoShowKept): string {
  const tail =
    kept === "deposit"
      ? ", and the deposit is kept"
      : kept === "paid"
        ? ", and the amount paid is kept"
        : "";
  return `Your sitting on ${when} was marked as a no-show${tail}.`;
}
