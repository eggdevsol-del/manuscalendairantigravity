/**
 * The Pay sheet's words and money, worked out from what the server sent. Nothing here prices
 * anything: every figure is a server amount, or the booking fee the shared rules (shared/fees) put
 * on a later sitting's balance, the same way the server will when that day comes.
 */
import { getBusinessTimezone } from "@shared/utils/timezone";
import { POLICY_CHANGED_MESSAGE } from "@shared/cancellationPolicy";
import { allocateCents } from "@shared/offerRules";
import {
  MIN_PLATFORM_FEE_CENTS,
  PAYMENT_TIERS,
  calculateTransactionFees,
} from "@shared/fees";
import { useEffect, useRef } from "react";
import { instant } from "@/features/workspace/bookingPresentation";
import { formatAud, formatAudShort } from "../money";
import type { SplitPart } from "../SplitBar";

/** "Booking fee, 3.4% (min A$5)": the client's fee, read from the shared rules. */
export const FEE_LABEL = `Booking fee, ${+(PAYMENT_TIERS.free.platformFeeRate * 100).toFixed(2)}% (min ${formatAudShort(MIN_PLATFORM_FEE_CENTS)})`;

/**
 * The booking fee the client pays on top of a payment of `cents`. The platform fee rate and its
 * minimum are the same on every plan (shared/fees PAYMENT_TIERS), so the tier does not change it.
 * Nothing to pay means no fee.
 */
export function bookingFee(cents: number): number {
  if (cents <= 0) return 0;
  return calculateTransactionFees(cents, "free").platformFeeCents;
}

/** "A$600.00 + A$20.40 booking fee". What is paid on a sitting day is never shown without its fee. */
export function withFee(cents: number): string {
  return cents > 0
    ? `${formatAud(cents)} + ${formatAud(bookingFee(cents))} booking fee`
    : formatAud(0);
}

/** The deposit as a whole percentage of the price, or null when it is not a whole percentage. */
export function depositPercent(
  depositCents: number,
  totalCents: number
): number | null {
  if (depositCents <= 0 || totalCents <= 0 || depositCents >= totalCents)
    return null;
  const pct = Math.round((depositCents / totalCents) * 100);
  return Math.abs((pct / 100) * totalCents - depositCents) < 1 ? pct : null;
}

/* ---------------------------------------------------------------- dates */
/**
 * The zone a quote's times are said in: the one the artist made it in, which the server fills in from
 * their settings for a quote saved without one. Never the reader's own.
 */
export function planZone(
  plan: { message?: { metadata?: string | null } | null } | null | undefined
): string {
  let zone: unknown;
  try {
    const meta = JSON.parse(plan?.message?.metadata || "{}");
    zone = meta?.scheduling?.timeZone ?? meta?.timeZone;
  } catch {
    /* unreadable metadata names no zone */
  }
  return getBusinessTimezone(typeof zone === "string" ? zone : null);
}
const parts = (date: Date, timeZone?: string) => {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).formatToParts(date))
    out[p.type] = p.value;
  return out;
};
const clock = (p: Record<string, string>) =>
  `${p.hour}:${p.minute} ${(p.dayPeriod || "").toLowerCase()}`.trim();

/** "Sat 26 Dec". */
export function dayText(value: string | Date, timeZone?: string): string {
  const p = parts(instant(value), timeZone);
  return `${p.weekday} ${p.day} ${p.month}`;
}
/** "Sat 26 Dec, 10:00 am". */
export function whenText(value: string | Date, timeZone?: string): string {
  const p = parts(instant(value), timeZone);
  return `${p.weekday} ${p.day} ${p.month}, ${clock(p)}`;
}
/**
 * A held quote's deadline: true once it has run out. A quote without an expiry never lapses.
 * Database times without an offset are UTC.
 */
export function quoteRanOut(
  expiresAt: string | Date | null | undefined,
  now: number = Date.now()
): boolean {
  if (!expiresAt) return false;
  const at = +instant(expiresAt);
  return Number.isFinite(at) && at <= now;
}

/** The longest wait a browser timer takes (about 24.8 days); later deadlines are waited for in steps. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Calls `onDeadline` once when a held quote runs out while the screen is open, so a payment form shown
 * before the deadline does not stay payable after it. Nothing happens for a quote without an expiry,
 * or one that has already run out (the screen already shows that).
 */
export function useQuoteDeadline(
  expiresAt: string | Date | null | undefined,
  onDeadline: () => void
) {
  const latest = useRef(onDeadline);
  latest.current = onDeadline;
  const at = expiresAt ? +instant(expiresAt) : NaN;
  useEffect(() => {
    if (!Number.isFinite(at) || at <= Date.now()) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      const left = at - Date.now();
      if (left <= 0) return latest.current();
      timer = setTimeout(wait, Math.min(left, MAX_TIMER_MS));
    };
    wait();
    return () => clearTimeout(timer);
  }, [at]);
}

/** "Pay by Sat 26 Dec, 10:00 am to keep these dates", while a held quote is open; else null. */
export function payByText(
  expiresAt: string | Date | null | undefined,
  now: number,
  timeZone: string
): string | null {
  if (!expiresAt || quoteRanOut(expiresAt, now)) return null;
  return `Pay by ${whenText(expiresAt, timeZone)} to keep these dates`;
}

/** "Sat 26 Dec, 10:00 am to 2:00 pm". */
export function rangeText(
  value: string | Date,
  minutes: number,
  timeZone: string
): string {
  const start = instant(value);
  const end = new Date(+start + Math.max(0, minutes) * 60000);
  return `${whenText(start, timeZone)} to ${clock(parts(end, timeZone))}`;
}
/** "26 Dec to 9 Jan", or "26 to 30 Dec" inside one month. */
export function spanText(
  a: string | Date,
  b: string | Date,
  timeZone: string
): string {
  const x = parts(instant(a), timeZone);
  const y = parts(instant(b), timeZone);
  return x.month === y.month
    ? `${x.day} to ${y.day} ${y.month}`
    : `${x.day} ${x.month} to ${y.day} ${y.month}`;
}
/** "4 h", "2 h 30 m". */
export function durationText(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes));
  const h = Math.floor(whole / 60);
  const m = whole % 60;
  return h && m ? `${h} h ${m} m` : h ? `${h} h` : `${m} m`;
}

/* ---------------------------------------------------------------- the drawing's model */
export interface PayRow {
  key: string;
  label: string;
  cents: number;
  /** Taken off: drawn with a minus. */
  minus?: boolean;
  total?: boolean;
}

export interface PayDot {
  key: string;
  /** "Sat 26 Dec, 10:00 am to 2:00 pm" */
  when: string;
  /** "1 of 2": set when there is more than one. */
  index?: string;
  note?: string;
  state: "now" | "done" | "later";
}

export interface PayLinesModel {
  parts: SplitPart[];
  rows: PayRow[];
}

/** Only the parts worth something are drawn, so the bar always ends on a rounded segment. */
export const shownParts = (list: SplitPart[]) => list.filter(p => p.value > 0);

/* ---------------------------------------------------------------- a quote's deposit */
export interface PlanItem {
  id: number;
  sessionIndex: number;
  startsAt: string;
  durationMinutes: number;
  estimateCents: number;
  depositCents: number;
}

export interface PlanInput {
  items: readonly PlanItem[];
  totalEstimateCents: number;
  depositTotalCents: number;
  platformFeeCents: number | null;
}

/**
 * The deposit before an offer, as the server read it from the plan when the offer was applied
 * (sessionPlans.getById offerSummary): the whole deposit, and each sitting's by item id. Null where
 * the server does not know it.
 */
export interface DepositsBefore {
  originalDepositTotalCents?: number | null;
  items?: readonly { id: number; originalDepositCents: number | null }[] | null;
}

/** One sitting's share of a voucher, as the server's quote has it (sessionPlans.offerOptions applied.items). */
export interface ItemCredit {
  id: number;
  creditCents: number;
}

export interface PlanMoney {
  /**
   * The deposit before the voucher, or null when it cannot be known: when a voucher is bigger than a
   * sitting's deposit, the server keeps only what is left after it (shared/offerRules quoteOffer).
   */
  depositCents: number | null;
  /** The whole voucher credit on this booking. */
  creditCents: number;
  /** The deposit left to pay by card, from the server. */
  cashCents: number;
  /** The booking fee on that card payment: none when nothing is paid by card, as the server does. */
  feeCents: number;
  /** What the client pays today: the server's deposit plus its booking fee. */
  todayCents: number;
  /** The price the deposit is a part of. */
  totalCents: number;
  pct: number | null;
  /** Still to pay on the sitting days, before their booking fees: the server's remaining balances. */
  laterCents: number;
  /** The booking fees on those days, when each sitting's balance is known; else null. */
  laterFeeCents: number | null;
  /** The balance of each sitting, in sitting order, when known. */
  each: number[] | null;
  /** Each sitting's share of the voucher, in sitting order, when known. */
  credits: number[] | null;
  /**
   * The part of the voucher taken off the deposit, when the server sent the deposit before the
   * voucher; else null. Less than the voucher when some of it is kept for the sitting days.
   */
  onDepositCents: number | null;
  /** Each sitting's deposit before the voucher, in sitting order, when the server sent it. */
  depositsBefore: (number | null)[] | null;
  items: PlanItem[];
}

/**
 * Each sitting's share of the voucher: the server's quote when it is given and adds up, else the
 * server's own allocation (allocateCents by estimate, the order the plan's items are stored in).
 */
function shareCredit(
  items: readonly PlanItem[],
  credit: number,
  given?: readonly ItemCredit[] | null
): number[] | null {
  if (!items.length) return credit ? null : [];
  if (!credit) return items.map(() => 0);
  if (given?.length) {
    const by = new Map(
      given.map(g => [Number(g.id), Math.max(0, Number(g.creditCents) || 0)])
    );
    const list = items.map(i => by.get(i.id));
    if (
      list.every((c): c is number => c != null) &&
      list.reduce((t, c) => t + c, 0) === credit
    )
      return list;
  }
  try {
    const stored = [...items].sort((x, y) => x.id - y.id);
    const shares = allocateCents(
      credit,
      stored.map(i => i.estimateCents)
    );
    const by = new Map(stored.map((i, k) => [i.id, shares[k]]));
    return items.map(i => by.get(i.id) ?? 0);
  } catch {
    return null;
  }
}

export function planMoney(
  plan: PlanInput,
  creditCents = 0,
  itemCredits?: readonly ItemCredit[] | null,
  before?: DepositsBefore | null
): PlanMoney {
  const items = [...plan.items].sort((a, b) => a.sessionIndex - b.sessionIndex);
  const credit = Math.max(0, creditCents);
  const cash = plan.depositTotalCents;
  // sessionPlans.accept and setOffer charge no booking fee when there is no card payment
  const fee = cash > 0 ? plan.platformFeeCents || 0 : 0;
  const credits = shareCredit(items, credit, itemCredits);
  // A sitting whose deposit is left after its voucher share took the whole share; one whose
  // deposit is 0 may have kept part of it for the day, and how much is not sent.
  const whole = credits
    ? items.every((i, k) => !credits[k] || i.depositCents > 0)
    : !credit || cash > 0;
  // The server's deposit before the voucher, when it sent one that the voucher could have made into
  // today's: then the deposit is known even when part of the voucher is kept for the days.
  const original = before?.originalDepositTotalCents;
  const known =
    credit > 0 &&
    typeof original === "number" &&
    original >= cash &&
    original - cash <= credit
      ? original
      : null;
  const deposit = known ?? (whole ? cash + credit : null);
  const byId = new Map(
    (before?.items ?? []).map(i => [Number(i.id), i.originalDepositCents])
  );
  const depositsBefore =
    known != null && byId.size
      ? items.map(i => {
          const cents = byId.get(i.id);
          return typeof cents === "number" && cents >= i.depositCents
            ? cents
            : null;
        })
      : null;
  const each =
    credits && items.length
      ? items.map((i, k) =>
          Math.max(0, i.estimateCents - i.depositCents - credits[k])
        )
      : null;
  const later = each
    ? each.reduce((a, b) => a + b, 0)
    : Math.max(0, plan.totalEstimateCents - cash - credit);
  return {
    depositCents: deposit,
    creditCents: credit,
    cashCents: cash,
    feeCents: fee,
    todayCents: cash + fee,
    totalCents: plan.totalEstimateCents,
    pct:
      deposit == null ? null : depositPercent(deposit, plan.totalEstimateCents),
    laterCents: later,
    laterFeeCents: each ? each.reduce((t, c) => t + bookingFee(c), 0) : null,
    each,
    credits,
    onDepositCents: known != null ? known - cash : null,
    depositsBefore,
    items,
  };
}

/** "A$900.00 + A$30.60 in booking fees", or without the fee when the sittings are not known. */
export function laterWords(m: PlanMoney): string {
  if (!m.laterCents) return formatAud(0);
  const many = m.items.length > 1;
  if (m.laterFeeCents == null)
    return `${formatAud(m.laterCents)} + a booking fee each day`;
  return `${formatAud(m.laterCents)} + ${formatAud(m.laterFeeCents)} ${many ? "in booking fees" : "booking fee"}`;
}

/** The voucher row when part of it may be kept for the sitting days. */
const SPREAD_CREDIT = "Voucher credit, on your deposit and sitting days";

/** The split bar and rows of a quote waiting for its deposit. */
export function planDueLines(m: PlanMoney): PayLinesModel {
  const many = m.items.length > 1;
  const parts: SplitPart[] = [];
  if (m.creditCents)
    parts.push({
      value: m.creditCents,
      tone: "paid",
      label: "Voucher",
      amount: formatAud(m.creditCents),
    });
  parts.push({
    value: m.cashCents,
    tone: "accent",
    label: "Paying now",
    amount: formatAud(m.cashCents),
  });
  parts.push({
    value: m.laterCents,
    tone: "hatch",
    label: many ? "On the days" : "On the day",
    amount: laterWords(m),
  });
  const rows: PayRow[] = [];
  if (m.depositCents == null) {
    rows.push(
      { key: "credit", label: SPREAD_CREDIT, cents: m.creditCents },
      { key: "amount", label: "Deposit after your voucher", cents: m.cashCents }
    );
  } else {
    rows.push({
      key: "amount",
      label: m.pct
        ? `Deposit, ${m.pct}% of ${formatAudShort(m.totalCents)}`
        : "Deposit",
      cents: m.depositCents,
    });
    if (m.onDepositCents != null) {
      // the deposit before and after the voucher, as the server had them
      rows.push(
        {
          key: "credit",
          label:
            m.onDepositCents < m.creditCents
              ? "Voucher credit on the deposit"
              : "Voucher credit",
          cents: m.onDepositCents,
          minus: true,
        },
        {
          key: "after",
          label: "Deposit after your voucher",
          cents: m.cashCents,
        }
      );
    } else if (m.creditCents)
      rows.push({
        key: "credit",
        label: "Voucher credit",
        cents: m.creditCents,
        minus: true,
      });
  }
  rows.push({ key: "fee", label: FEE_LABEL, cents: m.feeCents });
  rows.push({
    key: "total",
    label: "Total today",
    cents: m.todayCents,
    total: true,
  });
  return { parts: shownParts(parts), rows };
}

/** The bar and rows of a quote whose deposit the server has recorded. */
export function planPaidLines(m: PlanMoney): PayLinesModel {
  const many = m.items.length > 1;
  const parts: SplitPart[] = [
    {
      value: m.cashCents + m.creditCents,
      tone: "paid",
      label: m.creditCents ? "Paid, with your voucher" : "Paid",
      amount: formatAud(m.cashCents + m.creditCents),
    },
    {
      value: m.laterCents,
      tone: "hatch",
      label: many ? "On the days" : "On the day",
      amount: laterWords(m),
    },
  ];
  const rows: PayRow[] = [];
  if (m.todayCents || !m.creditCents)
    rows.push({
      key: "paid",
      label: m.creditCents
        ? "Deposit paid by card, booking fee included"
        : "Deposit paid, booking fee included",
      cents: m.todayCents,
    });
  if (m.creditCents)
    rows.push({
      key: "credit",
      label:
        m.depositCents == null ||
        (m.onDepositCents != null && m.onDepositCents < m.creditCents)
          ? SPREAD_CREDIT
          : "Voucher credit on the deposit",
      cents: m.creditCents,
    });
  if (m.laterCents)
    rows.push(
      m.laterFeeCents == null
        ? {
            key: "left",
            label: many
              ? "Left to pay on the sitting days, before booking fees"
              : "Left to pay on the day, before its booking fee",
            cents: m.laterCents,
          }
        : {
            key: "left",
            label: many
              ? `Left to pay over ${m.items.length} sitting days, booking fees included`
              : "Left to pay on the day, booking fee included",
            cents: m.laterCents + m.laterFeeCents,
          }
    );
  return { parts: shownParts(parts), rows };
}

/** Each sitting as a dated dot on the artist's clock, with what is paid when. */
export function planDots(
  m: PlanMoney,
  paid: boolean,
  timeZone: string
): PayDot[] {
  const n = m.items.length;
  return m.items.map((item, i) => {
    const balance = m.each ? m.each[i] : null;
    const share = m.credits ? m.credits[i] : 0;
    const before = m.depositsBefore?.[i] ?? null;
    const day = balance
      ? `${withFee(balance)} on the day`
      : "nothing on the day";
    const note =
      balance == null
        ? undefined
        : paid
          ? balance
            ? `${withFee(balance)} on the day`
            : "Paid in full"
          : !share
            ? `Deposit ${formatAud(item.depositCents)}, then ${day}`
            : before != null && before > item.depositCents
              ? item.depositCents
                ? `Deposit ${formatAud(before)}, ${formatAud(item.depositCents)} after your voucher, then ${day}`
                : `Deposit ${formatAud(before)}, covered by your voucher, then ${day}`
              : item.depositCents
                ? `Deposit ${formatAud(item.depositCents)} after your voucher, then ${day}`
                : `Your voucher covers the deposit, then ${day}`;
    return {
      key: String(item.id),
      when: rangeText(item.startsAt, item.durationMinutes, timeZone),
      index: n > 1 ? `${i + 1} of ${n}` : undefined,
      note,
      state: paid ? "done" : "now",
    };
  });
}

/** "Sat 26 Dec, 10:00 am to 2:00 pm" for one sitting, "2 sittings, 26 Dec to 9 Jan" for several. */
export function dotsSummary(m: PlanMoney, timeZone: string): string {
  const first = m.items[0];
  const last = m.items[m.items.length - 1];
  if (!first) return "";
  return m.items.length === 1
    ? rangeText(first.startsAt, first.durationMinutes, timeZone)
    : `${m.items.length} sittings, ${spanText(first.startsAt, last.startsAt, timeZone)}`;
}

/* ---------------------------------------------------------------- one balance */
export interface BalanceInput {
  /** What is owed, before the booking fee. */
  dueCents: number;
  feeCents: number;
  totalCents: number;
  discountCents?: number;
  creditCents?: number;
  /** Known only on a payment request: what the sitting has had paid so far, and its price. */
  paidSoFarCents?: number;
  priceCents?: number;
  /** The words for the amount: "Balance", "Requested payment". */
  label?: string;
  /** The words for the total: "Total today", or "Total by card" where bank and cash are also open. */
  totalLabel?: string;
}

/** The bar and rows of a balance or a payment request. */
export function balanceLines(b: BalanceInput): PayLinesModel {
  const discount = b.discountCents || 0;
  const credit = b.creditCents || 0;
  const cash = Math.max(0, b.dueCents - discount - credit);
  const parts: SplitPart[] = [];
  if (b.priceCents && b.priceCents > 0) {
    const paid = Math.max(0, b.paidSoFarCents || 0);
    const after = Math.max(0, b.priceCents - paid - b.dueCents);
    parts.push(
      {
        value: paid,
        tone: "paid",
        label: "Paid so far",
        amount: formatAud(paid),
      },
      {
        value: b.dueCents,
        tone: "accent",
        label: "Paying now",
        amount: formatAud(b.dueCents),
      },
      {
        value: after,
        tone: "hatch",
        label: "Still to pay later",
        amount: formatAud(after),
      }
    );
  } else {
    if (discount + credit)
      parts.push({
        value: discount + credit,
        tone: "paid",
        label: credit && !discount ? "Voucher" : "Offer",
        amount: formatAud(discount + credit),
      });
    parts.push(
      {
        value: cash,
        tone: "accent",
        // with an offer the bar's part is less than the row of the same name: say so
        label:
          discount + credit
            ? `${b.label || "Balance"} after the ${credit && !discount ? "voucher" : "offer"}`
            : b.label || "Balance",
        amount: formatAud(cash),
      },
      {
        value: b.feeCents,
        tone: "white",
        label: "Booking fee",
        amount: formatAud(b.feeCents),
      }
    );
  }
  const rows: PayRow[] = [
    { key: "amount", label: b.label || "Balance", cents: b.dueCents },
  ];
  if (discount)
    rows.push({
      key: "discount",
      label: "Discount",
      cents: discount,
      minus: true,
    });
  if (credit)
    rows.push({
      key: "credit",
      label: "Voucher credit",
      cents: credit,
      minus: true,
    });
  rows.push({ key: "fee", label: FEE_LABEL, cents: b.feeCents });
  rows.push({
    key: "total",
    label: b.totalLabel || "Total today",
    cents: b.totalCents,
    total: true,
  });
  return { parts: shownParts(parts), rows };
}

/* ---------------------------------------------------------------- what the server said no to */
export type RefusalKind =
  /** The amount changed under the client: refresh and look again. */
  | "changed"
  /** A payment is already going through: wait, never pay again. */
  | "busy"
  /** This can no longer be paid (taken, replaced, not pending). */
  | "gone"
  /** Another client is paying for the same time right now: the first deposit books it. */
  | "taken"
  /** The artist cannot take card payments yet. */
  | "setup"
  /** Book now: that time can no longer be booked; pick another. */
  | "time"
  /** Book now: this service is not open to book without a quote; send a request instead. */
  | "request"
  /** Anything else, in the server's own words. */
  | "other";

export interface Refusal {
  kind: RefusalKind;
  text: string;
}

const SAID = [
  // read first: "Ask your artist for another time" is not this client's own payment confirming
  { kind: "taken" as const, test: /someone else is paying/i },
  {
    kind: "gone" as const,
    test: /has lapsed|no longer pending|no longer available|replaced|already recorded|already fully paid|already paid|already been (fully )?paid|no longer awaiting|not awaiting|no balance is left|could not be found|temporarily held|refunded/i,
  },
  {
    kind: "busy" as const,
    test: /already going through|is confirming|is processing|still being confirmed|do not pay again|wait for confirmation|please wait/i,
  },
  {
    kind: "changed" as const,
    test: /just changed|request changed|refresh before paying|different checkout|being prepared|cancel this checkout/i,
  },
  { kind: "setup" as const, test: /payment setup|cannot accept a card/i },
];

/** The tRPC error code of a failed call, if it has one. */
export function errorCode(error: unknown): string | undefined {
  const data =
    error && typeof error === "object" && "data" in error
      ? (error as { data?: { code?: unknown } }).data
      : undefined;
  return typeof data?.code === "string" ? data.code : undefined;
}

/**
 * Refusals the server words for the client, with calm words for when it sends none. Its message is
 * shown as given for these codes. An INTERNAL_SERVER_ERROR message is the server's general line,
 * so the client sees the calm words for a payment instead.
 */
export const SERVER_WORDS: Readonly<Record<string, Refusal>> = {
  CONFLICT: {
    kind: "changed",
    text: "This payment has just changed. Refresh to see what is still owed. Nothing was charged.",
  },
  PRECONDITION_FAILED: {
    kind: "setup",
    text: "Your artist has not finished setting up card payments yet. Nothing was charged. Message them to pay another way.",
  },
  NOT_FOUND: {
    kind: "gone",
    text: "This payment could not be found. Nothing was charged. Ask your artist for a new link.",
  },
};
const NOT_THROUGH: Refusal = {
  kind: "other",
  text: "That did not go through. Nothing was charged. Try again in a moment.",
};

/**
 * What the server said for a refusal it words itself (CONFLICT, PRECONDITION_FAILED, NOT_FOUND),
 * else null. Never the general line of a server fault.
 */
export function serverSaid(error: unknown): string | null {
  const code = errorCode(error);
  if (!code || !(code in SERVER_WORDS)) return null;
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message || "").trim()
      : "";
  return message || SERVER_WORDS[code].text;
}

/**
 * The server's refusal of a quote whose hold ran out (sessionPlans.accept): "This quote has lapsed.
 * Ask your artist to send it again." Never a /pay/ link's own lapse, which has its own words.
 */
const QUOTE_LAPSED = /\bquote (has )?lapsed\b/i;

/** "This quote has lapsed. Nothing was charged. Ask Kai for new dates." */
export function lapsedRefusal(artist?: string | null): Refusal {
  return {
    kind: "gone",
    text: `This quote has lapsed. Nothing was charged. Ask ${artist?.trim() || "your artist"} for new dates.`,
  };
}

/** True when a refusal is a quote's hold having run out. */
export function isLapsedRefusal(refusal: Refusal | null | undefined): boolean {
  return !!refusal && QUOTE_LAPSED.test(refusal.text);
}

/**
 * A server refusal in calm words, read in order: "replaced ... do not pay again" is gone, not busy. The
 * server's message is kept: it is written for the client. A quote that lapsed is told with the
 * artist's name when it is given.
 */
export function refusalOf(error: unknown, artist?: string | null): Refusal {
  const code = errorCode(error);
  if (code === "INTERNAL_SERVER_ERROR") return NOT_THROUGH;
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message || "")
      : typeof error === "string"
        ? error
        : "";
  const calm = code ? SERVER_WORDS[code] : undefined;
  const text =
    message.trim() ||
    calm?.text ||
    "That did not go through. Nothing was charged.";
  if (code === "CONFLICT" && QUOTE_LAPSED.test(text))
    return lapsedRefusal(artist);
  const hit = SAID.find(s => s.test.test(text));
  return { kind: hit?.kind ?? calm?.kind ?? "other", text };
}

/**
 * Another client's deposit for the same time is going through. Nothing was charged here; if their
 * payment fails, the time can be paid for again, so Refresh stays.
 */
export const SOMEONE_PAYING_TEXT =
  "Someone else is paying for this time right now. Nothing was charged. Ask your artist for another time, or refresh in a few minutes.";

/** The client's words for a refusal: the server's, with what it means for their money when needed. */
export function refusalWords(refusal: Refusal): string {
  return refusal.kind === "taken" ? SOMEONE_PAYING_TEXT : refusal.text;
}

/* ---------------------------------------------------------------- why a quote closed */
/**
 * Why a closed quote closed, read from what the server wrote on it:
 * - "taken": another client's deposit booked its time first (the proposal says status "taken");
 * - "refundTaken": the client paid just after someone else booked the time, so the deposit is being
 *   refunded in full and nothing was booked;
 * - "refundClosed": the client paid just as the quote was withdrawn or lapsed: refunded in full;
 * - null: anything else (open, booked, declined, withdrawn by the artist, a refund after booking).
 */
export type PlanClosedWhy = "taken" | "refundTaken" | "refundClosed" | null;

export function planClosedWhy(plan: {
  status: string;
  items?: readonly { appointmentId?: number | null }[] | null;
  message?: { metadata?: string | null } | null;
}): PlanClosedWhy {
  let meta: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(plan.message?.metadata || "{}");
    if (parsed && typeof parsed === "object") meta = parsed;
  } catch {
    /* an unreadable proposal says nothing more */
  }
  if (plan.status === "withdrawn" && meta.status === "taken") return "taken";
  if (plan.status !== "refunded") return null;
  // a refund of a deposit that booked sittings is the artist's ordinary refund
  if ((plan.items ?? []).some(item => !!item.appointmentId)) return null;
  if (meta.refundReason === "slot_taken") return "refundTaken";
  if (meta.refundReason === "plan_closed") return "refundClosed";
  return null;
}

/** The /pay/ checkout's error codes (funnel.createPaymentRequestCheckout) in words. */
export function requestCheckoutRefusal(code: string): Refusal {
  switch (code) {
    case "booking_changed":
      return {
        kind: "changed",
        text: "This payment has just changed. Refresh to see what is still owed. Nothing was charged.",
      };
    case "policy_changed":
      return { kind: "changed", text: POLICY_CHANGED_MESSAGE };
    case "payment_confirming":
      return {
        kind: "busy",
        text: "A payment for this sitting is already going through. Check back in a minute before paying again.",
      };
    case "existing_payment_needs_review":
      return {
        kind: "busy",
        text: "An earlier payment on this link needs your artist to check it. Nothing new was charged. Message them before paying again.",
      };
    case "artist_payment_setup_required":
      return {
        kind: "setup",
        text: "Your artist has not finished setting up card payments yet. Nothing was charged. Message them to pay another way.",
      };
    case "already_paid":
      return { kind: "gone", text: "This payment is already paid." };
    case "expired":
      return {
        kind: "gone",
        text: "This payment link has lapsed. Nothing was charged. Ask your artist for a new link.",
      };
    default:
      return {
        kind: "gone",
        text: "This link can no longer be paid. Nothing was charged. Ask your artist for a new link.",
      };
  }
}

/**
 * The server set up a different amount from the one on the slide. Nothing goes to Stripe's form:
 * the client looks at the new figure and slides again.
 */
export function amountChanged(cents: number): Refusal {
  return {
    kind: "changed",
    text: `The amount changed to ${formatAud(cents)}. Check it and slide again. Nothing was charged.`,
  };
}

/* ---------------------------------------------------------------- book now */
/**
 * What the pay sheet calls a plan: its project name, else for a book-now plan the service named in
 * its proposal message (the server leaves a book-now plan's projectName empty), else "Your tattoo".
 */
export function planTitle(plan: {
  projectName?: string | null;
  source?: string | null;
  message?: { metadata?: string | null } | null;
}): string {
  if (plan.projectName) return plan.projectName;
  if (plan.source === "booknow") {
    try {
      const meta = JSON.parse(plan.message?.metadata || "{}");
      const name =
        typeof meta?.serviceName === "string" ? meta.serviceName.trim() : "";
      if (name) return name;
    } catch {
      /* an unreadable proposal names nothing */
    }
  }
  return "Your tattoo";
}

/** A service a client books without a quote, as the public page shows it. */
export interface BookNowPick {
  serviceName: string;
  priceCents: number;
  minutes: number;
  /** ISO instant of the opening picked. */
  startsAt: string;
}

/**
 * What booking `pick` now should come to, by the shared rules the server charges with: the deposit is
 * the page's percentage of the price (the one checkout charges on the artist's plan), and the booking
 * fee is on that deposit. Only ever a guard: the server prices it from the artist's own rows, and the
 * card form opens for the server's figure alone.
 */
export function bookNowPlan(
  pick: BookNowPick,
  depositPercent: number
): PlanInput {
  const depositCents = Math.round((pick.priceCents * depositPercent) / 100);
  return {
    items: [
      {
        id: 0,
        sessionIndex: 1,
        startsAt: pick.startsAt,
        durationMinutes: pick.minutes,
        estimateCents: pick.priceCents,
        depositCents,
      },
    ],
    totalEstimateCents: pick.priceCents,
    depositTotalCents: depositCents,
    platformFeeCents: bookingFee(depositCents),
  };
}

/** "Held for you until 3:15 pm. Pay by then to keep this time." while a book-now hold lasts; else null. */
export function heldUntilText(
  holdUntil: string | Date | null | undefined,
  now: number,
  timeZone: string
): string | null {
  if (!holdUntil || quoteRanOut(holdUntil, now)) return null;
  const p = parts(instant(holdUntil), timeZone);
  return `Held for you until ${clock(p)}. Pay by then to keep this time`;
}

/** The server's book-now refusals that ask for another time: taken, no longer held, or not allowed. */
const PICK_AGAIN =
  /just been taken|no longer held|pick another\b|pick a time|outside the artist's hours/i;
/** The refusals that mean booking without a quote is not open for this service: send a request. */
const SEND_REQUEST = /send a request instead/i;
/** The service's price or length changed since the page was read. */
const SERVICE_CHANGED = /service changed/i;

/**
 * A refusal of sessionPlans.createFromService (or of paying a held book-now time) in calm words:
 * "time" asks for another time, "request" points to a request instead, "changed" asks to look again;
 * anything else is read as any payment refusal is (refusalOf). Nothing was charged in any of them.
 */
export function bookNowRefusal(
  error: unknown,
  artist?: string | null
): Refusal {
  const code = errorCode(error);
  const said = serverSaid(error);
  if (said && PICK_AGAIN.test(said))
    return { kind: "time", text: `${said} Nothing was charged.` };
  if (said && SEND_REQUEST.test(said))
    return { kind: "request", text: `${said} Nothing was charged.` };
  if (said && SERVICE_CHANGED.test(said))
    return { kind: "changed", text: `${said} Nothing was charged.` };
  if (code === "BAD_REQUEST") {
    const message =
      error && typeof error === "object" && "message" in error
        ? String((error as { message: unknown }).message || "").trim()
        : "";
    if (message && PICK_AGAIN.test(message))
      return { kind: "time", text: `${message} Nothing was charged.` };
    // the 18+ rule and the date of birth: the server's own words, which say what to do
    if (message) return { kind: "other", text: message };
  }
  return refusalOf(error, artist);
}
