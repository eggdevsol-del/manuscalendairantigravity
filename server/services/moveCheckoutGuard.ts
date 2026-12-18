/* A time another client is paying for right now.

   A pending quote with an open Stripe checkout does not hold its dates in busy time unless the artist
   holds quoted dates, but its payment may land at any moment and book those sittings. A move into that
   time (an artist's proposal, a client's ask, or the artist agreeing to one) is refused until the
   checkout settles, the same rule proposeReschedule applies. Read on the caller's handle, so inside a
   transaction it sees that transaction's rows. */
import { and, eq, isNotNull, lt, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";

const stamp = (date: Date) => date.toISOString().slice(0, 19).replace("T", " ");

/** True when a pending quote of this artist with an open checkout has a sitting overlapping [start, end). */
export async function checkoutOverlaps(
  db: any,
  artistId: string,
  start: Date,
  end: Date
): Promise<boolean> {
  const rows = await db
    .select({ id: s.sessionPlans.id })
    .from(s.sessionPlanItems)
    .innerJoin(
      s.sessionPlans,
      eq(s.sessionPlanItems.sessionPlanId, s.sessionPlans.id)
    )
    .where(
      and(
        eq(s.sessionPlans.artistId, artistId),
        eq(s.sessionPlans.status, "pending"),
        isNotNull(s.sessionPlans.stripeSessionId),
        lt(s.sessionPlanItems.startsAt, stamp(end)),
        sql`DATE_ADD(${s.sessionPlanItems.startsAt}, INTERVAL ${s.sessionPlanItems.durationMinutes} MINUTE) > ${stamp(start)}`
      )
    )
    .limit(1);
  return rows.length > 0;
}
