import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@shared/support";
import { useRef, useState, type KeyboardEvent } from "react";
import { trpc } from "@/lib/trpc";
import { isNativeApp } from "@/lib/platform";
import { usePractice } from "@/features/practice/PracticeContext";
import {
  PAYMENT_TIERS,
  resolvePaymentTier,
  type PaymentTier,
} from "@shared/fees";
import { SubscriptionCheckoutSheet } from "../../pages/SubscriptionCheckout";
import { Button, Card, StatusChip, StatusLine } from "../controls";
import { FillBar, snapToStep } from "../FillBar";
import { Icon } from "../icons";
import { toast, undoPill } from "../Toast";
import { readableError } from "../useConfirmed";
import { formatAud, formatAudShort } from "../money";
import { useArtistZone } from "../home/useArtistZone";
import { fmtDate } from "../home/zoneTime";
import { CROSSOVER_CENTS, PLAN_IDS, planCosts, planLabel } from "./moneyData";

/** What each plan includes, in the words the plan pages use. */
export const PLAN_FEATURES: Record<PaymentTier, readonly string[]> = {
  free: [
    "Calendar, bookings and client messaging",
    "Deposits and client records",
    `${PAYMENT_TIERS.free.defaultDepositPercent}% deposit`,
    `${PAYMENT_TIERS.free.artistFeeRate * 100}% artist fee`,
  ],
  pro: [
    "Everything in Free",
    "No artist fee on new payments",
    "Choose your deposit percentage",
  ],
  top: [
    "Pro benefits for up to 10 active artists",
    "Shared studio schedule",
    "Team invitations and access controls",
    "Your clients stay yours",
  ],
};

const LINES: Record<PaymentTier, string> = {
  free: `${PAYMENT_TIERS.free.artistFeeRate * 100}% of each payment, deposit fixed at ${PAYMENT_TIERS.free.defaultDepositPercent}%`,
  pro: "No artist fee, you set your own deposit",
  top: "No artist fee, for up to 10 artists",
};
const MAX = 2000000;
const STEP = 5000;

interface Status {
  tier: string;
  tierLabel: string;
  renewalDate?: string | null;
  cancelAtPeriodEnd?: boolean;
  stripeSubscriptionId?: string | null;
}

/**
 * Switches the artist's own Pro renewal: to Free at the end of the paid month (with an Undo pill), or back
 * to Pro. Pro with no live subscription asks for the paid checkout instead. Nothing is charged or refunded
 * here. Mounted only where a switch is offered, so the card reads the same everywhere else.
 */
function PlanSwitch({
  to,
  label,
  busyLabel,
  kind,
  big,
  disabled,
  onChanged,
  onCheckout,
}: {
  to: "free" | "pro";
  label: string;
  busyLabel: string;
  kind?: "primary" | "white" | "quiet";
  big?: boolean;
  disabled?: boolean;
  /** Read the plan again: the tier itself follows Stripe's confirmation. */
  onChanged: () => void;
  /** There is no live subscription: open the paid checkout. */
  onCheckout?: () => void;
}) {
  const practice = usePractice();
  const change = trpc.billing.changeArtistPlan.useMutation();
  const { zone } = useArtistZone();
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setError(null);
    if (practice) {
      await practice.simulate(
        to === "free" ? "Switch to Free preview" : "Keep Pro preview"
      );
      return;
    }
    try {
      const r = await change.mutateAsync({ to });
      if ("checkout" in r) {
        onCheckout?.();
        return;
      }
      onChanged();
      if (to === "pro") {
        toast("Pro renews as before", { tone: "paid" });
        return;
      }
      const ends = r.endsAt
        ? fmtDate(new Date(r.endsAt).getTime(), zone)
        : null;
      undoPill(
        ends ? `Pro until ${ends}, then Free` : "Free starts after this month",
        () => {
          // a real Undo: the renewal is switched back on at Stripe
          change
            .mutateAsync({ to: "pro" })
            .then(onChanged, e =>
              toast(readableError(e), { tone: "attention", ms: 5000 })
            );
        },
        { undone: "Keeping Pro" }
      );
    } catch (e) {
      setError(readableError(e));
    }
  };
  return (
    <>
      <Button
        kind={kind}
        big={big}
        disabled={disabled || change.isPending}
        onClick={() => void run()}
      >
        {change.isPending ? busyLabel : label}
      </Button>
      {error ? (
        <p className="tf-money-plan-hint" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

/**
 * The plan card, for Money, Settings and the plan page. On the web: drag a month of takings (it opens on
 * the last 30 days) and each plan's cost follows, the cheapest is marked and A$4,950, where Pro pays for
 * itself, is ticked on the bar. Choosing Pro opens the paid Stripe checkout; nothing switches until it is
 * paid. Choosing Free on Pro ends the renewal at the end of the paid month, with an Undo. In the native app it shows the current plan only: no prices, costs or way to change plan.
 */
export function PlanCard({ heading = true }: { heading?: boolean }) {
  return isNativeApp() ? (
    <NativePlanCard heading={heading} />
  ) : (
    <WebPlanCard heading={heading} />
  );
}

function renewal(s: Status, zone: string) {
  return s.renewalDate
    ? `${s.cancelAtPeriodEnd ? "Access ends" : "Renews"} ${fmtDate(new Date(s.renewalDate).getTime(), zone)}`
    : null;
}

function NativePlanCard({ heading }: { heading: boolean }) {
  const { zone } = useArtistZone();
  const status = trpc.billing.subscriptionStatus.useQuery();
  const s = status.data as Status | undefined;
  if (status.error)
    return (
      <Card className="tf-money-plan">
        <p className="tf-sub" role="alert">
          Could not load your plan.
        </p>
        <Button small onClick={() => void status.refetch()}>
          Try again
        </Button>
      </Card>
    );
  if (!s)
    return (
      <Card className="tf-money-plan">
        <p className="tf-sub" role="status">
          Loading your plan
        </p>
      </Card>
    );
  const tier = resolvePaymentTier(s.tier);
  return (
    <Card className="tf-money-plan">
      {/* with a heading it reads as the web card does, so the Settings chip "Your plan" lands on "Your plan" */}
      <div className="tf-money-plan-head">
        {heading ? (
          <>
            <h2 className="tf-h">Your plan</h2>
            <StatusChip tone="paid">{s.tierLabel}</StatusChip>
          </>
        ) : (
          <>
            <b>{s.tierLabel}</b>
            <StatusChip tone="paid">Current plan</StatusChip>
          </>
        )}
      </div>
      {renewal(s, zone) ? <p className="tf-sub">{renewal(s, zone)}</p> : null}
      <ul className="tf-money-plan-features">
        {PLAN_FEATURES[tier].map(f => (
          <li key={f}>
            <Icon name="check" size={16} />
            {f}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function WebPlanCard({ heading }: { heading: boolean }) {
  const practice = usePractice();
  const { zone, ready } = useArtistZone();
  const [secret, setSecret] = useState<string | null>(null);
  // while a checkout is open, the webhook that switches the plan may take a while: keep asking
  const status = trpc.billing.subscriptionStatus.useQuery(undefined, {
    refetchInterval: secret ? 5000 : false,
  });
  const earnings = trpc.payouts.earningsBreakdown.useQuery(
    { period: "30d", timeZone: zone },
    { enabled: ready }
  );
  const offer = trpc.billing.artistOffer.useQuery();
  const checkout = trpc.billing.createArtistCheckoutSession.useMutation({
    onSuccess: data => setSecret(data.clientSecret),
  });
  const portal = trpc.billing.createArtistPortalSession.useMutation({
    onSuccess: data =>
      practice
        ? practice.simulate("Billing portal preview")
        : window.location.assign(data.url),
  });
  const [takings, setTakings] = useState<number | null>(null);
  const [pick, setPick] = useState<PaymentTier | null>(null);
  const rows = useRef<Partial<Record<PaymentTier, HTMLButtonElement | null>>>(
    {}
  );
  const s = status.data as Status | undefined;

  if (status.error)
    return (
      <Card className="tf-money-plan">
        <p className="tf-sub" role="alert">
          Could not load your plan.
        </p>
        <Button small onClick={() => void status.refetch()}>
          Try again
        </Button>
      </Card>
    );
  if (!s)
    return (
      <Card className="tf-money-plan">
        <p className="tf-sub" role="status">
          Loading your plan
        </p>
      </Card>
    );

  const current = resolvePaymentTier(s.tier);
  // what clients paid in the last 30 days, before fees (cash is not counted)
  const actual = earnings.data?.grossCents ?? null;
  // the bar moves in A$50 steps, so the costs are for the amount the bar shows, and whole dollars
  const shown = snapToStep(takings ?? actual ?? 0, 0, MAX, STEP);
  const costs = planCosts(shown);
  const chosen = pick ?? current;
  const most = Math.max(costs.free, costs.pro, costs.top) || 1;
  const t = formatAudShort(Math.round(shown / 100) * 100);
  const busy = checkout.isPending || portal.isPending;
  const refresh = () => void status.refetch();
  // the artist's own Pro, set to end: one tap keeps it
  const keepPro =
    current === "pro" && s.stripeSubscriptionId && s.cancelAtPeriodEnd ? (
      <PlanSwitch
        to="pro"
        label="Keep Pro"
        busyLabel="Keeping Pro"
        disabled={busy}
        onChanged={refresh}
        onCheckout={() => checkout.mutate({})}
      />
    ) : null;
  const versus = (other: PaymentTier) => {
    const d = costs[chosen] - costs[other];
    return d === 0
      ? `the same as ${planLabel(other)}`
      : `${formatAudShort(Math.abs(d))} ${d > 0 ? "more" : "less"} than ${planLabel(other)}`;
  };
  const line =
    chosen !== costs.cheapest && chosen !== current
      ? `At ${t} a month, ${planLabel(chosen)} costs ${versus(current)}.`
      : shown === 0
        ? "With nothing coming in, Free costs nothing."
        : costs.free === costs.pro
          ? `At ${t} a month, Free and Pro cost the same. Above it, Pro costs less.`
          : costs.cheapest === "pro"
            ? `At ${t} a month, Pro costs ${formatAudShort(costs.free - costs.pro)} less than Free.`
            : `At ${t} a month, Free costs ${formatAudShort(costs.pro - costs.free)} less than Pro.`;

  const choose = (id: PaymentTier, focus = false) => {
    setPick(id === current ? null : id);
    if (focus) rows.current[id]?.focus();
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    const d: Record<string, number> = {
      ArrowDown: 1,
      ArrowRight: 1,
      ArrowUp: -1,
      ArrowLeft: -1,
    };
    if (!d[e.key]) return;
    e.preventDefault();
    choose(PLAN_IDS[(i + d[e.key] + PLAN_IDS.length) % PLAN_IDS.length], true);
  };

  let action;
  if (chosen === current) {
    action = (
      <>
        <StatusLine tone="paid">
          You are on {planLabel(current)}
          {current === costs.cheapest
            ? ", the plan that costs least here."
            : "."}
        </StatusLine>
        {renewal(s, zone) ? (
          <p className="tf-money-plan-hint">{renewal(s, zone)}</p>
        ) : null}
        {keepPro}
        {s.stripeSubscriptionId ? (
          <Button disabled={busy} onClick={() => portal.mutate()}>
            {portal.isPending ? "Opening billing" : "Manage billing"}
          </Button>
        ) : null}
        {current === "top" ? <Button href="/studio">Open studio</Button> : null}
        <p className="tf-money-plan-hint">
          {current === costs.cheapest
            ? "Tap another plan to see what switching would change."
            : `${planLabel(costs.cheapest)} would cost less at these takings. Tap it to compare.`}
        </p>
      </>
    );
  } else if (chosen === "pro") {
    action =
      current === "top" ? (
        <p className="tf-money-plan-hint">
          Pro’s benefits are included in Studio.
        </p>
      ) : (
        <>
          {s.stripeSubscriptionId ? (
            // an earlier subscription may still be resumed; with none live the checkout opens
            <PlanSwitch
              to="pro"
              label={checkout.isPending ? "Opening checkout" : "Choose Pro"}
              busyLabel="Checking your plan"
              kind="primary"
              big
              disabled={busy || !offer.data}
              onChanged={refresh}
              onCheckout={() => checkout.mutate({})}
            />
          ) : (
            <Button
              kind="primary"
              big
              disabled={busy || !offer.data}
              onClick={() => checkout.mutate({})}
            >
              {checkout.isPending ? "Opening checkout" : "Choose Pro"}
            </Button>
          )}
          <p className="tf-money-plan-hint">
            {offer.isLoading
              ? "Checking Pro’s price with Stripe"
              : !offer.data
                ? "Pro billing is unavailable right now. Try again later."
                : `${formatAudShort(PAYMENT_TIERS.pro.subscriptionPriceCents)} a month, paid at checkout. You stay on ${planLabel(current)} until it is paid; then every new payment reaches you whole.`}
          </p>
        </>
      );
  } else if (chosen === "top") {
    action = (
      <>
        <Button kind="primary" big href="/studio">
          Set up Studio
        </Button>
        <p className="tf-money-plan-hint">
          {formatAudShort(PAYMENT_TIERS.top.subscriptionPriceCents)} a month for
          up to 10 artists, set up and paid from Studio.
        </p>
      </>
    );
  } else {
    action =
      current === "top" ? (
        <>
          <Button href="/studio">Open studio</Button>
          <p className="tf-money-plan-hint">
            Studio membership is changed from Studio.
          </p>
        </>
      ) : s.cancelAtPeriodEnd ? (
        <>
          <p className="tf-money-plan-hint">
            Your {planLabel(current)} renewal is cancelled.
            {s.renewalDate
              ? ` Free starts ${fmtDate(new Date(s.renewalDate).getTime(), zone)}.`
              : ""}
          </p>
          {keepPro}
        </>
      ) : s.stripeSubscriptionId && current === "pro" ? (
        <>
          <PlanSwitch
            to="free"
            label="Switch to Free"
            busyLabel="Switching to Free"
            disabled={busy}
            onChanged={refresh}
          />
          <p className="tf-money-plan-hint">
            {planLabel(current)} stays until the end of the month you paid for,
            then Free starts: a {PAYMENT_TIERS.free.artistFeeRate * 100}% artist
            fee and a {PAYMENT_TIERS.free.defaultDepositPercent}% deposit.
            Nothing is refunded or charged.
          </p>
        </>
      ) : s.stripeSubscriptionId ? (
        <>
          <Button disabled={busy} onClick={() => portal.mutate()}>
            {portal.isPending ? "Opening billing" : "Cancel renewal in billing"}
          </Button>
        </>
      ) : (
        <p className="tf-money-plan-hint">
          Your plan has no billing to manage here. To change it, email{" "}
          <a href={SUPPORT_MAILTO}>{SUPPORT_EMAIL}</a>.
        </p>
      );
  }

  return (
    <Card className="tf-money-plan">
      {heading ? (
        <div className="tf-money-plan-head">
          <h2 className="tf-h">Your plan</h2>
          <StatusChip tone="paid">{planLabel(current)}</StatusChip>
        </div>
      ) : null}
      <p className="tf-sub">
        {actual == null
          ? earnings.error
            ? "Could not load your takings. Drag to see what each plan costs."
            : "Loading your last 30 days"
          : `Clients paid you ${formatAud(actual)} in the last 30 days, before fees. Drag to see what each plan costs you.`}
      </p>
      <div className="tf-money-plan-bar">
        <FillBar
          label="Takings a month"
          hideLabel
          value={shown}
          min={0}
          max={MAX}
          step={STEP}
          format={v => formatAudShort(Math.round(v / 100) * 100)}
          ticks={[{ value: CROSSOVER_CENTS }]}
          onInput={setTakings}
          onChange={setTakings}
        />
        <p
          className="tf-money-plan-cross"
          style={{ ["--at" as string]: `${(CROSSOVER_CENTS / MAX) * 100}%` }}
        >
          <i aria-hidden="true" />
          <span>
            {formatAudShort(CROSSOVER_CENTS)}, where Pro pays for itself
          </span>
        </p>
      </div>
      <div className="tf-money-plan-rows" role="radiogroup" aria-label="Plans">
        {PLAN_IDS.map((id, i) => {
          const best = id === costs.cheapest;
          const on = id === chosen;
          return (
            <button
              key={id}
              ref={el => {
                rows.current[id] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              aria-label={`${planLabel(id)}, ${PAYMENT_TIERS[id].subscriptionPriceCents ? `${formatAudShort(PAYMENT_TIERS[id].subscriptionPriceCents)} a month, ` : ""}${LINES[id]}, ${formatAudShort(costs[id])} a month at these takings${best ? ", costs least" : ""}${id === current ? ", your plan" : ""}`}
              className={[
                "tf-money-plan-row",
                id === current && "is-on",
                on && id !== current && "is-pick",
                best && "is-cheapest",
              ]
                .filter(Boolean)
                .join(" ")}
              onClick={() => choose(id)}
              onKeyDown={e => onKey(e, i)}
            >
              <span className="tf-money-plan-radio" aria-hidden="true">
                <Icon name="check" size={14} />
              </span>
              <span className="tf-money-plan-main">
                <span className="tf-money-plan-name">
                  <b>{planLabel(id)}</b>
                  {id === current ? (
                    <span className="tf-money-plan-tag">Your plan</span>
                  ) : null}
                  {best ? (
                    <span className="tf-money-plan-least">Costs least</span>
                  ) : null}
                </span>
                <span className="tf-money-plan-sub">{LINES[id]}</span>
                <span className="tf-money-plan-meter" aria-hidden="true">
                  <i
                    style={{
                      width: `${Math.max(costs[id] ? 3 : 0, (costs[id] / most) * 100)}%`,
                    }}
                  />
                </span>
              </span>
              <span className="tf-money-plan-price">
                <b className="tf-money-plan-cost tf-num">
                  {formatAudShort(costs[id])}
                </b>
                <span>a month</span>
              </span>
            </button>
          );
        })}
      </div>
      <p className="tf-money-plan-line" aria-live="polite">
        {line}
      </p>
      <div className="tf-money-plan-action">
        {action}
        {checkout.error || portal.error ? (
          <p className="tf-money-plan-hint" role="alert">
            {readableError(checkout.error || portal.error)}
          </p>
        ) : null}
      </div>
      {secret ? (
        <SubscriptionCheckoutSheet
          clientSecret={secret}
          name="Pro"
          active={current === "pro"}
          onClose={() => setSecret(null)}
          onRefresh={() => void status.refetch()}
        />
      ) : null}
    </Card>
  );
}
