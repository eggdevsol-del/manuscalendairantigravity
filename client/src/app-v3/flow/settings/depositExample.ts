import {
  MIN_PLATFORM_FEE_CENTS,
  PAYMENT_TIERS,
  calculateBookingPaymentSplit,
  roundCents,
  type PaymentTier,
} from "@shared/fees";
import { formatAudShort } from "../money";

/** The deposit an artist can choose in the app: 10% to 50%, in steps of 5. The server accepts a wider range. */
export const DEPOSIT_RANGE = { min: 10, max: 50, step: 5 } as const;

/** The sitting the Deposit card works its example on. */
export const EXAMPLE_SITTING_CENTS = 80000;

/** A rate as a percentage without float noise: 0.034 -> "3.4%". */
const percentWords = (rate: number) => `${Number((rate * 100).toFixed(2))}%`;

export interface DepositExample {
  pct: number;
  /** The deposit itself. */
  depositCents: number;
  /** The booking fee the client pays on top of the deposit. */
  feeCents: number;
  /** "Booking fee, 3.4%", or the minimum when that is what is charged. */
  feeLabel: string;
  /** Deposit plus booking fee. */
  clientPaysCents: number;
  /** Still to pay on the day, before that day's booking fee. */
  onDayCents: number;
  /** The fee the artist's plan takes from the deposit. Zero on Pro and Studio. */
  artistFeeCents: number;
  artistFeeLabel: string;
  /** What reaches the artist from the deposit. */
  artistKeepsCents: number;
}

/**
 * What a client pays today to hold one sitting, by the shared rules the server charges with
 * (shared/fees). `pct` is the percentage already resolved for the artist's plan.
 */
export function depositExample(
  pct: number,
  tier: PaymentTier,
  priceCents: number = EXAMPLE_SITTING_CENTS
): DepositExample {
  const split = calculateBookingPaymentSplit(priceCents, pct, tier, 1);
  const fees = split.depositFees;
  const config = PAYMENT_TIERS[tier];
  const atMinimum =
    fees.platformFeeCents === MIN_PLATFORM_FEE_CENTS &&
    roundCents(split.totalDepositCents * config.platformFeeRate) <
      MIN_PLATFORM_FEE_CENTS;
  return {
    pct,
    depositCents: split.totalDepositCents,
    feeCents: fees.platformFeeCents,
    feeLabel: atMinimum
      ? `Booking fee, ${formatAudShort(MIN_PLATFORM_FEE_CENTS)} minimum`
      : `Booking fee, ${percentWords(config.platformFeeRate)}`,
    clientPaysCents: fees.clientTotalCents,
    onDayCents: split.balancePerSittingCents,
    artistFeeCents: fees.artistFeeCents,
    artistFeeLabel: `Tattoi fee on your plan, ${percentWords(config.artistFeeRate)}`,
    artistKeepsCents: fees.artistPayoutCents,
  };
}
