/* The reminders' clock.

   Every automatic reminder is judged on the sitting's own clock (appointments.timeZone), the one the
   client booked by: "the morning of the sitting" and "the day before" are local dates there, and the
   artist's reminderHour (0-23, default 7) is a local hour there. Database times without an offset are
   UTC. An unknown zone falls back to the business default, as formatWhen does. */
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { getBusinessTimezone } from "../../shared/utils/timezone";

/** The hour reminders go out from when the artist has not chosen one: 7 am, as before. */
export const DEFAULT_REMINDER_HOUR = 7;

/**
 * Automatic reminders are not sent at or after this local hour, so nobody is woken by one. An artist
 * whose own hour is later still gets an hour from it.
 */
export const REMINDER_LAST_HOUR = 21;

/** The artist's stored hour as a whole hour 0-23, or the default. */
export function reminderHourOf(value: unknown): number {
  if (value == null || value === "") return DEFAULT_REMINDER_HOUR;
  const hour = Number(value);
  return Number.isInteger(hour) && hour >= 0 && hour <= 23
    ? hour
    : DEFAULT_REMINDER_HOUR;
}

/** The local calendar date ("YYYY-MM-DD") and hour (0-23) of an instant in a zone. */
export function localParts(
  at: Date,
  timeZone: string | null | undefined
): { date: string; hour: number } {
  const [date, hour] = formatInTimeZone(
    at,
    getBusinessTimezone(timeZone),
    "yyyy-MM-dd HH"
  ).split(" ");
  return { date, hour: Number(hour) };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dateMs = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** A calendar date moved by whole days. */
export function addDays(date: string, days: number): string {
  return new Date(dateMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole calendar days from `from` to `to` (both "YYYY-MM-DD"). */
export function daysBetween(from: string, to: string): number {
  return Math.round((dateMs(to) - dateMs(from)) / DAY_MS);
}

/**
 * True when a sitting starting at `start` is on the date `dayOffset` days from today, on its own clock,
 * and that clock has reached `hour` today. dayOffset 0 is the morning of the sitting; 1 the day before.
 */
export function dueOnLocalMorning(
  now: Date,
  start: Date,
  timeZone: string | null | undefined,
  hour: number,
  dayOffset = 0
): boolean {
  if (!Number.isFinite(+start) || +start <= +now) return false;
  const today = localParts(now, timeZone);
  if (today.hour < hour) return false;
  return localParts(start, timeZone).date === addDays(today.date, dayOffset);
}

/** True while the sitting's clock is before the evening stop for an artist whose hour is `hour`. */
export function beforeEvening(
  now: Date,
  timeZone: string | null | undefined,
  hour: number
): boolean {
  return (
    localParts(now, timeZone).hour < Math.max(REMINDER_LAST_HOUR, hour + 1)
  );
}

/** The instant a local calendar date ("YYYY-MM-DD") begins in a zone. */
export function startOfLocalDate(
  date: string,
  timeZone: string | null | undefined
): Date {
  return fromZonedTime(`${date}T00:00:00`, getBusinessTimezone(timeZone));
}
