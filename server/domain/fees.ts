// Keep existing server imports stable; the pure pricing contract is shared with checkout UI.
export * from "../../shared/fees";
import { TRPCError } from "@trpc/server";
import { PAYMENT_TIERS, roundCents, type PaymentTier } from "../../shared/fees";

/**
 * On a plan that fixes the deposit (Free), every sitting's deposit must be exactly the plan's share of
 * its own estimate, rounded with the same roundCents the quote screens use. Checked on what the artist
 * sent, before any offer discount. Plans that let the artist choose are not limited here.
 */
export function requireTierDeposit(
  tier: PaymentTier,
  sessions: readonly { estimateCents: number; depositCents: number }[]
): void {
  const config = PAYMENT_TIERS[tier] ?? PAYMENT_TIERS.free;
  if (config.depositCustomisable) return;
  const pct = config.defaultDepositPercent;
  if (
    sessions.some(
      session =>
        session.depositCents !==
        roundCents((session.estimateCents * pct) / 100)
    )
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Free plan deposits are ${pct}% of each sitting's estimate.`,
    });
}
