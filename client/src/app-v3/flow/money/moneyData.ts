/* Pure rules for Money: the weeks of the river, what each week holds, the payments as the artist reads
   them, and what each plan costs. Every amount comes from the rows the server sends and the shared fee
   rules (shared/fees), so the figures here are the ones the server charges and pays out with. */
import {
  calculateTransactionFees,
  MIN_PLATFORM_FEE_CENTS,
  PAYMENT_TIERS,
  type PaymentTier,
} from "@shared/fees";
import { instant } from "@/features/workspace/bookingPresentation";
import { bookedAhead } from "../../design/landingData";
import { fmtDay, plural, type HomeSitting } from "../home/homeData";
import type { Tone } from "../controls";
import { formatAudShort } from "../money";

const DAY = 86400000;
export const WEEKS_BACK = 8;
export const WEEKS_AHEAD = 8;

const midnight = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
/** Midnight on the Monday of the week that holds t, in local time. */
export function mondayOf(t: number): number {
  const d = new Date(midnight(t));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}
const plusDays = (t: number, days: number) => {
  const d = new Date(t);
  d.setDate(d.getDate() + days);
  return d.getTime();
};
const dateKey = (t: number) => new Date(t).toLocaleDateString("en-CA");
/** "30 Nov". */
export function shortDate(t: number): string {
  const d = new Date(t);
  return `${d.getDate()} ${d.toLocaleDateString("en-AU", { month: "short" }).replace(/\./g, "")}`;
}
export const monthOf = (t: number) =>
  new Date(t)
    .toLocaleDateString("en-AU", { month: "short" })
    .replace(/\./g, "");

/** The plan fee words: "after the 2% plan fee" or "with no plan fee on Pro". */
export function planFeeWords(tier: PaymentTier): string {
  const rate = PAYMENT_TIERS[tier].artistFeeRate;
  return rate
    ? `after the ${Math.round(rate * 1000) / 10}% plan fee`
    : `with no plan fee on ${PAYMENT_TIERS[tier].label}`;
}

/* ---------------------------------------------------------------- payments */
export interface LedgerEntry {
  id: number;
  type: string;
  amountCents: number;
  platformFeeCents?: number | null;
  artistFeeCents?: number | null;
  netCents?: number | null;
  payoutStatus?: string | null;
  paymentMethod?: string | null;
  createdAt?: string | null;
  stripePaymentId?: string | null;
  clientName?: string | null;
  /** The artist's own purchase from a supplier: spending, not a payment to them. */
  isSupplyPurchase?: boolean | null;
}

export interface PaymentView {
  id: number;
  type: string;
  /** The client's name, or what the row is when no client is linked. */
  name: string;
  first: string;
  /** "Deposit", "Balance", "Refund". */
  what: string;
  at: number;
  /** What the artist charged, before either fee. Positive, also on a refund. */
  baseCents: number;
  /** The booking fee the client paid on top. Positive. */
  clientFeeCents: number;
  /** Tattoi's plan fee taken from the artist. Positive. */
  planFeeCents: number;
  /** What reached the artist: base less the plan fee. Negative on a refund. */
  netCents: number;
  /** What the client paid, or got back on a refund. Positive. */
  clientPaidCents: number;
  method: string;
  methodLabel: string;
  /** Cash or a bank transfer: never went through Tattoi, no fees, nothing to refund here. */
  offPlatform: boolean;
  isRefund: boolean;
  /** The server can be asked for a refund preview of this row. */
  refundable: boolean;
  tone: Tone;
  /** The state in a few words: "Paid out", "Not paid out yet", "In hand". */
  state: string;
  /** The ledger's payout status as the server sent it ("pending" when it sent none). */
  payoutStatus: string;
}

const WHAT: Record<string, string> = {
  deposit: "Deposit",
  balance: "Balance",
  refund: "Refund",
  dispute: "Dispute",
  store_order: "Shop order",
  voucher_sale: "Voucher",
};
const METHOD: Record<string, string> = {
  card: "Card",
  cash: "Cash",
  bank: "Bank transfer",
  afterpay_clearpay: "Afterpay",
  zip: "Zip",
  link: "Link",
};
const PAYOUT: Record<string, [Tone, string]> = {
  paid: ["paid", "Paid out"],
  pending: ["waiting", "Not paid out yet"],
  scheduled: ["waiting", "Payout scheduled"],
  processing: ["waiting", "On its way to your bank"],
  held: ["attention", "Held by Stripe"],
};
export const REFUNDABLE_TYPES = [
  "deposit",
  "balance",
  "store_order",
  "voucher_sale",
];

const firstName = (name: string) => name.trim().split(/\s+/)[0] || "Client";

/**
 * A ledger row in the words of the Money screen. Payouts to the bank and the artist's own supply purchases
 * are not payments to the artist and give null.
 */
export function readPayment(e: LedgerEntry): PaymentView | null {
  if (!e || e.type === "payout" || e.isSupplyPurchase) return null;
  const at = e.createdAt ? instant(e.createdAt).getTime() : NaN;
  if (!Number.isFinite(at)) return null;
  const method = String(e.paymentMethod || "card").toLowerCase();
  const offPlatform = method === "cash" || method === "bank";
  const isRefund = e.type === "refund";
  const amount = e.amountCents || 0;
  const clientFee = e.platformFeeCents || 0;
  const planFee = e.artistFeeCents || 0;
  const net = e.netCents ?? amount - planFee;
  const what = WHAT[e.type] ?? "Payment";
  const name = e.clientName || what;
  const [tone, state]: [Tone, string] = isRefund
    ? ["attention", "Sent back"]
    : e.type === "dispute"
      ? // a dispute is written twice: held when it opens, then taken (negative) or released (zero)
        amount < 0
        ? ["attention", "Dispute lost"]
        : amount === 0
          ? ["paid", "Dispute won"]
          : ["attention", "Disputed"]
      : offPlatform
        ? // cash and bank transfers are with the artist already: never waiting for a payout
          ["paid", "In hand"]
        : (PAYOUT[e.payoutStatus || "pending"] ?? PAYOUT.pending);
  return {
    id: e.id,
    type: e.type,
    name,
    first: e.clientName ? firstName(e.clientName) : "the client",
    what,
    at,
    baseCents: Math.abs(amount),
    clientFeeCents: Math.abs(clientFee),
    planFeeCents: Math.abs(planFee),
    netCents: net,
    clientPaidCents: Math.abs(amount + clientFee),
    method,
    methodLabel:
      METHOD[method] ??
      method.replace(/_/g, " ").replace(/^\w/, c => c.toUpperCase()),
    offPlatform,
    isRefund,
    refundable:
      !offPlatform &&
      REFUNDABLE_TYPES.includes(e.type) &&
      !!e.stripePaymentId &&
      !e.stripePaymentId.startsWith("manual_"),
    tone,
    state,
    payoutStatus: e.payoutStatus || "pending",
  };
}

export function readPayments(entries: readonly LedgerEntry[]): PaymentView[] {
  return entries
    .map(readPayment)
    .filter((p): p is PaymentView => !!p)
    .sort((a, b) => b.at - a.at);
}

/** The booking fee line: the 3.4% rate, or the minimum when the minimum was charged. */
export function bookingFeeWords(p: PaymentView): string {
  if (p.offPlatform) return "Booking fee, none on cash";
  if (p.isRefund) return "Booking fee, handed back by Tattoi";
  const rate = PAYMENT_TIERS.free.platformFeeRate;
  const minimum =
    p.clientFeeCents === MIN_PLATFORM_FEE_CENTS &&
    Math.round(p.baseCents * rate) <= MIN_PLATFORM_FEE_CENTS;
  return `Booking fee ${minimum ? "A$5 minimum" : `${Math.round(rate * 1000) / 10}%`}, paid by ${p.first}`;
}
/** The plan fee line. Only Free has a plan fee, so a fee on the row means it was taken on Free. */
export function planFeeLine(p: PaymentView): string {
  if (p.offPlatform) return "Plan fee, none on cash";
  if (p.isRefund) return "Plan fee, handed back to you";
  return p.planFeeCents
    ? `Plan fee, ${PAYMENT_TIERS.free.artistFeeRate * 100}% on Free`
    : "Plan fee, none on your plan";
}

/**
 * The payment history the Money screen reads: everything up to the end of this week, in the artist's own
 * zone (the device's), sent as an instant. There is no start, so the pages walk back through every
 * payment: Recent payments lists a quiet artist's last payments however old they are, and the river's
 * weeks are filled from the same pages (a week the pages do not reach yet is shown as partial).
 */
export function historyRange(now: number): { to: string } {
  return { to: new Date(plusDays(mondayOf(now), 7)).toISOString() };
}

/** Pages of payment history as one list, in page order, each row once (a row can move pages on refresh). */
export function mergeEntryPages<T extends { id: number }>(
  pages: readonly ({ entries?: readonly T[] | null } | null | undefined)[]
): T[] {
  const seen = new Set<number>();
  const out: T[] = [];
  for (const page of pages)
    for (const e of page?.entries ?? [])
      if (!seen.has(e.id)) {
        seen.add(e.id);
        out.push(e);
      }
  return out;
}

/** Payment rows under small day lines ("Yesterday", "Fri 11 Dec"), newest first. */
export function byDay(payments: readonly PaymentView[], now: number) {
  const groups: { key: string; label: string; payments: PaymentView[] }[] = [];
  for (const p of payments) {
    const key = dateKey(p.at);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.payments.push(p);
    else groups.push({ key, label: fmtDay(p.at, now), payments: [p] });
  }
  return groups;
}

/* ---------------------------------------------------------------- weeks */
/** A confirmed sitting counts as booked until it is finished, cancelled or a no-show (one rule with bookedAhead). */
const isBooked = (s: HomeSitting) =>
  s.status === "confirmed" && s.remainingCents > 0;

export interface MoneyWeek {
  /** 0 this week, -1 last week, 1 next week. */
  offset: number;
  start: number;
  end: number;
  label: string;
  /** Net earned through Tattoi that week (after the plan fee and refunds; cash is not in it). */
  earnedCents: number;
  /** Still to come from confirmed sittings that week, after the plan fee. */
  bookedCents: number;
  /** The confirmed sittings still to come, in time order. */
  coming: HomeSitting[];
  /** Payments recorded that week, newest first (cash and bank transfers included). */
  payments: PaymentView[];
  cashCents: number;
}

export function weekLabel(offset: number, start: number): string {
  if (offset === 0) return "This week";
  if (offset === -1) return "Last week";
  if (offset === 1) return "Next week";
  return `Week of ${shortDate(start)}`;
}

/**
 * The weeks of the river, Monday to Sunday: eight back, this week and eight ahead. `daily` is the
 * server's daily net earnings (earningsBreakdown, in the artist's zone), `sittings` the calendar rows.
 */
export function moneyWeeks(input: {
  daily: readonly { date: string; netCents: number }[];
  sittings: readonly HomeSitting[];
  payments: readonly PaymentView[];
  tier: PaymentTier;
  now: number;
}): MoneyWeek[] {
  const monday = mondayOf(input.now);
  const weeks: MoneyWeek[] = [];
  for (let offset = -WEEKS_BACK; offset <= WEEKS_AHEAD; offset++) {
    const start = plusDays(monday, offset * 7);
    const end = plusDays(monday, offset * 7 + 7);
    const from = dateKey(start);
    const to = dateKey(end);
    const coming =
      offset >= 0
        ? input.sittings
            .filter(s => isBooked(s) && s.start >= start && s.start < end)
            .sort((a, b) => a.start - b.start)
        : [];
    const payments =
      offset <= 0
        ? input.payments.filter(p => p.at >= start && p.at < end)
        : [];
    weeks.push({
      offset,
      start,
      end,
      label: weekLabel(offset, start),
      earnedCents:
        offset <= 0
          ? input.daily
              .filter(d => d.date >= from && d.date < to)
              .reduce((sum, d) => sum + (d.netCents || 0), 0)
          : 0,
      bookedCents: coming.reduce(
        (sum, s) =>
          sum +
          calculateTransactionFees(s.remainingCents, input.tier)
            .artistPayoutCents,
        0
      ),
      coming,
      payments,
      cashCents: payments
        .filter(p => p.offPlatform && !p.isRefund)
        .reduce((sum, p) => sum + p.netCents, 0),
    });
  }
  return weeks;
}

/** Booked ahead over the same nine weeks the river draws ahead of today (this week and eight more). */
export const bookedAheadCents = (
  sittings: HomeSitting[],
  now: number,
  tier: PaymentTier
) => bookedAhead(sittings, now, tier);

/** "today", "tomorrow" or "on Fri 18 Dec", for the middle of a sentence. */
function onDay(t: number, now: number): string {
  const day = fmtDay(t, now);
  return day === "Today" || day === "Tomorrow" || day === "Yesterday"
    ? day.toLowerCase()
    : `on ${day}`;
}

/** The figure, its line above and its caption, for the week chosen on the river. */
export function weekWords(
  w: MoneyWeek,
  o: {
    tier: PaymentTier;
    payout?: { amountCents: number; arrival: number } | null;
    /** The payments list may not reach back to the start of this week. */
    partial?: boolean;
    now: number;
  }
): { over: string; cents: number; caption: string } {
  if (w.offset > 0) {
    const n = w.coming.length;
    return {
      over: w.label,
      cents: w.bookedCents,
      caption: n
        ? `Booked, ${planFeeWords(o.tier)}. ${plural(n, "sitting")} still to come`
        : "Nothing booked yet",
    };
  }
  // cash and bank transfers the artist took themselves
  const cash = w.cashCents
    ? ` Plus ${formatAudShort(w.cashCents)} in hand.`
    : "";
  if (w.offset === 0) {
    return {
      over: "Received this week, after fees",
      cents: w.earnedCents,
      caption: o.payout
        ? `${formatAudShort(o.payout.amountCents)} reaches your bank ${onDay(o.payout.arrival, o.now)}.${cash}`
        : w.bookedCents
          ? `${formatAudShort(w.bookedCents)} still to come this week, ${planFeeWords(o.tier)}.${cash}`
          : w.earnedCents || w.cashCents
            ? `Card and wallet payments, after fees.${cash}`
            : "Nothing has come in yet",
    };
  }
  return {
    over: w.label,
    cents: w.earnedCents,
    caption:
      w.earnedCents || w.payments.length
        ? `Earned after fees, card and wallet.${cash}`
        : o.partial
          ? "Card and wallet payments, after fees"
          : "No payments that week",
  };
}

/** Spoken by the river for a week: "Last week, A$1,200 earned". */
export function weekSpoken(w: MoneyWeek): string {
  const bits = [w.label];
  if (w.offset <= 0) bits.push(`${formatAudShort(w.earnedCents)} earned`);
  if (w.offset >= 0) bits.push(`${formatAudShort(w.bookedCents)} booked`);
  return bits.join(", ");
}

/* ---------------------------------------------------------------- plans */
export const PLAN_IDS: readonly PaymentTier[] = ["free", "pro", "top"];
export const planLabel = (id: PaymentTier) =>
  id === "top" ? "Studio" : PAYMENT_TIERS[id].label;

/** What each plan would cost in a month of these takings: the plan fee on Free, the subscription on the others. */
export function planCosts(takingsCents: number) {
  const t = Math.max(0, Math.round(takingsCents));
  const cost = (id: PaymentTier) =>
    Math.round(t * PAYMENT_TIERS[id].artistFeeRate) +
    PAYMENT_TIERS[id].subscriptionPriceCents;
  const costs = { free: cost("free"), pro: cost("pro"), top: cost("top") };
  const cheapest = PLAN_IDS.reduce((a, b) => (costs[b] < costs[a] ? b : a));
  return { ...costs, cheapest };
}

/** Takings a month at which Free's plan fee equals Pro's price: A$4,950. */
export const CROSSOVER_CENTS = Math.ceil(
  PAYMENT_TIERS.pro.subscriptionPriceCents / PAYMENT_TIERS.free.artistFeeRate
);

/** Days in the last 30 back from now, as a range for the calendar. */
export const daysBack = (now: number, days: number) =>
  midnight(now) - days * DAY;
