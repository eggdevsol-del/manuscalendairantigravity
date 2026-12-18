/* Free time, suggested start times and time-based figures for Home, Calendar, Quote and Move.

   The engine (days and clocks in the artist's zone, working hours, free blocks, start times, whether a
   time fits) lives in shared/freeTime.ts and is re-exported here unchanged, so the screens and the
   server judge free time with the same code. Its rules, in short: only enabled tattooing days produce
   time; a break is never bookable; a suggested sitting sits inside one working window, clear of every
   busy range and ahead of now; days and hours are read on the artist's clock in their zone (the
   business default when theirs is missing), never the device's.

   Busy time comes from the server. appointments.freeSlots returns the free starts it would accept for a
   window and the busy ranges behind them (sittings, held reschedules, live waitlist offers and the
   artist's connected calendar); busyFromServer turns those ranges into the engine's BusyRange. The
   server re-checks every write and refuses a clash with a CONFLICT whose message names what holds the
   time; a sheet that sends a time reads freeSlots again and shows that message.

   This module adds what only the screens need:
     busyFromSittings, busyFromServer, busyLabel   calendar rows and server ranges as busy time, in words
     rhythmStarts, checkStarts, autoRhythm, rhythmLabel   dates for a plan of several sittings (Quote)
     readServices, fillWorth, fillDay   what free time could earn (an estimate, never an amount owed)
     timeLabel, dayLabel, whenLabel, durationLabel   times in words on the artist's clock */
import { formatInTimeZone } from "date-fns-tz";
import { hoursSpan } from "@shared/businessHours";
import { roundCents } from "@shared/fees";
import {
  addDays,
  dayKeyOf,
  freeMinutes,
  freeSlots,
  instantAt,
  instantMs as ms,
  minuteOfDay,
  scheduleZone,
  slotFits,
  type BusyRange,
  type Instant,
  type ScheduleContext,
} from "@shared/freeTime";
import { OFFER_FREQUENCIES } from "../data/offerFrequencies";

export * from "@shared/freeTime";

const MIN = 60000;
const pad = (value: number) => String(value).padStart(2, "0");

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

/** The kinds of busy time the server reports (server/services/busyTime.ts BusyKind). */
export type ServerBusyKind =
  | "sitting"
  | "hold"
  | "quote"
  | "offer"
  | "external";

/** One busy range as appointments.freeSlots returns it. */
export interface ServerBusy {
  kind: ServerBusyKind | string;
  start: Instant;
  end: Instant;
  appointmentId?: number | null;
  planId?: number | null;
  entryId?: number | null;
  clientName?: string | null;
  expiresAt?: Instant | null;
}

/**
 * The server's busy ranges as the engine's. A sitting or a reschedule hold carries its appointment's id,
 * so the appointment being moved (excludeAppointmentId) is not blocked by its own time or its own hold,
 * as on the server. Offers, quotes and connected-calendar events never carry one, so they always block.
 */
export function busyFromServer(
  rows: readonly ServerBusy[] | null | undefined
): BusyRange[] {
  return (rows ?? []).flatMap((row, i) => {
    const start = ms(row.start),
      end = ms(row.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
      return [];
    const own =
      (row.kind === "sitting" || row.kind === "hold") &&
      row.appointmentId != null;
    return [
      {
        id: `${row.kind}:${row.appointmentId ?? row.planId ?? row.entryId ?? i}`,
        ...(own ? { appointmentId: row.appointmentId as number } : {}),
        start,
        end,
      },
    ];
  });
}

/**
 * Busy time in words for the calendar and the sheets: "Taken: Olivia" for a sitting, "Held until
 * Thu 14 Jan, 3:00 pm" for anything that holds the time for a while (a move request, a quote, an
 * offer), "Taken" for an event from the artist's connected calendar.
 */
export function busyLabel(
  row: ServerBusy,
  timeZone: string,
  now: Instant
): string {
  if (row.kind === "sitting") {
    const first = String(row.clientName ?? "")
      .trim()
      .split(/\s+/)[0];
    return first ? `Taken: ${first}` : "Taken";
  }
  if (row.expiresAt != null && Number.isFinite(ms(row.expiresAt)))
    return `Held until ${whenLabel(row.expiresAt, timeZone, now)}`;
  return row.kind === "external" ? "Taken" : "Held";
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
