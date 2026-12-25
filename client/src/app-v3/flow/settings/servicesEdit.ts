import {
  MIN_PLATFORM_FEE_CENTS,
  PAYMENT_TIERS,
  calculateBookingPaymentSplit,
  roundCents,
  type PaymentTier,
} from "@shared/fees";
import {
  SERVICE_DURATION_MAX,
  SERVICE_SITTINGS_MAX,
  newSettingsIssues,
  servicesIssues,
} from "@shared/settingsSchemas";
import { BOOK_NOW_KEY, serviceBooksNow } from "@shared/publicServices";
import { formatAudShort } from "../money";

/**
 * The Services card's edits on the stored list (artistSettings.services, JSON text). Each service is
 * { name, duration (minutes), price (dollars, as the public page and the Quote sheet read it),
 * description, sittings, showInFunnel, showPrice, bookNowLive, ...anything else }. The list is saved whole, so an edit
 * changes only the fields touched and every other field of every service goes back as it came.
 */
export type StoredService = {
  name?: unknown;
  duration?: unknown;
  price?: unknown;
  description?: unknown;
  sittings?: unknown;
  showInFunnel?: unknown;
  /** The public page shows its price, length and sittings. Only true counts; absent means hidden. */
  showPrice?: unknown;
  /** "Clients can book this now" (BOOK_NOW_KEY). Absent means off. Honoured only with the price shown,
   *  one sitting, and the artist's openings on (shared/publicServices bookableService). */
  bookNowLive?: unknown;
  /** An older switch saved while clients still sent a request: kept as it came, never honoured. */
  bookNow?: unknown;
  [key: string]: unknown;
};

/** The same limits the server checks (shared/settingsSchemas). */
export const SITTINGS_MAX = SERVICE_SITTINGS_MAX;
export const DURATION_MAX = SERVICE_DURATION_MAX;

/** The stored list, or null when it is not a list (shown, never replaced). */
export function readStoredServices(raw: unknown): StoredService[] | null {
  try {
    const parsed =
      typeof raw === "string" ? JSON.parse(raw || "[]") : (raw ?? []);
    if (!Array.isArray(parsed)) return null;
    return parsed.map(item =>
      item && typeof item === "object" ? (item as StoredService) : {}
    );
  } catch {
    return null;
  }
}

const num = (v: unknown, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/** One service as the card reads it. */
export function serviceView(s: StoredService) {
  return {
    name: typeof s.name === "string" ? s.name : "",
    minutes: Math.max(0, Math.round(num(s.duration, 0))),
    priceCents: Math.max(0, Math.round(num(s.price, 0) * 100)),
    description: typeof s.description === "string" ? s.description : "",
    sittings: Math.max(1, Math.round(num(s.sittings, 1)) || 1),
    shown: s.showInFunnel !== false,
    /** Read as the server reads it (shared/publicServices): only true shows the price. */
    priceShown: s.showPrice === true,
    bookNow: serviceBooksNow(s),
  };
}

/** The list with one service changed. Its other fields, and the other services, are left alone. */
export function patchService(
  list: readonly StoredService[],
  index: number,
  patch: Partial<StoredService>
): StoredService[] {
  return list.map((s, i) => (i === index ? { ...s, ...patch } : s));
}

/** Why a service cannot be saved, in the words the Working hours page has always used. */
export function serviceProblem(s: StoredService): string | null {
  const name = typeof s.name === "string" ? s.name.trim() : "";
  const duration = s.duration,
    price = s.price,
    sittings = s.sittings ?? 1;
  if (
    !name ||
    typeof duration !== "number" ||
    !Number.isInteger(duration) ||
    duration <= 0 ||
    duration > DURATION_MAX ||
    typeof price !== "number" ||
    !Number.isFinite(price) ||
    price < 0 ||
    typeof sittings !== "number" ||
    !Number.isInteger(sittings) ||
    sittings < 1 ||
    sittings > SITTINGS_MAX
  )
    return "Enter a name, positive duration and valid price and session count.";
  return null;
}

/**
 * Why the server would refuse this list, by the checks it uses (shared/settingsSchemas): only a
 * problem the change brings in counts, so a service saved long ago never blocks an edit to another.
 */
export function listProblem(
  storedRaw: unknown,
  next: readonly StoredService[]
): string | null {
  const nextRaw = JSON.stringify(next);
  if (nextRaw === storedRaw) return null;
  const added = newSettingsIssues(
    servicesIssues(nextRaw),
    servicesIssues(storedRaw ?? null)
  );
  return added[0]?.message ?? null;
}

/** A rate as a percentage without float noise: 0.034 -> "3.4%". */
const percentWords = (rate: number) => `${Number((rate * 100).toFixed(2))}%`;

export interface ServiceQuote {
  pct: number;
  /** The whole quote: one sitting's price times the sittings. */
  totalCents: number;
  /** The deposit of every sitting, paid as one payment today. */
  depositCents: number;
  /** The booking fee the client pays on top of the deposit. */
  feeCents: number;
  feeLabel: string;
  /** Deposit and booking fee. */
  payTodayCents: number;
  /** Left to pay on each sitting day, before that day's booking fee. */
  onDayCents: number;
  /** What the client pays on each sitting day through Tattoi: the balance and that day's booking fee. */
  onDayClientCents: number;
  /** The fee the artist's plan takes from the deposit. Zero on Pro and Studio. */
  artistFeeCents: number;
  artistFeeLabel: string;
  /** What reaches the artist from the deposit, after the plan's fee. */
  receiveCents: number;
}

/** A quote for this service, by the shared rules the server charges with (shared/fees). */
export function serviceQuote(input: {
  priceCents: number;
  sittings: number;
  tier: PaymentTier;
  pct: number;
}): ServiceQuote {
  const split = calculateBookingPaymentSplit(
    input.priceCents,
    input.pct,
    input.tier,
    Math.max(1, input.sittings)
  );
  const fees = split.depositFees;
  const config = PAYMENT_TIERS[input.tier];
  const atMinimum =
    fees.platformFeeCents === MIN_PLATFORM_FEE_CENTS &&
    roundCents(split.totalDepositCents * config.platformFeeRate) <
      MIN_PLATFORM_FEE_CENTS;
  return {
    pct: input.pct,
    totalCents: split.totalProjectCents,
    depositCents: split.totalDepositCents,
    feeCents: fees.platformFeeCents,
    feeLabel: atMinimum
      ? `Booking fee, ${formatAudShort(MIN_PLATFORM_FEE_CENTS)} minimum`
      : `Booking fee, ${percentWords(config.platformFeeRate)}`,
    payTodayCents: fees.clientTotalCents,
    onDayCents: split.balancePerSittingCents,
    onDayClientCents: split.balanceFeesPerSitting.clientTotalCents,
    artistFeeCents: fees.artistFeeCents,
    artistFeeLabel: `Artist fee on your plan, ${percentWords(config.artistFeeRate)}`,
    receiveCents: fees.artistPayoutCents,
  };
}

/**
 * The length bar's top: 8 hours, or 12, or the saved length rounded up, whichever holds it. A length
 * at the 8-hour top gets the 12-hour bar, so it can still be made longer.
 */
export function lengthMax(minutes: number): number {
  if (minutes < 480) return 480;
  if (minutes <= 720) return 720;
  return Math.min(DURATION_MAX, Math.ceil(minutes / 60) * 60);
}

/** The patch that turns "Clients can book this now" on or off: only its own key is written. */
export function bookNowPatch(on: boolean): Partial<StoredService> {
  return { [BOOK_NOW_KEY]: on };
}

/** What keeps "Clients can book this now" from working, in the order the artist would fix it. */
export type BookNowBlock =
  | "payments"
  | "price"
  | "sittings"
  | "openings"
  | null;

/**
 * Why clients cannot book this service now, or null when they can: booking without a quote needs card
 * payments ready (cardPaymentsReady, as the public page hides Book now by), the price shown (strictly true), a single sitting, and "Show my next openings" on, as the server reads
 * them (bookableService, publicOpenings). The length and price limits are the server's too.
 */
export function bookNowBlock(
  service: Pick<StoredService, "showPrice" | "sittings">,
  openingsOn: boolean,
  paymentsReady: boolean
): BookNowBlock {
  if (!paymentsReady) return "payments";
  if (service.showPrice !== true) return "price";
  if ((service.sittings ?? 1) !== 1) return "sittings";
  if (!openingsOn) return "openings";
  return null;
}

/** The toggle's caption: what clients get, or what is missing first. */
export function bookNowWords(on: boolean, block: BookNowBlock): string {
  if (block === "payments")
    return on
      ? "Hidden from clients until you can take card payments. Set up Bank and payouts first."
      : "Set up Bank and payouts first, so clients can pay by card.";
  if (block === "price")
    return on
      ? "Off for clients until the price is shown on your page."
      : "Show the price on your page first.";
  if (block === "sittings")
    return on
      ? "Off for clients: only a single sitting can be booked without a quote."
      : "Only a single sitting can be booked without a quote.";
  if (block === "openings")
    return on
      ? "Off for clients until Show my next openings is on, under Booking page."
      : "Turn on Show my next openings, under Booking page, first.";
  return on
    ? "On: signed-in clients pick one of your openings and pay the deposit. The time is held for 15 minutes while they pay."
    : "Off: clients send a request and you reply with a quote.";
}
