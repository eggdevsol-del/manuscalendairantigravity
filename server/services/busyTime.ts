/* One server source of busy time and free starts.

   Every writer that books, moves or proposes a time asks firstBusyConflict, and every reader that
   offers times (appointments.freeSlots, booking.checkAvailability, appointments.findProjectAvailability)
   reads busyRanges, so what the calendar lights up and what the server accepts come from the same rows.

   Busy time is matched by OVERLAP (start < to AND end > from), never by "starts inside the window", so
   a sitting that began before the window still blocks the part of it that it covers.

   Sources:
   - sitting   appointments that are not cancelled or a no-show. A no-show can only be marked once its
               sitting has started (noShow.ts), so freeing it opens only the rest of that sitting's
               time. Pass freeNoShows: false to count no-shows as busy (history, not booking).
   - hold      a pending reschedule request holds its proposed time until it expires.
   - offer     a live waitlist offer (status offered, not expired, with a time) holds that time. One
               time offered to several people at once shares an offerGroupId and is one range.
   - quote     a pending quote holds its proposed sittings exactly while its expiresAt is set and in
               the future. expiresAt is only set when the artist holds quoted dates (artistSettings
               quoteHoldHours), so with the setting off an unpaid quote blocks nothing, as before.
               A pending book-now plan (source 'booknow') holds its sitting while its holdUntil is in
               the future, and for as long after that as its checkout is open (stripeSessionId set):
               the release sweep (bookNowHolds.ts) cancels that checkout before it lets the time go,
               so nobody books over a client who is paying. Such a range says bookNow: true.
   - external  the artist's connected calendar, read with a 3 second limit. Readers only.

   Writers use WRITER_KINDS: sittings, holds, quotes that hold time, and live waitlist offers (the
   artist takes an offer back before booking or quoting over it). The connected calendar never blocks
   a write here. A client paying a quote already sent is checked against PAYER_KINDS (no offers: the
   first deposit wins), and a payment that already arrived against the narrower FULFILMENT_KINDS in
   sessionPlanFulfillment.ts. */
import { formatInTimeZone } from "date-fns-tz";
import { TRPCError } from "@trpc/server";
import {
  and,
  eq,
  gt,
  isNotNull,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { parseWorkSchedule } from "../../shared/bookingAvailability";
import {
  addDays,
  daySlots,
  dayKeyOf,
  type BusyRange as EngineBusy,
} from "../../shared/freeTime";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { parseExternalCalendar } from "./icalParser";

export type BusyKind = "sitting" | "hold" | "quote" | "offer" | "external";

/** A stretch of the artist's time that is taken, and what took it. */
export interface BusyRange {
  kind: BusyKind;
  start: Date;
  end: Date;
  /** The sitting, or the sitting a held move request belongs to. */
  appointmentId?: number;
  planId?: number;
  entryId?: number;
  offerGroupId?: string | number;
  clientId?: string;
  /** For the artist's own labels ("Taken: Olivia"). Never sent to anyone else. */
  clientName?: string | null;
  /** When a hold, quote or offer lets the time go. */
  expiresAt?: Date | null;
  /** An offer sent to several people at once: how many. */
  groupSize?: number;
  /** A quote range held by a client booking it now (sessionPlans.source 'booknow'). */
  bookNow?: boolean;
}

export interface BusyOptions {
  /** The sitting being moved: its own time and its own move request do not block. */
  excludeAppointmentId?: number | null;
  /** Quotes whose own dates never block: the quote being paid, or the one a new quote replaces. */
  excludePlanIds?: readonly number[];
  /** Waitlist offers being replaced. */
  excludeEntryIds?: readonly number[];
  /**
   * One offer group whose time never blocks: its live offers, and the quotes its members accepted from
   * it. Siblings of one group offer may all accept; the first deposit wins.
   */
  excludeOfferGroupId?: string | number | null;
  /** Read the artist's connected calendar too (readers only). */
  includeExternal?: boolean;
  /** Let a no-show's time be booked again. On unless set to false, which keeps a no-show busy. */
  freeNoShows?: boolean;
  /** Only these sources. Defaults: every source for busyRanges, WRITER_KINDS for firstBusyConflict. */
  kinds?: readonly BusyKind[];
  /** The present, for expiry. Defaults to the clock. */
  now?: Date;
  /**
   * Read sittings and held move requests with FOR SHARE, so the check sees the newest committed rows
   * whatever snapshot the transaction already has. For a check made after a lock by a caller whose
   * transaction made a plain read before taking it (fulfilment inside the webhook's transaction).
   */
  lock?: boolean;
}

export const ALL_KINDS: readonly BusyKind[] = [
  "sitting",
  "hold",
  "quote",
  "offer",
  "external",
];

/** What a write is checked against. The connected calendar never blocks a write. */
export const WRITER_KINDS: BusyKind[] = ["sitting", "hold", "quote", "offer"];

/**
 * What a client paying a quote they were already sent is checked against: every writer's source but
 * live waitlist offers. An offer only proposes the time; the first deposit wins, and fulfilment then
 * sends the offers over it back to waiting.
 */
export const PAYER_KINDS: BusyKind[] = ["sitting", "hold", "quote"];

const MIN = 60000;
/** The connected calendar is read for at most this long; past it, readers go on without it. */
export const EXTERNAL_TIMEOUT_MS = 3000;

/** A Date as the database's UTC "YYYY-MM-DD HH:mm:ss". */
const stamp = (date: Date) => date.toISOString().slice(0, 19).replace("T", " ");
/** The database's UTC "YYYY-MM-DD HH:mm:ss" (or an ISO string) as a Date. */
const read = (value: unknown): Date | null => {
  if (value == null || value === "") return null;
  if (value instanceof Date) return Number.isFinite(+value) ? value : null;
  const text = String(value).trim();
  const date = new Date(
    /[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(" ", "T")}Z`
  );
  return Number.isFinite(+date) ? date : null;
};
const wants = (
  opts: BusyOptions,
  kind: BusyKind,
  fallback: readonly BusyKind[]
) => (opts.kinds ?? fallback).includes(kind);

type Window = { from: Date; to: Date; limit?: number; names?: boolean };

/** A writer's one-row check, read with FOR SHARE when the caller asks for the newest rows. */
const shared = (query: any, opts: BusyOptions) =>
  opts.lock ? query.for("share") : query;

async function sittings(
  db: any,
  artistId: string,
  w: Window,
  opts: BusyOptions
): Promise<BusyRange[]> {
  const conditions = [
    eq(s.appointments.artistId, artistId),
    notInArray(
      s.appointments.status,
      opts.freeNoShows === false ? ["cancelled"] : ["cancelled", "no-show"]
    ),
    lt(s.appointments.startTime, stamp(w.to)),
    gt(s.appointments.endTime, stamp(w.from)),
  ];
  if (opts.excludeAppointmentId)
    conditions.push(ne(s.appointments.id, opts.excludeAppointmentId));
  const columns = {
    id: s.appointments.id,
    clientId: s.appointments.clientId,
    startTime: s.appointments.startTime,
    endTime: s.appointments.endTime,
  };
  const rows: any[] = w.names
    ? await db
        .select({ ...columns, clientName: s.users.name })
        .from(s.appointments)
        .leftJoin(s.users, eq(s.appointments.clientId, s.users.id))
        .where(and(...conditions))
    : await shared(
        db
          .select(columns)
          .from(s.appointments)
          .where(and(...conditions))
          .limit(w.limit ?? 1),
        opts
      );
  return rows.map(row => ({
    kind: "sitting" as const,
    start: read(row.startTime) ?? w.from,
    end: read(row.endTime) ?? w.to,
    appointmentId: row.id,
    clientId: row.clientId,
    ...(w.names ? { clientName: row.clientName ?? null } : {}),
  }));
}

async function holds(
  db: any,
  artistId: string,
  w: Window,
  opts: BusyOptions
): Promise<BusyRange[]> {
  const now = opts.now ?? new Date();
  const conditions = [
    eq(s.rescheduleRequests.artistId, artistId),
    eq(s.rescheduleRequests.status, "pending"),
    gt(s.rescheduleRequests.expiresAt, stamp(now)),
    lt(s.rescheduleRequests.startsAt, stamp(w.to)),
    gt(s.rescheduleRequests.endsAt, stamp(w.from)),
  ];
  if (opts.excludeAppointmentId)
    conditions.push(
      ne(s.rescheduleRequests.appointmentId, opts.excludeAppointmentId)
    );
  const columns = {
    id: s.rescheduleRequests.id,
    appointmentId: s.rescheduleRequests.appointmentId,
    clientId: s.rescheduleRequests.clientId,
    startsAt: s.rescheduleRequests.startsAt,
    endsAt: s.rescheduleRequests.endsAt,
    expiresAt: s.rescheduleRequests.expiresAt,
  };
  const rows: any[] = w.names
    ? await db
        .select({ ...columns, clientName: s.users.name })
        .from(s.rescheduleRequests)
        .leftJoin(s.users, eq(s.rescheduleRequests.clientId, s.users.id))
        .where(and(...conditions))
    : await shared(
        db
          .select(columns)
          .from(s.rescheduleRequests)
          .where(and(...conditions))
          .limit(w.limit ?? 1),
        opts
      );
  return rows.map(row => ({
    kind: "hold" as const,
    start: read(row.startsAt) ?? w.from,
    end: read(row.endsAt) ?? w.to,
    appointmentId: row.appointmentId,
    clientId: row.clientId,
    expiresAt: read(row.expiresAt),
    ...(w.names ? { clientName: row.clientName ?? null } : {}),
  }));
}

async function offers(
  db: any,
  artistId: string,
  w: Window,
  opts: BusyOptions
): Promise<BusyRange[]> {
  const now = opts.now ?? new Date();
  const entry = s.waitlistEntries;
  const conditions = [
    eq(entry.artistId, artistId),
    eq(entry.status, "offered"),
    gt(entry.expiresAt, stamp(now)),
    isNotNull(entry.startsAt),
    isNotNull(entry.durationMinutes),
    lt(entry.startsAt, stamp(w.to)),
    sql`DATE_ADD(${entry.startsAt}, INTERVAL ${entry.durationMinutes} MINUTE) > ${stamp(w.from)}`,
  ];
  if (opts.excludeEntryIds?.length)
    conditions.push(notInArray(entry.id, [...opts.excludeEntryIds]));
  const group = groupKey(opts.excludeOfferGroupId);
  if (group)
    conditions.push(
      or(isNull(entry.offerGroupId), ne(entry.offerGroupId, group))!
    );
  const columns = {
    id: entry.id,
    clientId: entry.clientId,
    startsAt: entry.startsAt,
    durationMinutes: entry.durationMinutes,
    expiresAt: entry.expiresAt,
    offerGroupId: entry.offerGroupId,
  };
  const rows: any[] = w.names
    ? await db
        .select({ ...columns, clientName: s.users.name })
        .from(entry)
        .leftJoin(s.users, eq(entry.clientId, s.users.id))
        .where(and(...conditions))
    : await db
        .select(columns)
        .from(entry)
        .where(and(...conditions))
        .limit(w.limit ?? 1);
  const ranges: BusyRange[] = [];
  const groups = new Map<string, BusyRange>();
  for (const row of rows) {
    const start = read(row.startsAt);
    const minutes = Number(row.durationMinutes);
    if (!start || !(minutes > 0)) continue;
    const range: BusyRange = {
      kind: "offer",
      start,
      end: new Date(+start + minutes * MIN),
      entryId: row.id,
      clientId: row.clientId,
      expiresAt: read(row.expiresAt),
      ...(row.offerGroupId ? { offerGroupId: row.offerGroupId } : {}),
      ...(w.names ? { clientName: row.clientName ?? null } : {}),
    };
    // one time offered to several people takes it once; an entry with no group counts alone
    const seen = row.offerGroupId ? groups.get(row.offerGroupId) : undefined;
    if (!seen) {
      if (row.offerGroupId) groups.set(row.offerGroupId, range);
      ranges.push(range);
      continue;
    }
    const size = (seen.groupSize ?? 1) + 1;
    seen.groupSize = size;
    if (+range.start < +seen.start) seen.start = range.start;
    if (+range.end > +seen.end) seen.end = range.end;
    if (range.expiresAt && (!seen.expiresAt || +range.expiresAt > +seen.expiresAt))
      seen.expiresAt = range.expiresAt;
    // a group is never one client: the artist's label counts the people instead
    delete seen.clientId;
    if (w.names) seen.clientName = `${size} people`;
  }
  return ranges;
}

/** An offer group id as stored (VARCHAR), or null when none is given. */
const groupKey = (value: string | number | null | undefined) =>
  value === null || value === undefined || value === "" ? null : String(value);

async function quotes(
  db: any,
  artistId: string,
  w: Window,
  opts: BusyOptions
): Promise<BusyRange[]> {
  const now = opts.now ?? new Date();
  const item = s.sessionPlanItems;
  const exclude = (opts.excludePlanIds ?? []).filter(id =>
    Number.isInteger(id)
  );
  // One table, no join: the holding plans are named by a subquery on the plan's own columns, and the
  // plan's expiry and client are read beside each sitting.
  const group = groupKey(opts.excludeOfferGroupId);
  // A quote holds while its expiresAt is ahead; a book-now plan while its holdUntil is ahead or its
  // checkout is open. Every plan made before book now is a quote (source defaults to 'quote').
  const holding = sql`${item.sessionPlanId} IN (SELECT \`id\` FROM \`sessionPlans\` WHERE \`artistId\` = ${artistId} AND \`status\` = 'pending' AND ((\`expiresAt\` IS NOT NULL AND \`expiresAt\` > ${stamp(now)}) OR (\`source\` = 'booknow' AND (\`holdUntil\` > ${stamp(now)} OR \`stripeSessionId\` IS NOT NULL)))${
    exclude.length
      ? sql` AND \`id\` NOT IN (${sql.join(
          exclude.map(id => sql`${id}`),
          sql`, `
        )})`
      : sql``
  }${
    // the quotes the members of one offer group accepted from it never block one another
    group
      ? sql` AND \`id\` NOT IN (SELECT \`sessionPlanId\` FROM \`waitlist_entries\` WHERE \`artistId\` = ${artistId} AND \`offerGroupId\` = ${group} AND \`sessionPlanId\` IS NOT NULL)`
      : sql``
  })`;
  const conditions = [
    holding,
    lt(item.startsAt, stamp(w.to)),
    sql`DATE_ADD(${item.startsAt}, INTERVAL ${item.durationMinutes} MINUTE) > ${stamp(w.from)}`,
  ];
  const plan = (column: string) =>
    sql.raw(
      `(SELECT \`${column}\` FROM \`sessionPlans\` WHERE \`sessionPlans\`.\`id\` = \`sessionPlanItems\`.\`sessionPlanId\`)`
    );
  const columns = {
    planId: item.sessionPlanId,
    startsAt: item.startsAt,
    durationMinutes: item.durationMinutes,
    expiresAt: sql<string | null>`${plan("expiresAt")}`,
    clientId: sql<string | null>`${plan("clientId")}`,
    source: sql<string | null>`${plan("source")}`,
    holdUntil: sql<string | null>`${plan("holdUntil")}`,
  };
  const rows: any[] = w.names
    ? await db
        .select({
          ...columns,
          clientName: sql<string | null>`${sql.raw(
            "(SELECT `users`.`name` FROM `users` JOIN `sessionPlans` ON `sessionPlans`.`clientId` = `users`.`id` WHERE `sessionPlans`.`id` = `sessionPlanItems`.`sessionPlanId`)"
          )}`,
        })
        .from(item)
        .where(and(...conditions))
    : await db
        .select(columns)
        .from(item)
        .where(and(...conditions))
        .limit(w.limit ?? 1);
  return rows.flatMap(row => {
    const start = read(row.startsAt);
    const minutes = Number(row.durationMinutes);
    if (!start || !(minutes > 0)) return [];
    const bookNow = row.source === "booknow";
    return [
      {
        kind: "quote" as const,
        start,
        end: new Date(+start + minutes * MIN),
        planId: row.planId,
        clientId: row.clientId ?? undefined,
        // a book-now plan lets its time go at holdUntil, unless its checkout is still open then
        expiresAt: bookNow ? read(row.holdUntil) : read(row.expiresAt),
        ...(bookNow ? { bookNow: true } : {}),
        ...(w.names ? { clientName: row.clientName ?? null } : {}),
      },
    ];
  });
}

async function external(
  db: any,
  artistId: string,
  w: Window
): Promise<BusyRange[]> {
  const [settings] = await db
    .select({ url: s.artistSettings.appleCalendarUrl })
    .from(s.artistSettings)
    .where(eq(s.artistSettings.userId, artistId))
    .limit(1);
  if (!settings?.url) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const events = await Promise.race([
      parseExternalCalendar(settings.url),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Connected calendar took too long")),
          EXTERNAL_TIMEOUT_MS
        );
      }),
    ]);
    return events
      .filter(e => e.start < w.to && e.end > w.from && e.end > e.start)
      .map(e => ({ kind: "external" as const, start: e.start, end: e.end }));
  } catch (error) {
    // Readers go on without the connected calendar; writers never read it.
    console.warn(
      `[busyTime] Connected calendar unavailable for ${artistId}:`,
      (error as Error)?.message
    );
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Everything that takes the artist's time between `from` and `to`, by overlap, in time order, with the
 * client's name for the artist's own labels. Readers only: read-only, no locks.
 */
export async function busyRanges(
  db: any,
  artistId: string,
  from: Date,
  to: Date,
  opts: BusyOptions = {}
): Promise<BusyRange[]> {
  if (!(to > from)) return [];
  const w: Window = { from, to, names: true };
  const out: BusyRange[] = [];
  if (wants(opts, "sitting", ALL_KINDS))
    out.push(...(await sittings(db, artistId, w, opts)));
  if (wants(opts, "hold", ALL_KINDS))
    out.push(...(await holds(db, artistId, w, opts)));
  if (wants(opts, "quote", ALL_KINDS))
    out.push(...(await quotes(db, artistId, w, opts)));
  if (wants(opts, "offer", ALL_KINDS))
    out.push(...(await offers(db, artistId, w, opts)));
  if (opts.includeExternal && wants(opts, "external", ALL_KINDS))
    out.push(...(await external(db, artistId, w)));
  return out.sort((a, b) => +a.start - +b.start || +a.end - +b.end);
}

/**
 * The first thing that takes any of [start, end), or null when it is free. Cheapest source first, one
 * row each. Defaults to WRITER_KINDS, today's sources for every write. Runs on the caller's
 * connection, so inside a transaction it sees that transaction's rows and locks.
 */
export async function firstBusyConflict(
  db: any,
  artistId: string,
  start: Date,
  end: Date,
  opts: BusyOptions = {}
): Promise<BusyRange | null> {
  const w: Window = { from: start, to: end, limit: 1 };
  const kinds = opts.kinds ?? WRITER_KINDS;
  const sources: [BusyKind, () => Promise<BusyRange[]>][] = [
    ["sitting", () => sittings(db, artistId, w, opts)],
    ["hold", () => holds(db, artistId, w, opts)],
    ["quote", () => quotes(db, artistId, w, opts)],
    ["offer", () => offers(db, artistId, w, opts)],
    ["external", () => external(db, artistId, w)],
  ];
  for (const [kind, load] of sources) {
    if (!kinds.includes(kind)) continue;
    if (kind === "external" && !opts.includeExternal) continue;
    const [hit] = await load();
    if (hit) return hit;
  }
  return null;
}

/** A pending quote whose sittings overlap a time, and the checkout it has started, if any. */
export interface OverlappingPlan {
  id: number;
  clientId: string;
  conversationId: number | null;
  stripeSessionId: string | null;
}

/** A sitting of a quote as [start, end). */
export function itemRange(item: { startsAt: string; durationMinutes: number }) {
  const start = read(item.startsAt);
  if (!start) throw new Error("A sitting time could not be read.");
  return { start, end: new Date(+start + item.durationMinutes * MIN) };
}

async function overlappingPlans(
  db: any,
  artistId: string,
  ranges: readonly { start: Date; end: Date }[],
  excludePlanIds: readonly number[],
  checkoutOnly: boolean
): Promise<OverlappingPlan[]> {
  const found = new Map<number, OverlappingPlan>();
  const exclude = excludePlanIds.filter(id => Number.isInteger(id));
  for (const range of ranges) {
    const conditions = [
      eq(s.sessionPlans.artistId, artistId),
      eq(s.sessionPlans.status, "pending"),
      lt(s.sessionPlanItems.startsAt, stamp(range.end)),
      sql`DATE_ADD(${s.sessionPlanItems.startsAt}, INTERVAL ${s.sessionPlanItems.durationMinutes} MINUTE) > ${stamp(range.start)}`,
    ];
    if (checkoutOnly) conditions.push(isNotNull(s.sessionPlans.stripeSessionId));
    if (exclude.length) conditions.push(notInArray(s.sessionPlans.id, exclude));
    const rows: OverlappingPlan[] = await db
      .select({
        id: s.sessionPlans.id,
        clientId: s.sessionPlans.clientId,
        conversationId: s.sessionPlans.conversationId,
        stripeSessionId: s.sessionPlans.stripeSessionId,
      })
      .from(s.sessionPlanItems)
      .innerJoin(
        s.sessionPlans,
        eq(s.sessionPlanItems.sessionPlanId, s.sessionPlans.id)
      )
      .where(and(...conditions));
    for (const row of rows) if (!found.has(row.id)) found.set(row.id, row);
  }
  return Array.from(found.values()).sort((a, b) => a.id - b.id);
}

/**
 * Other pending quotes of the artist with a checkout started (stripeSessionId set) whose sittings
 * overlap any of `ranges`: the clients who may be paying for the same time. The query proposeReschedule
 * uses for "another client is checking out". Plain read; the caller holds the artist lock.
 */
export function overlappingCheckouts(
  db: any,
  artistId: string,
  ranges: readonly { start: Date; end: Date }[],
  excludePlanIds: readonly number[] = []
) {
  return overlappingPlans(db, artistId, ranges, excludePlanIds, true);
}

/** Every other pending quote of the artist whose sittings overlap any of `ranges`, paying or not. */
export function overlappingPendingPlans(
  db: any,
  artistId: string,
  ranges: readonly { start: Date; end: Date }[],
  excludePlanIds: readonly number[] = []
) {
  return overlappingPlans(db, artistId, ranges, excludePlanIds, false);
}

/**
 * The offer group a quote was accepted from, or null for a quote that did not come from one. Narrowed
 * by the artist, so the waitlist's artist indexes keep it from scanning the table under the artist lock.
 */
export async function offerGroupOfPlan(
  db: any,
  artistId: string,
  planId: number
): Promise<string | null> {
  const [row] = await db
    .select({ offerGroupId: s.waitlistEntries.offerGroupId })
    .from(s.waitlistEntries)
    .where(
      and(
        eq(s.waitlistEntries.artistId, artistId),
        eq(s.waitlistEntries.sessionPlanId, planId)
      )
    )
    .limit(1);
  return row?.offerGroupId ?? null;
}

/** "Thu 14 Jan, 3:00 pm" on the artist's clock. */
function untilWords(
  at: Date | null | undefined,
  timeZone: string | null | undefined
) {
  if (!at || !Number.isFinite(+at)) return "";
  const when = formatInTimeZone(
    at,
    getBusinessTimezone(timeZone),
    "EEE d MMM, h:mm a"
  ).replace(/AM$|PM$/, m => m.toLowerCase());
  return ` until ${when}`;
}

/** The calm words a refused write gives for what holds the time, on the artist's clock. */
export function conflictMessage(
  range: Pick<BusyRange, "kind" | "expiresAt" | "bookNow"> | null | undefined,
  timeZone?: string | null
): string {
  // a client booking this time right now: they may be paying, so no end time is promised
  if (range?.kind === "quote" && range.bookNow)
    return "A client is booking this time right now.";
  switch (range?.kind) {
    case "hold":
      return `This time is held for a move request${untilWords(range.expiresAt, timeZone)}.`;
    case "quote":
      return `This time is held for another client's quote${untilWords(range.expiresAt, timeZone)}.`;
    case "offer":
      return `This time has been offered to someone on your waitlist${untilWords(range.expiresAt, timeZone)}.`;
    default:
      return "This time is already booked.";
  }
}

/** True when the saved hours have at least one enabled tattooing day. */
export function hasWorkingDays(workSchedule: unknown): boolean {
  let raw = workSchedule;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return false;
    }
  }
  if (!raw || typeof raw !== "object") return false;
  return parseWorkSchedule(raw).some(day => {
    if (!day || typeof day !== "object") return false;
    const enabled: unknown = day.enabled;
    const type =
      typeof day.type === "string" && day.type.trim()
        ? day.type.trim().toLowerCase()
        : "work";
    return !!enabled && enabled !== "false" && type === "work";
  });
}

export interface FreeStartsOptions {
  from: Date;
  to: Date;
  /** Length of the sitting. */
  minutes: number;
  /** Minutes between starts, counted from opening. Default 30. */
  step?: number;
  /** Notice needed after now. Default 60. */
  leadMinutes?: number;
  /** Most starts on one day. Default: all. */
  perDay?: number;
  /** Most starts in all. Default: all. */
  limit?: number;
  /** Read the connected calendar too. Default on. */
  includeExternal?: boolean;
  exclude?: Pick<
    BusyOptions,
    | "excludeAppointmentId"
    | "excludePlanIds"
    | "excludeEntryIds"
    | "excludeOfferGroupId"
  >;
  now?: Date;
}

/**
 * The starts between `from` and `to` where a sitting of `minutes` fits: inside the artist's working
 * hours on their own clock (getBusinessTimezone(settings.timeZone), never the caller's or the
 * machine's zone), clear of breaks and of every busy range, and at least `leadMinutes` ahead.
 * Refuses with PRECONDITION_FAILED when no working day is set up. Read-only.
 */
export async function freeStarts(
  db: any,
  artistId: string,
  options: FreeStartsOptions
): Promise<{
  timeZone: string;
  slots: { start: Date; end: Date }[];
  busy: BusyRange[];
}> {
  const [settings] = await db
    .select({
      timeZone: s.artistSettings.timeZone,
      workSchedule: s.artistSettings.workSchedule,
    })
    .from(s.artistSettings)
    .where(eq(s.artistSettings.userId, artistId))
    .limit(1);
  if (!settings || !hasWorkingDays(settings.workSchedule))
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Set your working hours first",
    });
  const timeZone = getBusinessTimezone(settings.timeZone);
  const minutes = Math.round(options.minutes);
  const now = options.now ?? new Date();
  // a start near the end of the window runs on past it: what is booked there matters too
  const busy = await busyRanges(
    db,
    artistId,
    options.from,
    new Date(+options.to + minutes * MIN),
    {
      ...options.exclude,
      includeExternal: options.includeExternal ?? true,
      now,
    }
  );
  const engineBusy: EngineBusy[] = busy.map((b, i) => ({
    id: i,
    start: +b.start,
    end: +b.end,
  }));
  const ctx = {
    workSchedule: settings.workSchedule,
    timeZone,
    now: +now,
    busy: engineBusy,
  };
  const perDay = options.perDay ?? Infinity;
  const limit = options.limit ?? Infinity;
  const slots: { start: Date; end: Date }[] = [];
  const last = dayKeyOf(+options.to - 1, timeZone);
  for (
    let key = dayKeyOf(options.from, timeZone);
    key <= last && slots.length < limit;
    key = addDays(key, 1)
  ) {
    let taken = 0;
    for (const slot of daySlots(ctx, key, minutes, {
      step: options.step ?? 30,
      leadMinutes: options.leadMinutes ?? 60,
    })) {
      if (taken >= perDay || slots.length >= limit) break;
      if (slot.start < +options.from || slot.start >= +options.to) continue;
      slots.push({ start: new Date(slot.start), end: new Date(slot.end) });
      taken++;
    }
  }
  return { timeZone, slots, busy };
}
