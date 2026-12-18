/* A discounted balance payment still open on a sitting.

   A balance checkout that uses an offer was judged against the sitting's date when it started
   (offerBalance.ts). While it is open its payment may land at any moment, so a move of the sitting is
   refused until it settles or is cancelled: a client's ask, and the artist agreeing to one. Read on the
   caller's handle, so inside a transaction it sees that transaction's rows. */
import { and, eq } from "drizzle-orm";
import * as s from "../../drizzle/schema";

/**
 * True when a balance checkout with an offer is open on the sitting. That discount was judged against
 * the sitting's date when the checkout started, so the time must not change under it.
 */
export async function offerBalanceCheckoutOpen(
  db: any,
  bookingId: number
): Promise<boolean> {
  const rows: { offerId: number | null }[] = await db
    .select({ offerId: s.offerBalanceCheckouts.offerId })
    .from(s.offerBalanceCheckouts)
    .where(
      and(
        eq(s.offerBalanceCheckouts.bookingId, bookingId),
        eq(s.offerBalanceCheckouts.status, "reserved")
      )
    );
  // a sitting has few balance checkouts: the offer is told apart here
  return rows.some(row => row.offerId != null);
}
