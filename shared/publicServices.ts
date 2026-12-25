import {
  PAYMENT_TIERS,
  resolveDepositPercentage,
  type PaymentTier,
} from "./fees";

/**
 * A service as it may be shown to people who are not the artist. Price, length and sittings are
 * private to the artist unless they turned on "Show the price on my page" for that service
 * (showPrice === true); even then a value is only sent when it is valid.
 */
export interface PublicService {
  name: string;
  description: string;
  /** The price of one sitting, in cents. Only when the artist shows the price. */
  priceCents?: number;
  /** The length of one sitting, in minutes. Only when the artist shows the price. */
  durationMinutes?: number;
  /** How many sittings it takes (1 when the saved service predates sittings). Only when the artist
   *  shows the price. */
  sittings?: number;
  /** Clients may book it without a quote: only a single sitting with its price and length shown. */
  bookNow?: true;
}

/**
 * The stored key of a service's "Clients can book this now" switch, which only that switch writes.
 * The older `bookNow` key is never read: artists could turn it on while its caption said clients would
 * still send a request and get a quote, so honouring it would start paid bookings nobody agreed to.
 */
export const BOOK_NOW_KEY = "bookNowLive";

/** Whether the artist turned on "Clients can book this now" for a stored service (strictly true). */
export function serviceBooksNow(row: unknown): boolean {
  return (
    !!row &&
    typeof row === "object" &&
    (row as Record<string, unknown>)[BOOK_NOW_KEY] === true
  );
}

/**
 * Whether the artist can take card payments, as last confirmed with Stripe (the saved flag is kept by
 * the account webhook and the every-minute check). It decides only what is shown: Book now is hidden
 * without it, and booking asks Stripe itself (sessionPlans createBookNowPlan).
 */
export function cardPaymentsReady(
  settings:
    | {
        stripeConnectAccountId?: string | null;
        stripeConnectOnboardingComplete?: number | boolean | null;
      }
    | null
    | undefined
): boolean {
  return (
    !!settings?.stripeConnectAccountId &&
    Number(settings.stripeConnectOnboardingComplete) === 1
  );
}

const DURATION_MIN = 15;
const DURATION_MAX = 1440;
const SITTINGS_MIN = 1;
const SITTINGS_MAX = 52;

/** Prices and lengths saved as text by older screens ("150") read as numbers; nothing else does. */
const readNumber = (value: unknown): number | null => {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return null;
};

const priceCentsOf = (value: unknown): number | undefined => {
  const dollars = readNumber(value);
  if (dollars === null || !Number.isFinite(dollars) || dollars <= 0)
    return undefined;
  const cents = Math.round(dollars * 100);
  return cents > 0 ? cents : undefined;
};

const integerIn = (
  value: unknown,
  min: number,
  max: number
): number | undefined => {
  const n = readNumber(value);
  return n !== null && Number.isInteger(n) && n >= min && n <= max
    ? n
    : undefined;
};

/** The rows the artist lists on their page, read from the stored JSON (text or parsed). */
function visibleRows(raw: unknown): Record<string, unknown>[] {
  try {
    const rows = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(rows)) return [];
    return rows.filter(
      row =>
        row &&
        typeof row === "object" &&
        !Array.isArray(row) &&
        row.showInFunnel !== false &&
        typeof row.name === "string" &&
        row.name.trim()
    );
  } catch {
    return [];
  }
}

/** Only intentionally visible, valid service details cross the public boundary. */
export function publicServices(raw: unknown): PublicService[] {
  return visibleRows(raw).map(row => {
    const service: PublicService = {
      name: (row.name as string).trim(),
      description: typeof row.description === "string" ? row.description : "",
    };
    // strictly true: "yes", 1 or "true" leave the price private
    if (row.showPrice !== true) return service;
    const priceCents = priceCentsOf(row.price);
    const durationMinutes = integerIn(row.duration, DURATION_MIN, DURATION_MAX);
    // a service saved before sittings existed is one sitting, as the Services card and quotes read it;
    // a value that is there but not valid still leaves the sittings out
    const sittings =
      row.sittings == null
        ? 1
        : integerIn(row.sittings, SITTINGS_MIN, SITTINGS_MAX);
    if (priceCents !== undefined) service.priceCents = priceCents;
    if (durationMinutes !== undefined)
      service.durationMinutes = durationMinutes;
    if (sittings !== undefined) service.sittings = sittings;
    // booking without a quote needs the whole offer on show: one sitting, its price and its length
    if (
      serviceBooksNow(row) &&
      sittings === 1 &&
      priceCents !== undefined &&
      durationMinutes !== undefined
    )
      service.bookNow = true;
    return service;
  });
}

/** A service a signed-in client may book and pay for without a quote, read only from the artist's row. */
export interface BookableService {
  name: string;
  /** The price of its one sitting, in cents. At least A$1, the smallest card deposit base. */
  priceCents: number;
  /** The length of its one sitting, in minutes (15 to 1440). */
  minutes: number;
}

/** The smallest price a booked-now service may have: A$1. */
export const BOOKABLE_MIN_PRICE_CENTS = 100;

/**
 * The service named `name` when a client may book it now, else null. Only the first listed service of
 * that name is read (as the public openings read it), and only when the artist shows it on their page,
 * shows its price (strictly true), turned on book now (BOOK_NOW_KEY, strictly true), and it is one
 * sitting with a price of at least A$1 and a whole length of 15 minutes to a day. Price and length come
 * from here and nowhere else: a client's own figures are only ever compared with them.
 */
export function bookableService(
  raw: unknown,
  name: string
): BookableService | null {
  const wanted = typeof name === "string" ? name.trim() : "";
  if (!wanted) return null;
  const row = visibleRows(raw).find(r => (r.name as string).trim() === wanted);
  if (!row || row.showPrice !== true || !serviceBooksNow(row)) return null;
  const sittings =
    row.sittings == null
      ? 1
      : integerIn(row.sittings, SITTINGS_MIN, SITTINGS_MAX);
  if (sittings !== 1) return null;
  const priceCents = priceCentsOf(row.price);
  const minutes = integerIn(row.duration, DURATION_MIN, DURATION_MAX);
  if (
    priceCents === undefined ||
    priceCents < BOOKABLE_MIN_PRICE_CENTS ||
    minutes === undefined
  )
    return null;
  return { name: wanted, priceCents, minutes };
}

/**
 * The public services in the stored key names (price in dollars, duration in minutes), as JSON text,
 * for callers that read artistSettings.services with JSON.parse. Price, duration and sittings appear
 * only where the artist shows the price and the value is valid.
 */
export function publicServicesJson(raw: unknown): string {
  return JSON.stringify(
    publicServices(raw).map(s => ({
      name: s.name,
      description: s.description,
      ...(s.durationMinutes !== undefined
        ? { duration: s.durationMinutes }
        : {}),
      ...(s.priceCents !== undefined ? { price: s.priceCents / 100 } : {}),
      ...(s.sittings !== undefined ? { sittings: s.sittings } : {}),
    }))
  );
}

/** Whether any listed service shows its price, so a plan lookup is only made when it matters. */
export function showsAnyPrice(raw: unknown): boolean {
  return publicServices(raw).some(s => s.priceCents !== undefined);
}

/**
 * The deposit percentage the public page may show: the one checkout charges on the artist's plan (Free
 * is fixed at its default), and only when at least one listed service shows its price. Otherwise null,
 * so a page without prices says nothing about money beyond today's facts.
 */
export function publicDepositPercent(
  settings: { services?: unknown; depositPercentage?: number | null } | null,
  tier: PaymentTier
): number | null {
  if (!settings) return null;
  if (!showsAnyPrice(settings.services)) return null;
  return resolveDepositPercentage(tier, settings.depositPercentage ?? null);
}

/**
 * Whether the artist's plan fixes the deposit percentage (Free), so the page may state it as the figure
 * checkout charges. On a plan where the artist can pick another percentage on a quote, the saved one
 * is only their usual deposit and must be worded so.
 */
export function depositIsFixed(tier: PaymentTier): boolean {
  return !PAYMENT_TIERS[tier].depositCustomisable;
}
