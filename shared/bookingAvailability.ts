import { fromZonedTime, formatInTimeZone } from "date-fns-tz";
import {
  addDays,
  dayKeyOf,
  daySlots,
  instantAt,
  minuteOfDay,
  slotFits,
} from "./freeTime";
import { selectConsecutiveSlots } from "./projectSchedule";
import { TRPCError } from "@trpc/server";

// --- Types ---
export interface WorkDay {
  day: string;
  enabled: boolean;
  type?: string;
  breaks?: {
    start?: string;
    end?: string;
    startTime?: string;
    endTime?: string;
  }[];
  start?: string;
  startTime?: string;
  end?: string;
  endTime?: string;
}

export interface AppointmentInterval {
  startTime: Date;
  endTime: Date;
}

export interface ProjectAvailabilityInput {
  serviceDuration: number;
  sittings: number;
  frequency: "single" | "consecutive" | "weekly" | "biweekly" | "monthly";
  startDate: Date;
  completedBy?: Date;
  sittingMonths?: string[];
  workSchedule: any[];
  existingAppointments: AppointmentInterval[];
  timeZone: string;
}

// --- Helpers ---

/**
 * Parses a time string (e.g., "14:30", "02:30 PM") into hours and minutes. "24:00" is the end of the
 * day (hour 24), which the Hours card saves for a midnight close.
 */
export function parseTime(
  timeStr: string
): { hour: number; minute: number } | null {
  if (!timeStr) return null;
  try {
    const normalized = timeStr.trim().toUpperCase();
    let hour = 0;
    let minute = 0;

    const isPM = normalized.includes("PM");
    const isAM = normalized.includes("AM");

    const cleanTime = normalized.replace("PM", "").replace("AM", "").trim();
    const parts = cleanTime.split(":");

    if (parts.length < 2) return null;

    hour = parseInt(parts[0], 10);
    minute = parseInt(parts[1], 10);

    if (/^24:00(:00)?$/.test(normalized)) return { hour: 24, minute: 0 };

    if (
      isNaN(hour) ||
      isNaN(minute) ||
      minute < 0 ||
      minute > 59 ||
      hour < 0 ||
      hour > (isAM || isPM ? 12 : 23)
    )
      return null;

    if (isPM && hour < 12) hour += 12;
    if (isAM && hour === 12) hour = 0;

    return { hour, minute };
  } catch (e) {
    return null;
  }
}

/**
 * Parses and normalizes the work schedule from the DB (JSON).
 */
export function parseWorkSchedule(scheduleJson: string | any): WorkDay[] {
  try {
    if (!scheduleJson) {
      console.warn("parseWorkSchedule received empty schedule");
      return [];
    }

    let schedule: any;
    if (typeof scheduleJson === "string") {
      try {
        schedule = JSON.parse(scheduleJson);
      } catch (e) {
        console.error("Failed to parse work schedule JSON string", e);
        return [];
      }
    } else {
      schedule = scheduleJson;
    }

    if (schedule && typeof schedule === "object" && !Array.isArray(schedule)) {
      // Convert object { monday: {...} } to array [ { day: 'Monday', ... } ]
      return Object.entries(schedule).map(([key, value]: [string, any]) => ({
        day: key.charAt(0).toUpperCase() + key.slice(1),
        ...(typeof value === "object" ? value : {}),
      }));
    } else if (Array.isArray(schedule)) {
      return schedule;
    }
    return [];
  } catch (e) {
    console.error("Unexpected error in parseWorkSchedule", e);
    return [];
  }
}

/**
 * Finds the maximum consecutive minutes available in the work schedule.
 */
/** Continuous bookable intervals in local minutes. Design/personal days never produce tattoo slots. */
export function workingWindows(day: WorkDay): { start: number; end: number }[] {
  if (!day.enabled || (day.type && day.type !== "work")) return [];
  const minutes = (value?: string) => {
    const parsed = parseTime(value || "");
    return parsed ? parsed.hour * 60 + parsed.minute : null;
  };
  const start = minutes(day.start || day.startTime),
    end = minutes(day.end || day.endTime);
  if (start === null || end === null || end <= start) return [];
  let windows = [{ start, end }];
  if (day.breaks !== undefined && !Array.isArray(day.breaks)) return [];
  for (const pause of day.breaks || []) {
    const a = minutes(pause?.start || pause?.startTime),
      b = minutes(pause?.end || pause?.endTime);
    if (a === null || b === null || b <= a) return [];
    windows = windows.flatMap(window =>
      a >= window.end || b <= window.start
        ? [window]
        : [
            ...(a > window.start ? [{ start: window.start, end: a }] : []),
            ...(b < window.end ? [{ start: b, end: window.end }] : []),
          ]
    );
  }
  return windows;
}
export function getMaxDailyMinutes(workSchedule: WorkDay[]): number {
  return workSchedule.reduce(
    (max, day) =>
      Math.max(
        max,
        ...workingWindows(day).map(window => window.end - window.start)
      ),
    0
  );
}

/** How far ahead a start is looked for, in days. */
const SEARCH_DAYS = 366;

/**
 * The next free start at or after `startDate` for a sitting of `durationMinutes`, or null when there is
 * none within a year (or before `deadline`). Starts are the ones the calendar and the quote sheet offer
 * (freeTime's daySlots): every half hour counted from opening, and the moment a break ends. With `keep`,
 * `startDate` itself is taken when it fits, whether or not it is on those marks.
 */
export function findNextAvailableSlot(
  startDate: Date,
  durationMinutes: number,
  workSchedule: WorkDay[],
  existingAppointments: AppointmentInterval[],
  timeZone: string,
  options: { deadline?: Date; sittingMonths?: string[]; keep?: boolean } = {}
): Date | null {
  const { deadline, sittingMonths, keep } = options;
  const from = +startDate;
  if (!Number.isFinite(from)) return null;
  const ctx = {
    // text, so the week is read once and not again for every day
    workSchedule: JSON.stringify(workSchedule),
    timeZone,
    now: from,
    busy: existingAppointments.map(a => ({
      start: a.startTime,
      end: a.endTime,
    })),
  };
  const allowed = (dayKey: string) =>
    !sittingMonths?.length || sittingMonths.includes(dayKey.slice(0, 7));
  const inTime = (start: number) => !deadline || start < +deadline;
  let dayKey = dayKeyOf(from, timeZone);
  if (
    keep &&
    allowed(dayKey) &&
    inTime(from) &&
    slotFits(ctx, from, durationMinutes)
  )
    return new Date(from);
  for (let i = 0; i <= SEARCH_DAYS; i++) {
    if (allowed(dayKey)) {
      const slot = daySlots(ctx, dayKey, durationMinutes)[0];
      if (slot) return inTime(slot.start) ? new Date(slot.start) : null;
    }
    dayKey = addDays(dayKey, 1);
    if (!inTime(instantAt(dayKey, 0, timeZone))) return null;
  }
  return null;
}

/** The same clock time a rhythm step later on the zone's calendar, so clocks changing never moves it. */
function rhythmStep(
  slot: Date,
  frequency: ProjectAvailabilityInput["frequency"],
  timeZone: string
): Date {
  const day = dayKeyOf(slot, timeZone);
  let next: string;
  if (frequency === "monthly") {
    const [year, month, date] = day.split("-").map(Number);
    // the 31st steps to a shorter month's last day
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    next = new Date(Date.UTC(year, month, Math.min(date, last)))
      .toISOString()
      .slice(0, 10);
  } else
    next = addDays(
      day,
      frequency === "biweekly" ? 14 : frequency === "weekly" ? 7 : 1
    );
  return new Date(instantAt(next, minuteOfDay(slot, timeZone), timeZone));
}

/**
 * Validates if a specific time slot falls within working hours.
 */
export function validateAppointmentForWorkHours(
  startTime: Date,
  durationMinutes: number,
  workSchedule: WorkDay[],
  timeZone: string
): { valid: boolean; reason?: string } {
  const dayName = startTime.toLocaleDateString("en-US", {
    weekday: "long",
    timeZone,
  });
  const schedule = workSchedule.find(
    d => d.day && d.day.toLowerCase() === dayName.toLowerCase()
  );

  if (!schedule || !schedule.enabled) {
    return { valid: false, reason: `Work day (${dayName}) is disabled.` };
  }

  const s = parseTime(schedule.start || schedule.startTime || "");
  const e = parseTime(schedule.end || schedule.endTime || "");

  if (!s || !e) {
    return { valid: false, reason: `Invalid schedule hours for ${dayName}.` };
  }

  // Get current time in TZ
  const timeParts = Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  }).formatToParts(startTime);

  const hourPart = timeParts.find(p => p.type === "hour")?.value;
  const minPart = timeParts.find(p => p.type === "minute")?.value;

  let currentH = parseInt(hourPart || "0");
  if (currentH === 24) currentH = 0;
  const currentM = parseInt(minPart || "0");

  const currentTotal = currentH * 60 + currentM;
  const startTotal = s.hour * 60 + s.minute;
  const endTotal = e.hour * 60 + e.minute;

  if (currentTotal < startTotal) {
    return {
      valid: false,
      reason: `Start time (${currentH}:${currentM}) is before opening (${startTotal / 60}).`,
    };
  }

  if (currentTotal + durationMinutes > endTotal) {
    return { valid: false, reason: `End time extends past closing.` };
  }

  if (
    !workingWindows(schedule).some(
      window =>
        currentTotal >= window.start &&
        currentTotal + durationMinutes <= window.end
    )
  ) {
    return {
      valid: false,
      reason: "This time overlaps a break or a non-tattooing day.",
    };
  }
  return { valid: true };
}

/**
 * Main Orchestrator: Calculates dates for a multi-sitting project.
 */
export function calculateProjectDates(input: ProjectAvailabilityInput): Date[] {
  const suggestedDates: Date[] = [];
  let currentDateSearch = new Date(input.startDate);

  // A whole minute still to come is a time someone chose, and is kept when it fits. The present moment
  // (or anything past) is only where to look from.
  const now = new Date();
  let keep =
    currentDateSearch > now && currentDateSearch.getTime() % 60000 === 0;
  if (currentDateSearch < now) currentDateSearch = now;

  if (input.completedBy && input.completedBy <= currentDateSearch)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Project completion must be after the search start.",
    });
  if (input.frequency === "consecutive") {
    const limit =
      input.completedBy || new Date(+currentDateSearch + 366 * 86400000);
    const candidates: Date[] = [];
    let cursor = new Date(currentDateSearch);
    while (cursor < limit && candidates.length < 367) {
      const slot = findNextAvailableSlot(
        cursor,
        input.serviceDuration,
        input.workSchedule,
        input.existingAppointments,
        input.timeZone,
        { deadline: limit, sittingMonths: input.sittingMonths, keep }
      );
      keep = false;
      if (!slot || +slot + input.serviceDuration * 60000 > +limit) break;
      candidates.push(slot);
      const run = candidates.slice(-input.sittings);
      if (
        run.length === input.sittings &&
        run.every(
          (d, i) =>
            !i ||
            formatInTimeZone(d, input.timeZone, "yyyy-MM-dd") ===
              new Date(
                new Date(
                  formatInTimeZone(run[i - 1], input.timeZone, "yyyy-MM-dd") +
                    "T12:00:00Z"
                ).getTime() + 86400000
              )
                .toISOString()
                .slice(0, 10)
        )
      )
        return run;
      // Advance local date at midnight, not 24 elapsed hours across a DST change.
      const key = formatInTimeZone(slot, input.timeZone, "yyyy-MM-dd");
      const next = new Date(key + "T12:00:00Z");
      next.setUTCDate(next.getUTCDate() + 1);
      cursor = fromZonedTime(
        next.toISOString().slice(0, 10) + "T00:00:00",
        input.timeZone
      );
    }
    const selected = selectConsecutiveSlots(
      candidates,
      input.sittings,
      input.timeZone,
      !!input.completedBy
    );
    if (selected.length !== input.sittings)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: input.completedBy
          ? "All sittings cannot finish before this deadline. Change the start date, deadline or sitting count."
          : "No complete consecutive-day run was found within a year. Choose another frequency or set a completion deadline to allow split dates.",
      });
    return selected;
  }

  // Clone appointments so we can "book" them temporarily to prevent self-overlap
  const tempAppointments = [...input.existingAppointments];

  for (let i = 0; i < input.sittings; i++) {
    const slot = findNextAvailableSlot(
      currentDateSearch,
      input.serviceDuration,
      input.workSchedule,
      tempAppointments,
      input.timeZone,
      {
        // with chosen months the search stops at the deadline; else the deadline is checked below
        deadline: input.sittingMonths?.length ? input.completedBy : undefined,
        sittingMonths: input.sittingMonths,
        keep,
      }
    );
    keep = true;

    if (!slot)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Could not find available slot for sitting ${i + 1} within the next year.`,
      });

    if (
      input.completedBy &&
      +slot + input.serviceDuration * 60000 > +input.completedBy
    )
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          "All sittings cannot finish before this deadline. Adjust your dates or deadline.",
      });
    suggestedDates.push(slot);

    // Add to temp appointments
    tempAppointments.push({
      startTime: new Date(slot),
      endTime: new Date(slot.getTime() + input.serviceDuration * 60000),
    });

    // The next sitting is looked for from the same clock time a step later.
    currentDateSearch = rhythmStep(slot, input.frequency, input.timeZone);
  }

  return suggestedDates;
}
