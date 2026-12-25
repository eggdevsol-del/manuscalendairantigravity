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
import {
  bookedAhead,
  plural,
  weekStart,
  type HomeSitting,
} from "../home/homeData";
import { dayDiff, dayStart, fmtDate, fmtDay, fmtMonth } from "../home/zoneTime";
import { dayKeyOf, instantAt } from "../scheduling";
import type { Tone } from "../controls";
import { formatAudShort } from "../money";
import { payoutShort } from "./payoutMoney";

export const WEEKS_BACK = 8;
export const WEEKS_AHEAD = 8;

/* Weeks and days are the artist's: midnight to midnight in their saved zone, so a payment or a sitting
   falls in the same week whatever phone Money is read on. */
/** Midnight on the Monday of the artist's week that holds t. */
export const mondayOf = weekStart;
/** "30 Nov". */
export const shortDate = (t: number, zone: string) =>
  `${Number(dayKeyOf(t, zone).slice(8))} ${fmtMonth(t, zone)}`;

/** The artist fee words: "after the 2% artist fee" or "with no artist fee on Pro". */
export function planFeeWords(tier: PaymentTier): string {
  const rate = PAYMENT_TIERS[tier].artistFeeRate;
  return rate
    ? `after the ${Math.round(rate * 1000) / 10}% artist fee`
    : `with no artist fee on ${PAYMENT_TIERS[tier].label}`;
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
  /** The sitting it was for, when the row has one. */
  bookingId?: number | null;
  /** Every sitting it was for: one, or each sitting a plan deposit paid for together. */
  bookingIds?: readonly number[] | null;
  clientId?: string | null;
  /** The plan the artist was on when the money came in. */
  tier?: string | null;
  metadata?: Record<string, unknown> | null;
  /** On a refund or a dispute: the ledger row of the payment it is about, when it is on the ledger. */
  originalLedgerId?: number | null;
  /** On a dispute: where it stands and the artist's share of it (payouts.ledgerEntryView). */
  dispute?: {
    state: string;
    cents: number;
    disputedCents?: number | null;
  } | null;
  /** The Stripe payout this card payment went out in; null until Stripe says so (never estimated). */
  stripePayoutId?: string | null;
  /** Stripe's bank date for that payout, as midnight UTC of the date (ISO). */
  payoutArrivalDate?: string | null;
  /** Set once Stripe paid the payout out (ISO). */
  payoutPaidAt?: string | null;
}

/** The Stripe payout a card payment went out in, as Stripe dated it. */
export interface PayoutLink {
  id: string;
  /** Noon, in the artist's zone, on Stripe's bank date. */
  arrival: number;
  paid: boolean;
}

export type DisputeState =
  | "held"
  | "won"
  | "lost"
  | "taking"
  | "taken"
  | "returning";
export interface DisputeView {
  state: DisputeState;
  /** The artist's share as the row shows it: held as a plus, taken back or still to be taken as a minus. */
  cents: number;
  /** What the client asked their bank for, booking fee included; null on older rows. */
  disputedCents: number | null;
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
  /** What reached the artist: base less the plan fee. Negative on a refund and on a dispute taken back, 0
   *  on any other dispute. */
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
  /** What it was for: the sittings it paid, oldest id first (none for a shop order or voucher). */
  sittingIds: number[];
  /** On a refund or a dispute: the payment it is about, when that is on the ledger. */
  originalLedgerId: number | null;
  /** On a dispute: where it stands. Null on every other row. */
  dispute: DisputeView | null;
  /** A card payment to the artist that Stripe pays out to their bank: it can carry a payout date. */
  paysOut: boolean;
  /** The payout it went out in, from Stripe; null while it is in no payout (or its date is unreadable). */
  payout: PayoutLink | null;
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

const DISPUTE: Record<DisputeState, [Tone, string]> = {
  held: ["attention", "Held, disputed"],
  won: ["paid", "Dispute won"],
  lost: ["attention", "Dispute lost"],
  taking: ["attention", "Being taken back"],
  taken: ["attention", "Taken back"],
  returning: ["waiting", "Being returned"],
};

/** Where a dispute stands: the server's word, else read from the row as it is written on the ledger. */
function disputeOf(e: LedgerEntry): DisputeView {
  const amount = e.amountCents || 0;
  const known = e.dispute && e.dispute.state in DISPUTE ? e.dispute : null;
  const state = known
    ? (known.state as DisputeState)
    : amount > 0
      ? "held"
      : amount === 0
        ? "won"
        : e.payoutStatus === "held"
          ? "lost"
          : "taken";
  const share =
    state === "won" || state === "lost"
      ? 0
      : Math.abs(known ? known.cents : amount);
  return {
    state,
    cents: (state === "held" ? share : -share) || 0,
    disputedCents: e.dispute?.disputedCents ?? null,
  };
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || "Client";

/** The ledger rows the server links to a payout: a sitting's card deposit or balance. */
export const PAYOUT_LINKED: readonly string[] = ["deposit", "balance"];

/**
 * Stripe's arrival date is a bank date sent as midnight UTC. It is read as that calendar date, at noon
 * in the artist's zone, so the day never slips by one either side of UTC.
 */
export function payoutDay(
  iso: string | null | undefined,
  zone: string
): number | null {
  const day = /^(\d{4}-\d{2}-\d{2})T/.exec(iso ?? "")?.[1];
  if (!day) return null;
  const t = instantAt(day, 720, zone);
  return Number.isFinite(t) ? t : null;
}

/** The payout a row went out in, only when the server linked it and dated it. */
export function payoutLinkOf(e: LedgerEntry, zone: string): PayoutLink | null {
  if (!e.stripePayoutId) return null;
  const arrival = payoutDay(e.payoutArrivalDate, zone);
  if (arrival === null) return null;
  return { id: e.stripePayoutId, arrival, paid: !!e.payoutPaidAt };
}

/** "today", "tomorrow", "yesterday", "Fri" within a week either way, else "Fri 4 Dec". */
export function payoutDayWords(t: number, now: number, zone: string): string {
  const n = dayDiff(t, now, zone);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n === -1) return "yesterday";
  const day = fmtDate(t, zone);
  return Math.abs(n) <= 6 ? day.split(" ")[0] : day;
}

/** "Lands Fri", "Due yesterday" (dated but not yet confirmed paid), "Paid out Fri". */
export function payoutState(
  link: PayoutLink,
  now: number,
  zone: string
): [Tone, string] {
  const day = payoutDayWords(link.arrival, now, zone);
  if (link.paid) return ["paid", `Paid out ${day}`];
  return [
    "waiting",
    dayDiff(link.arrival, now, zone) < 0 ? `Due ${day}` : `Lands ${day}`,
  ];
}

/**
 * A ledger row in the words of the Money screen. Payouts to the bank and the artist's own supply purchases
 * are not payments to the artist and give null, as does the opening row of a dispute that has ended. Payout days are read in the artist's zone.
 */
export function readPayment(
  e: LedgerEntry,
  now: number,
  zone: string
): PaymentView | null {
  if (!e || e.type === "payout" || e.isSupplyPurchase) return null;
  // the opening row of a dispute that has ended: its closing row is listed instead
  if (e.type === "dispute" && e.dispute?.state === "closed") return null;
  const at = e.createdAt ? instant(e.createdAt).getTime() : NaN;
  if (!Number.isFinite(at)) return null;
  const method = String(e.paymentMethod || "card").toLowerCase();
  const offPlatform = method === "cash" || method === "bank";
  const isRefund = e.type === "refund";
  const amount = e.amountCents || 0;
  const clientFee = e.platformFeeCents || 0;
  const planFee = e.artistFeeCents || 0;
  const dispute = e.type === "dispute" ? disputeOf(e) : null;
  // a dispute changes nothing until money is taken back
  const net = dispute
    ? dispute.state === "taken" || dispute.state === "returning"
      ? dispute.cents
      : 0
    : (e.netCents ?? amount - planFee);
  const what = WHAT[e.type] ?? "Payment";
  const name = e.clientName || what;
  const paysOut = !offPlatform && !isRefund && e.type !== "dispute";
  // only a sitting's card payment is linked to its payout; Stripe's hold still comes first
  const payout =
    paysOut && PAYOUT_LINKED.includes(e.type) && e.payoutStatus !== "held"
      ? payoutLinkOf(e, zone)
      : null;
  const [tone, state]: [Tone, string] = payout
    ? payoutState(payout, now, zone)
    : isRefund
      ? ["attention", "Sent back"]
      : dispute
        ? DISPUTE[dispute.state]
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
    sittingIds: sittingsOf(e),
    originalLedgerId:
      (isRefund || dispute) && typeof e.originalLedgerId === "number"
        ? e.originalLedgerId
        : null,
    dispute,
    paysOut,
    payout,
  };
}

/** The sittings a row paid for: the server's list, else its one sitting, else none. */
function sittingsOf(e: LedgerEntry): number[] {
  const ids = (e.bookingIds?.length ? e.bookingIds : [e.bookingId]).filter(
    (id): id is number => typeof id === "number" && id > 0
  );
  return [...new Set(ids)].sort((a, b) => a - b);
}

/** A payment from the loaded rows by its ledger id, for "See the first payment" on a refund. */
export function paymentById(
  payments: readonly PaymentView[],
  id: number | null
): PaymentView | null {
  if (id == null) return null;
  return payments.find(p => p.id === id) ?? null;
}

export function readPayments(
  entries: readonly LedgerEntry[],
  now: number,
  zone: string
): PaymentView[] {
  return entries
    .map(e => readPayment(e, now, zone))
    .filter((p): p is PaymentView => !!p)
    .sort((a, b) => b.at - a.at);
}

/** The client's fee by name: a shop order carries the platform fee, a tattoo or voucher the booking fee.
    A refund is named by the payment it returns, when that is loaded. */
export const clientFeeName = (
  p: PaymentView,
  original?: PaymentView | null
): string =>
  (original ?? p).type === "store_order" ? "Platform fee" : "Booking fee";

/** The client's fee line: the 3.4% rate, or the minimum when the minimum was charged. */
export function bookingFeeWords(
  p: PaymentView,
  original?: PaymentView | null
): string {
  const fee = clientFeeName(p, original);
  if (p.offPlatform) return `${fee}, none on cash`;
  if (p.isRefund) return `${fee}, handed back by Tattoi`;
  const rate = PAYMENT_TIERS.free.platformFeeRate;
  const minimum =
    p.clientFeeCents === MIN_PLATFORM_FEE_CENTS &&
    Math.round(p.baseCents * rate) <= MIN_PLATFORM_FEE_CENTS;
  return `${fee} ${minimum ? "A$5 minimum" : `${Math.round(rate * 1000) / 10}%`}, paid by ${p.first}`;
}
/** The artist fee line. Only Free has an artist fee, so a fee on the row means it was taken on Free. */
export function planFeeLine(p: PaymentView): string {
  if (p.offPlatform) return "Artist fee, none on cash";
  if (p.isRefund) return "Artist fee, handed back to you";
  return p.planFeeCents
    ? `Artist fee, ${PAYMENT_TIERS.free.artistFeeRate * 100}% on Free`
    : "Artist fee, none on your plan";
}

/**
 * The payment history the Money screen reads: everything up to the end of this week, in the artist's own
 * zone, sent as an instant. There is no start, so the pages walk back through every
 * payment: Recent payments lists a quiet artist's last payments however old they are, and the river's
 * weeks are filled from the same pages (a week the pages do not reach yet is shown as partial).
 */
export function historyRange(now: number, zone: string): { to: string } {
  return { to: new Date(dayStart(mondayOf(now, zone), zone, 7)).toISOString() };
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
export function byDay(
  payments: readonly PaymentView[],
  now: number,
  zone: string
) {
  const groups: { key: string; label: string; payments: PaymentView[] }[] = [];
  for (const p of payments) {
    const key = dayKeyOf(p.at, zone);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.payments.push(p);
    else groups.push({ key, label: fmtDay(p.at, now, zone), payments: [p] });
  }
  return groups;
}

/* ---------------------------------------------------------------- weeks */
/**
 * A confirmed sitting counts as booked until it is finished, cancelled or a no-show, paid already or not.
 * Once its time has passed it stays only while it still has something to pay. The money is what is left
 * to pay (one rule with bookedAhead), so a sitting paid in full adds nothing to it.
 */
const isBooked = (s: HomeSitting, now: number) =>
  s.status === "confirmed" && (s.remainingCents > 0 || s.end > now);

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

export function weekLabel(offset: number, start: number, zone: string): string {
  if (offset === 0) return "This week";
  if (offset === -1) return "Last week";
  if (offset === 1) return "Next week";
  return `Week of ${shortDate(start, zone)}`;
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
  zone: string;
}): MoneyWeek[] {
  const { zone } = input;
  const monday = mondayOf(input.now, zone);
  const weeks: MoneyWeek[] = [];
  for (let offset = -WEEKS_BACK; offset <= WEEKS_AHEAD; offset++) {
    const start = dayStart(monday, zone, offset * 7);
    const end = dayStart(monday, zone, offset * 7 + 7);
    const from = dayKeyOf(start, zone);
    const to = dayKeyOf(end, zone);
    const coming =
      offset >= 0
        ? input.sittings
            .filter(
              s => isBooked(s, input.now) && s.start >= start && s.start < end
            )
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
      label: weekLabel(offset, start, zone),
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

/**
 * When a week's card payments reach the bank, from Stripe's own dates: only when every card payment of
 * the week is in a dated payout, else null (a date for some of them would be wrong for the rest).
 * `arrival` is the latest; `oneDay` says every payment lands that same day.
 */
export function weekPayout(
  payments: readonly PaymentView[]
): { arrival: number; paid: boolean; oneDay: boolean } | null {
  const card = payments.filter(p => p.paysOut);
  if (!card.length || card.some(p => !p.payout)) return null;
  const days = card.map(p => p.payout!.arrival);
  const arrival = Math.max(...days);
  return {
    arrival,
    paid: card.every(p => p.payout!.paid),
    oneDay: days.every(d => d === arrival),
  };
}

/** " Pays out Fri." or " All paid out by Fri 4 Dec.", for the end of a week's caption; "" when unknown. */
export function weekPayoutWords(
  w: MoneyWeek,
  now: number,
  zone: string,
  partial?: boolean
): string {
  // a week the pages do not fully reach may hold card payments not loaded yet
  if (partial || w.offset > 0) return "";
  const out = weekPayout(w.payments);
  if (!out) return "";
  const day = payoutDayWords(out.arrival, now, zone);
  return out.paid
    ? ` ${out.oneDay ? "Paid out" : "All paid out by"} ${day}.`
    : ` Pays out ${out.oneDay ? "" : "by "}${day}.`;
}

/** Booked ahead over the same nine weeks the river draws ahead of today (this week and eight more). */
export const bookedAheadCents = (
  sittings: HomeSitting[],
  now: number,
  tier: PaymentTier,
  zone: string
) => bookedAhead(sittings, now, tier, zone);

/** "today", "tomorrow" or "on Fri 18 Dec", for the middle of a sentence. */
function onDay(t: number, now: number, zone: string): string {
  const day = fmtDay(t, now, zone);
  return day === "Today" || day === "Tomorrow" || day === "Yesterday"
    ? day.toLowerCase()
    : `on ${day}`;
}

/** The figure, its line above and its caption, for the week chosen on the river. */
export function weekWords(
  w: MoneyWeek,
  o: {
    tier: PaymentTier;
    /** The next payout, in the currency the bank is paid in (not always Australian dollars). */
    payout?: { amountCents: number; arrival: number; currency?: string } | null;
    /** The payments list may not reach back to the start of this week. */
    partial?: boolean;
    now: number;
    zone: string;
  }
): { over: string; cents: number; caption: string } {
  if (w.offset > 0) {
    const n = w.coming.length;
    return {
      over: w.label,
      cents: w.bookedCents,
      caption: n
        ? w.bookedCents
          ? `Booked, ${planFeeWords(o.tier)}. ${plural(n, "sitting")} still to come`
          : `Still to come, ${plural(n, "sitting")} booked`
        : "Nothing booked yet",
    };
  }
  // cash and bank transfers the artist took themselves
  const cash = w.cashCents
    ? ` Plus ${formatAudShort(w.cashCents)} in hand.`
    : "";
  const paysOut = weekPayoutWords(w, o.now, o.zone, o.partial);
  if (w.offset === 0) {
    return {
      over: "Received this week, after fees",
      cents: w.earnedCents,
      caption: o.payout
        ? `${payoutShort(o.payout.amountCents, o.payout.currency)} reaches your bank ${onDay(o.payout.arrival, o.now, o.zone)}.${cash}`
        : w.bookedCents
          ? `${formatAudShort(w.bookedCents)} still to come this week, ${planFeeWords(o.tier)}.${cash}`
          : w.earnedCents || w.cashCents
            ? `Card and wallet payments, after fees.${paysOut}${cash}`
            : w.coming.length
              ? `${formatAudShort(0)} still to come this week, ${plural(w.coming.length, "sitting")} booked`
              : "Nothing has come in yet",
    };
  }
  return {
    over: w.label,
    cents: w.earnedCents,
    caption:
      w.earnedCents || w.payments.length
        ? `Earned after fees, card and wallet.${paysOut}${cash}`
        : o.partial
          ? "Card and wallet payments, after fees"
          : "No payments that week",
  };
}

/**
 * Spoken by the river for a week: "Last week, A$1,200 earned". `known` is false until the plan is read:
 * booked money is not said before then, only the sittings.
 */
export function weekSpoken(w: MoneyWeek, known = true): string {
  const bits = [w.label];
  if (w.offset <= 0) bits.push(`${formatAudShort(w.earnedCents)} earned`);
  if (w.offset >= 0) {
    const n = w.coming.length;
    if (known && (w.bookedCents || !n))
      bits.push(`${formatAudShort(w.bookedCents)} booked`);
    else if (n) bits.push(`${plural(n, "sitting")} booked`);
  }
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

/* ---------------------------------------------------------------- quotes */
/** A row of sessionPlans.artistBoard: one proposed sitting of a quote still waiting for a deposit. */
export interface BoardItem {
  planId: number;
  startsAt: string;
  durationMinutes?: number | null;
  status?: string | null;
  /** When the quote stops holding its dates; null when it holds until the deposit is paid. */
  expiresAt?: string | null;
}

/**
 * How many quotes are waiting for their deposit with a sitting still ahead ("2 on a quote"). Counted
 * by quote, not by sitting, and never as money: nothing is booked until the deposit is paid. A quote
 * that lapsed is left out, and so is one whose hold has run out but the lapse step has not marked yet.
 */
export function quotesWaiting(
  items: readonly BoardItem[] | null | undefined,
  now: number
): number {
  const plans = new Set<number>();
  for (const item of items ?? []) {
    if (item.status && item.status !== "pending") continue;
    if (item.expiresAt && instant(item.expiresAt).getTime() <= now) continue;
    const start = instant(item.startsAt).getTime();
    if (!Number.isFinite(start)) continue;
    const end = start + Math.max(0, item.durationMinutes ?? 0) * 60000;
    if (end > now) plans.add(item.planId);
  }
  return plans.size;
}
