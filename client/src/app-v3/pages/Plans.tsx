import { trpc } from "@/lib/trpc";
import { PAYMENT_TIERS, MIN_PLATFORM_FEE_CENTS } from "@shared/fees";
import { money } from "@/features/workspace/bookingPresentation";
import {
  ActionLink,
  Feedback,
  Panel,
  Screen,
  Section,
  Status,
} from "../design/primitives";
import { isNativeApp } from "@/lib/platform";
import { PLAN_FEATURES, PlanCard } from "../flow/money/PlanCard";
import "../flow/money/money.css";

const PLANS = (["free", "pro", "top"] as const).map(key => ({
  key,
  features: PLAN_FEATURES[key],
}));

/**
 * The native app shows the plan the account already has and nothing else:
 * no prices, no way to subscribe or change plan, and no billing controls.
 */
function NativePlan() {
  const status = trpc.billing.subscriptionStatus.useQuery();
  const included = PLANS.find(plan => plan.key === status.data?.tier);
  return (
    // Titled "Plan" so the plan-comparison page guide, which is written for
    // the website's "Your plan" screen, does not attach to this one.
    <Screen title="Plan" back="/settings">
      <Feedback
        loading={status.isLoading}
        error={status.error}
        onRetry={() => status.refetch()}
      />
      {status.data && (
        <>
          <Panel>
            <div className="v3-inline">
              <h2>{status.data.tierLabel}</h2>
              <Status tone="success">Current plan</Status>
            </div>
            {status.data.renewalDate && (
              <p>
                {status.data.cancelAtPeriodEnd ? "Access ends" : "Renews"}{" "}
                {new Date(status.data.renewalDate).toLocaleDateString("en-AU")}
              </p>
            )}
            {status.data.tier === "top" && (
              <ActionLink href="/studio">Open studio</ActionLink>
            )}
          </Panel>
          {included && (
            <Section title="Included in your plan">
              <Panel>
                <ul className="v3-feature-list">
                  {included.features.map(feature => (
                    <li key={feature}>{feature}</li>
                  ))}
                </ul>
              </Panel>
            </Section>
          )}
        </>
      )}
    </Screen>
  );
}

export default function Plans() {
  return isNativeApp() ? <NativePlan /> : <WebPlans />;
}

/**
 * The plan page on the web: the plan card (drag a month of takings, see each plan's cost, choose Pro
 * through checkout), what each plan includes, and the fees clients pay on every plan.
 */
function WebPlans() {
  return (
    <Screen
      title="Your plan"
      subtitle="Less admin. More time for your work."
      back="/settings"
      wide
    >
      <div className="tf-root">
        <PlanCard heading={false} />
      </div>
      <Section title="What each plan includes">
        <div className="v3-plan-grid">
          {PLANS.map(plan => (
            <Panel key={plan.key}>
              <h2>{PAYMENT_TIERS[plan.key].label}</h2>
              <p>
                <strong className="v3-price">
                  {money(PAYMENT_TIERS[plan.key].subscriptionPriceCents)}
                </strong>{" "}
                AUD / month
              </p>
              <ul className="v3-feature-list">
                {plan.features.map(feature => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
            </Panel>
          ))}
        </div>
      </Section>
      <Section title="Payment fees">
        <p>
          Clients pay a {(PAYMENT_TIERS.free.platformFeeRate * 100).toFixed(1)}%
          platform fee, with a {money(MIN_PLATFORM_FEE_CENTS)} minimum per
          payment, on every plan. Checkout shows the total before payment.
        </p>
        <p className="v3-muted">
          Free’s artist fee is deducted when payment is collected, before bank
          payout. Upgrading applies to new payments and does not refund past
          fees. Monthly subscriptions renew until cancelled. Studio covers up to
          10 active artists, including its owner.
        </p>
      </Section>
    </Screen>
  );
}
