/* One server source of busy time and free starts.

   Every writer that books, moves or proposes a time asks firstBusyConflict, and every reader that
   offers times (appointments.freeSlots, booking.checkAvailability, appointments.findProjectAvailability)
   reads busyRanges, so what the calendar lights up and what the server accepts come from the same rows.

   Busy time is matched by OVERLAP (start < to AND end > from), never by "starts inside the window", so
   a sitting that began before the window still blocks the part of it that it covers.

   Sources:
   - sitting   appointments that are not cancelled. A no-show keeps its time unless freeNoShows is set.
   - hold      a pending reschedule request holds its proposed time until it expires.
   - offer     a live waitlist offer (status offered, not expired, with a time) holds that time.
   - quote     a pending quote holds its proposed sittings exactly while its expiresAt is set and in
               the future. expiresAt is only set when the artist holds quoted dates (artistSettings
               quoteHoldHours), so with the setting off an unpaid quote blocks nothing, as before.
   - external  the artist's connected calendar, read with a 3 second limit. Readers only.

   Writers use WRITER_KINDS (sittings, holds and, once they hold time, quotes), exactly what they
   checked before this module existed. Offers and the connected calendar never block a write here. */
import { formatInTimeZone } from "date-fns-tz";
import { TRPCError } from "@trpc/server";
import { and, eq, gt, isNotNull, lt, ne, notInArray, sql } from "drizzle-orm";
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
}

export interface BusyOptions {
  /** The sitting being moved: its own time and its own move request do not block. */
  excludeAppointmentId?: number | null;
  /** Quotes whose own dates never block: the quote being paid, or the one a new quote replaces. */
  excludePlanIds?: readonly number[];
  /** Waitlist offers being replaced. */
  excludeEntryIds?: readonly number[];
  /** Accepted now; offers are grouped in a later release. */
  excludeOfferGroupId?: string | number | null;
  /** Read the artist's connected calendar too (readers only). */
  includeExternal?: boolean;
  /** Let a no-show's time be booked again. Off: a no-show keeps its time, as today. */
  freeNoShows?: boolean;
  /** Only these sources. Defaults: every source for busyRanges, WRITER_KINDS for firstBusyConflict. */
  kinds?: readonly BusyKind[];
  /** The present, for expiry. Defaults to the clock. */
  now?: Date;
}

export const ALL_KINDS: readonly BusyKind[] = [
  "sitting",
  "hold",
  "quote",
  "offer",
  "external",
];

/** What a write is checked against: today's sources. Offers and the connected calendar never block a write. */
export const WRITER_KINDS: BusyKind[] = ["sitting", "hold", "quote"];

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
      opts.freeNoShows ? ["cancelled", "no-show"] : ["cancelled"]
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
    : await db
        .select(columns)
        .from(s.appointments)
        .where(and(...conditions))
        .limit(w.limit ?? 1);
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
    : await db
        .select(columns)
        .from(s.rescheduleRequests)
        .where(and(...conditions))
        .limit(w.limit ?? 1);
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
  const columns = {
    id: entry.id,
    clientId: entry.clientId,
    startsAt: entry.startsAt,
    durationMinutes: entry.durationMinutes,
    expiresAt: entry.expiresAt,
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
  return rows.flatMap(row => {
    const start = read(row.startsAt);
    const minutes = Number(row.durationMinutes);
    if (!start || !(minutes > 0)) return [];
    return [
      {
        kind: "offer" as const,
        start,
        end: new Date(+start + minutes * MIN),
        entryId: row.id,
        clientId: row.clientId,
        expiresAt: read(row.expiresAt),
        ...(w.names ? { clientName: row.clientName ?? null } : {}),
      },
    ];
  });
}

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
  const holding = sql`${item.sessionPlanId} IN (SELECT \`id\` FROM \`sessionPlans\` WHERE \`artistId\` = ${artistId} AND \`status\` = 'pending' AND \`expiresAt\` IS NOT NULL AND \`expiresAt\` > ${stamp(now)}${
    exclude.length
      ? sql` AND \`id\` NOT IN (${sql.join(
          exclude.map(id => sql`${id}`),
          sql`, `
        )})`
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
    return [
      {
        kind: "quote" as const,
        start,
        end: new Date(+start + minutes * MIN),
        planId: row.planId,
        clientId: row.clientId ?? undefined,
        expiresAt: read(row.expiresAt),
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
  range: Pick<BusyRange, "kind" | "expiresAt"> | null | undefined,
  timeZone?: string | null
): string {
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
