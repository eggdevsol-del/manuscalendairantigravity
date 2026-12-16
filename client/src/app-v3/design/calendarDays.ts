/* Pure helpers for working hours on the device's clock, and the days an artist saves for a client from
   "Fill this day". Kept apart so they can be tested without the API. The Calendar river's free time and
   layout are worked out on the artist's own clock by flow/scheduling and flow/calendar/riverDays. */
import { parseTime } from "@shared/bookingAvailability";

export type CalendarSitting = {
  id: number | string;
  startTime: string | Date;
  endTime?: string | Date | null;
  status?: string;
};

const minutes = (value?: string) => {
  const t = value ? parseTime(value) : null;
  return t ? t.hour * 60 + t.minute : null;
};

export function startOfDay(t: number | Date) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
export const addDays = (day: number, n: number) => {
  const d = new Date(day);
  d.setDate(d.getDate() + n);
  return d.getTime();
};

/** Work schedules are stored as JSON text, either an array of days or an object keyed by day. */
export function parseSchedule(value: unknown): any[] {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (Array.isArray(parsed)) return parsed;
  // Keyed by day name ({ monday: { enabled, start, end } }): the key is the day.
  return parsed && typeof parsed === "object"
    ? Object.entries(parsed).map(([key, value]) => ({
        day: key,
        ...(value && typeof value === "object" ? value : {}),
      }))
    : [];
}

/** Opening hours for a day, in minutes from midnight, from the artist's saved schedule. A day off has none,
 *  and so do design and personal days: they are kept apart from tattooing availability. */
export function hoursFor(schedule: any[], day: number) {
  const name = new Date(day).toLocaleDateString("en-US", { weekday: "long" });
  const row = schedule.find(
    d => String(d?.day || "").toLowerCase() === name.toLowerCase()
  );
  const start = minutes(row?.start || row?.startTime);
  const close = minutes(row?.end || row?.endTime);
  const tattooing = !row?.type || row.type === "work";
  // What the day is when it isn't open for tattooing: a design or personal day, or a day off.
  const kind: "design" | "personal" | "off" =
    row?.enabled && (row.type === "design" || row.type === "personal")
      ? row.type
      : "off";
  if (
    !row?.enabled ||
    !tattooing ||
    start === null ||
    close === null ||
    close <= start
  )
    return { open: false as const, start: null, end: null, breaks: 0, kind };
  const breaks = (row.breaks || []).reduce((sum: number, b: any) => {
    const a = minutes(b.start || b.startTime);
    const z = minutes(b.end || b.endTime);
    return a !== null && z !== null && z > a ? sum + z - a : sum;
  }, 0);
  return {
    open: true as const,
    start,
    end: close,
    breaks,
    kind: "work" as const,
  };
}

/** Hours open for tattooing on a day, less breaks. On a day off: the longest tattooing day of the week. */
export function chairHours(schedule: any[], day: number) {
  const hours = (d: number) => {
    const h = hoursFor(schedule, d);
    return h.open ? (h.end - h.start - h.breaks) / 60 : 0;
  };
  const today = hours(day);
  if (today > 0) return today;
  return Math.max(
    0,
    ...Array.from({ length: 7 }, (_, i) => hours(day + i * 86400000))
  );
}

export function duration(mins: number) {
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}

// ── Saved days ─────────────────────────────────────────────
// "Quote for this day" saves the date for that client on the server (see useSavedDays), and the booking
// composer offers it when you book them. Keys are "client:<id>" and "conversation:<id>" so either side of
// a request can find it.
export const savedKeys = (
  clientId?: string | null,
  conversationId?: number | null
) =>
  [
    clientId ? `client:${clientId}` : "",
    conversationId ? `conversation:${conversationId}` : "",
  ].filter(Boolean);

/** The saved day for any of these keys, if it hasn't passed. */
export function savedDayIn(
  days: Record<string, string> | undefined,
  keys: string[],
  now = Date.now()
) {
  const today = new Date(startOfDay(now)).toLocaleDateString("en-CA");
  for (const k of keys) if (days?.[k] && days[k] >= today) return days[k];
  return null;
}

/** Days saved on this device before they moved to the server. Returns them once, then clears them. */
const LEGACY_STORE = "tattoi:saved-days:v1";
export function takeLocalSavedDays(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(LEGACY_STORE) || "{}");
    localStorage.removeItem(LEGACY_STORE);
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}
