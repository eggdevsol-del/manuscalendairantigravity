import { useMemo, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { PAYMENT_TIERS, resolvePaymentTier } from "@shared/fees";
import { MoneyRiver } from "../../design/MoneyRiver";
import { useNow } from "../../design/LockParts";
import { FlowScreen, TopBar } from "../FlowScreen";
import { AvatarOrb } from "../Ring";
import { Button, Card, Row, SectionLabel, StatusDot } from "../controls";
import { Figure, Money } from "../Figure";
import { Icon } from "../icons";
import { formatAud, formatAudShort } from "../money";
import {
  fmtDate,
  fmtDay,
  fmtTime,
  plural,
  readCalendar,
  toCollect,
  type HomeSitting,
} from "../home/homeData";
import { openSitting } from "../sitting";
import {
  bookedAheadCents,
  daysBack,
  mondayOf,
  moneyWeeks,
  planFeeWords,
  planLabel,
  readPayments,
  weekSpoken,
  weekWords,
  WEEKS_AHEAD,
  type MoneyWeek,
  type PaymentView,
} from "./moneyData";
import { Amount, PaymentList, PaymentSheet } from "./Payments";
import { PlanCard } from "./PlanCard";
import { StillToCollect } from "./StillToCollect";
import "./money.css";

/* Enough payments for the eight weeks of most artists. Each call also lists as many Stripe payouts, so
   Money keeps it smaller than Payment history's 100. */
const HISTORY_LIMIT = 40;
const SHOWN = 6;
const WEEK_LIMIT = 4;
/** How far back finished sittings are looked at for what is still to collect. */
const OWED_DAYS = 180;

type Payout = {
  connected?: boolean;
  error?: string;
  availableAmountCents?: number;
  pendingAmountCents?: number;
  nextPayoutAmountCents?: number | null;
  nextPayoutArrivalDate?: string | null;
};

function SittingRow({ s, now }: { s: HomeSitting; now: number }) {
  const late = s.end < now;
  const day = fmtDay(s.start, now);
  const what =
    s.total > 1 ? `${s.service}, ${s.index} of ${s.total}` : s.service;
  const when = late
    ? "Ready to finish"
    : `${day}${day === "Today" || day === "Tomorrow" ? " " : ", "}${fmtTime(s.start)}`;
  return (
    <Row
      lead={<AvatarOrb name={s.name} size={44} />}
      title={s.name}
      sub={what}
      trail={
        <Amount
          text={formatAud(s.remainingCents)}
          tone={late ? "waiting" : null}
          sub={when}
        />
      }
      label={`${s.name}, ${what}, ${formatAud(s.remainingCents)} still to pay, ${late ? "ready to finish" : when}`}
      onClick={() =>
        openSitting({
          appointmentId: s.id,
          conversationId: s.conversationId ?? undefined,
        })
      }
    />
  );
}

function Fact({
  label,
  value,
  sub,
  spoken,
  wrap = false,
}: {
  label: string;
  value: ReactNode;
  sub: ReactNode;
  /** The whole fact in words, when the visible words are shortened. */
  spoken?: string;
  /** The line under the figure may take two lines. */
  wrap?: boolean;
}) {
  return (
    <div
      className={wrap ? "tf-money-fact is-wrap" : "tf-money-fact"}
      role={spoken ? "group" : undefined}
      aria-label={spoken}
    >
      <span className="tf-money-fact-label">{label}</span>
      <b className="tf-money-fact-value tf-num">{value}</b>
      <span className="tf-money-fact-sub">{sub}</span>
    </div>
  );
}

/**
 * Stripe's balance when a bank is connected; with none, what the ledger holds unpaid. While it loads,
 * or when Stripe does not answer, it says so instead of showing a figure under the wrong label.
 */
function PayoutFact({
  query,
  ledgerCents,
  cashLeftOut,
  payout,
}: {
  query: {
    data?: unknown;
    isLoading: boolean;
    error: unknown;
    refetch: () => unknown;
  };
  ledgerCents: number;
  cashLeftOut: boolean;
  payout: { amountCents: number; arrival: number } | null;
}) {
  const b = query.data as Payout | undefined;
  if (query.isLoading)
    return <Fact label="Ready to pay out" value="–" sub="Loading" />;
  if (query.error || !b || b.error)
    return (
      <Fact
        label="Ready to pay out"
        value="–"
        wrap
        sub={
          <>
            <span>Stripe did not answer. </span>
            <button
              type="button"
              className="tf-money-fact-link"
              onClick={() => void query.refetch()}
            >
              Try again
            </button>
          </>
        }
      />
    );
  if (!b.connected)
    return (
      <Fact
        label="Not paid out yet"
        value={<Money cents={ledgerCents} short format={formatAud} />}
        wrap={cashLeftOut}
        sub={
          <>
            {cashLeftOut ? <span>Cash not included. </span> : null}
            <Link href="/bank-payouts" className="tf-money-fact-link">
              Connect bank
            </Link>
          </>
        }
      />
    );
  return (
    <Fact
      label="Ready to pay out"
      value={
        <Money cents={b.availableAmountCents ?? 0} short format={formatAud} />
      }
      sub={
        payout ? (
          <>
            <StatusDot tone="paid" />
            Next {fmtDate(payout.arrival)}
          </>
        ) : b.pendingAmountCents ? (
          <>
            <StatusDot tone="waiting" />
            {formatAudShort(b.pendingAmountCents)} pending
          </>
        ) : (
          "Nothing waiting"
        )
      }
    />
  );
}

export function MoneyScreen() {
  const { user } = useAuth();
  const now = useNow();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const monday = mondayOf(now);
  const day0 = daysBack(now, 0);
  const ahead = useMemo(
    () => ({
      start: new Date(monday),
      end: new Date(monday + (WEEKS_AHEAD + 1) * 7 * 86400000),
    }),
    [monday]
  );
  const past = useMemo(
    () => ({
      start: new Date(daysBack(day0, OWED_DAYS)),
      end: new Date(monday),
    }),
    [day0, monday]
  );
  const daily = trpc.payouts.earningsBreakdown.useQuery({
    period: "90d",
    timeZone: zone,
  });
  const balance = trpc.payouts.nextPayout.useQuery();
  const history = trpc.payouts.payoutHistory.useQuery({ limit: HISTORY_LIMIT });
  const status = trpc.billing.subscriptionStatus.useQuery();
  const calendar = trpc.appointments.getArtistCalendar.useQuery(
    { artistId: user?.id ?? "", startDate: ahead.start, endDate: ahead.end },
    { enabled: !!user?.id }
  );
  const before = trpc.appointments.getArtistCalendar.useQuery(
    { artistId: user?.id ?? "", startDate: past.start, endDate: past.end },
    { enabled: !!user?.id }
  );
  const [week, setWeek] = useState(0);
  const [openWeek, setOpenWeek] = useState(false);
  const [more, setMore] = useState(false);
  const [payment, setPayment] = useState<PaymentView | null>(null);
  // cash waiting on its Undo: left out of every figure on the screen at once
  const [hidden, setHidden] = useState<Set<number>>(new Set());

  const tier = resolvePaymentTier(status.data?.tier);
  // booked figures are net of the plan fee, so they wait for the plan rather than guess Free
  const known = !!status.data;
  const planWait = status.error ? "Could not read your plan" : "Loading";
  const sittings = useMemo(() => {
    const seen = new Map<number, HomeSitting>();
    for (const rows of [before.data, calendar.data])
      for (const s of readCalendar((rows ?? []) as never[]).sittings)
        seen.set(s.id, s);
    return [...seen.values()];
  }, [before.data, calendar.data]);
  const upcoming = useMemo(
    () => readCalendar((calendar.data ?? []) as never[]).sittings,
    [calendar.data]
  );
  const h = history.data as
    | { entries?: unknown[]; error?: string; hasMore?: boolean }
    | undefined;
  const payments = useMemo(
    () => readPayments((h?.entries ?? []) as never[]),
    [h?.entries]
  );
  // the list holds the newest HISTORY_LIMIT payments; an older week may be cut short
  const oldest =
    (h?.entries?.length ?? 0) >= HISTORY_LIMIT && payments.length
      ? payments[payments.length - 1].at
      : null;
  const weeks = moneyWeeks({
    daily: daily.data?.daily ?? [],
    sittings: upcoming,
    payments,
    tier,
    now,
  });
  const chosen = weeks.find(w => w.offset === week) ?? weeks[WEEKS_AHEAD];
  const b = balance.data as Payout | undefined;
  const live = b && !b.error ? b : null;
  const payout =
    live?.connected && live.nextPayoutAmountCents && live.nextPayoutArrivalDate
      ? {
          amountCents: live.nextPayoutAmountCents,
          arrival: new Date(live.nextPayoutArrivalDate).getTime(),
        }
      : null;
  const partial = oldest != null && oldest > chosen.start;
  const words = weekWords(chosen, { tier, payout, partial, now });
  const usesBooked =
    chosen.offset > 0 ||
    (chosen.offset === 0 && !payout && !!chosen.bookedCents);
  const collect = toCollect(sittings);
  const owed = collect.list.filter(s => !hidden.has(s.id));
  const owedCents = owed.reduce((sum, s) => sum + s.remainingCents, 0);
  const owedLoading = before.isLoading || calendar.isLoading;
  const owedError = !!(before.error || calendar.error);
  const aheadCents = bookedAheadCents(upcoming, now, tier);
  const feeRate = PAYMENT_TIERS[tier].artistFeeRate;
  const aheadTo = fmtDate(weeks[weeks.length - 1].end - 86400000).slice(4);
  const loading = daily.isLoading || calendar.isLoading || status.isLoading;
  const failed = daily.error || calendar.error || before.error || status.error;
  // with no bank connected the server adds up every unpaid ledger row, cash and bank transfers
  // included; those are already with the artist, so the ones listed here are taken off
  const offPlatformCents = payments
    .filter(p => p.offPlatform && !p.isRefund && p.payoutStatus === "pending")
    .reduce((sum, p) => sum + p.netCents, 0);

  const refresh = () => {
    void status.refetch();
    void calendar.refetch();
    void before.refetch();
    void history.refetch();
    void balance.refetch();
    void daily.refetch();
  };

  return (
    <FlowScreen name="money" tourTitle="Money">
      <TopBar back="/dashboard" title="Money" align="left" titleAs="h2" />
      <div className="tf-money-head">
        <p className="tf-over">{words.over}</p>
        <Figure
          as="h1"
          long={formatAudShort(words.cents).length > 9}
          caption={
            loading
              ? "Loading your money"
              : !known && usesBooked
                ? `${planWait}, so booked money is not shown yet`
                : words.caption
          }
        >
          {!known && chosen.offset > 0 ? (
            "–"
          ) : (
            <Money cents={words.cents} short format={formatAud} />
          )}
        </Figure>
      </div>
      {failed ? (
        <Card className="tf-money-card" role="alert">
          <p className="tf-sub">Could not load all of your money.</p>
          <Button small onClick={refresh}>
            Try again
          </Button>
        </Card>
      ) : null}
      <MoneyRiver
        weeks={weeks.map(w => {
          const v = known ? w : { ...w, bookedCents: 0 };
          return {
            offset: v.offset,
            start: v.start,
            earnedCents: v.earnedCents,
            bookedCents: v.bookedCents,
            spoken: weekSpoken(v),
          };
        })}
        value={week}
        onChange={off => {
          setWeek(off);
          setOpenWeek(false);
        }}
      />
      <div className="tf-money-legend">
        <span className="tf-money-key">
          <i className="tf-money-key-solid" aria-hidden="true" />
          Earned
        </span>
        <span className="tf-money-key">
          <i className="tf-money-key-hatch" aria-hidden="true" />
          Booked
        </span>
        <span className="tf-grow" />
        {week !== 0 ? (
          <Button
            small
            onClick={() => {
              setWeek(0);
              setOpenWeek(false);
            }}
          >
            This week
          </Button>
        ) : null}
      </div>

      <Card
        className="tf-money-facts"
        role="group"
        aria-label="Money at a glance"
      >
        <PayoutFact
          query={balance}
          ledgerCents={
            b && !b.connected && !b.error
              ? Math.max(0, (b.pendingAmountCents ?? 0) - offPlatformCents)
              : 0
          }
          cashLeftOut={offPlatformCents > 0}
          payout={payout}
        />
        {owedError ? (
          <Fact label="Still to collect" value="–" sub="Could not check" wrap />
        ) : owedLoading ? (
          <Fact label="Still to collect" value="–" sub="Loading" />
        ) : (
          <Fact
            label="Still to collect"
            value={<Money cents={owedCents} short format={formatAud} />}
            sub={
              owed.length ? (
                <>
                  <StatusDot tone="waiting" />
                  {plural(
                    new Set(owed.map(s => s.clientId ?? s.name)).size,
                    "client"
                  )}
                </>
              ) : (
                <>
                  <StatusDot tone="paid" />
                  All paid
                </>
              )
            }
          />
        )}
        {known ? (
          <Fact
            label="Booked ahead"
            value={<Money cents={aheadCents} short format={formatAud} />}
            spoken={`Booked ahead, ${formatAud(aheadCents)} ${planFeeWords(tier)}, to ${aheadTo}`}
            wrap={feeRate > 0}
            sub={
              <>
                <i className="tf-money-key-hatch" aria-hidden="true" />
                {feeRate > 0 ? `after fees, to ${aheadTo}` : `to ${aheadTo}`}
              </>
            }
          />
        ) : (
          <Fact
            label="Booked ahead"
            value="–"
            sub={status.error ? "Plan not read" : "Loading"}
          />
        )}
      </Card>

      <WeekSection
        w={chosen}
        now={now}
        tier={tier}
        open={openWeek}
        onToggle={() => setOpenWeek(v => !v)}
        onPayment={setPayment}
        partial={partial}
        known={known}
      />

      <section className="tf-money-section">
        <StillToCollect
          owed={collect.list}
          now={now}
          onChanged={refresh}
          hidden={hidden}
          setHidden={setHidden}
          loading={owedLoading}
          error={owedError}
          onRetry={() => {
            void before.refetch();
            void calendar.refetch();
          }}
        />
      </section>

      <section className="tf-money-section">
        <SectionLabel>Recent payments</SectionLabel>
        <Card className="tf-money-card">
          {history.isLoading ? (
            <p className="tf-sub" role="status">
              Loading your payments
            </p>
          ) : history.error || h?.error ? (
            <div className="tf-money-empty" role="alert">
              <p className="tf-sub">Could not load your payments.</p>
              <Button small onClick={() => void history.refetch()}>
                Try again
              </Button>
            </div>
          ) : !payments.length ? (
            <p className="tf-sub">
              No payments yet. The first deposit shows up here.
            </p>
          ) : (
            <PaymentList
              payments={more ? payments : payments.slice(0, SHOWN)}
              now={now}
              onOpen={setPayment}
            />
          )}
          {payments.length > SHOWN ? (
            <div className="tf-money-more">
              <Button kind="quiet" small onClick={() => setMore(v => !v)}>
                {more ? "Show fewer" : "Show more"}
              </Button>
            </div>
          ) : null}
        </Card>
      </section>

      <section className="tf-money-section">
        <SectionLabel
          trail={
            known
              ? `${planLabel(tier)}, ${feeRate ? `${feeRate * 100}% plan fee` : "no plan fee"}`
              : null
          }
        >
          Your plan
        </SectionLabel>
        <PlanCard heading={false} />
      </section>

      <section className="tf-money-section">
        <SectionLabel>Payouts</SectionLabel>
        <Card className="tf-money-card tf-money-links">
          <Row
            lead={
              <span className="tf-money-ico">
                <Icon name="wallet" size={20} />
              </span>
            }
            title="Bank and payouts"
            sub="Bank account and payout days"
            chevron
            href="/bank-payouts"
          />
          <Row
            lead={
              <span className="tf-money-ico">
                <Icon name="money" size={20} />
              </span>
            }
            title="Payment history"
            sub="All payments and bank transfers"
            chevron
            href="/payout-history"
          />
        </Card>
      </section>

      <PaymentSheet payment={payment} onClose={() => setPayment(null)} />
    </FlowScreen>
  );
}

function WeekSection({
  w,
  now,
  tier,
  open,
  onToggle,
  onPayment,
  partial,
  known,
}: {
  w: MoneyWeek;
  now: number;
  tier: ReturnType<typeof resolvePaymentTier>;
  open: boolean;
  onToggle: () => void;
  onPayment: (p: PaymentView) => void;
  partial: boolean;
  /** The plan is read, so booked money after its fee can be shown. */
  known: boolean;
}) {
  const showAll = (count: number) =>
    count > WEEK_LIMIT ? (
      <div className="tf-money-more">
        <Button kind="quiet" small onClick={onToggle}>
          {open ? "Show fewer" : `Show all ${count}`}
        </Button>
      </div>
    ) : null;
  if (w.offset < 0) {
    const fee = w.payments.reduce(
      (sum, p) => sum + (p.isRefund ? -p.planFeeCents : p.planFeeCents),
      0
    );
    return (
      <section className="tf-money-section">
        <SectionLabel
          trail={
            w.payments.length ? plural(w.payments.length, "payment") : null
          }
        >
          {`Paid in, ${w.label.charAt(0).toLowerCase()}${w.label.slice(1)}`}
        </SectionLabel>
        <Card className="tf-money-card">
          {!w.payments.length ? (
            <p className="tf-sub">
              {partial
                ? `This week is older than the ${HISTORY_LIMIT} payments listed here. Payment history has the rest.`
                : "Nothing came in that week."}
            </p>
          ) : (
            <>
              <PaymentList
                payments={open ? w.payments : w.payments.slice(0, WEEK_LIMIT)}
                now={now}
                onOpen={onPayment}
              />
              {showAll(w.payments.length)}
              {partial ? (
                <p className="tf-money-note">
                  Payment history has the full week.
                </p>
              ) : fee > 0 ? (
                <p className="tf-money-note">
                  {formatAud(w.earnedCents)} to you after {formatAud(fee)} in
                  plan fees
                </p>
              ) : null}
            </>
          )}
        </Card>
      </section>
    );
  }
  return (
    <section className="tf-money-section">
      <SectionLabel
        trail={w.coming.length ? `${w.coming.length} booked` : null}
      >
        {w.offset === 0 ? "Still to come this week" : w.label}
      </SectionLabel>
      <Card className="tf-money-card">
        {w.coming.length ? (
          <>
            <div className="tf-money-list">
              {(open ? w.coming : w.coming.slice(0, WEEK_LIMIT)).map(s => (
                <SittingRow key={s.id} s={s} now={now} />
              ))}
            </div>
            {showAll(w.coming.length)}
            {known ? (
              <p className="tf-money-note">
                {formatAud(w.bookedCents)} to you {planFeeWords(tier)}
              </p>
            ) : null}
          </>
        ) : (
          <div className="tf-money-empty">
            <p className="tf-sub">
              {w.offset === 0
                ? "Nothing else is booked this week."
                : "Nothing is booked for this week yet."}
            </p>
            <Button small icon="calendar" href="/calendar">
              Open calendar
            </Button>
          </div>
        )}
      </Card>
    </section>
  );
}
