/**
 * The fees as people read them, worked out from shared/fees.ts so the words cannot drift from what is
 * charged. One name each: the Booking fee (the buyer pays it on top), the Artist fee (Free plan) and
 * the Supplier fee.
 */
import { MIN_PLATFORM_FEE_CENTS, PAYMENT_TIERS } from "./fees";

/** 0.034 -> "3.4%" */
export const percentText = (rate: number): string =>
  `${Number((rate * 100).toFixed(2))}%`;
/** 9900 -> "$99", 550 -> "$5.50" */
export const dollarsText = (cents: number): string =>
  `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

export const BOOKING_FEE_PERCENT = percentText(
  PAYMENT_TIERS.free.platformFeeRate
);
/** In the currency of the sale: A$5, or NZ$5 in a shop that charges New Zealand dollars. */
export const BOOKING_FEE_MINIMUM = dollarsText(MIN_PLATFORM_FEE_CENTS);
export const FREE_ARTIST_FEE_PERCENT = percentText(
  PAYMENT_TIERS.free.artistFeeRate
);
/** A supplier's own store is charged as the Free plan is (storeSeller in server/routers/storefront.ts). */
export const SUPPLIER_FEE_PERCENT = percentText(
  PAYMENT_TIERS.free.artistFeeRate
);
export const PRO_PRICE = dollarsText(PAYMENT_TIERS.pro.subscriptionPriceCents);
export const STUDIO_PRICE = dollarsText(
  PAYMENT_TIERS.top.subscriptionPriceCents
);
