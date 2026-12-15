/* Free time, suggested start times and time-based figures for Home, Calendar, Quote and Move.

   Everything here is judged in the ARTIST'S time zone against the working hours they saved, using the
   same readers the server uses: workingWindows (shared/bookingAvailability) says when a tattooing day is
   bookable, checkBusinessHours (shared/businessHours) says why a time is outside hours. The rules:

   - Only enabled tattooing days produce time. Days off, design days and personal days produce none.
   - A break is never bookable. A suggested sitting sits wholly on one side of it: the server treats a
     sitting that touches a break as outside hours, so one is never suggested.
   - A suggested sitting starts and ends inside one working window, never overlaps a busy range and never
     starts before `now` (plus any notice asked for).
   - Days are calendar days in the artist's zone ("yyyy-MM-dd" keys) and hours are wall-clock times, so a
     9:00 am start stays 9:00 am across a daylight-saving change. Lengths are real elapsed minutes.
   - Hours that cannot be read (not set up, or closing after midnight) produce no suggestions. The server
     takes any time on such hours without asking, so checkSlot says "unset" rather than refusing, and a
     hand-picked time may go ahead (see mayPick).
   - Today's earliest free time is the next mark of the 30-minute grid counted from opening, the same
     marks daySlots offers, so the free time shown and the first time offered agree.
   - The zone is resolved as the server resolves it (getBusinessTimezone): a missing or unknown zone is
     the business default, never the device's zone.

   The server re-checks every write. Time held by things the caller did not pass in as busy (unpaid
   proposals, open offers) is not known here. No client query lists pending reschedule holds yet, so in
   practice suggestions do not see them either: busyFromHolds is ready for when one does. Every caller
   that sends a time must therefore handle the server's "This time is already booked" refusal by running
   freeSlots again and offering the fresh times.

   The API, for Home, Calendar, Quote and Move:
     ScheduleContext            hours, zone, now, busy ranges and the appointment being moved
     busyFromSittings, busyFromHolds   calendar rows and reschedule holds as busy ranges
     scheduleZone               the zone hours are read in
     dayKeyOf, addDays, minuteOfDay, instantAt   calendar days and wall clocks in that zone
     instantFromLocalInput      a datetime-local value ("2026-03-02T10:00") read on the artist's clock
     dayHours, workMinutes      a day's kind, opening, closing, breaks and bookable minutes
     freeBlocks, freeMinutes    a day's free stretches (Calendar river, Fill this day)
     bookedMinutes              a day's taken working minutes (day rings)
     checkSlot, slotFits, mayPick   does a sitting fit at a time, why not, may a hand-picked one go ahead
     outOfHours, outOfHoursIssue   the server's words and finding for a hand-picked time
     daySlots, freeSlots        start times on one day; the next free times from now (chips)
     rhythmStarts, checkStarts, autoRhythm, rhythmLabel   dates for a plan of several sittings (Quote)
     readServices, fillWorth, fillDay   what free time could earn (an estimate, never an amount owed)
     timeLabel, dayLabel, whenLabel, durationLabel   times in words on the artist's clock */
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import {
  parseWorkSchedule,
  workingWindows,
  type WorkDay,
} from "@shared/bookingAvailability";
import {
  checkBusinessHours,
  describeOutsideHours,
  hoursSpan,
  type OutsideHoursIssue,
} from "@shared/businessHours";
import { roundCents } from "@shared/fees";
import { getBusinessTimezone } from "@shared/utils/timezone";
import { OFFER_FREQUENCIES } from "../data/offerFrequencies";

const MIN = 60000;

/**
 * A moment in time: epoch milliseconds, a Date or a string. A string with no offset, such as the
 * database's "2026-03-02 10:00:00", is read as UTC, as the server reads it. A wall-clock value from a
 * date or time input (a datetime-local "2026-03-02T10:00") is NOT an Instant: pass it through
 * instantFromLocalInput first, or it is judged 10 to 13 hours out in Australia and New Zealand.
 */
export type Instant = number | Date | string;

/** Time that is already taken: a sitting, a reschedule hold, an open offer. */
export interface BusyRange {
  /** For display only; ids from different sources can repeat. */
  id?: string | number;
  /** The appointment whose time this is: set for sittings and reschedule holds, never for offers. */
  appointmentId?: string | number;
  start: Instant;
  end: Instant;
}

export interface ScheduleContext {
  /** The artist's saved working hours, exactly as stored (JSON text, array or keyed object). */
  workSchedule: unknown;
  /** The artist's IANA time zone, e.g. "Australia/Sydney". Never the device's zone by assumption. */
  timeZone: string;
  /** The present moment. Nothing is ever offered before it. */
  now: Instant;
  busy?: readonly BusyRange[];
  /**
   * The appointment being moved: its own sitting and its own reschedule hold do not block its new time.
   * Matched against BusyRange.appointmentId only, so an offer that happens to share the id still blocks.
   */
  excludeAppointmentId?: string | number | null;
}

export type DayKind = "work" | "design" | "personal" | "off";

/** One continuous bookable stretch of a working day. */
export interface WorkWindow {
  /** Wall-clock minutes from local midnight. */
  startMin: number;
  endMin: number;
  /** Epoch milliseconds. */
  start: number;
  end: number;
}

export interface DayHours {
  dayKey: string;
  kind: DayKind;
  /** True when the day has bookable tattooing time. */
  open: boolean;
  /** Opening and closing, wall-clock minutes from local midnight; null when not open. */
  opensAt: number | null;
  closesAt: number | null;
  /** Bookable stretches in time order; the gaps between them are the breaks. */
  windows: readonly WorkWindow[];
  breaks: readonly { readonly startMin: number; readonly endMin: number }[];
  /** Bookable minutes of the day: hours less breaks. */
  workMinutes: number;
}

export interface FreeBlock {
  dayKey: string;
  start: number;
  end: number;
  startMin: number;
  endMin: number;
  /** Real elapsed minutes. */
  minutes: number;
}

export interface Slot {
  dayKey: string;
  start: number;
  end: number;
  /** Wall-clock minutes from local midnight at the start. */
  startMin: number;
  minutes: number;
}

/**
 * Why a time does not fit. "unset" is not a refusal: the artist has no readable hours for that day, the
 * server takes any time without asking, and only suggestions are withheld. See mayPick.
 */
export type SlotProblem =
  | "invalid"
  | "past"
  | "closed"
  | "hours"
  | "break"
  | "taken"
  | "unset";

export type SlotCheck =
  | { ok: true }
  | { ok: false; reason: SlotProblem; message: string };

const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

const NO_OFFSET = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

const ms = (value: Instant): number => {
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  const text = String(value).trim();
  return new Date(
    NO_OFFSET.test(text) ? `${text.replace(" ", "T")}Z` : text
  ).getTime();
};
const pad = (value: number) => String(value).padStart(2, "0");

const zones = new Map<string, string>();

/** The zone hours are read in: the artist's zone when it is a real IANA zone, else the business default. */
export function scheduleZone(timeZone: string | null | undefined): string {
  const key = timeZone ?? "";
  let zone = zones.get(key);
  if (zone === undefined) {
    zone = getBusinessTimezone(timeZone);
    zones.set(key, zone);
  }
  return zone;
}

// ── Days and clocks in the artist's zone ────────────────────

/* A month of a calendar asks for the same clocks thousands of times, so readings are kept. Every zone
   in Australia and New Zealand is offset by whole minutes, so one reading serves a whole minute. */
const MEMO_LIMIT = 50000;
const remember = <V>(memo: Map<string, V>, key: string, read: () => V): V => {
  let value = memo.get(key);
  if (value === undefined) {
    if (memo.size >= MEMO_LIMIT) memo.clear();
    value = read();
    memo.set(key, value);
  }
  return value;
};
const formats = new Map<string, Intl.DateTimeFormat>();
const clocks = new Map<string, { dayKey: string; minute: number }>();
const instants = new Map<string, number>();

function wallClock(at: number, zone: string) {
  const whole = Math.floor(at / MIN);
  return remember(clocks, `${zone}|${whole}`, () => {
    const format = remember(
      formats,
      zone,
      () =>
        new Intl.DateTimeFormat("en-US", {
          timeZone: zone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        })
    );
    const part: Record<string, string> = {};
    for (const { type, value } of format.formatToParts(new Date(whole * MIN)))
      part[type] = value;
    return {
      dayKey: `${part.year}-${part.month}-${part.day}`,
      minute: (Number(part.hour) % 24) * 60 + Number(part.minute),
    };
  });
}

/** The calendar day an instant falls on in the zone, as "yyyy-MM-dd". */
export function dayKeyOf(instant: Instant, timeZone: string): string {
  return wallClock(ms(instant), scheduleZone(timeZone)).dayKey;
}

/**
 * The day `days` calendar days after a day key. Calendar days, not 24-hour steps. The kit index exports
 * it as scheduling.addDays, apart from design/calendarDays' addDays on Dates.
 */
export function addDays(dayKey: string, days: number): string {
  const date = new Date(`${dayKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Wall-clock minutes from local midnight of an instant in the zone. */
export function minuteOfDay(instant: Instant, timeZone: string): number {
  return wallClock(ms(instant), scheduleZone(timeZone)).minute;
}

/** The instant of a wall-clock minute (0 to 1440) on a day in the zone, in epoch milliseconds. */
export function instantAt(
  dayKey: string,
  minute: number,
  timeZone: string
): number {
  const key = minute >= 1440 ? addDays(dayKey, 1) : dayKey;
  const m = minute >= 1440 ? minute - 1440 : minute;
  const zone = scheduleZone(timeZone);
  const clock = `${key}T${pad(Math.floor(m / 60))}:${pad(m % 60)}:00`;
  return remember(instants, `${zone}|${clock}`, () =>
    fromZonedTime(clock, zone).getTime()
  );
}

/**
 * The instant of a wall-clock value from a date or time input, "2026-03-02T10:00" (seconds optional),
 * on the artist's clock: the server's localToUTC reading. NaN when the value is not that shape.
 */
export function instantFromLocalInput(value: string, timeZone: string): number {
  const text = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(text)) return NaN;
  return fromZonedTime(text, scheduleZone(timeZone)).getTime();
}

/** False for a wall-clock time the day skips when clocks go forward. */
function onTheClock(dayKey: string, minute: number, timeZone: string) {
  const at = instantAt(dayKey, minute, timeZone);
  return (
    dayKeyOf(at, timeZone) === dayKey && minuteOfDay(at, timeZone) === minute
  );
}

// ── Working hours ───────────────────────────────────────────

// The last schedule read, so a calendar of many days parses the artist's hours once.
let lastRead: {
  source: unknown;
  week: Map<number, WorkDay>;
  days: Map<string, DayHours>;
} | null = null;

function readSchedule(workSchedule: unknown) {
  const source =
    workSchedule && typeof workSchedule === "object"
      ? JSON.stringify(workSchedule)
      : workSchedule;
  if (lastRead && lastRead.source === source) return lastRead;
  const week = new Map<number, WorkDay>();
  lastRead = { source, week, days: new Map() };
  readWeek(workSchedule, week);
  return lastRead;
}

function readWeek(workSchedule: unknown, week: Map<number, WorkDay>) {
  let raw = workSchedule;
  if (typeof raw === "string") {
    // Unreadable text is no hours, read quietly: the shared parser logs it as an error.
    try {
      raw = JSON.parse(raw);
    } catch {
      return week;
    }
  }
  if (!raw || typeof raw !== "object") return week;
  for (const row of parseWorkSchedule(raw)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const name = String(row.day ?? "")
      .trim()
      .toLowerCase();
    // Full or short day names, as checkBusinessHours reads them.
    const index = WEEKDAYS.findIndex(
      day => day === name || (name.length >= 3 && day.startsWith(name))
    );
    if (index < 0) continue;
    const enabled: unknown = row.enabled;
    week.set(index, {
      ...row,
      enabled: !!enabled && enabled !== "false",
      type:
        typeof row.type === "string" && row.type.trim()
          ? row.type.trim().toLowerCase()
          : "work",
    });
  }
  return week;
}

/** The artist's hours on one calendar day of their zone. Read-only: the same reading is handed out again. */
export function dayHours(
  workSchedule: unknown,
  timeZone: string,
  dayKey: string
): DayHours {
  const read = readSchedule(workSchedule);
  const zone = scheduleZone(timeZone);
  return remember(read.days, `${zone}|${dayKey}`, () =>
    readDay(read.week, zone, dayKey)
  );
}

function readDay(
  week: Map<number, WorkDay>,
  timeZone: string,
  dayKey: string
): DayHours {
  const row = week.get(new Date(`${dayKey}T12:00:00Z`).getUTCDay());
  const kind: DayKind =
    !row || !row.enabled
      ? "off"
      : row.type === "work"
        ? "work"
        : row.type === "design" || row.type === "personal"
          ? row.type
          : "off";
  const windows: readonly WorkWindow[] =
    row && kind === "work"
      ? workingWindows(row)
          .filter(w => w.start >= 0 && w.end <= 1440 && w.end > w.start)
          .sort((a, b) => a.start - b.start)
          .map(w => ({
            startMin: w.start,
            endMin: w.end,
            start: instantAt(dayKey, w.start, timeZone),
            end: instantAt(dayKey, w.end, timeZone),
          }))
          .filter(w => w.end > w.start)
          .map(w => Object.freeze(w))
      : [];
  const breaks = windows
    .slice(1)
    .map((w, i) => ({ startMin: windows[i].endMin, endMin: w.startMin }))
    .filter(b => b.endMin > b.startMin);
  return Object.freeze({
    dayKey,
    kind,
    open: windows.length > 0,
    opensAt: windows.length ? windows[0].startMin : null,
    closesAt: windows.length ? windows[windows.length - 1].endMin : null,
    windows: Object.freeze(windows),
    breaks: Object.freeze(breaks.map(b => Object.freeze(b))),
    workMinutes: windows.reduce(
      (sum, w) => sum + Math.round((w.end - w.start) / MIN),
      0
    ),
  });
}

/** Bookable minutes of a day: hours less breaks. None on a closed, design or personal day. */
export function workMinutes(
  workSchedule: unknown,
  timeZone: string,
  dayKey: string
): number {
  return dayHours(workSchedule, timeZone, dayKey).workMinutes;
}

// ── Busy time ───────────────────────────────────────────────

/**
 * Calendar rows (appointments) as busy ranges. Cancelled rows hold no time. A row with no end is given
 * the two hours the calendar already draws it with. Each row's id is its appointmentId.
 */
export function busyFromSittings(
  rows: readonly {
    id?: string | number;
    startTime: Instant;
    endTime?: Instant | null;
    status?: string | null;
  }[]
): BusyRange[] {
  return rows
    .filter(row => row.status !== "cancelled")
    .map(row => ({
      id: row.id,
      appointmentId: row.id,
      start: row.startTime,
      end: row.endTime ? row.endTime : ms(row.startTime) + 120 * MIN,
    }));
}

/**
 * Reschedule holds as busy ranges: a pending request holds its proposed time until it expires, as the
 * server's overlap check treats it. Each hold carries its appointment's id, so the appointment being
 * moved (excludeAppointmentId) is not blocked by its own hold, again as the server does.
 *
 * No tRPC procedure lists an artist's pending holds yet (reschedules.get reads one request and has no
 * startsAt or endsAt), so callers have nothing to pass here today and suggestions can land on held time.
 * The server then refuses with "This time is already booked": run freeSlots again and offer fresh times.
 */
export function busyFromHolds(
  rows: readonly {
    appointmentId: string | number;
    startsAt: Instant;
    endsAt: Instant;
    expiresAt: Instant;
    status?: string | null;
  }[],
  now: Instant
): BusyRange[] {
  const at = ms(now);
  return rows
    .filter(
      row => (row.status ?? "pending") === "pending" && ms(row.expiresAt) > at
    )
    .map(row => ({
      id: row.appointmentId,
      appointmentId: row.appointmentId,
      start: ms(row.startsAt),
      end: ms(row.endsAt),
    }));
}

// Ids arrive as numbers from one query and as text from an address: 12 and "12" are the same sitting.
const sameId = (a: unknown, b: unknown) =>
  a !== undefined &&
  a !== null &&
  b !== undefined &&
  b !== null &&
  String(a) === String(b);

function busyIn(ctx: ScheduleContext, from: number, to: number) {
  const out: { start: number; end: number }[] = [];
  for (const range of ctx.busy ?? []) {
    if (sameId(range.appointmentId, ctx.excludeAppointmentId)) continue;
    const start = ms(range.start),
      end = ms(range.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
      continue;
    if (start < to && end > from) out.push({ start, end });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Minutes of a day's working time that are taken. Time booked outside hours or over a break is not counted. */
export function bookedMinutes(ctx: ScheduleContext, dayKey: string): number {
  let total = 0;
  for (const w of dayHours(ctx.workSchedule, ctx.timeZone, dayKey).windows) {
    let cursor = w.start;
    for (const range of busyIn(ctx, w.start, w.end)) {
      const from = Math.max(cursor, range.start),
        to = Math.min(w.end, range.end);
      if (to > from) total += to - from;
      cursor = Math.max(cursor, to);
    }
  }
  return Math.round(total / MIN);
}

// ── Free time ───────────────────────────────────────────────

/** Minutes between today's earliest start marks, counted from opening; daySlots' default step. */
const GRID = 30;

/**
 * The first start in a window at or after `earliest`: the window's own start if that is still ahead,
 * else the next mark of the grid counted from the day's opening, as daySlots lays its starts.
 */
function firstMark(
  dayKey: string,
  opensAt: number,
  w: WorkWindow,
  earliest: number,
  timeZone: string
) {
  if (earliest <= w.start) return w.start;
  const minute = minuteOfDay(earliest, timeZone);
  let mark = opensAt + Math.max(0, Math.ceil((minute - opensAt) / GRID)) * GRID;
  // Seconds past the minute, or an hour repeated when clocks go back, can leave the mark behind.
  while (mark < w.endMin && instantAt(dayKey, mark, timeZone) < earliest)
    mark += GRID;
  return mark < w.endMin ? instantAt(dayKey, mark, timeZone) : w.end;
}

/**
 * The free stretches of a day: working time split by busy ranges and breaks, each at least 30 minutes
 * long. Today they start no earlier than the next 30-minute mark counted from opening, the first start
 * daySlots would offer. Empty on a closed, design, personal or past day.
 */
export function freeBlocks(ctx: ScheduleContext, dayKey: string): FreeBlock[] {
  const today = dayKeyOf(ctx.now, ctx.timeZone);
  if (dayKey < today) return [];
  const now = ms(ctx.now);
  const out: FreeBlock[] = [];
  const push = (start: number, end: number) => {
    if (end - start < 30 * MIN) return;
    const startMin = minuteOfDay(start, ctx.timeZone);
    const minutes = Math.floor((end - start) / MIN);
    out.push({
      dayKey,
      start,
      end,
      startMin,
      endMin: minuteOfDay(end - 1, ctx.timeZone) + 1,
      minutes,
    });
  };
  const hours = dayHours(ctx.workSchedule, ctx.timeZone, dayKey);
  for (const w of hours.windows) {
    let cursor =
      dayKey === today
        ? firstMark(dayKey, hours.opensAt ?? w.startMin, w, now, ctx.timeZone)
        : w.start;
    for (const range of busyIn(ctx, w.start, w.end)) {
      if (range.start > cursor) push(cursor, Math.min(range.start, w.end));
      cursor = Math.max(cursor, range.end);
    }
    if (cursor < w.end) push(cursor, w.end);
  }
  return out;
}

/** Total free minutes of a day: the sum of its free blocks. */
export function freeMinutes(ctx: ScheduleContext, dayKey: string): number {
  return freeBlocks(ctx, dayKey).reduce((sum, b) => sum + b.minutes, 0);
}

// ── Does a time fit ─────────────────────────────────────────

/**
 * Whether a sitting of `minutes` can start at `start`, and if not, why, in plain words. It must not be
 * in the past, must sit inside one working window (so clear of breaks and closed days) and must not
 * overlap a busy range.
 *
 * A time that is clear but falls on hours that were never set up, or cannot be read, gives reason
 * "unset" with a hint to set them up: the server takes it without asking, so a hand-picked time may go
 * ahead (mayPick) while suggestions stay empty.
 */
export function checkSlot(
  ctx: ScheduleContext,
  start: Instant,
  minutes: number
): SlotCheck {
  const from = ms(start),
    to = from + minutes * MIN;
  if (!Number.isFinite(from) || !Number.isFinite(minutes) || minutes <= 0)
    return {
      ok: false,
      reason: "invalid",
      message: "Choose a start time and a length",
    };
  if (from < ms(ctx.now))
    return { ok: false, reason: "past", message: "That time has passed" };
  const zone = scheduleZone(ctx.timeZone);
  const hours = dayHours(ctx.workSchedule, zone, dayKeyOf(from, zone));
  const issue = checkBusinessHours(
    ctx.workSchedule,
    zone,
    new Date(from),
    new Date(to)
  );
  // Inside one of our windows and accepted by the server's own judge: both, never one.
  const inHours = hours.windows.some(w => from >= w.start && to <= w.end);
  if (issue)
    return {
      ok: false,
      reason: issue.reason,
      message: describeOutsideHours(issue),
    };
  if (busyIn(ctx, from, to).length)
    return {
      ok: false,
      reason: "taken",
      message: "This time is already booked",
    };
  if (!inHours) {
    // Only reached when the server's judge has nothing to measure against, so it would take the time.
    const day = formatInTimeZone(new Date(from), zone, "EEEE");
    return {
      ok: false,
      reason: "unset",
      message:
        hours.kind === "work"
          ? `Your ${day} hours can’t be read. Set an opening and closing time on the same day to see suggested times`
          : "Set your working hours to see suggested times",
    };
  }
  return { ok: true };
}

/**
 * True when a hand-picked time may be sent: it fits, or the only problem is hours that are not set up
 * (the server takes it without asking). Show an "unset" check's message beside it as a hint.
 */
export function mayPick(check: SlotCheck): boolean {
  return check.ok || check.reason === "unset";
}

/**
 * True when a sitting of `minutes` can start at `start` inside the artist's hours. Strict: false on
 * hours that are not set up, so it is the test for suggestions. For a hand-picked time use mayPick.
 */
export function slotFits(
  ctx: ScheduleContext,
  start: Instant,
  minutes: number
): boolean {
  const from = ms(start),
    to = from + minutes * MIN;
  if (!Number.isFinite(from) || !(minutes > 0) || from < ms(ctx.now))
    return false;
  // Outside every window it cannot fit, whatever the reason: skip the wording checkSlot adds.
  const zone = scheduleZone(ctx.timeZone);
  const { windows } = dayHours(ctx.workSchedule, zone, dayKeyOf(from, zone));
  if (!windows.some(w => from >= w.start && to <= w.end)) return false;
  return checkSlot(ctx, from, minutes).ok;
}

/** The outside-hours finding for a chosen time, as the server would judge it; null inside hours. */
export function outOfHoursIssue(
  workSchedule: unknown,
  timeZone: string,
  start: Instant,
  minutes: number
): OutsideHoursIssue | null {
  const from = ms(start);
  if (!Number.isFinite(from) || !(minutes > 0)) return null;
  return checkBusinessHours(
    workSchedule,
    scheduleZone(timeZone),
    new Date(from),
    new Date(from + minutes * MIN)
  );
}

/**
 * Plain words for a hand-picked time outside working hours, e.g. "Ends 2 h after you close at 6:00 pm",
 * or null when it is inside them. The same words the server's refusal uses.
 */
export function outOfHours(
  workSchedule: unknown,
  timeZone: string,
  start: Instant,
  minutes: number
): string | null {
  const issue = outOfHoursIssue(workSchedule, timeZone, start, minutes);
  return issue ? describeOutsideHours(issue) : null;
}

// ── Suggested start times ───────────────────────────────────

export interface DaySlotOptions {
  /** Minutes between offered starts, counted from opening. Default 30. */
  step?: number;
  /** Notice needed after `now`. Default 0. */
  leadMinutes?: number;
}

/**
 * Every start on one day where a sitting of `minutes` fits: on the step grid counted from opening, plus
 * the moment each break ends. In time order.
 */
export function daySlots(
  ctx: ScheduleContext,
  dayKey: string,
  minutes: number,
  options: DaySlotOptions = {}
): Slot[] {
  if (!Number.isFinite(minutes) || minutes <= 0) return [];
  const step = Math.max(5, Math.round(options.step ?? 30));
  const earliest = ms(ctx.now) + Math.max(0, options.leadMinutes ?? 0) * MIN;
  const hours = dayHours(ctx.workSchedule, ctx.timeZone, dayKey);
  const out: Slot[] = [];
  if (hours.opensAt === null) return out;
  for (const w of hours.windows) {
    const marks = new Set<number>([w.startMin]);
    const first =
      hours.opensAt + Math.ceil((w.startMin - hours.opensAt) / step) * step;
    for (let m = first; m < w.endMin; m += step) marks.add(m);
    const taken = busyIn(ctx, w.start, w.end);
    // A window as long on the clock as in real time holds no daylight-saving change.
    const plain = w.end - w.start === (w.endMin - w.startMin) * MIN;
    for (const startMin of [...marks].sort((a, b) => a - b)) {
      if (!plain && !onTheClock(dayKey, startMin, ctx.timeZone)) continue;
      const start = plain
        ? w.start + (startMin - w.startMin) * MIN
        : instantAt(dayKey, startMin, ctx.timeZone);
      const end = start + minutes * MIN;
      if (start < earliest || start < w.start || end > w.end) continue;
      if (taken.some(range => start < range.end && end > range.start)) continue;
      out.push({ dayKey, start, end, startMin, minutes });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export interface FreeSlotOptions {
  /** Length of the sitting. */
  minutes: number;
  /** How many calendar days to look through. Default 70. */
  days?: number;
  step?: number;
  /** Most slots offered on one day. Default 1. */
  perDay?: number;
  /** Most slots returned. Default 3. */
  limit?: number;
  /** Do not offer anything before this moment. */
  from?: Instant;
  /** Notice needed after `now`. Default 60. */
  leadMinutes?: number;
  /** With perDay above 1, keep a day's slots apart rather than back to back. Default true. */
  spread?: boolean;
}

/** The next free start times, looking forward from now. In time order, never in the past. */
export function freeSlots(
  ctx: ScheduleContext,
  options: FreeSlotOptions
): Slot[] {
  const lead = Math.max(0, options.leadMinutes ?? 60);
  const from = options.from === undefined ? NaN : ms(options.from);
  const earliest = Math.max(
    ms(ctx.now) + lead * MIN,
    Number.isFinite(from) ? from : -Infinity
  );
  const limit = Math.max(1, options.limit ?? 3),
    perDay = Math.max(1, options.perDay ?? 1),
    days = Math.max(1, options.days ?? 70);
  const within: ScheduleContext = { ...ctx, now: earliest };
  const out: Slot[] = [];
  let dayKey = dayKeyOf(earliest, ctx.timeZone);
  for (let i = 0; i < days && out.length < limit; i++) {
    let taken = 0,
      last = -Infinity;
    for (const slot of daySlots(within, dayKey, options.minutes, {
      step: options.step,
    })) {
      if (taken >= perDay || out.length >= limit) break;
      if (
        taken > 0 &&
        options.spread !== false &&
        slot.startMin - last < Math.min(options.minutes, 120)
      )
        continue;
      out.push(slot);
      taken++;
      last = slot.startMin;
    }
    dayKey = addDays(dayKey, 1);
  }
  return out;
}

// ── Rhythm for plans of several sittings ────────────────────

/**
 * The repeating ids the server's scheduling.frequency takes, with the app's meaning of each: weekly and
 * every two weeks are 7 and 14 calendar days, monthly is the same day of each calendar month.
 */
export type Rhythm = Exclude<
  (typeof OFFER_FREQUENCIES)[number][0],
  "consecutive"
>;

/** A rhythm in the app's words, from the same table the offer screens use: "Weekly", "Monthly". */
export function rhythmLabel(rhythm: Rhythm): string {
  return OFFER_FREQUENCIES.find(([id]) => id === rhythm)?.[1] ?? rhythm;
}

const RHYTHM_DAYS: Record<Exclude<Rhythm, "monthly">, number> = {
  weekly: 7,
  biweekly: 14,
};

/** The day `months` calendar months after a day key, held to the last day of a shorter month. */
function addMonths(dayKey: string, months: number): string {
  const [year, month, day] = dayKey.split("-").map(Number);
  const index = year * 12 + (month - 1) + months;
  const y = Math.floor(index / 12),
    m = index - y * 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${pad(m + 1)}-${pad(Math.min(day, last))}`;
}

/**
 * Starts for `count` sittings from `first`, `rhythm` apart, at the same time on the artist's clock:
 * the same weekday for weekly and every two weeks, the same day of the month for monthly (31 January
 * then 28 February, 31 March). Each is counted from the first, so a short month does not shift the rest.
 * The clock time holds across a daylight-saving change.
 */
export function rhythmStarts(
  first: Instant,
  count: number,
  rhythm: Rhythm,
  timeZone: string
): number[] {
  const dayKey = dayKeyOf(first, timeZone),
    minute = minuteOfDay(first, timeZone);
  return Array.from({ length: Math.max(0, count) }, (_, i) =>
    i === 0
      ? ms(first)
      : instantAt(
          rhythm === "monthly"
            ? addMonths(dayKey, i)
            : addDays(dayKey, RHYTHM_DAYS[rhythm] * i),
          minute,
          timeZone
        )
  );
}

/** Indexes of `starts` that do not fit. The other sittings of the same plan count as taken. */
export function checkStarts(
  ctx: ScheduleContext,
  starts: readonly number[],
  minutes: number
): number[] {
  return starts.flatMap((start, i) => {
    const others = starts
      .filter((_, j) => j !== i)
      .map(other => ({ start: other, end: other + minutes * MIN }));
    return slotFits(
      { ...ctx, busy: [...(ctx.busy ?? []), ...others] },
      start,
      minutes
    )
      ? []
      : [i];
  });
}

export interface RhythmPlan {
  rhythm: Rhythm;
  /** One start per sitting, in order, epoch milliseconds. */
  starts: number[];
  /** Sittings moved off the rhythm to the next free time. */
  adjusted: number[];
  /** Sittings that still do not fit because no free time was found. Never present these as free. */
  clashes: number[];
}

/**
 * The best-fitting rhythm from a first start: weekly if every date fits, else every two weeks, else
 * monthly. When none fits whole, weekly with each clashing date moved to the next free time (listed
 * in `adjusted`). The count is held to 1 to 52.
 */
export function autoRhythm(
  ctx: ScheduleContext,
  first: Instant,
  count: number,
  minutes: number
): RhythmPlan {
  const total = Math.min(52, Math.max(1, Math.round(count) || 1));
  for (const rhythm of ["weekly", "biweekly", "monthly"] as const) {
    const starts = rhythmStarts(first, total, rhythm, ctx.timeZone);
    if (!checkStarts(ctx, starts, minutes).length)
      return { rhythm, starts, adjusted: [], clashes: [] };
    if (total === 1) break;
  }
  const starts = rhythmStarts(first, total, "weekly", ctx.timeZone);
  const adjusted: number[] = [],
    clashes: number[] = [],
    placed: BusyRange[] = [];
  for (let i = 0; i < total; i++) {
    const within = { ...ctx, busy: [...(ctx.busy ?? []), ...placed] };
    const previous = i ? starts[i - 1] : -Infinity;
    if (starts[i] <= previous || !slotFits(within, starts[i], minutes)) {
      const [next] = freeSlots(within, {
        minutes,
        limit: 1,
        from: Math.max(starts[i], previous + 1440 * MIN),
        leadMinutes: 0,
        days: 120,
      });
      if (next) {
        starts[i] = next.start;
        adjusted.push(i);
      } else clashes.push(i);
    }
    placed.push({ start: starts[i], end: starts[i] + minutes * MIN });
  }
  return { rhythm: "weekly", starts, adjusted, clashes };
}

// ── What free time is worth ─────────────────────────────────

/** A saved service as artistSettings stores it: length in minutes, price in dollars. */
export interface PricedService {
  duration: number;
  price: number;
}

/** The artist's saved services (JSON text or an array) with each length and price read as a number. */
export function readServices(raw: unknown): PricedService[] {
  let list = raw;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const duration = Number((item as { duration?: unknown }).duration),
      price = Number((item as { price?: unknown }).price);
    return [
      {
        duration: Number.isFinite(duration) ? duration : 0,
        price: Number.isFinite(price) ? price : 0,
      },
    ];
  });
}

/** Cents per hour of the first service with both a price and a length; 0 when there is none. */
export function hourlyRateCents(services: readonly PricedService[]): number {
  const service = services.find(
    s => Number(s.duration) > 0 && Number(s.price) > 0
  );
  return service
    ? (Number(service.price) * 100 * 60) / Number(service.duration)
    : 0;
}

/**
 * An estimate of what free time could earn, in cents: free minutes at the rate of the first priced
 * service, rounded to the nearest $50. An estimate to show as "open", never an amount owed or charged.
 */
export function fillWorth(
  minutes: number,
  services: readonly PricedService[]
): number {
  const cents = roundCents(
    (Math.max(0, minutes) / 60) * hourlyRateCents(services)
  );
  const worth = Math.round(cents / 5000) * 5000;
  return Number.isFinite(worth) ? worth : 0;
}

/** A day's free time and what it is worth. `show` is true from today on with two free hours or more. */
export function fillDay(
  ctx: ScheduleContext,
  dayKey: string,
  services: readonly PricedService[]
): { freeMinutes: number; worthCents: number; show: boolean } {
  const free = freeMinutes(ctx, dayKey);
  return {
    freeMinutes: free,
    worthCents: fillWorth(free, services),
    show: free >= 120,
  };
}

// ── Times in words ──────────────────────────────────────────

/** "10:00 am" on the artist's clock, as the server's outside-hours words write it. */
export function timeLabel(instant: Instant, timeZone: string): string {
  return formatInTimeZone(
    new Date(ms(instant)),
    scheduleZone(timeZone),
    "h:mm a"
  ).toLowerCase();
}

/** "Today", "Tomorrow", "Yesterday" or "Thu 14 Jan", by calendar days in the artist's zone. */
export function dayLabel(
  instant: Instant,
  timeZone: string,
  now: Instant
): string {
  const day = dayKeyOf(instant, timeZone),
    today = dayKeyOf(now, timeZone);
  if (day === today) return "Today";
  if (day === addDays(today, 1)) return "Tomorrow";
  if (day === addDays(today, -1)) return "Yesterday";
  return formatInTimeZone(
    new Date(ms(instant)),
    scheduleZone(timeZone),
    "EEE d MMM"
  );
}

/** "Today 10:00 am" or "Thu 14 Jan, 10:00 am". */
export function whenLabel(
  instant: Instant,
  timeZone: string,
  now: Instant
): string {
  const day = dayLabel(instant, timeZone, now);
  return `${day}${/^(Today|Tomorrow|Yesterday)$/.test(day) ? " " : ", "}${timeLabel(instant, timeZone)}`;
}

/** A length in words, "1 h 30 min", as the server writes it. */
export const durationLabel = hoursSpan;
