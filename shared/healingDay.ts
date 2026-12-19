import { calendarDateInTimeZone, type CalendarDate } from "./age";

/** The times on a sitting that say when it was finished, as the database returns them. */
export interface FinishedSitting {
  completedAt?: string | Date | null;
  actualEndTime?: string | Date | null;
  endTime?: string | Date | null;
  /** The sitting's own clock; the studio's default zone when missing or unknown. */
  timeZone?: string | null;
}

/**
 * A database time as an instant. Times are stored without a zone and are UTC, so a bare
 * "2026-12-10 23:30:00" is read as UTC on any server, never in the server's own zone.
 */
export function utcInstant(
  value: string | Date | null | undefined
): Date | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isFinite(+value) ? value : null;
  const text = value.trim();
  if (!text) return null;
  const hasZone = /([zZ]|[+-]\d\d:?\d\d)$/.test(text);
  const date = new Date(hasZone ? text : `${text.replace(" ", "T")}Z`);
  return Number.isFinite(+date) ? date : null;
}

const dayNumber = (d: CalendarDate) =>
  Math.round(Date.UTC(d.year, d.month - 1, d.day) / 86_400_000);

/** When the sitting was finished: completedAt, else when it actually ended, else when it was booked to end. */
export function finishedAt(sitting: FinishedSitting): Date | null {
  return (
    utcInstant(sitting.completedAt) ??
    utcInstant(sitting.actualEndTime) ??
    utcInstant(sitting.endTime)
  );
}

/**
 * The healing day a sitting is on at `now`, by the calendar on the sitting's own clock: day 1 is the
 * day of the sitting, day 2 starts at the next local midnight. So a sitting finished at 23:30 is on
 * day 2 the next morning, wherever the server runs. Never below 1 (a clock a little ahead of the
 * server's cannot make it day 0). Null when the sitting has no usable finishing time.
 */
export function healingDay(
  sitting: FinishedSitting,
  totalDays: number,
  now: Date = new Date()
): { day: number; isHealed: boolean; finishedAt: Date } | null {
  const done = finishedAt(sitting);
  if (!done) return null;
  const zone = sitting.timeZone;
  const day = Math.max(
    1,
    dayNumber(calendarDateInTimeZone(zone, now)) -
      dayNumber(calendarDateInTimeZone(zone, done)) +
      1
  );
  return { day, isHealed: day > totalDays, finishedAt: done };
}

/* ---------------------------------------------------------------- the standard plan */

/** One phase of an aftercare plan, as the plan and the aftercare check-in reminders read it. */
export interface StandardPhase {
  id: number;
  templateId: number;
  fromDay: number;
  toDay: number;
  label: string;
  instruction: string;
  sortOrder: number;
}

/** How long the standard plan runs. */
export const STANDARD_PLAN_DAYS = 42;

/**
 * The standard 42-day, 5-phase plan, for an artist with no template of their own. It is never written:
 * the plan a client opens (aftercare.getForBooking) and the check-in reminders (reminderJobs.ts) both
 * use it as it is. Its template id is 0 and its phase ids are -1 to -5, so they never meet a stored
 * row's id; the reminders claim each phase once on (sitting, phase id).
 */
export const STANDARD_PLAN_PHASES: readonly StandardPhase[] = [
  {
    fromDay: 1,
    toDay: 2,
    label: "Fresh",
    instruction:
      "Keep the wrap on 4 hours. Wash with unscented soap, pat dry, no cream yet.",
  },
  {
    fromDay: 3,
    toDay: 6,
    label: "Settling",
    instruction:
      "Thin layer of ointment twice daily. Expect plasma and tightness — do not pick.",
  },
  {
    fromDay: 7,
    toDay: 14,
    label: "Peeling",
    instruction:
      "Peeling and itch. Switch to fragrance-free moisturiser. No pools, saunas or gym chalk.",
  },
  {
    fromDay: 15,
    toDay: 28,
    // not "Settling" again: days 3 to 6 have that name, and the client sees the phases side by side
    label: "Healing",
    instruction:
      "Milky, cloudy look is normal — the top layer is still settling. Moisturise once daily.",
  },
  {
    fromDay: 29,
    toDay: 42,
    label: "Healed",
    instruction:
      "Colour clears. SPF 50 on it any time it's in the sun, permanently.",
  },
].map((phase, i) => ({ id: -(i + 1), templateId: 0, sortOrder: i, ...phase }));
