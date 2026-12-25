/* Waitlist offers whose time to answer has passed are closed on the server.

   expireOffers (scheduler, every 5 minutes): every 'offered' entry with expiresAt <= now goes back to
   'waiting' with its offer cleared, and a line in the thread says so (no push: the client already
   treated it as expired, and waitlist.list keeps showing 'expired' for the minutes before the tick).

   The line is written only for an offer this release sent (offeredAt set) that closed within the last
   day. Offers left open from before this release, or that closed long ago, go back to waiting
   silently: a note about a forgotten offer would only lift an old thread to the top of both inboxes.

   A last-minute slot offer (source 'slot_offer') is cancelled instead of going back to waiting, and
   its line says only that the time has closed: its person never joined the waitlist.

   Each entry is claimed with a conditional UPDATE (status still 'offered' and still expired) checked by
   affectedRows, in its own transaction, so two server instances, a restart, or an accept that won the
   row a moment earlier never produce a second message. */
import { and, asc, eq, lte } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { getDb, withDatabaseTransaction } from "./core";
import { formatWhen, postSystemMessage } from "./notify";
import type { SchedulerStep } from "./scheduler";
import { closedOfferState, readStamp, stamp } from "./waitlistOffers";

/** How many lapsed offers one run reads. The next tick picks up the rest. */
export const EXPIRY_BATCH = 100;

/** An offer that closed longer ago than this goes back to waiting with no line in the thread. */
export const TELL_WITHIN_MS = 24 * 3600000;

/** Closes one lapsed offer inside the caller's transaction. True when this run closed it. */
export async function expireOffer(
  tx: any,
  entryId: number,
  now: Date
): Promise<boolean> {
  const [entry] = await tx
    .select({
      id: s.waitlistEntries.id,
      artistId: s.waitlistEntries.artistId,
      conversationId: s.waitlistEntries.conversationId,
      startsAt: s.waitlistEntries.startsAt,
      offerGroupId: s.waitlistEntries.offerGroupId,
      offeredAt: s.waitlistEntries.offeredAt,
      expiresAt: s.waitlistEntries.expiresAt,
      source: s.waitlistEntries.source,
    })
    .from(s.waitlistEntries)
    .where(eq(s.waitlistEntries.id, entryId))
    .limit(1);
  if (!entry) return false;
  const [result] = await tx
    .update(s.waitlistEntries)
    .set(closedOfferState(entry.source))
    .where(
      and(
        eq(s.waitlistEntries.id, entryId),
        eq(s.waitlistEntries.status, "offered"),
        lte(s.waitlistEntries.expiresAt, stamp(now))
      )
    );
  if (Number(result?.affectedRows) !== 1) return false;
  const closedAt = readStamp(entry.expiresAt);
  if (!entry.offeredAt || !closedAt || +closedAt < +now - TELL_WITHIN_MS)
    return true;
  const [settings] = await tx
    .select({ timeZone: s.artistSettings.timeZone })
    .from(s.artistSettings)
    .where(eq(s.artistSettings.userId, entry.artistId))
    .limit(1);
  const when = entry.startsAt
    ? formatWhen(entry.startsAt, settings?.timeZone ?? null)
    : null;
  const slot = entry.source === "slot_offer";
  const closed = when
    ? `The offer for ${when} has closed.`
    : "The offer has closed.";
  await postSystemMessage(tx, {
    conversationId: entry.conversationId,
    senderId: entry.artistId,
    text: slot ? closed : `${closed} You are still on the earlier-time list.`,
    metadata: {
      type: "waitlist_offer_closed",
      entryId: entry.id,
      offerGroupId: entry.offerGroupId ?? null,
    },
  });
  return true;
}

/** Closes every lapsed offer, one transaction each; one failing never stops the others. */
export async function expireOffers(now = new Date()) {
  const db = await getDb();
  if (!db) return { expired: 0, failed: 0 };
  const due: { id: number }[] = await db
    .select({ id: s.waitlistEntries.id })
    .from(s.waitlistEntries)
    .where(
      and(
        eq(s.waitlistEntries.status, "offered"),
        lte(s.waitlistEntries.expiresAt, stamp(now))
      )
    )
    .orderBy(asc(s.waitlistEntries.expiresAt))
    .limit(EXPIRY_BATCH);
  let expired = 0;
  let failed = 0;
  for (const { id } of due) {
    try {
      if (await withDatabaseTransaction(tx => expireOffer(tx, id, now)))
        expired++;
    } catch (error) {
      failed++;
      console.error(`[offerExpiry] Could not close offer ${id}`, error);
    }
  }
  return { expired, failed };
}

export const expireOffersStep: SchedulerStep = {
  name: "close lapsed waitlist offers",
  everyMinutes: 5,
  run: now => expireOffers(now),
};
