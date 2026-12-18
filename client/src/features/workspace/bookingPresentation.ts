import { formatAud } from "@/app-v3/flow/money";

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
export function bookingDate(
  value: string | Date,
  timeZone = "Australia/Brisbane"
) {
  return new Intl.DateTimeFormat("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(instant(value));
}
export function bookingTime(
  value: string | Date,
  timeZone = "Australia/Brisbane"
) {
  return new Intl.DateTimeFormat("en-AU", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  }).format(instant(value));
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
