import { newSettingsIssues, workScheduleIssues } from "@shared/settingsSchemas";
import { readSchedule, weekdays, type WorkDay } from "../../data/schedule";

/**
 * The Hours card's edits on the stored working week (artistSettings.workSchedule, JSON text).
 *
 * The stored week is whole JSON, saved in one piece, so every edit here starts from the days as stored
 * and changes only what was touched: unknown fields on a day or a break, extra breaks, personal days and
 * keys that are not weekdays all go back to the server as they came.
 */

/** Drags and arrow keys move a time in 15-minute steps. */
export const HOURS_STEP = 15;
/** A drag never makes a day shorter than this (a day saved shorter stays as it is until dragged). */
export const MIN_DAY_MINUTES = 120;
/** The bars run 6:00 am to 10:00 pm, wider when saved hours reach beyond. */
export const TRACK_FROM = 360;
export const TRACK_TO = 1320;
/** A new break: half an hour, at 1:00 pm when it fits. */
const BREAK_MINUTES = 30;
const LUNCH = 780;

export type DayType = "work" | "design" | "personal" | "off";
export const DAY_TYPES: readonly DayType[] = [
  "work",
  "design",
  "personal",
  "off",
];
export const DAY_TYPE_WORDS: Record<DayType, string> = {
  work: "Tattoo",
  design: "Design",
  personal: "Personal",
  off: "Off",
};

type Break = NonNullable<WorkDay["breaks"]>[number];

/** "09:30" to 570. Anything else is null. */
export function toMinutes(value: unknown): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? ""));
  if (!match) return null;
  const h = Number(match[1]),
    m = Number(match[2]);
  return h < 24 && m < 60 ? h * 60 + m : h === 24 && m === 0 ? 1440 : null;
}

/** 570 to "09:30". The end of the day, 1440, is "24:00", as toMinutes reads it. */
export function toClock(minutes: number): string {
  const m = Math.max(0, Math.min(1440, Math.round(minutes)));
  if (m === 1440) return "24:00";
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** A close typed as a time of day: midnight ("00:00" in a time field) is the end of the day, 1440. */
export function closeMinutes(value: string): number | null {
  const at = toMinutes(value);
  return at === 0 ? 1440 : at;
}

/** Minutes as a time field holds them: the end of the day is its midnight, "00:00". */
export function fieldClock(minutes: number | null): string {
  return minutes === null ? "" : toClock(minutes % 1440);
}

/** "9:30 am", "12:00 pm"; the end of the day is "midnight". */
export function clockWords(minutes: number): string {
  if (minutes === 1440) return "midnight";
  const h = Math.floor(minutes / 60) % 24,
    m = minutes % 60;
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/** "8 h", "7 h 30 min". */
export function hoursWords(minutes: number): string {
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** What the day is for. A type the app does not know is shown as it is read for bookings: not bookable. */
export function dayType(day: WorkDay): DayType {
  if (!day.enabled) return "off";
  return day.type === "work" || day.type === "design" || day.type === "personal"
    ? day.type
    : "off";
}

/** The next kind of day a tap on the day's name gives: Tattoo, Design, Personal, Off, and round. */
export function nextType(type: DayType): DayType {
  return DAY_TYPES[(DAY_TYPES.indexOf(type) + 1) % DAY_TYPES.length];
}

/** The day made into that kind. Off keeps the day's hours and type underneath, as the server stores it. */
export function withType(day: WorkDay, type: DayType): WorkDay {
  if (type === "off") return { ...day, enabled: false };
  return { ...day, enabled: true, type };
}

/**
 * The stored week as days, or null when it cannot be read safely (not JSON, not an object, a day that
 * is not an object, or breaks that are not a list). An unreadable week is shown, never rewritten.
 */
export function readStoredWeek(raw: unknown): WorkDay[] | null {
  if (raw != null && typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse((raw as string | null) || "{}");
    if (!parsed || typeof parsed !== "object") return null;
    // in the keyed form only the weekdays are read; other keys go back as they came
    const entries = Array.isArray(parsed)
      ? parsed
      : weekdays.flatMap(day =>
          parsed[day] === undefined ? [] : [parsed[day]]
        );
    if (
      entries.some(
        (day: unknown) =>
          !day ||
          typeof day !== "object" ||
          ((day as { breaks?: unknown }).breaks !== undefined &&
            !Array.isArray((day as { breaks?: unknown }).breaks))
      )
    )
      return null;
  } catch {
    return null;
  }
  return readSchedule(raw as string | null);
}

/**
 * The week to send: the stored JSON with each of these days written over its own entry. Keys of the
 * stored object that are not weekdays stay. A week stored in the older list form is sent in the keyed
 * form, as the Working hours page has always saved it.
 */
export function mergeSchedule(raw: unknown, days: readonly WorkDay[]): string {
  let base: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(typeof raw === "string" && raw ? raw : "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      base = parsed;
  } catch {
    base = {};
  }
  const out: Record<string, unknown> = { ...base };
  for (const d of days)
    out[d.day] = { ...d, startTime: d.start, endTime: d.end };
  return JSON.stringify(out);
}

const span = (b: Break) => [toMinutes(b.start), toMinutes(b.end)] as const;

/** A break that sits wholly inside the hours. */
export function breakFits(b: Break, start: number, end: number): boolean {
  const [a, z] = span(b);
  return a !== null && z !== null && z > a && a >= start && z <= end;
}

const overlaps = (b: Break, others: readonly Break[]) => {
  const [a, z] = span(b);
  return others.some(o => {
    const [oa, oz] = span(o);
    return a !== null && z !== null && oa !== null && oz !== null
      ? a < oz && oa < z
      : false;
  });
};

const sortBreaks = (list: Break[]) =>
  [...list].sort(
    (x, y) => (toMinutes(x.start) ?? 0) - (toMinutes(y.start) ?? 0)
  );

/**
 * New hours for a day. A break that no longer fits is taken off the day and handed back in `lost`, so
 * the card can say so and put it back when the hours make room again; a remembered break that fits
 * again (and clashes with no other) returns.
 */
export function withHours(
  day: WorkDay,
  start: number,
  end: number,
  lost: readonly Break[] = []
): { day: WorkDay; lost: Break[] } {
  const kept: Break[] = [];
  const gone: Break[] = [];
  for (const b of day.breaks ?? [])
    (breakFits(b, start, end) ? kept : gone).push(b);
  const away: Break[] = [];
  for (const b of lost) {
    if (breakFits(b, start, end) && !overlaps(b, kept)) kept.push(b);
    else away.push(b);
  }
  // a time that did not move goes back exactly as it was saved
  const next: WorkDay = {
    ...day,
    start: toMinutes(day.start) === start ? day.start : toClock(start),
    end: toMinutes(day.end) === end ? day.end : toClock(end),
  };
  if (day.breaks !== undefined || kept.length) next.breaks = sortBreaks(kept);
  return { day: next, lost: [...away, ...gone] };
}

/** A half-hour break: at 1:00 pm when it fits, else in the middle of the day. Null if there is no room. */
export function addBreak(day: WorkDay): WorkDay | null {
  const start = toMinutes(day.start),
    end = toMinutes(day.end);
  if (start === null || end === null || end - start < BREAK_MINUTES + 30)
    return null;
  const mid =
    Math.round((start + end) / 2 / HOURS_STEP) * HOURS_STEP - BREAK_MINUTES / 2;
  const at =
    LUNCH > start && LUNCH + BREAK_MINUTES < end
      ? LUNCH
      : Math.max(start + HOURS_STEP, Math.round(mid / HOURS_STEP) * HOURS_STEP);
  const pause: Break = {
    start: toClock(at),
    end: toClock(at + BREAK_MINUTES),
  };
  const breaks = day.breaks ?? [];
  if (!breakFits(pause, start, end) || overlaps(pause, breaks)) return null;
  return { ...day, breaks: sortBreaks([...breaks, pause]) };
}

/** The day with no breaks. */
export function clearBreaks(day: WorkDay): WorkDay {
  return { ...day, breaks: [] };
}

/** A day's hours and breaks on every other tattooing day. Each day keeps its own other fields. */
export function copyHours(days: readonly WorkDay[], from: number): WorkDay[] {
  const source = days[from];
  return days.map((d, i) =>
    i !== from && dayType(d) === "work"
      ? {
          ...d,
          start: source.start,
          end: source.end,
          breaks: (source.breaks ?? []).map(b => ({ ...b })),
        }
      : d
  );
}

/** Tattooing minutes of a day: its hours less its breaks. Zero on any other kind of day. */
export function tattooMinutes(day: WorkDay): number {
  if (dayType(day) !== "work") return 0;
  const start = toMinutes(day.start),
    end = toMinutes(day.end);
  if (start === null || end === null || end <= start) return 0;
  const off = (day.breaks ?? []).reduce((sum, b) => {
    const [a, z] = span(b);
    return a !== null && z !== null && z > a
      ? sum + Math.min(z, end) - Math.max(a, start)
      : sum;
  }, 0);
  return Math.max(0, end - start - off);
}

const dayName = (day: WorkDay) =>
  day.day.charAt(0).toUpperCase() + day.day.slice(1);

/** Why a day cannot be saved, in the words the Working hours page has always used; null when it can. */
export function dayProblem(day: WorkDay): string | null {
  if (!day.enabled) return null;
  const start = toMinutes(day.start),
    end = toMinutes(day.end);
  if (start === null || end === null || end <= start)
    return `Choose an end time after the start on ${dayName(day)}.`;
  const pauses = sortBreaks(day.breaks ?? []);
  const bad = pauses.some((pause, i) => {
    const [a, z] = span(pause);
    const prev = i > 0 ? toMinutes(pauses[i - 1].end) : null;
    return (
      a === null ||
      z === null ||
      a < start ||
      z > end ||
      z <= a ||
      (prev !== null && a < prev)
    );
  });
  return bad
    ? `Choose non-overlapping breaks within ${dayName(day)}’s working hours.`
    : null;
}

/** The days whose stored entry an edit changed. */
export function changedDays(
  before: readonly WorkDay[],
  after: readonly WorkDay[]
): number[] {
  return after.flatMap((d, i) =>
    JSON.stringify(d) === JSON.stringify(before[i]) ? [] : [i]
  );
}

/** The span the bars are drawn on: 6:00 am to 10:00 pm, widened to whole hours that hold every saved day. */
export function trackRange(days: readonly WorkDay[]): {
  from: number;
  to: number;
} {
  let from = TRACK_FROM,
    to = TRACK_TO;
  for (const d of days) {
    const a = toMinutes(d.start),
      z = toMinutes(d.end);
    if (a !== null && z !== null && z > a) {
      from = Math.min(from, Math.floor(a / 60) * 60);
      to = Math.max(to, Math.ceil(z / 60) * 60);
    }
  }
  return { from, to };
}

/**
 * Why the server would refuse this week, by the checks it uses (shared/settingsSchemas): only a
 * problem the change brings in counts, as on the server, so an old problem on a day not touched never
 * blocks a save. Null when the week can be saved.
 */
export function weekProblem(
  storedRaw: unknown,
  nextRaw: string
): string | null {
  if (nextRaw === storedRaw) return null;
  const added = newSettingsIssues(
    workScheduleIssues(nextRaw),
    workScheduleIssues(storedRaw ?? null)
  );
  return added[0]?.message ?? null;
}
