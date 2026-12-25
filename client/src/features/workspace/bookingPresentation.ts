import { formatAud } from "@/app-v3/flow/money";
import { getBusinessTimezone } from "@shared/utils/timezone";

/** Shared display rules. Money stays in cents; server timestamps are UTC. */
export function instant(value: string | Date): Date {
  if (value instanceof Date) return value;
  const normalized = value.replace(" ", "T");
  return new Date(
    /[zZ]$|[+-]\d{2}:\d{2}$/.test(normalized) ? normalized : normalized + "Z"
  );
}
/** The letters another currency is written with; anything else is its ISO code and a space. */
const OTHER_DOLLARS: Record<string, string> = { NZD: "NZ$", USD: "US$" };
/**
 * Cents as money, always with its currency letters: "A$150.51", the way the Flow screens write it
 * (flow/money formatAud). Payments are taken in Australian dollars only; another currency an older
 * record may carry is written with its own letters ("NZ$40.00"), never as a bare "$".
 */
export function money(cents: number, currency = "AUD") {
  const code = (currency || "AUD").toUpperCase();
  const aud = formatAud(Math.round(cents));
  if (code === "AUD") return aud;
  const letters = OTHER_DOLLARS[code] ?? `${code} `;
  return aud.replace("A$", letters);
}
/** "Sydney time", from the artist's zone, to say which clock a time is on. */
export function zoneName(timeZone?: string | null) {
  const zone = getBusinessTimezone(timeZone);
  return `${zone.split("/").pop()!.replace(/_/g, " ")} time`;
}
/** Whether the person reading is in another zone than the artist, so the artist's needs naming. */
export function readerElsewhere(timeZone?: string | null) {
  return (
    getBusinessTimezone(timeZone) !==
    Intl.DateTimeFormat().resolvedOptions().timeZone
  );
}
/** "Times are in Sydney time" when the reader's device is in another zone; null when it is not. */
export function zoneNote(timeZone?: string | null) {
  return readerElsewhere(timeZone)
    ? `Times are in ${zoneName(timeZone)}`
    : null;
}
/**
 * "Tue, 11 Aug, 10:00 am" on the clock of the zone given. The zone is always asked for: the artist's
 * saved one on their screens, the sitting's (or for an offer the artist's) on a client's, and the
 * device's only for a record nobody's studio clock belongs to, such as a supply order.
 */
export function bookingDate(value: string | Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(instant(value));
}
/** "10:00", 24-hour, on the clock of the zone given. */
export function bookingTime(value: string | Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-AU", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  }).format(instant(value));
}
/**
 * An event's date with its clock always named, "Sat, 9 Jan, 10:00 am, Sydney time": anyone may read it,
 * from anywhere, and it stays on their ticket.
 */
export function eventDate(value: string | Date, timeZone?: string | null) {
  const zone = getBusinessTimezone(timeZone);
  return `${bookingDate(value, zone)}, ${zoneName(zone)}`;
}
/** A consent form's state: it waits for the client to sign it, never for a confirmation. */
export function formLabel(status: string) {
  if (status === "signed") return "Signed";
  return status === "pending" ? "To sign" : statusLabel(status);
}
export function statusLabel(status: string) {
  return (
    (
      {
        confirmed: "Confirmed",
        pending: "Awaiting confirmation",
        completed: "Completed",
        cancelled: "Cancelled",
        "no-show": "No show",
        pending_deposit: "Awaiting deposit",
        deposit_paid: "Deposit paid",
        paid: "Paid in full",
      } as Record<string, string>
    )[status] || status.replaceAll("_", " ")
  );
}
