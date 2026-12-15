import {
  calculateBookingPaymentSplit,
  formatCents,
  resolveDepositPercentage,
  type PaymentTier,
} from "@shared/fees";

/**
 * Cents as Australian dollars: 20680 -> "A$206.80", 1293600 -> "A$12,936.00". The digits come from the
 * shared formatter the server uses; this only adds the currency letter and the thousands commas.
 */
export function formatAud(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const [whole, fraction] = formatCents(Math.abs(cents)).slice(1).split(".");
  return `${sign}A$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}

/** As formatAud, with the cents left off a whole-dollar amount: "A$800". */
export function formatAudShort(cents: number): string {
  return formatAud(cents).replace(/\.00$/, "");
}

/** What a quote costs the client, in the words the proposal card uses. All integer cents. */
export interface ProposalMoney {
  /** The whole quote: the price of one sitting times the sittings. */
  totalCents: number;
  /** The price of one sitting. */
  eachCents: number;
  /** The deposit for every sitting, taken as one payment today. */
  depositCents: number;
  /** The booking fee the client pays on top of the deposit. */
  feeCents: number;
  /** Deposit plus its booking fee: what the client pays today. */
  payTodayCents: number;
  /** The deposit as a percentage of the price. */
  pct: number;
  /** Still to pay on each sitting day, before that day's booking fee. */
  onDayCents: number;
  /** The booking fee the client pays with each sitting day's balance. */
  onDayFeeCents: number;
}

/**
 * The money of a quote, worked out by the same shared rules the server charges with (shared/fees):
 * the deposit percentage for the artist's plan, the bundled deposit and the booking fee on it.
 */
export function proposalMoney(input: {
  /** The price of one sitting, in cents. */
  priceCents: number;
  sittings?: number;
  tier: PaymentTier;
  /** The artist's own deposit percentage. Ignored on Free, where it is fixed. */
  depositPercent?: number | null;
}): ProposalMoney {
  const sittings = Math.max(1, Math.round(input.sittings ?? 1));
  const pct = resolveDepositPercentage(input.tier, input.depositPercent);
  const split = calculateBookingPaymentSplit(
    input.priceCents,
    pct,
    input.tier,
    sittings
  );
  return {
    totalCents: split.totalProjectCents,
    eachCents: split.dayRateCents,
    depositCents: split.totalDepositCents,
    feeCents: split.depositFees.platformFeeCents,
    payTodayCents: split.depositFees.clientTotalCents,
    pct: split.depositPercent,
    onDayCents: split.balancePerSittingCents,
    onDayFeeCents: split.balanceFeesPerSitting.platformFeeCents,
  };
}
