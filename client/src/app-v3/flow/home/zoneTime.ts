/* Times in words on the artist's clock. Every function asks for the zone, so no screen can fall back to
   the clock of the device it is read on: an artist's screens pass their saved zone, and anything about a
   sitting passes the sitting's. Kept apart from homeData so the other Flow areas can share it. */
import { addDays, dayKeyOf, instantAt, scheduleZone } from "../scheduling";

const MIN = 60000;
const DAY = 24 * 60 * MIN;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(
  zone: string,
  key: string,
  options: Intl.DateTimeFormatOptions
) {
  const timeZone = scheduleZone(zone);
  const id = `${timeZone}|${key}`;
  let made = formats.get(id);
  if (!made) {
    made = new Intl.DateTimeFormat("en-AU", { ...options, timeZone });
    formats.set(id, made);
  }
  return made;
}

/** The zone of the device this is read on, only to tell whether the artist's needs naming. */
export const deviceZone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone;

/** "10:00 am". */
export const fmtTime = (t: number, zone: string) =>
  format(zone, "time", { hour: "numeric", minute: "2-digit" })
    .format(t)
    .replace(/[\u202f\u00a0]/g, " ")
    .toLowerCase();
/** "10:00 am to 2:00 pm". */
export const fmtRange = (start: number, end: number, zone: string) =>
  `${fmtTime(start, zone)} to ${fmtTime(end, zone)}`;
/** "Friday". */
export const fmtWeekday = (t: number, zone: string) =>
  format(zone, "weekday", { weekday: "long" }).format(t);
/** "Dec". */
export const fmtMonth = (t: number, zone: string) =>
  format(zone, "month", { month: "short" }).format(t).replace(/\./g, "");
/** "Fri 11 Dec". */
export function fmtDate(t: number, zone: string): string {
  const day = format(zone, "short", { weekday: "short" }).format(t);
  return `${day} ${Number(dayKeyOf(t, zone).slice(8))} ${fmtMonth(t, zone)}`.replace(
    /\./g,
    ""
  );
}
/** "Friday 11 December", for screen readers. */
export const longDate = (t: number, zone: string) =>
  format(zone, "long", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(t);
/** Whole calendar days from now to t on the artist's calendar: 0 today, 1 tomorrow, -1 yesterday. */
export const dayDiff = (t: number, now: number, zone: string) =>
  Math.round(
    (Date.parse(dayKeyOf(t, zone)) - Date.parse(dayKeyOf(now, zone))) / DAY
  );
/** The first instant of the artist's day that `t` falls on, `days` calendar days along. */
export const dayStart = (t: number, zone: string, days = 0) =>
  instantAt(addDays(dayKeyOf(t, zone), days), 0, zone);
/** "Today", "Tomorrow", "Yesterday", else "Fri 11 Dec". */
export function fmtDay(t: number, now: number, zone: string): string {
  const n = dayDiff(t, now, zone);
  return n === 0
    ? "Today"
    : n === 1
      ? "Tomorrow"
      : n === -1
        ? "Yesterday"
        : fmtDate(t, zone);
}
/** "Today 3:00 pm", "Fri 11 Dec, 3:00 pm". */
export function fmtDayTime(t: number, now: number, zone: string): string {
  const day = fmtDay(t, now, zone);
  return /^\w+day$|^Tomorrow$/.test(day)
    ? `${day} ${fmtTime(t, zone)}`
    : `${day}, ${fmtTime(t, zone)}`;
}
/** "Just now", "12 m ago", "2 h ago", "3 d ago", then a date. */
export function fmtAgo(t: number, now: number, zone: string): string {
  const mins = Math.floor((now - t) / MIN);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} m ago`;
  if (mins < 24 * 60) return `${Math.floor(mins / 60)} h ago`;
  const days = Math.floor(mins / (24 * 60));
  return days < 7 ? `${days} d ago` : fmtDate(t, zone);
}
