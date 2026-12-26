/* Waitlist offers: one time offered to one or several waiting clients, taken back, or let go when
   someone else's deposit takes the time.

   - sendOffer (waitlist.offerMany, and waitlist.offer for one person): under the artist's users row
     lock, checks the deposit rule, the working hours and every writer's busy time, then locks the
     entries in id order and offers the same time to each that can take it. Every entry of one send
     shares an offerGroupId, so the time counts once in busy time and the first deposit wins.
   - withdrawOffers (waitlist.withdrawOffer): one entry, or a whole group, goes back to waiting.
   - releaseTakenOffers (fulfilment): once a deposit books a time, every other live offer over it goes
     back to waiting and its client is told they are still on the waitlist.
   - returnPlanEntry: a quote that came from an offer and will never be booked puts its client back on
     the waitlist.
   A last-minute slot offer (source 'slot_offer', waitlist.offerSlot) is never put back to waiting by
   any of these: its person never joined the waitlist, so it is cancelled instead (closedOfferState).

   Lock order everywhere: (plan row), artist users row, then entries in id order. */
import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { confirmedOutside, requireHoursConfirmed } from "./businessHoursGuard";
import { conflictMessage, firstBusyConflict, WRITER_KINDS } from "./busyTime";
import { emailTimeOffered } from "./clientEmails";
import { formatWhen, postSystemMessage, queuePush } from "./notify";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { effectivePaymentTier } from "./paymentEntitlements";
import { requireTierDeposit } from "../domain/fees";
import { SLOT_TAKEN_TEXT, SLOT_WITHDRAWN_TEXT } from "../domain/waitlist";

/** The most people one offer goes to. */
export const MAX_OFFER_PEOPLE = 20;

/** What an entry carries while it is offered; cleared when it goes back to waiting. */
export const CLEARED_OFFER = {
  status: "waiting" as const,
  startsAt: null,
  durationMinutes: null,
  estimateCents: null,
  depositCents: null,
  expiresAt: null,
  offerGroupId: null,
  offeredAt: null,
};

/**
 * What an entry becomes when its offer closes without a booking: a waitlist entry goes back to waiting
 * with the offer cleared; a last-minute slot offer is cancelled, because its person never joined the
 * waitlist and must not stay on it.
 */
export function closedOfferState(source: string | null | undefined) {
  return source === "slot_offer"
    ? { ...CLEARED_OFFER, status: "cancelled" as const }
    : CLEARED_OFFER;
}

export const TAKEN_TEXT =
  "This time has been taken; you are still on the earlier-time list";
export const WITHDRAWN_TEXT =
  "Your artist took this offer back; you are still on the earlier-time list";
export const STARTED_PAYING =
  "They have started paying; withdraw the quote in the thread instead.";

const MIN = 60000;
const HOUR = 3600000;

/** A Date as the database's UTC "YYYY-MM-DD HH:mm:ss". */
export const stamp = (date: Date) =>
  date.toISOString().slice(0, 19).replace("T", " ");
/** The database's UTC "YYYY-MM-DD HH:mm:ss" (or ISO) as a Date, or null. */
export function readStamp(value: unknown): Date | null {
  if (value == null || value === "") return null;
  const text = String(value).trim();
  const at = new Date(
    /[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(" ", "T")}Z`
  );
  return Number.isFinite(+at) ? at : null;
}

type Entry = typeof s.waitlistEntries.$inferSelect;

export interface OfferInput {
  ids: number[];
  startsAt: string;
  durationMinutes: number;
  estimateCents: number;
  depositCents: number;
  expiresInHours: number;
  confirmedOutsideHours?: string[];
  timeZone?: string;
  /**
   * waitlist.offer only, as it always has: an entry holding a live offer of its own (one sent to no
   * one else) has that offer replaced by this one. A live offer shared with others is still skipped.
   */
  replaceSingle?: boolean;
}

export type SkipReason = "not_found" | "not_waiting" | "live_offer";

export interface OfferResult {
  offerGroupId: string;
  offered: number[];
  skipped: { id: number; reason: SkipReason }[];
}

/** True when an entry may be sent a new offer: waiting, or holding an offer whose time has passed. */
export function canReceiveOffer(entry: Entry, now: Date) {
  // a last-minute slot offer is not a place on the waitlist: it is never offered another time
  if (entry.source === "slot_offer") return false;
  if (entry.status === "waiting") return true;
  if (entry.status !== "offered") return false;
  const expires = readStamp(entry.expiresAt);
  return !expires || +expires <= +now;
}

export async function lockArtist(db: any, artistId: string) {
  await db
    .select({ id: s.users.id })
    .from(s.users)
    .where(eq(s.users.id, artistId))
    .for("update");
}

/**
 * True when an entry's offer was sent to others too: someone else still holds it open or has accepted
 * it. An offer with no group (sent before group offers) is its own. Read after the artist lock.
 */
async function sharesOffer(db: any, artistId: string, entry: Entry) {
  if (!entry.offerGroupId) return false;
  const [other] = await db
    .select({ id: s.waitlistEntries.id })
    .from(s.waitlistEntries)
    .where(
      and(
        eq(s.waitlistEntries.artistId, artistId),
        eq(s.waitlistEntries.offerGroupId, entry.offerGroupId),
        ne(s.waitlistEntries.id, entry.id),
        inArray(s.waitlistEntries.status, ["offered", "accepted"])
      )
    )
    .limit(1);
  return !!other;
}

/**
 * Offers one time to every listed entry that can take it, inside the caller's transaction. Refuses
 * (before writing) a bad deposit, hours that were not confirmed, or a time something else takes.
 * Entries that are not the artist's, not waiting, or holding a live offer are skipped and reported
 * (with replaceSingle, a live offer sent to that entry alone is replaced instead).
 */
export async function sendOffer(
  db: any,
  artistId: string,
  input: OfferInput,
  now = new Date()
): Promise<OfferResult> {
  await lockArtist(db, artistId);
  const settings = await db.query.artistSettings.findFirst({
    where: eq(s.artistSettings.userId, artistId),
  });
  requireTierDeposit(await effectivePaymentTier(settings), [input]);
  const start = new Date(input.startsAt);
  const end = new Date(+start + input.durationMinutes * MIN);
  // whole seconds, as stored, so the card and the entry say the same time
  const expiry = new Date(
    Math.floor(Math.min(+start, +now + input.expiresInHours * HOUR) / 1000) *
      1000
  );
  if (
    !Number.isFinite(+start) ||
    +start <= +now ||
    input.depositCents > input.estimateCents
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Choose a future time and a deposit no greater than the estimate.",
    });
  requireHoursConfirmed(
    settings,
    [{ start, end }],
    input.confirmedOutsideHours
  );

  const ids = Array.from(new Set(input.ids)).sort((a, b) => a - b);
  // one locking read in id order: every writer locks entries in the same order
  const rows: Entry[] = await db
    .select()
    .from(s.waitlistEntries)
    .where(inArray(s.waitlistEntries.id, ids))
    .orderBy(asc(s.waitlistEntries.id))
    .for("update");
  const byId = new Map(rows.map(row => [row.id, row]));
  const skipped: OfferResult["skipped"] = [];
  const eligible: Entry[] = [];
  for (const id of ids) {
    const entry = byId.get(id);
    if (!entry || entry.artistId !== artistId)
      skipped.push({ id, reason: "not_found" });
    else if (canReceiveOffer(entry, now)) eligible.push(entry);
    else if (
      input.replaceSingle &&
      entry.status === "offered" &&
      !(await sharesOffer(db, artistId, entry))
    )
      eligible.push(entry);
    else
      skipped.push({
        id,
        reason: entry.status === "offered" ? "live_offer" : "not_waiting",
      });
  }

  // sittings, held move requests, held quotes and other live offers all take time
  const clash = await firstBusyConflict(db, artistId, start, end, {
    kinds: WRITER_KINDS,
    excludeEntryIds: eligible.map(e => e.id),
    now,
  });
  if (clash)
    throw new TRPCError({
      code: "CONFLICT",
      message: conflictMessage(clash, settings?.timeZone),
    });
  const offerGroupId = randomUUID();
  if (!eligible.length) return { offerGroupId, offered: [], skipped };

  const zone = settings?.timeZone ?? null;
  const when = formatWhen(start, zone);
  const until = formatWhen(expiry, zone);
  const offered: number[] = [];
  for (const entry of eligible) {
    const [result] = await db
      .update(s.waitlistEntries)
      .set({
        status: "offered",
        startsAt: stamp(start),
        durationMinutes: input.durationMinutes,
        estimateCents: input.estimateCents,
        depositCents: input.depositCents,
        expiresAt: stamp(expiry),
        offerGroupId,
        offeredAt: stamp(now),
      })
      .where(
        and(
          eq(s.waitlistEntries.id, entry.id),
          inArray(s.waitlistEntries.status, ["waiting", "offered"])
        )
      );
    if (Number(result?.affectedRows ?? 1) < 1) {
      skipped.push({ id: entry.id, reason: "not_waiting" });
      continue;
    }
    offered.push(entry.id);
    await postSystemMessage(db, {
      conversationId: entry.conversationId,
      senderId: artistId,
      text: `A time has opened up: ${when}. Review it before ${until}. The session is confirmed once the deposit is paid.`,
      metadata: {
        type: "waitlist_offer",
        entryId: entry.id,
        offerGroupId,
        startsAt: start.toISOString(),
        endsAt: end.toISOString(),
        // the zone the words above are written in
        timeZone: getBusinessTimezone(zone),
        durationMinutes: input.durationMinutes,
        estimateCents: input.estimateCents,
        depositCents: input.depositCents,
        expiresAt: expiry.toISOString(),
        ...(confirmedOutside({ start, end }, input.confirmedOutsideHours)
          ? { outsideHoursConfirmed: true }
          : {}),
      },
    });
    await queuePush(db, {
      toUserId: entry.clientId,
      fromUserId: artistId,
      title: "A time has opened up",
      body: `Your artist has offered you ${when}. Review it before ${until}.`,
      url: "/waitlist",
      data: { type: "waitlist_offer", entryId: entry.id },
    });
    await emailTimeOffered(db, {
      entryId: entry.id,
      offerGroupId,
      artistId,
      clientId: entry.clientId,
      expiresAt: expiry,
    });
  }
  return { offerGroupId, offered, skipped };
}

/** How many of a conversation's newest system lines are read to find an offer's own line. */
const OFFER_LINES = 200;

/**
 * True when the artist confirmed this exact offer as outside their hours as they sent it. Read from the
 * offer's own line in the thread (the artist's, matched on the entry, its group, start and length), so
 * a confirmation given for one time never covers another, or an offer whose hours changed after it went.
 */
export async function offerConfirmedOutsideHours(
  db: any,
  entry: Entry
): Promise<boolean> {
  const start = readStamp(entry.startsAt);
  if (!start) return false;
  const lines: { metadata: string | null }[] = await db
    .select({ metadata: s.messages.metadata })
    .from(s.messages)
    .where(
      and(
        eq(s.messages.conversationId, entry.conversationId),
        eq(s.messages.senderId, entry.artistId),
        eq(s.messages.messageType, "system")
      )
    )
    .orderBy(desc(s.messages.id))
    .limit(OFFER_LINES);
  return lines.some(line => {
    let sent: any;
    try {
      sent = JSON.parse(line.metadata || "{}");
    } catch {
      return false;
    }
    return (
      sent?.type === "waitlist_offer" &&
      sent.outsideHoursConfirmed === true &&
      Number(sent.entryId) === entry.id &&
      (sent.offerGroupId ?? null) === (entry.offerGroupId ?? null) &&
      Date.parse(sent.startsAt) === +start &&
      Number(sent.durationMinutes) === Number(entry.durationMinutes)
    );
  });
}

/**
 * Takes back one offer (by entry id) or every offer of a group, inside the caller's transaction. An
 * entry whose client has accepted (and may be paying) is never changed here: the quote in the thread is
 * withdrawn instead. Returns the entries that went back to waiting and how many are being paid for.
 */
export async function withdrawOffers(
  db: any,
  artistId: string,
  target: { id?: number; offerGroupId?: string }
): Promise<{ withdrawn: number[]; stillPaying: number }> {
  await lockArtist(db, artistId);
  const rows: Entry[] = await db
    .select()
    .from(s.waitlistEntries)
    .where(
      target.id !== undefined
        ? eq(s.waitlistEntries.id, target.id)
        : and(
            eq(s.waitlistEntries.artistId, artistId),
            eq(s.waitlistEntries.offerGroupId, target.offerGroupId!)
          )
    )
    .orderBy(asc(s.waitlistEntries.id))
    .for("update");
  if (target.id !== undefined) {
    const [entry] = rows;
    if (!entry || entry.artistId !== artistId)
      throw new TRPCError({ code: "FORBIDDEN" });
    if (entry.status === "accepted")
      throw new TRPCError({ code: "CONFLICT", message: STARTED_PAYING });
    if (entry.status !== "offered")
      throw new TRPCError({
        code: "CONFLICT",
        message: "This offer has already closed.",
      });
  }
  const own = rows.filter(row => row.artistId === artistId);
  if (!own.length) throw new TRPCError({ code: "NOT_FOUND" });
  const open = own.filter(row => row.status === "offered");
  const stillPaying = own.filter(row => row.status === "accepted").length;
  if (!open.length)
    throw stillPaying
      ? new TRPCError({ code: "CONFLICT", message: STARTED_PAYING })
      : new TRPCError({
          code: "CONFLICT",
          message: "This offer has already closed.",
        });
  const withdrawn: number[] = [];
  for (const entry of open) {
    const [result] = await db
      .update(s.waitlistEntries)
      .set(closedOfferState(entry.source))
      .where(
        and(
          eq(s.waitlistEntries.id, entry.id),
          eq(s.waitlistEntries.status, "offered")
        )
      );
    if (Number(result?.affectedRows ?? 1) < 1) continue;
    withdrawn.push(entry.id);
    await postSystemMessage(db, {
      conversationId: entry.conversationId,
      senderId: artistId,
      text:
        entry.source === "slot_offer" ? SLOT_WITHDRAWN_TEXT : WITHDRAWN_TEXT,
      metadata: {
        type: "waitlist_offer_withdrawn",
        entryId: entry.id,
        offerGroupId: entry.offerGroupId ?? null,
      },
    });
  }
  return { withdrawn, stillPaying };
}

/**
 * Once a deposit has booked `ranges`, every other offer that cannot be taken any more goes back to
 * waiting: the rest of the booked quote's own group, and any live offer over the same time. Each client
 * is told, in the thread and by push. The caller holds the artist lock; entries are locked in id order.
 */
export async function releaseTakenOffers(
  db: any,
  artistId: string,
  ranges: readonly { start: Date; end: Date }[],
  offerGroupId: string | null
): Promise<number[]> {
  const candidates: Entry[] = await db
    .select()
    .from(s.waitlistEntries)
    .where(
      and(
        eq(s.waitlistEntries.artistId, artistId),
        eq(s.waitlistEntries.status, "offered")
      )
    );
  const hit = candidates.filter(entry => {
    if (offerGroupId && entry.offerGroupId === offerGroupId) return true;
    const start = readStamp(entry.startsAt);
    const minutes = Number(entry.durationMinutes);
    if (!start || !(minutes > 0)) return false;
    const end = +start + minutes * MIN;
    return ranges.some(r => +start < +r.end && end > +r.start);
  });
  if (!hit.length) return [];
  const locked: Entry[] = await db
    .select()
    .from(s.waitlistEntries)
    .where(
      inArray(
        s.waitlistEntries.id,
        hit.map(e => e.id)
      )
    )
    .orderBy(asc(s.waitlistEntries.id))
    .for("update");
  const released: number[] = [];
  for (const entry of locked) {
    if (entry.status !== "offered") continue;
    const [result] = await db
      .update(s.waitlistEntries)
      .set(closedOfferState(entry.source))
      .where(
        and(
          eq(s.waitlistEntries.id, entry.id),
          eq(s.waitlistEntries.status, "offered")
        )
      );
    if (Number(result?.affectedRows ?? 1) < 1) continue;
    released.push(entry.id);
    await tellTaken(db, entry, artistId);
  }
  return released;
}

/**
 * Tells a client whose offer or quote lost the time that they are still on the waitlist, or, for a
 * last-minute slot offer (they never joined it), only that someone else took the time.
 */
export async function tellTaken(
  db: any,
  entry: Pick<Entry, "id" | "conversationId" | "clientId" | "offerGroupId"> & {
    source?: string | null;
  },
  artistId: string
) {
  if (entry.source === "slot_offer") {
    await postSystemMessage(db, {
      conversationId: entry.conversationId,
      senderId: artistId,
      text: SLOT_TAKEN_TEXT,
      metadata: {
        type: "waitlist_offer_taken",
        entryId: entry.id,
        offerGroupId: entry.offerGroupId ?? null,
        source: "slot_offer",
      },
    });
    await queuePush(db, {
      toUserId: entry.clientId,
      fromUserId: artistId,
      title: "This time has been taken",
      body: "Someone else took this last-minute time first.",
      url: `/chat/${entry.conversationId}`,
      data: { type: "waitlist_offer_taken", entryId: entry.id },
    });
    return;
  }
  await postSystemMessage(db, {
    conversationId: entry.conversationId,
    senderId: artistId,
    text: TAKEN_TEXT,
    metadata: {
      type: "waitlist_offer_taken",
      entryId: entry.id,
      offerGroupId: entry.offerGroupId ?? null,
    },
  });
  await queuePush(db, {
    toUserId: entry.clientId,
    fromUserId: artistId,
    title: "This time has been taken",
    body: "Someone else booked it first. You are still on the earlier-time list.",
    url: "/waitlist",
    data: { type: "waitlist_offer_taken", entryId: entry.id },
  });
}

/**
 * The waitlist entry a quote was accepted from goes back to waiting (offer fields cleared), so its
 * client stays on the waitlist when that quote will never be booked; a last-minute slot offer's entry
 * is cancelled instead (closedOfferState). Returns the entry with its source, or null when the quote
 * did not come from the waitlist. Found by a plain read narrowed by the artist (so the
 * waitlist's artist indexes serve it), changed by primary key.
 */
export async function returnPlanEntry(
  db: any,
  artistId: string,
  planId: number
): Promise<Pick<
  Entry,
  "id" | "conversationId" | "clientId" | "offerGroupId" | "source"
> | null> {
  const [entry] = await db
    .select({
      id: s.waitlistEntries.id,
      conversationId: s.waitlistEntries.conversationId,
      clientId: s.waitlistEntries.clientId,
      offerGroupId: s.waitlistEntries.offerGroupId,
      status: s.waitlistEntries.status,
      source: s.waitlistEntries.source,
    })
    .from(s.waitlistEntries)
    .where(
      and(
        eq(s.waitlistEntries.artistId, artistId),
        eq(s.waitlistEntries.sessionPlanId, planId)
      )
    )
    .limit(1);
  if (!entry || entry.status !== "accepted") return null;
  await db
    .update(s.waitlistEntries)
    .set({ ...closedOfferState(entry.source), sessionPlanId: null })
    .where(
      and(
        eq(s.waitlistEntries.id, entry.id),
        eq(s.waitlistEntries.sessionPlanId, planId),
        eq(s.waitlistEntries.status, "accepted")
      )
    );
  return entry;
}
