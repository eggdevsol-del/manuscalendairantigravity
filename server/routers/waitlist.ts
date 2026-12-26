import {
  confirmedOutside,
  confirmedOutsideHoursInput,
  requireHoursConfirmed,
  requireWithinArtistHours,
} from "../services/businessHoursGuard";
import { artistCanAcceptPayments } from "../services/artistPaymentReadiness";
import { effectivePaymentTier } from "../services/paymentEntitlements";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { and, asc, eq, desc, inArray, gte, ne, or } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { artistProcedure, protectedProcedure, router } from "../_core/trpc";
import { withDatabaseTransaction, getDb } from "../services/core";
import { requireArtist, requireConversationAccess } from "../services/access";
import * as schema from "../../drizzle/schema";
import { calculateTransactionFees, requireTierDeposit } from "../domain/fees";
import {
  conflictMessage,
  firstBusyConflict,
  overlappingCheckouts,
  overlappingPendingPlans,
  WRITER_KINDS,
} from "../services/busyTime";
import {
  assertOfferAvailable,
  MAX_SLOT_PEOPLE,
  MOVE_WORDS,
  PAYING_STATES,
  SLOT_WITHDRAWN_TEXT,
} from "../domain/waitlist";
import {
  lockArtist,
  MAX_OFFER_PEOPLE,
  offerConfirmedOutsideHours,
  readStamp,
  sendOffer,
  stamp,
  STARTED_PAYING,
  withdrawOffers,
} from "../services/waitlistOffers";
import { emailTimeOffered } from "../services/clientEmails";
import { formatWhen, postSystemMessage, queuePush } from "../services/notify";
import { closePendingMoveRequests } from "../services/rescheduleApproval";
import {
  cancelCheckouts,
  releaseTakenTime,
} from "../services/sessionPlanFulfillment";
import { offerDateRefusal } from "../services/clientMoveRequests";
import { offerBalanceCheckoutOpen } from "../services/offerBalanceGuard";
import { stripe } from "../services/stripe";
import { SOMEONE_PAYING_MESSAGE } from "./sessionPlans";
import { audience } from "./offers";
import { audienceSchema, type OfferAudience } from "../../shared/offerRules";
import { getBusinessTimezone } from "../../shared/utils/timezone";
const mysql = (date: Date) => date.toISOString().slice(0, 19).replace("T", " ");
const rowId = z.object({ id: z.number().int().positive() });

/** One time offered: when, how long, what it costs, how long the people have to answer. */
const offerTerms = {
  startsAt: z.string().datetime(),
  durationMinutes: z.number().int().min(15).max(1440),
  estimateCents: z.number().int().min(100).max(10000000),
  depositCents: z.number().int().min(100),
  expiresInHours: z.number().int().min(1).max(72),
  confirmedOutsideHours: confirmedOutsideHoursInput,
  /** The zone the offer was entered in; business hours are judged there. */
  timeZone: z.string().max(64).optional(),
};

/** Why one person could not be sent an offer, in the artist's words. */
const SKIP_WORDS = {
  not_found: "This entry is not on your waitlist.",
  not_waiting: "This entry cannot receive another offer.",
  live_offer:
    "They already have an offer waiting for an answer. Take it back first.",
  slot: "This is a last-minute time you posted, not someone on your waitlist.",
} as const;

/** A service the client may name when joining: one the artist shows to clients, matched by name. */
export function findWaitlistService(
  raw: unknown,
  name: string
): { name: string; durationHint: number | null } | null {
  let rows = raw;
  if (typeof rows === "string") {
    try {
      rows = JSON.parse(rows);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(rows)) return null;
  const wanted = name.trim().toLocaleLowerCase("en-AU");
  for (const row of rows) {
    if (!row || typeof row !== "object" || row.showInFunnel === false) continue;
    const own = typeof row.name === "string" ? row.name.trim() : "";
    if (!own || own.toLocaleLowerCase("en-AU") !== wanted) continue;
    const minutes = Math.round(Number(row.duration));
    return {
      name: own.slice(0, 255),
      durationHint:
        Number.isFinite(minutes) && minutes > 0 && minutes <= 1440
          ? minutes
          : null,
    };
  }
  return null;
}

/** Time to pay that a quote accepted from an offer always has, unless its sitting starts sooner. */
export const ACCEPT_GRACE_MINUTES = 30;

/**
 * When a quote accepted from an offer lapses: when the offer would have closed, but never less than
 * ACCEPT_GRACE_MINUTES after accepting (someone who accepts at the last minute still has time to pay),
 * and never after the sitting starts. Stored form, UTC.
 */
export function quoteExpiry(
  offerExpiresAt: string,
  startsAt: string,
  now: Date
) {
  const at = (value: string) =>
    +new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  const until = Math.min(
    at(startsAt),
    Math.max(at(offerExpiresAt), +now + ACCEPT_GRACE_MINUTES * 60000)
  );
  return mysql(new Date(until));
}

/** A stored time ("2026-12-18 09:30:00", UTC) as ISO with Z; null when it cannot be read. */
function isoUtc(value: string | null): string | null {
  if (!value) return null;
  const at = new Date(
    value.includes("T") ? value : value.replace(" ", "T") + "Z"
  );
  return Number.isFinite(at.getTime()) ? at.toISOString() : null;
}

interface WaitlistListRow {
  id: number;
  conversationId: number;
  note: string;
  status: "waiting" | "offered" | "accepted" | "declined" | "cancelled";
  startsAt: string | null;
  durationMinutes: number | null;
  estimateCents: number | null;
  depositCents: number | null;
  expiresAt: string | null;
  sessionPlanId: number | null;
  offerGroupId: string | null;
  offeredAt: string | null;
  createdAt: string | null;
  serviceName: string | null;
  durationHint: number | null;
  source: "waitlist" | "slot_offer" | null;
  listEstimateCents: number | null;
  movedAppointmentId: number | null;
  clientId: string;
  artistId: string;
  name: string | null;
  avatar: string | null;
  businessName: string | null;
  displayName: string | null;
  planStatus: string | null;
  planExpiresAt: string | null;
}

/** What every viewer of an entry sees. */
function baseRow(r: WaitlistListRow, now: string) {
  const slot = r.source === "slot_offer";
  // a slot offer that something else put back to waiting has closed: the person never joined
  const status = slot && r.status === "waiting" ? "cancelled" : r.status;
  return {
    id: r.id,
    conversationId: r.conversationId,
    note: r.note,
    status,
    startsAt: r.startsAt,
    durationMinutes: r.durationMinutes,
    estimateCents: r.estimateCents,
    depositCents: r.depositCents,
    expiresAt: r.expiresAt,
    sessionPlanId: r.sessionPlanId,
    planStatus: r.planStatus,
    /** When they joined, ISO with Z. */
    createdAt: isoUtc(r.createdAt),
    serviceName: r.serviceName,
    /** The service's length in minutes when they joined; a hint, not a booking. */
    durationHint: r.durationHint,
    /** 'slot_offer': a last-minute time the artist posted; 'waitlist': someone who joined. */
    source: (slot ? "slot_offer" : "waitlist") as "waitlist" | "slot_offer",
    /** A slot offer's usual price, for the discount; null otherwise. */
    listEstimateCents: r.listEstimateCents ?? null,
    /** The sitting this offer moved, when it was taken as a move (waitlist.takeAsMove). */
    movedAppointmentId: r.movedAppointmentId ?? null,
    /** The other person: the client for the artist, the artist for a client. */
    name: r.name,
    avatar: r.avatar,
    expired: status === "offered" && (!r.expiresAt || r.expiresAt <= now),
  };
}

/** What closed an offer lately, read from the thread: shown to the client for a while. */
export interface OfferNews {
  kind: "taken" | "refunded" | "closed" | "withdrawn" | "moved";
  /** ISO with Z. */
  at: string;
  text: string;
}

/** One time posted to many people, as the artist's calendar draws it. */
export interface SlotSummary {
  /** People it is still open to, plus anyone paying for it. */
  count: number;
  /** People who accepted and have not paid yet. */
  paying: number;
  listEstimateCents: number | null;
  /** The usual price less the offered price, never below zero. */
  discountCents: number;
}

/** The added fields are optional in the type, so older readers and sample data need none of them. */
type WaitlistView = Omit<
  ReturnType<typeof baseRow>,
  "source" | "listEstimateCents" | "movedAppointmentId"
> & {
  source?: "waitlist" | "slot_offer";
  listEstimateCents?: number | null;
  movedAppointmentId?: number | null;
  /** Artist view only. */
  clientId?: string;
  clientAvatar?: string | null;
  /** Artist view only: one time offered to several people shares a group. */
  offerGroupId?: string | null;
  /** Artist view only: when the offer was sent, ISO with Z. */
  offeredAt?: string | null;
  /** Artist view only: a last-minute slot offer, one row for everyone it went to. */
  slot?: SlotSummary;
  /** Client view only. */
  artistName?: string;
  artistAvatar?: string | null;
  /** Client view only: what last closed an offer in this conversation, in the last two days. */
  news?: OfferNews | null;
  /** Client view only: someone else can still take, or is paying for, the same offer. */
  sharedOffer?: boolean;
  /** Client view only: until when no one else can book this time, ISO with Z; null when they could. */
  keptUntil?: string | null;
};

/**
 * How firmly each of a client's live offers is theirs. An offer that went to them alone is kept from
 * everyone until it closes, and one they accepted until its quote lapses. It is not kept while someone
 * else holds the same offer, or while another client has an unpaid quote over the time that they could
 * still pay (an accepted time refuses those, unless their checkout is already open).
 */
async function offerHolds(
  db: any,
  rows: readonly WaitlistListRow[],
  clientId: string,
  now: string
): Promise<Map<number, { sharedOffer: boolean; keptUntil: string | null }>> {
  const out = new Map<
    number,
    { sharedOffer: boolean; keptUntil: string | null }
  >();
  const live = rows.filter(
    r =>
      !!r.startsAt &&
      !!r.durationMinutes &&
      ((r.status === "offered" && !!r.expiresAt && r.expiresAt > now) ||
        (r.status === "accepted" && r.planStatus === "pending"))
  );
  if (!live.length) return out;
  const groups = Array.from(
    new Set(live.flatMap(r => (r.offerGroupId ? [r.offerGroupId] : [])))
  );
  const others: {
    offerGroupId: string | null;
    status: string;
    expiresAt: string | null;
  }[] = groups.length
    ? await db
        .select({
          offerGroupId: schema.waitlistEntries.offerGroupId,
          status: schema.waitlistEntries.status,
          expiresAt: schema.waitlistEntries.expiresAt,
        })
        .from(schema.waitlistEntries)
        .where(
          and(
            inArray(
              schema.waitlistEntries.artistId,
              Array.from(new Set(live.map(r => r.artistId)))
            ),
            inArray(schema.waitlistEntries.offerGroupId, groups),
            ne(schema.waitlistEntries.clientId, clientId),
            inArray(schema.waitlistEntries.status, ["offered", "accepted"])
          )
        )
    : [];
  for (const r of live) {
    const sharedOffer = others.some(
      o =>
        !!r.offerGroupId &&
        o.offerGroupId === r.offerGroupId &&
        (o.status === "accepted" || (!!o.expiresAt && o.expiresAt > now))
    );
    const accepted = r.status === "accepted";
    const until = accepted ? r.planExpiresAt : r.expiresAt;
    let keptUntil: string | null = null;
    if (!sharedOffer && until && until > now) {
      const start = readStamp(r.startsAt)!;
      const rivals = await (
        accepted ? overlappingCheckouts : overlappingPendingPlans
      )(
        db,
        r.artistId,
        [{ start, end: new Date(+start + r.durationMinutes! * 60000) }],
        r.sessionPlanId ? [r.sessionPlanId] : []
      );
      if (!rivals.length) keptUntil = isoUtc(until);
    }
    out.set(r.id, { sharedOffer, keptUntil });
  }
  return out;
}

/**
 * One waitlist entry as its viewer sees it. The artist sees who the person is (their id and photo);
 * a client sees only the artist, by the name and photo the artist's pay page uses, and never an id.
 */
function waitlistRow(
  r: WaitlistListRow,
  artist: boolean,
  now: string
): WaitlistView {
  const row = baseRow(r, now);
  if (artist)
    return {
      ...row,
      clientId: r.clientId,
      clientAvatar: r.avatar,
      offerGroupId: r.offerGroupId ?? null,
      offeredAt: isoUtc(r.offeredAt ?? null),
    };
  return {
    ...row,
    artistName: r.businessName || r.displayName || r.name || "Your artist",
    artistAvatar: r.avatar,
  };
}

/**
 * The artist's live last-minute slot offers, one row per group: still open to someone, or accepted by
 * someone who has not paid. The row says how many it is open to and the discount; a person's name is
 * given only once they have accepted. Groups that were booked, moved into or closed are left out.
 */
export function slotGroupRows(
  rows: readonly WaitlistListRow[],
  now: string
): WaitlistView[] {
  const groups = new Map<string, WaitlistListRow[]>();
  for (const r of rows) {
    if (r.source !== "slot_offer" || !r.offerGroupId) continue;
    groups.set(r.offerGroupId, [...(groups.get(r.offerGroupId) ?? []), r]);
  }
  const out: WaitlistView[] = [];
  for (const [group, members] of Array.from(groups)) {
    const sorted = [...members].sort((a, b) => a.id - b.id);
    const open = sorted.filter(
      r => r.status === "offered" && !!r.expiresAt && r.expiresAt > now
    );
    const paying = sorted.filter(
      r => r.status === "accepted" && r.planStatus === "pending"
    );
    // booked or moved into: it is a sitting now, drawn as one
    const taken = sorted.some(
      r =>
        r.status === "accepted" &&
        (r.planStatus === "accepted" || r.movedAppointmentId != null)
    );
    if (taken || (!open.length && !paying.length)) continue;
    const lead = paying[0] ?? open[0];
    const row = baseRow(lead, now);
    const list = lead.listEstimateCents ?? null;
    out.push({
      ...row,
      status: paying.length ? "accepted" : "offered",
      name: paying.length
        ? lead.name
        : `${open.length} ${open.length === 1 ? "person" : "people"}`,
      avatar: paying.length ? lead.avatar : null,
      expired: false,
      // the soonest any open offer closes
      expiresAt: open.length
        ? open.map(r => r.expiresAt!).sort()[0]
        : lead.expiresAt,
      offerGroupId: group,
      offeredAt: isoUtc(lead.offeredAt ?? null),
      ...(paying.length ? { clientId: lead.clientId } : {}),
      clientAvatar: paying.length ? lead.avatar : null,
      slot: {
        count: open.length + paying.length,
        paying: paying.length,
        listEstimateCents: list,
        discountCents: Math.max(0, (list ?? 0) - (lead.estimateCents ?? 0)),
      },
    });
  }
  return out;
}

/** The system lines that say an offer closed, by their metadata type. */
const NEWS_KINDS: Record<string, OfferNews["kind"]> = {
  waitlist_offer_taken: "taken",
  session_plan_taken: "taken",
  session_plan_refunded: "refunded",
  waitlist_offer_closed: "closed",
  waitlist_offer_withdrawn: "withdrawn",
  waitlist_moved: "moved",
};
const NEWS_DAYS = 2;

/** The latest line per conversation that closed an offer, from the thread's own system lines. */
export function offerNews(
  lines: readonly {
    conversationId: number;
    content: string;
    metadata: string | null;
    createdAt: string | null;
    id: number;
  }[]
): Map<number, OfferNews> {
  const out = new Map<number, OfferNews>();
  for (const line of [...lines].sort((a, b) => b.id - a.id)) {
    if (out.has(line.conversationId)) continue;
    let type = "";
    try {
      type = String(JSON.parse(line.metadata || "{}")?.type ?? "");
    } catch {
      continue;
    }
    const kind = NEWS_KINDS[type];
    const at = isoUtc(line.createdAt);
    if (!kind || !at) continue;
    out.set(line.conversationId, { kind, at, text: line.content });
  }
  return out;
}

const listColumns = {
  id: schema.waitlistEntries.id,
  conversationId: schema.waitlistEntries.conversationId,
  note: schema.waitlistEntries.note,
  status: schema.waitlistEntries.status,
  startsAt: schema.waitlistEntries.startsAt,
  durationMinutes: schema.waitlistEntries.durationMinutes,
  estimateCents: schema.waitlistEntries.estimateCents,
  depositCents: schema.waitlistEntries.depositCents,
  expiresAt: schema.waitlistEntries.expiresAt,
  sessionPlanId: schema.waitlistEntries.sessionPlanId,
  offerGroupId: schema.waitlistEntries.offerGroupId,
  offeredAt: schema.waitlistEntries.offeredAt,
  createdAt: schema.waitlistEntries.createdAt,
  serviceName: schema.waitlistEntries.serviceName,
  durationHint: schema.waitlistEntries.durationHint,
  source: schema.waitlistEntries.source,
  listEstimateCents: schema.waitlistEntries.listEstimateCents,
  movedAppointmentId: schema.waitlistEntries.movedAppointmentId,
  clientId: schema.waitlistEntries.clientId,
  name: schema.users.name,
  avatar: schema.users.avatar,
  artistId: schema.waitlistEntries.artistId,
  planStatus: schema.sessionPlans.status,
  planExpiresAt: schema.sessionPlans.expiresAt,
};

/* ---------------------------------------------------------------- last-minute slots */

/** One last-minute time, offered at a reduced price to a chosen audience. */
const slotInput = z
  .object({
    startsAt: z.string().datetime(),
    durationMinutes: z.number().int().min(15).max(1440),
    serviceName: z.string().trim().min(1).max(255).nullable().optional(),
    /** The usual price; the offered price is at most this. */
    listEstimateCents: z.number().int().min(100).max(10000000),
    estimateCents: z.number().int().min(100).max(10000000),
    depositCents: z.number().int().min(100),
    expiresInHours: z.number().int().min(1).max(72),
    audience: audienceSchema,
    /** The count the artist was shown; a different count now refuses, so they see who it goes to. */
    expectedCount: z.number().int().nonnegative().optional(),
    confirmedOutsideHours: confirmedOutsideHoursInput,
    timeZone: z.string().max(64).optional(),
  })
  .refine(v => v.estimateCents <= v.listEstimateCents, {
    message: "The offered price cannot be more than the usual price.",
  });

/**
 * Who a last-minute slot would reach: the artist's clients matching the filters (offers.audience:
 * only people with a conversation with this artist), less anyone who turned every offer off in
 * offer_preferences and anyone either side has blocked. Sorted, so the same filters give the same list.
 */
export async function slotRecipients(
  db: any,
  artistId: string,
  filters: OfferAudience
): Promise<string[]> {
  const ids: string[] = (await audience(db, artistId, filters)).filter(
    (id: string) => !!id && id !== artistId
  );
  if (!ids.length) return [];
  const preferences: { userId: string; push: unknown; sms: unknown }[] =
    await db
      .select({
        userId: schema.offerPreferences.userId,
        push: schema.offerPreferences.push,
        sms: schema.offerPreferences.sms,
      })
      .from(schema.offerPreferences)
      .where(inArray(schema.offerPreferences.userId, ids));
  // a saved preference with every channel off is an opt-out; no row at all is not
  const optedOut = new Set(
    preferences
      .filter(p => !Number(p.push) && !Number(p.sms))
      .map(p => p.userId)
  );
  const blocks: { blockerId: string; blockedId: string }[] = await db
    .select({
      blockerId: schema.userBlocks.blockerId,
      blockedId: schema.userBlocks.blockedId,
    })
    .from(schema.userBlocks)
    .where(
      or(
        and(
          eq(schema.userBlocks.blockerId, artistId),
          inArray(schema.userBlocks.blockedId, ids)
        ),
        and(
          inArray(schema.userBlocks.blockerId, ids),
          eq(schema.userBlocks.blockedId, artistId)
        )
      )
    );
  const blocked = new Set(
    blocks.map(b => (b.blockerId === artistId ? b.blockedId : b.blockerId))
  );
  return ids
    .filter(id => !optedOut.has(id) && !blocked.has(id))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const MIN = 60000;
const HOUR = 3600000;

/**
 * Takes back a last-minute slot offer: one entry or the whole group. Open offers are cancelled (the
 * person never joined the waitlist) and told; anyone who accepted is left (withdraw their quote). The
 * artist lock is taken first, then the entries in id order.
 */
async function withdrawSlotOffers(
  db: any,
  artistId: string,
  target: { id?: number; offerGroupId?: string }
): Promise<{ withdrawn: number[]; stillPaying: number }> {
  await lockArtist(db, artistId);
  const rows: (typeof schema.waitlistEntries.$inferSelect)[] = await db
    .select()
    .from(schema.waitlistEntries)
    .where(
      target.id !== undefined
        ? eq(schema.waitlistEntries.id, target.id)
        : and(
            eq(schema.waitlistEntries.artistId, artistId),
            eq(schema.waitlistEntries.offerGroupId, target.offerGroupId!)
          )
    )
    .orderBy(asc(schema.waitlistEntries.id))
    .for("update");
  const own = rows.filter(r => r.artistId === artistId);
  if (!own.length) throw new TRPCError({ code: "FORBIDDEN" });
  const open = own.filter(r => r.status === "offered");
  const stillPaying = own.filter(r => r.status === "accepted").length;
  if (!open.length)
    throw new TRPCError({
      code: "CONFLICT",
      message: stillPaying ? STARTED_PAYING : "This offer has already closed.",
    });
  const withdrawn: number[] = [];
  for (const entry of open) {
    const [result] = await db
      .update(schema.waitlistEntries)
      .set({ status: "cancelled" })
      .where(
        and(
          eq(schema.waitlistEntries.id, entry.id),
          eq(schema.waitlistEntries.status, "offered")
        )
      );
    if (Number(result?.affectedRows ?? 1) < 1) continue;
    withdrawn.push(entry.id);
    await postSystemMessage(db, {
      conversationId: entry.conversationId,
      senderId: artistId,
      text: SLOT_WITHDRAWN_TEXT,
      metadata: {
        type: "waitlist_offer_withdrawn",
        entryId: entry.id,
        offerGroupId: entry.offerGroupId ?? null,
        source: "slot_offer",
      },
    });
  }
  return { withdrawn, stillPaying };
}

/** Which of `ids` are this artist's last-minute slot offers (source is written once, never changed). */
async function slotEntryIds(
  db: any,
  artistId: string,
  ids: readonly number[]
): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows: { id: number }[] = await db
    .select({ id: schema.waitlistEntries.id })
    .from(schema.waitlistEntries)
    .where(
      and(
        inArray(schema.waitlistEntries.id, [...ids]),
        eq(schema.waitlistEntries.artistId, artistId),
        eq(schema.waitlistEntries.source, "slot_offer")
      )
    )
    .limit(ids.length);
  return new Set(rows.map(r => r.id));
}

export const waitlistRouter = router({
  list: protectedProcedure.query(async ({ ctx }): Promise<WaitlistView[]> => {
    const db = await getDb();
    if (!db) throw new Error("Database unavailable");
    const artist = ctx.user.role === "artist" || ctx.user.role === "admin";
    const joinOn = eq(
      schema.users.id,
      artist ? schema.waitlistEntries.clientId : schema.waitlistEntries.artistId
    );
    const rows: WaitlistListRow[] = (await db
      .select(listColumns)
      .from(schema.waitlistEntries)
      .innerJoin(schema.users, joinOn)
      .leftJoin(
        schema.sessionPlans,
        eq(schema.sessionPlans.id, schema.waitlistEntries.sessionPlanId)
      )
      .where(
        artist
          ? and(
              eq(schema.waitlistEntries.artistId, ctx.user.id),
              // the waitlist itself; slot offers come below, one row per time
              ne(schema.waitlistEntries.source, "slot_offer")
            )
          : eq(schema.waitlistEntries.clientId, ctx.user.id)
      )
      .orderBy(desc(schema.waitlistEntries.id))
      .limit(100)) as WaitlistListRow[];
    const now = mysql(new Date());
    if (artist) {
      // live slot offers whose time is still ahead (or under way): grouped, at most 50 people each
      const slots = (await db
        .select(listColumns)
        .from(schema.waitlistEntries)
        .innerJoin(schema.users, joinOn)
        .leftJoin(
          schema.sessionPlans,
          eq(schema.sessionPlans.id, schema.waitlistEntries.sessionPlanId)
        )
        .where(
          and(
            eq(schema.waitlistEntries.artistId, ctx.user.id),
            eq(schema.waitlistEntries.source, "slot_offer"),
            inArray(schema.waitlistEntries.status, ["offered", "accepted"]),
            gte(
              schema.waitlistEntries.startsAt,
              mysql(new Date(Date.now() - 24 * HOUR))
            )
          )
        )
        .orderBy(desc(schema.waitlistEntries.id))
        .limit(500)) as WaitlistListRow[];
      return [
        ...slotGroupRows(slots, now),
        ...rows.map(r =>
          waitlistRow(
            { ...r, businessName: null, displayName: null },
            true,
            now
          )
        ),
      ];
    }
    // a client sees each artist by the name their pay page uses (read apart, so a second settings
    // row can never repeat an entry)
    const names = new Map<
      string,
      { businessName: string | null; displayName: string | null }
    >();
    const artistIds = Array.from(new Set(rows.map(r => r.artistId)));
    if (artistIds.length)
      for (const s of await db.query.artistSettings.findMany({
        where: inArray(schema.artistSettings.userId, artistIds),
        columns: { userId: true, businessName: true, displayName: true },
      }))
        if (!names.has(s.userId)) names.set(s.userId, s);
    // what last closed an offer in each of their conversations, from the thread's system lines
    const conversationIds = Array.from(new Set(rows.map(r => r.conversationId)));
    const news = conversationIds.length
      ? offerNews(
          await db
            .select({
              id: schema.messages.id,
              conversationId: schema.messages.conversationId,
              content: schema.messages.content,
              metadata: schema.messages.metadata,
              createdAt: schema.messages.createdAt,
            })
            .from(schema.messages)
            .where(
              and(
                inArray(schema.messages.conversationId, conversationIds),
                eq(schema.messages.messageType, "system"),
                gte(
                  schema.messages.createdAt,
                  mysql(new Date(Date.now() - NEWS_DAYS * 24 * HOUR))
                )
              )
            )
            .orderBy(desc(schema.messages.id))
            .limit(200)
        )
      : new Map<number, OfferNews>();
    const holds = await offerHolds(db, rows, ctx.user.id, now);
    return rows.map(r => ({
      ...waitlistRow(
        {
          ...r,
          businessName: names.get(r.artistId)?.businessName ?? null,
          displayName: names.get(r.artistId)?.displayName ?? null,
        },
        false,
        now
      ),
      news: news.get(r.conversationId) ?? null,
      ...holds.get(r.id),
    }));
  }),
  /**
   * Who a last-minute slot would reach with these filters, and the most it may go to. The artist sees
   * the count before sending; offerSlot checks it again under the lock.
   */
  slotAudience: artistProcedure.input(audienceSchema).query(({ ctx, input }) =>
    withDatabaseTransaction(async db => {
      const ids = await slotRecipients(db, ctx.user.id, input);
      return { count: ids.length, max: MAX_SLOT_PEOPLE };
    })
  ),
  /**
   * A last-minute time at a reduced price, posted to a chosen audience of the artist's own clients (at
   * most 50; opt-outs and blocks left out). Each gets an offer card and a push; they share one offer
   * group, so the time counts once and the first deposit books it. Nothing goes out unless the artist
   * sends one. Refuses (before writing) a bad deposit, unconfirmed hours, or a time something holds.
   */
  offerSlot: artistProcedure.input(slotInput).mutation(({ ctx, input }) =>
    withDatabaseTransaction(async db => {
      const artistId = ctx.user.id;
      const now = new Date();
      await lockArtist(db, artistId);
      const settings = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, artistId),
      });
      requireTierDeposit(await effectivePaymentTier(settings), [input]);
      const start = new Date(input.startsAt);
      const end = new Date(+start + input.durationMinutes * MIN);
      const expiry = new Date(
        Math.floor(
          Math.min(+start, +now + input.expiresInHours * HOUR) / 1000
        ) * 1000
      );
      if (
        !Number.isFinite(+start) ||
        +start <= +now ||
        input.depositCents > input.estimateCents
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Choose a future time and a deposit no greater than the price.",
        });
      requireHoursConfirmed(
        settings,
        [{ start, end }],
        input.confirmedOutsideHours
      );
      const clash = await firstBusyConflict(db, artistId, start, end, {
        kinds: WRITER_KINDS,
        now,
      });
      if (clash)
        throw new TRPCError({
          code: "CONFLICT",
          message: conflictMessage(clash, settings?.timeZone),
        });
      const recipients = await slotRecipients(db, artistId, input.audience);
      if (
        input.expectedCount !== undefined &&
        recipients.length !== input.expectedCount
      )
        throw new TRPCError({
          code: "CONFLICT",
          message: "Your audience changed. Review the count and try again.",
        });
      if (!recipients.length)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "No one matches this audience yet.",
        });
      if (recipients.length > MAX_SLOT_PEOPLE)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This audience has ${recipients.length} people. A last-minute time goes to ${MAX_SLOT_PEOPLE} at most; narrow it first.`,
        });
      // each person's newest conversation with the artist; none, and they are not reached
      const conversations: { id: number; clientId: string | null }[] = await db
        .select({
          id: schema.conversations.id,
          clientId: schema.conversations.clientId,
        })
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.artistId, artistId),
            inArray(schema.conversations.clientId, recipients)
          )
        )
        .orderBy(desc(schema.conversations.id));
      const conversationOf = new Map<string, number>();
      for (const c of conversations)
        if (c.clientId && !conversationOf.has(c.clientId))
          conversationOf.set(c.clientId, c.id);

      const offerGroupId = randomUUID();
      const zone = settings?.timeZone ?? null;
      const when = formatWhen(start, zone);
      const until = formatWhen(expiry, zone);
      const service = input.serviceName?.trim() || null;
      const discount = input.listEstimateCents - input.estimateCents;
      const price = `A$${(input.estimateCents / 100).toFixed(2).replace(/\.00$/, "")}`;
      let count = 0;
      for (const clientId of recipients) {
        const conversationId = conversationOf.get(clientId);
        if (!conversationId) continue;
        const [created] = await db.insert(schema.waitlistEntries).values({
          artistId,
          clientId,
          conversationId,
          note: "",
          source: "slot_offer",
          status: "offered",
          startsAt: stamp(start),
          durationMinutes: input.durationMinutes,
          estimateCents: input.estimateCents,
          depositCents: input.depositCents,
          listEstimateCents: input.listEstimateCents,
          serviceName: service,
          expiresAt: stamp(expiry),
          offerGroupId,
          offeredAt: stamp(now),
        });
        count++;
        await postSystemMessage(db, {
          conversationId,
          senderId: artistId,
          text: `A last-minute time: ${when}${service ? `, ${service}` : ""}, ${price}${discount > 0 ? " (reduced)" : ""}. Review it before ${until}. The first deposit paid books it.`,
          metadata: {
            type: "waitlist_offer",
            source: "slot_offer",
            entryId: created.insertId,
            offerGroupId,
            startsAt: start.toISOString(),
            endsAt: end.toISOString(),
            // the zone the words above are written in
            timeZone: getBusinessTimezone(zone ?? undefined),
            durationMinutes: input.durationMinutes,
            estimateCents: input.estimateCents,
            listEstimateCents: input.listEstimateCents,
            depositCents: input.depositCents,
            serviceName: service,
            expiresAt: expiry.toISOString(),
            ...(confirmedOutside({ start, end }, input.confirmedOutsideHours)
              ? { outsideHoursConfirmed: true }
              : {}),
          },
        });
        await queuePush(db, {
          toUserId: clientId,
          fromUserId: artistId,
          title: "A last-minute time",
          body: `Your artist has a time free ${when}. Review it before ${until}.`,
          url: `/chat/${conversationId}`,
          data: { type: "waitlist_offer", entryId: created.insertId },
        });
        await emailTimeOffered(db, {
          entryId: Number(created.insertId),
          offerGroupId,
          artistId,
          clientId,
          expiresAt: expiry,
        });
      }
      return { offerGroupId, count };
    })
  ),
  join: protectedProcedure
    .input(
      z.object({
        conversationId: z.number().int().positive(),
        /** Left out, a rejoin keeps the note already given. */
        note: z.string().trim().max(500).optional(),
        /** One of the artist's services, by name. Null clears it; left out keeps it. */
        serviceName: z.string().trim().min(1).max(255).nullable().optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        const conv = await requireConversationAccess(
          db,
          input.conversationId,
          ctx.user.id
        );
        if (ctx.user.id !== conv.clientId)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Clients choose whether to join the waitlist.",
          });
        await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.id, conv.artistId))
          .for("update");
        // a locking read sees the rows other joins, offers and removals committed while this one
        // waited for the artist lock; a plain read would see this transaction's earlier snapshot
        const entries = await db
          .select()
          .from(schema.waitlistEntries)
          .where(
            and(
              eq(schema.waitlistEntries.conversationId, conv.id),
              eq(schema.waitlistEntries.clientId, ctx.user.id)
            )
          )
          .for("update");
        const now = mysql(new Date());
        // a slot offer is not a place on the waitlist: joining makes (or keeps) a waitlist entry of its
        // own. A slot offer something else put back to waiting has closed; it is cancelled here.
        for (const stray of entries.filter(
          e => e.source === "slot_offer" && e.status === "waiting"
        ))
          await db
            .update(schema.waitlistEntries)
            .set({ status: "cancelled" })
            .where(
              and(
                eq(schema.waitlistEntries.id, stray.id),
                eq(schema.waitlistEntries.status, "waiting")
              )
            );
        const own = entries.filter(e => e.source !== "slot_offer");
        // a live offer stands as it was sent: the client answers it, nothing here changes it
        const offered = own.find(
          e => e.status === "offered" && e.expiresAt && e.expiresAt > now
        );
        if (offered) return { id: offered.id, updated: false };
        // the length comes from the artist's own services, never from the client; looked up only
        // when something will be written
        let service: { name: string; durationHint: number | null } | null =
          null;
        if (input.serviceName) {
          const settings = await db.query.artistSettings.findFirst({
            where: eq(schema.artistSettings.userId, conv.artistId),
          });
          service = findWaitlistService(settings?.services, input.serviceName);
          if (!service)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "That service is not one this artist offers. Choose another, or leave it out.",
            });
        }
        const waiting = own.find(e => e.status === "waiting");
        const details = {
          ...(input.note !== undefined ? { note: input.note } : {}),
          ...(input.serviceName !== undefined
            ? {
                serviceName: service?.name ?? null,
                durationHint: service?.durationHint ?? null,
              }
            : {}),
        };
        if (waiting) {
          if (!Object.keys(details).length)
            return { id: waiting.id, updated: false };
          const [result] = await db
            .update(schema.waitlistEntries)
            .set(details)
            .where(
              and(
                eq(schema.waitlistEntries.id, waiting.id),
                eq(schema.waitlistEntries.status, "waiting")
              )
            );
          // told saved only when the row really was still waiting
          return {
            id: waiting.id,
            updated: Number(result?.affectedRows) > 0,
          };
        }
        const [entry] = await db.insert(schema.waitlistEntries).values({
          artistId: conv.artistId,
          clientId: ctx.user.id,
          conversationId: conv.id,
          note: input.note ?? "",
          serviceName: service?.name ?? null,
          durationHint: service?.durationHint ?? null,
        });
        return { id: entry.insertId, updated: true };
      })
    ),
  /**
   * One time offered to up to 20 waiting people at once. They share an offer group: each may accept,
   * the first deposit books it, and the others go back on the waitlist. People who cannot take it now
   * (not waiting, or with an offer still open) are skipped and reported.
   */
  offerMany: protectedProcedure
    .input(
      z.object({
        ids: z
          .array(z.number().int().positive())
          .min(1)
          .max(MAX_OFFER_PEOPLE),
        ...offerTerms,
      })
    )
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        requireArtist(ctx.user);
        // a last-minute slot offer is not someone on the waitlist: it is never offered another time
        const slots = await slotEntryIds(db, ctx.user.id, input.ids);
        const ids = input.ids.filter(id => !slots.has(id));
        const skipped = Array.from(
          new Set(input.ids.filter(id => slots.has(id))),
          id => ({ id, reason: "not_found" as const })
        );
        if (!ids.length)
          return { offerGroupId: randomUUID(), offered: [], skipped };
        const result = await sendOffer(db, ctx.user.id, { ...input, ids });
        return { ...result, skipped: [...result.skipped, ...skipped] };
      })
    ),
  /**
   * One time offered to one person: offerMany with one id, refusing instead of skipping. As before
   * group offers, an offer still open that went to this person alone is replaced by the new one; an
   * offer shared with others is taken back first.
   */
  offer: protectedProcedure
    .input(z.object({ id: z.number().int().positive(), ...offerTerms }))
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        requireArtist(ctx.user);
        const { id, ...terms } = input;
        if ((await slotEntryIds(db, ctx.user.id, [id])).has(id))
          throw new TRPCError({ code: "CONFLICT", message: SKIP_WORDS.slot });
        const result = await sendOffer(db, ctx.user.id, {
          ...terms,
          ids: [id],
          replaceSingle: true,
        });
        const [skip] = result.skipped;
        if (skip?.reason === "not_found")
          throw new TRPCError({ code: "FORBIDDEN" });
        if (skip)
          throw new TRPCError({
            code: "CONFLICT",
            message: SKIP_WORDS[skip.reason],
          });
        return { offered: true, offerGroupId: result.offerGroupId };
      })
    ),
  /**
   * The artist takes an offer back: one entry, or every entry of one group. Open offers go back to
   * waiting at once and the time is free; someone who has accepted is left (withdraw their quote).
   */
  withdrawOffer: protectedProcedure
    .input(
      z
        .object({
          id: z.number().int().positive().optional(),
          offerGroupId: z.string().trim().min(1).max(36).optional(),
        })
        .refine(v => (v.id === undefined) !== (v.offerGroupId === undefined), {
          message: "Name one offer or one group.",
        })
    )
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        requireArtist(ctx.user);
        // a last-minute slot offer closes when taken back; a waitlist offer goes back to waiting
        const [target] = await db
          .select({
            artistId: schema.waitlistEntries.artistId,
            source: schema.waitlistEntries.source,
          })
          .from(schema.waitlistEntries)
          .where(
            input.id !== undefined
              ? eq(schema.waitlistEntries.id, input.id)
              : and(
                  eq(schema.waitlistEntries.artistId, ctx.user.id),
                  eq(schema.waitlistEntries.offerGroupId, input.offerGroupId!)
                )
          )
          .limit(1);
        if (target?.artistId === ctx.user.id && target.source === "slot_offer")
          return withdrawSlotOffers(db, ctx.user.id, input);
        return withdrawOffers(db, ctx.user.id, input);
      })
    ),
  accept: protectedProcedure.input(rowId).mutation(async ({ ctx, input }) => {
    // read before the transaction, only to know which artist to lock: the artist lock is then the
    // transaction's first statement, so the busy check and settings read after it see what committed
    // while it waited (REPEATABLE READ fixes the snapshot at the first read). The locked re-read decides.
    const outside = await getDb();
    if (!outside) throw new Error("Database unavailable");
    const initial = await outside.query.waitlistEntries.findFirst({
      where: eq(schema.waitlistEntries.id, input.id),
    });
    if (!initial || initial.clientId !== ctx.user.id)
      throw new TRPCError({ code: "FORBIDDEN" });
    return withDatabaseTransaction(async db => {
      await db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.id, initial.artistId))
        .for("update");
      const [entry] = await db
        .select()
        .from(schema.waitlistEntries)
        .where(eq(schema.waitlistEntries.id, input.id))
        .for("update");
      if (
        !entry ||
        entry.clientId !== ctx.user.id ||
        entry.artistId !== initial.artistId
      )
        throw new TRPCError({ code: "FORBIDDEN" });
      if (entry.status === "accepted" && entry.sessionPlanId)
        return { sessionPlanId: entry.sessionPlanId };
      try {
        assertOfferAvailable(entry);
      } catch (error) {
        // a refusal, never an INTERNAL error (those are masked)
        throw new TRPCError({
          code: "CONFLICT",
          message: (error as Error).message,
        });
      }
      const startsAt = entry.startsAt!,
        end = mysql(
          new Date(
            +new Date(startsAt.replace(" ", "T") + "Z") +
              entry.durationMinutes! * 60000
          )
        );
      const clash = await firstBusyConflict(
        db,
        entry.artistId,
        new Date(startsAt.replace(" ", "T") + "Z"),
        new Date(end.replace(" ", "T") + "Z"),
        {
          kinds: WRITER_KINDS,
          excludeEntryIds: [entry.id],
          // siblings of a group offer may all accept: the first deposit wins
          excludeOfferGroupId: entry.offerGroupId,
        }
      );
      if (clash)
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "This time has since been booked. Ask your artist for another offer.",
        });
      const settings = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, entry.artistId),
      });
      if (
        !settings?.stripeConnectAccountId ||
        !(await artistCanAcceptPayments(settings))
      )
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Your artist needs to complete payment setup.",
        });
      const fees = calculateTransactionFees(
        entry.depositCents!,
        await effectivePaymentTier(settings)
      );
      const [plan] = await db.insert(schema.sessionPlans).values({
        artistId: entry.artistId,
        clientId: entry.clientId,
        conversationId: entry.conversationId,
        totalEstimateCents: entry.estimateCents!,
        depositTotalCents: entry.depositCents!,
        platformFeeCents: fees.platformFeeCents,
        // the quote holds the time until the offer would have closed, then lapses
        expiresAt: quoteExpiry(entry.expiresAt!, startsAt, new Date()),
      });
      const session = {
        sessionIndex: 1,
        startsAt: startsAt.replace(" ", "T") + "Z",
        durationMinutes: entry.durationMinutes!,
        estimateCents: entry.estimateCents!,
        depositCents: entry.depositCents!,
      };
      await db
        .insert(schema.sessionPlanItems)
        .values({ ...session, startsAt, sessionPlanId: plan.insertId });
      const [message] = await db.insert(schema.messages).values({
        conversationId: entry.conversationId,
        senderId: entry.artistId,
        messageType: "session_plan",
        content:
          entry.source === "slot_offer"
            ? "Last-minute time · review and pay the deposit to confirm"
            : "Cancellation slot · review and pay the deposit to confirm",
        metadata: JSON.stringify({
          type: "session_plan",
          sessionPlanId: plan.insertId,
          sessionCount: 1,
          totalEstimateCents: entry.estimateCents,
          depositTotalCents: entry.depositCents,
          sessions: [session],
          // the zone the offer was made and shown in, kept for the quote, the sitting and reminders
          scheduling: { timeZone: getBusinessTimezone(settings.timeZone) },
        }),
      });
      await db
        .update(schema.sessionPlans)
        .set({ messageId: message.insertId })
        .where(eq(schema.sessionPlans.id, plan.insertId));
      await db
        .update(schema.waitlistEntries)
        .set({ status: "accepted", sessionPlanId: plan.insertId })
        .where(eq(schema.waitlistEntries.id, entry.id));
      return { sessionPlanId: plan.insertId };
    });
  }),
  /**
   * The client takes an offered earlier time as a move of a sitting they already have with this
   * artist: the sitting moves to the offered time and keeps every payment (no new quote, no second
   * deposit), so payment links stay valid. Only when the client chooses it; taking the offer as a new
   * booking (accept) is unchanged.
   *
   * Under the artist's users row lock, then the entry, then the sitting (the order every booking writer
   * uses): the offer must be the caller's and still open; the sitting the caller's, with the same
   * artist, booked, later than the offer and the same length. A sitting priced under a promotion whose
   * dates would not allow the new day is refused rather than re-priced. The time must be inside the
   * artist's hours (or one they confirmed outside them when they offered it) and free of everything but this sitting and this offer's own group, and no one may
   * be paying for it already (first deposit wins: a sibling's payment under way refuses). Then the
   * sitting and its quote item move, a pending move request on it closes, the entry is accepted with
   * the sitting it moved, and the rest of the offer group is let go as a booked deposit lets it go;
   * their open checkouts are cancelled at Stripe only after the move has committed.
   * Repeating the call after it succeeded returns the same answer and changes nothing.
   */
  takeAsMove: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        appointmentId: z.number().int().positive(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const me = ctx.user.id;
      // read before the transaction, only to know which artist to lock: the artist lock is then the
      // transaction's first statement, so every plain read after it sees what committed while it
      // waited (REPEATABLE READ fixes the snapshot at the first read). The locked re-read decides.
      const outside = await getDb();
      if (!outside) throw new Error("Database unavailable");
      const initial = await outside.query.waitlistEntries.findFirst({
        where: eq(schema.waitlistEntries.id, input.id),
      });
      if (!initial || initial.clientId !== me)
        throw new TRPCError({ code: "FORBIDDEN" });
      const { answer, cancels } = await withDatabaseTransaction(async db => {
        await lockArtist(db, initial.artistId);
        const [entry] = await db
          .select()
          .from(schema.waitlistEntries)
          .where(eq(schema.waitlistEntries.id, input.id))
          .for("update");
        if (
          !entry ||
          entry.clientId !== me ||
          entry.artistId !== initial.artistId
        )
          throw new TRPCError({ code: "FORBIDDEN" });
        const [sitting] = await db
          .select()
          .from(schema.appointments)
          .where(eq(schema.appointments.id, input.appointmentId))
          .for("update");
        if (!sitting || sitting.clientId !== me || sitting.artistId !== entry.artistId)
          throw new TRPCError({ code: "FORBIDDEN" });
        // already done (a retry, or a second tap): the same answer, nothing written again
        if (
          entry.status === "accepted" &&
          entry.movedAppointmentId === sitting.id
        )
          return {
            answer: {
              moved: true as const,
              appointmentId: sitting.id,
              startsAt: readStamp(sitting.startTime)!.toISOString(),
            },
            cancels: [] as string[],
          };
        try {
          assertOfferAvailable(entry);
        } catch (error) {
          throw new TRPCError({
            code: "CONFLICT",
            message: (error as Error).message,
          });
        }
        if (sitting.status !== "confirmed")
          throw new TRPCError({
            code: "CONFLICT",
            message: MOVE_WORDS.notBooked,
          });
        const start = readStamp(entry.startsAt)!;
        const end = new Date(+start + entry.durationMinutes! * MIN);
        const from = readStamp(sitting.startTime);
        const until = readStamp(sitting.endTime);
        if (!from || !until)
          throw new TRPCError({
            code: "CONFLICT",
            message: MOVE_WORDS.promotion,
          });
        if (!(+from > +start))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: MOVE_WORDS.notLater,
          });
        if (Math.round((+until - +from) / MIN) !== entry.durationMinutes)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: MOVE_WORDS.differentLength,
          });
        const zone = getBusinessTimezone(sitting.timeZone || undefined);
        // a sitting priced under a promotion keeps its price only on days the promotion allows: one
        // applied to its quote, or one used on its balance (paid, or with its checkout open). A
        // discounted balance checkout still open was judged against the old date, so it refuses too
        // (as agreeing to a client's move request does). Refused, never re-priced.
        if (
          (await offerBalanceCheckoutOpen(db, sitting.id)) ||
          (await offerDateRefusal(db, sitting, start, new Date(), zone))
        )
          throw new TRPCError({
            code: "CONFLICT",
            message: MOVE_WORDS.promotion,
          });
        const settings = await db.query.artistSettings.findFirst({
          where: eq(schema.artistSettings.userId, entry.artistId),
        });
        // outside the artist's hours only when they confirmed this very time as they offered it; a
        // client never agrees to more
        if (!(await offerConfirmedOutsideHours(db, entry)))
          requireWithinArtistHours(settings, [{ start, end }]);
        const clash = await firstBusyConflict(db, entry.artistId, start, end, {
          kinds: WRITER_KINDS,
          excludeAppointmentId: sitting.id,
          excludeEntryIds: [entry.id],
          excludeOfferGroupId: entry.offerGroupId,
          lock: true,
        });
        if (clash)
          throw new TRPCError({ code: "CONFLICT", message: MOVE_WORDS.taken });
        // first deposit wins: someone already paying for this time (a sibling who accepted this offer,
        // or any other quote over it) keeps it. A checkout only opened does not block; it is closed
        // below and cancelled at Stripe once this move has committed.
        for (const other of await overlappingCheckouts(db, entry.artistId, [
          { start, end },
        ])) {
          let status: string;
          try {
            status = (
              await stripe.paymentIntents.retrieve(other.stripeSessionId!)
            ).status;
          } catch (error: any) {
            if (error?.code === "resource_missing") continue;
            throw new TRPCError({
              code: "CONFLICT",
              message: MOVE_WORDS.unchecked,
            });
          }
          if (PAYING_STATES.has(status))
            throw new TRPCError({
              code: "CONFLICT",
              message: SOMEONE_PAYING_MESSAGE,
            });
        }

        // every check has passed: the sitting moves and keeps every payment field. A plain update
        // (not updateAppointment), so its own clash check does not trip over this offer's group; the
        // history row it would write is written here.
        const [moved] = await db
          .update(schema.appointments)
          .set({
            startTime: stamp(start),
            endTime: stamp(end),
            reminderSent: 0,
            updatedAt: mysql(new Date()),
          })
          .where(
            and(
              eq(schema.appointments.id, sitting.id),
              eq(schema.appointments.status, "confirmed")
            )
          );
        if (Number(moved?.affectedRows ?? 1) < 1)
          throw new TRPCError({
            code: "CONFLICT",
            message: MOVE_WORDS.notBooked,
          });
        await db.insert(schema.appointmentLogs).values({
          appointmentId: sitting.id,
          action: "rescheduled",
          performedBy: me,
          oldValue: JSON.stringify(sitting),
          newValue: JSON.stringify({
            ...sitting,
            startTime: stamp(start),
            endTime: stamp(end),
            reminderSent: 0,
          }),
        });
        await db
          .update(schema.sessionPlanItems)
          .set({ startsAt: stamp(start) })
          .where(eq(schema.sessionPlanItems.appointmentId, sitting.id));
        await closePendingMoveRequests(
          db,
          sitting.id,
          me,
          "This sitting moved to an earlier time, so the move request is closed"
        );
        await db
          .update(schema.waitlistEntries)
          .set({ status: "accepted", movedAppointmentId: sitting.id })
          .where(
            and(
              eq(schema.waitlistEntries.id, entry.id),
              eq(schema.waitlistEntries.status, "offered")
            )
          );
        const who =
          ctx.user.name?.trim() ||
          (
            await db.query.users.findFirst({
              where: eq(schema.users.id, me),
            })
          )?.name?.trim() ||
          "Your client";
        const artistZone = settings?.timeZone ?? zone;
        // one line both people read, so it names the booking plainly
        const text = `${who} took the earlier time; the booking moved from ${formatWhen(from, artistZone)} to ${formatWhen(start, artistZone)}. Payments are unchanged.`;
        const conversationId = sitting.conversationId ?? entry.conversationId;
        await postSystemMessage(db, {
          conversationId,
          senderId: me,
          text,
          metadata: {
            type: "waitlist_moved",
            entryId: entry.id,
            appointmentId: sitting.id,
            offerGroupId: entry.offerGroupId ?? null,
            fromStartsAt: from.toISOString(),
            startsAt: start.toISOString(),
            durationMinutes: entry.durationMinutes,
          },
        });
        await queuePush(db, {
          toUserId: entry.artistId,
          fromUserId: me,
          title: "A booking moved earlier",
          body: `${who} took the earlier time; their booking moved.`,
          url: `/chat/${conversationId}`,
          data: {
            type: "waitlist_moved",
            appointmentId: sitting.id,
            conversationId,
          },
        });
        // last: the rest of the group, and any other offer or unpaid quote over this time, are let go.
        // Their open checkouts are only cancelled at Stripe after this transaction commits.
        const cancels = await releaseTakenTime(
          db,
          { artistId: entry.artistId, clientId: me, excludePlanIds: [] },
          [{ start, end }],
          entry.offerGroupId ?? null
        );
        return {
          answer: {
            moved: true as const,
            appointmentId: sitting.id,
            startsAt: start.toISOString(),
          },
          cancels,
        };
      });
      await cancelCheckouts(cancels);
      return answer;
    }),
  /**
   * A client leaves the waitlist (or turns down a slot offer), or the artist takes someone off it. The
   * artist taking a last-minute slot offer off takes the whole time back from everyone it went to,
   * each told (withdrawSlotOffers): one person's entry is never cancelled quietly while the rest can
   * still pay.
   */
  leave: protectedProcedure.input(rowId).mutation(({ ctx, input }) =>
    withDatabaseTransaction(async db => {
      // source never changes once written, so this plain read may choose the path; the artist lock
      // comes before any entry lock, as every waitlist writer takes them
      const [kind] = await db
        .select({
          artistId: schema.waitlistEntries.artistId,
          source: schema.waitlistEntries.source,
          offerGroupId: schema.waitlistEntries.offerGroupId,
        })
        .from(schema.waitlistEntries)
        .where(eq(schema.waitlistEntries.id, input.id))
        .limit(1);
      if (kind?.source === "slot_offer" && kind.artistId === ctx.user.id) {
        await withdrawSlotOffers(
          db,
          ctx.user.id,
          kind.offerGroupId
            ? { offerGroupId: kind.offerGroupId }
            : { id: input.id }
        );
        return { cancelled: true };
      }
      const [entry] = await db
        .select()
        .from(schema.waitlistEntries)
        .where(eq(schema.waitlistEntries.id, input.id))
        .for("update");
      if (!entry || ![entry.clientId, entry.artistId].includes(ctx.user.id))
        throw new TRPCError({ code: "FORBIDDEN" });
      if (entry.status === "accepted")
        throw new TRPCError({
          code: "CONFLICT",
          message: "Manage the quote in your conversation.",
        });
      await db
        .update(schema.waitlistEntries)
        .set({ status: "cancelled" })
        .where(eq(schema.waitlistEntries.id, entry.id));
      return { cancelled: true };
    })
  ),
});
