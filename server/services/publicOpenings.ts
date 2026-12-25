/* An artist's openings on their public page: off unless the artist turns them on.

   Shown only while the booking page takes requests (funnelEnabled = 1) and the artist has switched on
   "Show my next openings" (publicOpenings = 1). What leaves the server is start times only, never what
   makes the rest of the diary busy, and only for the lengths of the artist's own services, so nobody
   can ask "is a 17 minute sitting free at 3:04?" to map the diary. Times follow freeStarts' rule
   (inside the artist's working hours on their own clock, on the 30 minute grid, clear of every busy
   range), at least a day ahead and at most 14 days out.

   The diary is read once per artist (busyRanges, connected calendar included) and kept for a minute;
   every service's openings are worked out from that one read, whatever service or number of days is
   asked for, so a busy page (or a caller cycling its inputs) reads the diary and the connected
   calendar at most once a minute per artist. The procedure is rate-limited too
   (server/_core/rateLimiters.ts, createPublicLimiter).

   A picked time is checked twice (funnel.submitPublicBooking): currentOpening, before the request's
   transaction, against the same rule and the same kept read as the page; then openingStillFree, under
   the artist's lock, against what is booked in the database right now. Only the first may wait on the
   connected calendar, so a slow calendar never holds the artist's lock or a transaction open. */
import { eq } from "drizzle-orm";
import { artistSettings } from "../../drizzle/schema";
import {
  OPENING_DAYS,
  OPENING_LEAD_MINUTES,
  OPENING_STARTS_PER_DAY,
  openingServices,
} from "../../shared/publicOpenings";
import { addDays, dayKeyOf, daySlots } from "../../shared/freeTime";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { takingRequests } from "./bookingRequestsOpen";
import { busyRanges, firstBusyConflict, hasWorkingDays } from "./busyTime";

const MIN = 60000;
const DAY_MS = 24 * 3600000;
/** How long one read of an artist's diary is kept. */
export const OPENINGS_CACHE_MS = 60 * 1000;
const CACHE_MAX = 2000;
/** The most services the "next opening" summary covers. A named service is always looked up in full. */
export const OPENINGS_MAX_SERVICES = 12;
/**
 * How far one diary read reaches: the 14 day window, plus a day for the longest service (1440 minutes)
 * to run past its end, plus a day for a read kept from up to a minute ago.
 */
const READ_DAYS = OPENING_DAYS + 2;

/** The settings the openings read. */
export interface OpeningsSettings {
  userId: string;
  funnelEnabled?: number | boolean | null;
  publicOpenings?: number | boolean | null;
  services?: unknown;
  timeZone?: string | null;
  workSchedule?: unknown;
}

export interface PublicOpenings {
  /** The artist's zone: every time is meant to be read on this clock. */
  timeZone: string;
  services: {
    serviceName: string;
    minutes: number;
    /** ISO instant of the first opening, or null when none is free in the window. */
    nextOpening: string | null;
  }[];
  /** With a service only: its openings, at most three a day, as ISO instants. */
  starts?: string[];
}

/** True only while the booking page takes requests and the artist shows their openings. */
export function openingsOn(
  settings:
    | Pick<OpeningsSettings, "funnelEnabled" | "publicOpenings">
    | null
    | undefined
): boolean {
  return takingRequests(settings) && Number(settings?.publicOpenings) === 1;
}

/** One busy stretch, as kept: when only, never what or whose. */
type Taken = { start: number; end: number };
type Cached = { at: number; value: Promise<Taken[]> };
const cache = new Map<string, Cached>();

/** Forgets every kept read (tests, and after an artist's own change if a caller wants it fresh). */
export function clearOpeningsCache(): void {
  cache.clear();
}

/** The artist's busy time from about now to READ_DAYS ahead, read at most once a minute. */
function keptBusy(db: any, artistId: string, now: Date): Promise<Taken[]> {
  const at = +now;
  const hit = cache.get(artistId);
  if (hit && at - hit.at < OPENINGS_CACHE_MS && at >= hit.at) return hit.value;
  if (cache.size >= CACHE_MAX) {
    for (const [k, v] of cache)
      if (at - v.at >= OPENINGS_CACHE_MS) cache.delete(k);
    // still full of fresh reads: drop the oldest
    while (cache.size >= CACHE_MAX)
      cache.delete(cache.keys().next().value as string);
  }
  const value = busyRanges(
    db,
    artistId,
    now,
    new Date(at + READ_DAYS * DAY_MS),
    {
      includeExternal: true,
      now,
    }
  ).then(ranges => ranges.map(r => ({ start: +r.start, end: +r.end })));
  cache.set(artistId, { at, value });
  // a failed read is not kept
  value.catch(() => {
    if (cache.get(artistId)?.value === value) cache.delete(artistId);
  });
  return value;
}

/**
 * The openings of one length from `now` for `days` days: freeStarts' rule (working hours on the
 * artist's clock, the 30 minute grid, clear of `busy`) with a day's notice, `perDay` a day at most.
 * The same rule the page shows and a picked time is checked against.
 */
function startsOf(
  settings: OpeningsSettings,
  busy: Taken[],
  minutes: number,
  days: number,
  now: Date,
  shape: { perDay: number; limit?: number }
): Date[] {
  const timeZone = getBusinessTimezone(settings.timeZone || undefined);
  const from = +now;
  const to = from + days * DAY_MS;
  const ctx = {
    workSchedule: settings.workSchedule,
    timeZone,
    now: from,
    busy: busy.map((b, i) => ({ id: i, start: b.start, end: b.end })),
  };
  const limit = shape.limit ?? Infinity;
  const out: Date[] = [];
  const last = dayKeyOf(to - 1, timeZone);
  for (
    let key = dayKeyOf(from, timeZone);
    key <= last && out.length < limit;
    key = addDays(key, 1)
  ) {
    let taken = 0;
    for (const slot of daySlots(ctx, key, Math.round(minutes), {
      step: 30,
      leadMinutes: OPENING_LEAD_MINUTES,
    })) {
      if (taken >= shape.perDay || out.length >= limit) break;
      if (slot.start < from || slot.start >= to) continue;
      out.push(new Date(slot.start));
      taken++;
    }
  }
  return out;
}

/** The artist's public service of this name, as the page lists it, or undefined. */
function publicService(settings: OpeningsSettings, serviceName: string) {
  return openingServices(settings.services).find(
    s => s.serviceName === serviceName.trim()
  );
}

export async function readOpeningsSettings(
  db: any,
  slug: string
): Promise<OpeningsSettings | null> {
  const wanted = slug.trim().toLowerCase();
  if (!wanted) return null;
  const [row] = await db
    .select({
      userId: artistSettings.userId,
      funnelEnabled: artistSettings.funnelEnabled,
      publicOpenings: artistSettings.publicOpenings,
      services: artistSettings.services,
      timeZone: artistSettings.timeZone,
      workSchedule: artistSettings.workSchedule,
    })
    .from(artistSettings)
    .where(eq(artistSettings.publicSlug, wanted))
    .limit(1);
  return row ?? null;
}

/**
 * booking.publicOpenings: null unless the artist shows openings. Otherwise each public service (the
 * first OPENINGS_MAX_SERVICES) with its next opening, and with any public service named, that
 * service's openings (three a day at most).
 */
export async function publicOpenings(
  db: any,
  input: { slug: string; serviceName?: string; days?: number },
  now: Date = new Date()
): Promise<PublicOpenings | null> {
  // the switch is read on every call, never kept
  const settings = await readOpeningsSettings(db, input.slug);
  if (!settings || !openingsOn(settings)) return null;
  // no working day set up: nothing to offer, and nothing to say about why
  if (!hasWorkingDays(settings.workSchedule)) return null;
  const days = Math.min(
    OPENING_DAYS,
    Math.max(1, Math.floor(input.days ?? OPENING_DAYS))
  );
  const timeZone = getBusinessTimezone(settings.timeZone || undefined);
  const services = openingServices(settings.services).slice(
    0,
    OPENINGS_MAX_SERVICES
  );
  const busy = await keptBusy(db, settings.userId, now);
  const result: PublicOpenings = {
    timeZone,
    services: services.map(service => ({
      serviceName: service.serviceName,
      minutes: service.minutes,
      nextOpening:
        startsOf(settings, busy, service.minutes, days, now, {
          perDay: 1,
          limit: 1,
        })[0]?.toISOString() ?? null,
    })),
  };
  if (input.serviceName !== undefined) {
    const service = publicService(settings, input.serviceName);
    result.starts = service
      ? startsOf(settings, busy, service.minutes, days, now, {
          perDay: OPENING_STARTS_PER_DAY,
        }).map(start => start.toISOString())
      : [];
  }
  return result;
}

/**
 * Whether `start` is one of the openings the page offers for this service, by the same rule and the
 * same kept read of the diary (at most a minute old). Returns the service's length when it is, or
 * null. It may wait on the connected calendar, so call it outside any transaction or lock; what was
 * booked since is caught by openingStillFree under the artist's lock.
 */
export async function currentOpening(
  db: any,
  settings: OpeningsSettings,
  serviceName: string,
  start: Date,
  now: Date = new Date()
): Promise<{ minutes: number } | null> {
  if (!openingsOn(settings) || !hasWorkingDays(settings.workSchedule))
    return null;
  const service = publicService(settings, serviceName);
  if (!service || !Number.isFinite(+start)) return null;
  // past the window or inside the notice: never an opening, so the diary is not read
  if (
    +start < +now + OPENING_LEAD_MINUTES * MIN ||
    +start >= +now + OPENING_DAYS * DAY_MS
  )
    return null;
  const busy = await keptBusy(db, settings.userId, now);
  const starts = startsOf(settings, busy, service.minutes, OPENING_DAYS, now, {
    perDay: OPENING_STARTS_PER_DAY,
  });
  return starts.some(s => +s === +start) ? { minutes: service.minutes } : null;
}

/**
 * The check under the artist's lock: the artist still shows openings, the service still has this
 * length, and nothing in the database takes [start, start + minutes) now (sittings, holds, quotes
 * that hold time, live offers). Database only, never the connected calendar, like every write.
 * Returns the length when the time is still free, or null.
 */
export async function openingStillFree(
  tx: any,
  settings: OpeningsSettings,
  serviceName: string,
  start: Date,
  now: Date = new Date()
): Promise<{ minutes: number } | null> {
  if (!openingsOn(settings) || !hasWorkingDays(settings.workSchedule))
    return null;
  const service = publicService(settings, serviceName);
  if (!service || !Number.isFinite(+start)) return null;
  const end = new Date(+start + service.minutes * MIN);
  const taken = await firstBusyConflict(tx, settings.userId, start, end, {
    now,
  });
  return taken ? null : { minutes: service.minutes };
}
