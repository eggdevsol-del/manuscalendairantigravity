/**
 * Words and limits the public openings and the paused booking page share between the server
 * (server/services/bookingRequestsOpen.ts, server/services/publicOpenings.ts) and the public request
 * sheet, so the client can recognise each refusal by its exact words.
 */

/** The refusal for every public request path while the artist's booking page is switched off. */
export const REQUESTS_PAUSED =
  "This artist isn't taking new requests right now.";

/** The refusal for a picked time that is no longer one of the artist's openings. */
export const OPENING_GONE =
  "That time is no longer open. Pick another time, or send your request without one.";

/** How far ahead the public page looks for openings, in days. */
export const OPENING_DAYS = 14;

/** The fewest hours between now and the first opening shown. */
export const OPENING_LEAD_MINUTES = 24 * 60;

/** The most start times offered on one day. */
export const OPENING_STARTS_PER_DAY = 3;

/** The longest service the public page reads, in minutes (the Services card's own limit). */
export const OPENING_MAX_MINUTES = 1440;

/**
 * The artist's services a public page may show openings for: those shown on the booking page
 * (showInFunnel is not false), with a name and a whole number of minutes from 1 to a day. The first of
 * two services with the same name wins. Lengths come only from here, so no caller can ask about an
 * arbitrary length.
 */
export function openingServices(
  raw: unknown
): { serviceName: string; minutes: number }[] {
  let rows: unknown;
  try {
    rows = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: { serviceName: string; minutes: number }[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as {
      name?: unknown;
      duration?: unknown;
      showInFunnel?: unknown;
    };
    if (r.showInFunnel === false) continue;
    const name = typeof r.name === "string" ? r.name.trim() : "";
    const minutes = Number(r.duration);
    if (
      !name ||
      seen.has(name) ||
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > OPENING_MAX_MINUTES
    )
      continue;
    seen.add(name);
    out.push({ serviceName: name, minutes });
  }
  return out;
}
