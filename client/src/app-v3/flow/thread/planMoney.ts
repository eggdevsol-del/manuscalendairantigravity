import type { ProposalMoney } from "../money";

/** The figures of a saved quote, exactly as the server stored them (sessionPlans.create). */
export interface SavedPlan {
  totalEstimateCents: number;
  depositTotalCents: number;
  platformFeeCents: number | null;
  items: ReadonlyArray<{
    durationMinutes: number;
    estimateCents: number;
    depositCents: number;
  }>;
}

/**
 * A saved quote as the proposal drawing needs it, or null when the drawing would not tell the truth:
 * the drawing shows one length and one price per sitting, so a quote whose sittings differ is drawn
 * as a list instead. Nothing is worked out again here: the total, the deposit and the booking fee are
 * the server's own figures, and what is paid today is deposit plus booking fee, as accept charges.
 * The fee on each later balance depends on the artist's plan, which a client cannot read, so the
 * drawing leaves that line out (onDayCents 0); the pay sheet shows it when the balance is due.
 */
export function savedPlanMoney(
  plan: SavedPlan
): { money: ProposalMoney; minutes: number } | null {
  const items = plan.items;
  if (!items.length) return null;
  const first = items[0];
  const uniform = items.every(
    i =>
      i.durationMinutes === first.durationMinutes &&
      i.estimateCents === first.estimateCents &&
      i.depositCents === first.depositCents
  );
  if (!uniform || plan.totalEstimateCents <= 0) return null;
  const fee = plan.platformFeeCents ?? 0;
  return {
    minutes: first.durationMinutes,
    money: {
      totalCents: plan.totalEstimateCents,
      eachCents: first.estimateCents,
      depositCents: plan.depositTotalCents,
      feeCents: fee,
      payTodayCents: plan.depositTotalCents + fee,
      pct: Math.round((plan.depositTotalCents / plan.totalEstimateCents) * 100),
      onDayCents: 0,
      onDayFeeCents: 0,
    },
  };
}
