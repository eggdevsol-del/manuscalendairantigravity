import { parseTime } from "./bookingAvailability";

/**
 * Checks on an artist's saved working week (artistSettings.workSchedule) and services
 * (artistSettings.services), shared by the server's settings save and the settings screens.
 *
 * Both are lenient on purpose. They accept every shape the app has ever saved and refuse only input
 * that is clearly broken, and the server applies them only to a value that changes, and then only to
 * problems the change brings in (see newSettingsIssues): what is already saved never blocks a save.
 */

/** One problem, in words an artist can act on. `key` names the problem and what it is about. */
export interface SettingsIssue {
  code:
    | "format"
    | "size"
    | "duplicate-day"
    | "time"
    | "empty-day"
    | "break-time"
    | "break-outside"
    | "break-overlap"
    | "count"
    | "service"
    | "name"
    | "price"
    | "duration"
    | "sittings"
    | "flag"
    | "description";
  message: string;
  /** The weekday, for a working-hours problem. */
  day?: string;
  /** The service's place in the list, for a services problem. */
  index?: number;
  key: string;
}

/** A saved week larger than this is refused (a week is a few hundred bytes). */
export const SCHEDULE_MAX_BYTES = 20_000;
export const SERVICES_MAX = 100;
export const SERVICE_NAME_MAX = 120;
export const SERVICE_DESCRIPTION_MAX = 2000;
export const SERVICE_DURATION_MAX = 1440;
/** The Services card's stepper goes to 52 sittings, so the server takes as many. */
export const SERVICE_SITTINGS_MAX = 52;

const WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

const DAY_NAME = (weekday: string) =>
  weekday.charAt(0).toUpperCase() + weekday.slice(1);

const bytes = (text: string) => new TextEncoder().encode(text).length;

const stable = (value: unknown) => {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
};

/** Absent: missing, null or blank. Such a field is not checked. */
const absent = (value: unknown) =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && value.trim() === "");

/**
 * A stored clock time in minutes from midnight: anything parseTime reads ("09:00", "9:00 AM"), and
 * "24:00", which the Hours card saves for the end of the day.
 */
export function clockMinutes(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (/^24:00(:00)?$/.test(text)) return 1440;
  const parsed = parseTime(text);
  return parsed ? parsed.hour * 60 + parsed.minute : null;
}

/** The JSON a setting was sent or stored as, read; `undefined` when it is not JSON. */
function readJson(raw: unknown): unknown {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return raw;
  if (!raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * What is wrong with a working week, or [] when nothing is. Accepts every shape readDays in
 * shared/businessHours.ts reads: a keyed object or a list; full or short day names; start/end or
 * startTime/endTime; enabled as a boolean or "true"/"false"; type work, off, design, personal or blank;
 * 12-hour times; hours past midnight (18:00 to 02:00). Entries that are not days are left alone.
 */
export function workScheduleIssues(raw: unknown): SettingsIssue[] {
  const issues: SettingsIssue[] = [];
  const text = typeof raw === "string" ? raw : stable(raw);
  if (bytes(text) > SCHEDULE_MAX_BYTES)
    return [
      {
        code: "size",
        key: "size",
        message: "Your working hours are too long to save. Remove some breaks.",
      },
    ];
  const parsed = readJson(raw);
  if (parsed === undefined || (parsed !== null && typeof parsed !== "object"))
    return [
      {
        code: "format",
        key: "format",
        message: "Your working hours could not be read. Set them again.",
      },
    ];
  if (!parsed) return [];
  const entries: [string, unknown][] = Array.isArray(parsed)
    ? parsed.map(item => ["", item])
    : Object.entries(parsed);
  const seen = new Set<string>();
  for (const [entryKey, value] of entries) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const day = value as Record<string, unknown>;
    const name = String(typeof day.day === "string" ? day.day : entryKey)
      .trim()
      .toLowerCase();
    const weekday = WEEKDAYS.find(
      w => w === name || (name.length >= 3 && w.startsWith(name))
    );
    if (!weekday) continue;
    const words = DAY_NAME(weekday);
    if (seen.has(weekday)) {
      issues.push({
        code: "duplicate-day",
        day: weekday,
        key: `duplicate-day:${weekday}`,
        message: `${words} is listed twice in your working hours.`,
      });
      continue;
    }
    seen.add(weekday);

    // As the calendar reads it: truthy and not "false" is on; a blank type is a tattooing day.
    const open = !!day.enabled && day.enabled !== "false";
    const type =
      typeof day.type === "string" && day.type.trim()
        ? day.type.trim().toLowerCase()
        : "work";
    if (!open || type !== "work") continue;

    const startRaw = absent(day.start) ? day.startTime : day.start;
    const endRaw = absent(day.end) ? day.endTime : day.end;
    const start = clockMinutes(startRaw);
    const end = clockMinutes(endRaw);
    // A problem is known by what it is about, not by how the day was written down, so a day saved
    // again in another shape (startTime added, keys reordered) keeps its old problem's key.
    const at = `${weekday}:${stable([start ?? startRaw ?? null, end ?? endRaw ?? null, readBreaks(day.breaks)])}`;
    if (
      (!absent(startRaw) && start === null) ||
      (!absent(endRaw) && end === null)
    ) {
      issues.push({
        code: "time",
        day: weekday,
        key: `time:${at}`,
        message: `${words}’s hours can’t be read. Choose a start and an end time.`,
      });
      continue;
    }
    const hours = start !== null && end !== null;
    if (hours && start === end) {
      issues.push({
        code: "empty-day",
        day: weekday,
        key: `empty-day:${at}`,
        message: `Choose an end time after the start on ${words}.`,
      });
      continue;
    }
    // hours such as 18:00 to 02:00 close the next morning
    const overnight = hours && end < start;
    const closing = hours ? (overnight ? end + 1440 : end) : null;

    const pauses: { start: number; end: number }[] = [];
    let breakIssue: SettingsIssue | null = null;
    for (const pause of Array.isArray(day.breaks) ? day.breaks : []) {
      if (!pause || typeof pause !== "object") continue;
      const p = pause as Record<string, unknown>;
      const fromRaw = absent(p.start) ? p.startTime : p.start;
      const toRaw = absent(p.end) ? p.endTime : p.end;
      if (absent(fromRaw) && absent(toRaw)) continue;
      let from = clockMinutes(fromRaw);
      let to = clockMinutes(toRaw);
      if (from === null || to === null || from >= to) {
        breakIssue = {
          code: "break-time",
          day: weekday,
          key: `break-time:${at}`,
          message: `A break on ${words} needs an end after its start.`,
        };
        break;
      }
      if (overnight && from < start!) {
        from += 1440;
        to += 1440;
      }
      if (hours && (from < start! || to > closing!)) {
        breakIssue = {
          code: "break-outside",
          day: weekday,
          key: `break-outside:${at}`,
          message: `Keep ${words}’s breaks within its working hours.`,
        };
        break;
      }
      pauses.push({ start: from, end: to });
    }
    if (!breakIssue) {
      pauses.sort((a, b) => a.start - b.start);
      if (pauses.some((p, i) => i > 0 && p.start < pauses[i - 1].end))
        breakIssue = {
          code: "break-overlap",
          day: weekday,
          key: `break-overlap:${at}`,
          message: `Two breaks on ${words} overlap. Move one.`,
        };
    }
    if (breakIssue) issues.push(breakIssue);
  }
  return issues;
}

/** A day's breaks as minutes (or as written, when unreadable), for a problem's key. */
function readBreaks(breaks: unknown): unknown[] {
  return (Array.isArray(breaks) ? breaks : []).map(pause => {
    if (!pause || typeof pause !== "object") return pause ?? null;
    const p = pause as Record<string, unknown>;
    const from = absent(p.start) ? p.startTime : p.start;
    const to = absent(p.end) ? p.endTime : p.end;
    return [clockMinutes(from) ?? from ?? null, clockMinutes(to) ?? to ?? null];
  });
}

const integerIn = (value: unknown, min: number, max: number) => {
  if (typeof value !== "number" && typeof value !== "string") return false;
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max;
};

/**
 * What is wrong with a services list, or [] when nothing is. Only the fields a service has are
 * checked, and keys the app does not know are kept as they are, so every saved shape passes:
 * prices and lengths saved as text by older screens ("150") are read as numbers.
 * - name: text, 1 to 120 characters once trimmed
 * - price (dollars): a number of 0 or more
 * - duration (minutes): a whole number from 1 to 1440
 * - sittings: a whole number from 1 to 52
 * - showInFunnel and bookNow: true or false (no bookNow means false)
 * - description: text of up to 2000 characters
 */
export function servicesIssues(raw: unknown): SettingsIssue[] {
  const parsed = readJson(raw);
  if (parsed === null) return [];
  if (!Array.isArray(parsed))
    return [
      {
        code: "format",
        key: "format",
        message: "Your services could not be read. Add them again.",
      },
    ];
  if (parsed.length > SERVICES_MAX)
    return [
      {
        code: "count",
        key: "count",
        message: `You can list up to ${SERVICES_MAX} services.`,
      },
    ];
  const issues: SettingsIssue[] = [];
  parsed.forEach((item, index) => {
    const at = stable(item);
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      issues.push({
        code: "service",
        index,
        key: `service:${at}`,
        message: "One of your services could not be read. Remove it.",
      });
      return;
    }
    const s = item as Record<string, unknown>;
    const label =
      typeof s.name === "string" && s.name.trim() ? s.name.trim() : "a service";
    // known by the service's name and the field's value, so a service saved again with other fields
    // changed (or by an older screen that writes it differently) keeps its old problem's key
    const add = (
      code: SettingsIssue["code"],
      message: string,
      value: unknown
    ) =>
      issues.push({
        code,
        index,
        key: `${code}:${stable([typeof s.name === "string" ? s.name.trim() : (s.name ?? null), value ?? null])}`,
        message,
      });
    if (s.name !== undefined && s.name !== null) {
      const name = typeof s.name === "string" ? s.name.trim() : "";
      if (!name || name.length > SERVICE_NAME_MAX)
        add(
          "name",
          `Give each service a name of up to ${SERVICE_NAME_MAX} characters.`,
          s.name
        );
    }
    if (!absent(s.price)) {
      const price =
        typeof s.price === "number" || typeof s.price === "string"
          ? Number(s.price)
          : NaN;
      if (!Number.isFinite(price) || price < 0)
        add("price", `Enter a price of A$0 or more for ${label}.`, s.price);
    }
    if (!absent(s.duration) && !integerIn(s.duration, 1, SERVICE_DURATION_MAX))
      add(
        "duration",
        `Choose a length from 1 minute to 24 hours for ${label}.`,
        s.duration
      );
    if (!absent(s.sittings) && !integerIn(s.sittings, 1, SERVICE_SITTINGS_MAX))
      add(
        "sittings",
        `Choose from 1 to ${SERVICE_SITTINGS_MAX} sittings for ${label}.`,
        s.sittings
      );
    for (const flag of ["showInFunnel", "bookNow"] as const)
      if (
        s[flag] !== undefined &&
        s[flag] !== null &&
        typeof s[flag] !== "boolean"
      ) {
        add("flag", `A switch on ${label} could not be read. Set it again.`, [
          flag,
          s[flag],
        ]);
        break;
      }
    if (
      s.description !== undefined &&
      s.description !== null &&
      (typeof s.description !== "string" ||
        s.description.length > SERVICE_DESCRIPTION_MAX)
    )
      add(
        "description",
        `Keep the description of ${label} to ${SERVICE_DESCRIPTION_MAX} characters.`,
        typeof s.description === "string" ? s.description.length : s.description
      );
  });
  return issues;
}

/**
 * The problems a change brings in: those of the new value that the stored value did not already
 * have. A day or a service that went back as it came keeps its key, so a problem saved long ago never
 * blocks a change to something else.
 */
export function newSettingsIssues(
  next: SettingsIssue[],
  stored: SettingsIssue[]
): SettingsIssue[] {
  const before = new Set(stored.map(issue => issue.key));
  return next.filter(issue => !before.has(issue.key));
}

/** Whether a service may be booked without a quote. Off unless the artist turned it on. */
export function serviceBookNow(service: unknown): boolean {
  return (
    !!service &&
    typeof service === "object" &&
    (service as { bookNow?: unknown }).bookNow === true
  );
}

/**
 * The words of a refused save: every problem it brings in, up to three, so a problem on a later day
 * is never hidden behind the first one. Further problems are counted.
 */
export function settingsRefusalMessage(issues: SettingsIssue[]): string {
  const shown = issues.slice(0, 3).map(issue => issue.message);
  const more = issues.length - shown.length;
  if (more > 0)
    shown.push(
      more === 1 ? "There is 1 more to fix." : `There are ${more} more to fix.`
    );
  return shown.join(" ");
}

/** A settings save refused for these problems; the server puts it as the TRPCError's cause. */
export class SettingsIssuesError extends Error {
  readonly issues: SettingsIssue[];
  constructor(issues: SettingsIssue[]) {
    super(issues.map(issue => issue.message).join(" "));
    this.name = "SettingsIssuesError";
    this.issues = issues;
  }
}
