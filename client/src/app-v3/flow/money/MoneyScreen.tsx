import { useMemo, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePractice } from "@/features/practice/PracticeContext";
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
  owedSince,
  plural,
  readCalendar,
  toCollect,
  type HomeSitting,
} from "../home/homeData";
import { useArtistZone } from "../home/useArtistZone";
import { dayStart, fmtDate, fmtDay, fmtTime } from "../home/zoneTime";
import { openSitting } from "../sitting";
import {
  bookedAheadCents,
  historyRange,
  mergeEntryPages,
  mondayOf,
  moneyWeeks,
  planFeeWords,
  planLabel,
  payoutDay,
  readPayments,
  quotesWaiting,
  type BoardItem,
  weekSpoken,
  weekWords,
  WEEKS_AHEAD,
  type MoneyWeek,
  type PaymentView,
} from "./moneyData";
import { Amount, PaymentList, PaymentSheet } from "./Payments";
import { payoutMoney, payoutShort } from "./payoutMoney";
import { PlanCard } from "./PlanCard";
import { StillToCollect } from "./StillToCollect";
import "./money.css";

/* Payments are read a page at a time from the ledger for the weeks the river shows (no Stripe call);
   Show more reads the next, older page. */
const PAGE = 50;
/* Practice sample data answers the older payment list only, so practice reads this many from it. */
const PRACTICE_LIMIT = 40;
const SHOWN = 6;
const WEEK_LIMIT = 4;

type Payout = {
  connected?: boolean;
  error?: string;
  availableAmountCents?: number;
  pendingAmountCents?: number;
  nextPayoutAmountCents?: number | null;
  nextPayoutArrivalDate?: string | null;
  /** What Stripe holds and pays out in, from the artist's bank account ("nzd" in New Zealand). */
  currency?: string | null;
};

function SittingRow({
  s,
  now,
  zone,
}: {
  s: HomeSitting;
  now: number;
  zone: string;
}) {
  const late = s.end < now;
  const day = fmtDay(s.start, now, zone);
  const what =
    s.total > 1 ? `${s.service}, ${s.index} of ${s.total}` : s.service;
  const when = late
    ? "Ready to finish"
    : `${day}${day === "Today" || day === "Tomorrow" ? " " : ", "}${fmtTime(s.start, zone)}`;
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
  zone,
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
  zone: string;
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
        <Money
          cents={b.availableAmountCents ?? 0}
          short
          format={cents => payoutMoney(cents, b.currency)}
        />
      }
      sub={
        payout ? (
          <>
            <StatusDot tone="paid" />
            Next {fmtDate(payout.arrival, zone)}
          </>
        ) : b.pendingAmountCents ? (
          <>
            <StatusDot tone="waiting" />
            {payoutShort(b.pendingAmountCents, b.currency)} pending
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
  // weeks, days and times are the artist's own; nothing is asked for or shown until their zone is known
  const { zone, ready } = useArtistZone();
  const monday = mondayOf(now, zone);
  const reach = owedSince(now, zone);
  const ahead = useMemo(
    () => ({
      start: new Date(monday),
      end: new Date(dayStart(monday, zone, (WEEKS_AHEAD + 1) * 7)),
    }),
    [monday, zone]
  );
  const past = useMemo(
    () => ({
      start: new Date(reach),
      end: new Date(monday),
    }),
    [reach, monday]
  );
  const daily = trpc.payouts.earningsBreakdown.useQuery(
    { period: "90d", timeZone: zone },
    { enabled: ready }
  );
  const balance = trpc.payouts.nextPayout.useQuery();
  const practice = usePractice();
  const range = useMemo(() => historyRange(monday, zone), [monday, zone]);
  const ledger = trpc.payouts.ledgerHistory.useInfiniteQuery(
    { ...range, limit: PAGE },
    {
      enabled: ready && !practice,
      getNextPageParam: last => last.nextCursor ?? undefined,
    }
  );
  const sample = trpc.payouts.payoutHistory.useQuery(
    { limit: PRACTICE_LIMIT },
    { enabled: !!practice }
  );
  const history = practice ? sample : ledger;
  const status = trpc.billing.subscriptionStatus.useQuery();
  // quotes waiting for their deposit: counted beside Booked ahead, never added to it
  const board = trpc.sessionPlans.artistBoard.useQuery(
    { from: ahead.start, to: ahead.end },
    { enabled: ready && !!user?.id }
  );
  const calendar = trpc.appointments.getArtistCalendar.useQuery(
    { artistId: user?.id ?? "", startDate: ahead.start, endDate: ahead.end },
    { enabled: ready && !!user?.id }
  );
  const before = trpc.appointments.getArtistCalendar.useQuery(
    { artistId: user?.id ?? "", startDate: past.start, endDate: past.end },
    { enabled: ready && !!user?.id }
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
  const sampleData = sample.data as
    | { entries?: unknown[]; error?: string }
    | undefined;
  const entries = useMemo(
    () =>
      practice
        ? (sampleData?.entries ?? [])
        : mergeEntryPages(ledger.data?.pages ?? []),
    [practice, sampleData?.entries, ledger.data?.pages]
  );
  const historyError = practice ? sampleData?.error : undefined;
  const payments = useMemo(
    () => readPayments(entries as never[], Date.now(), zone),
    [entries, zone]
  );
  // older payments are still to be read: a week before the oldest one read may be cut short
  const hasMore = practice
    ? entries.length >= PRACTICE_LIMIT
    : !!ledger.hasNextPage;
  const loadingMore = !practice && ledger.isFetchingNextPage;
  const loadMore = () => {
    if (!practice && ledger.hasNextPage && !ledger.isFetchingNextPage)
      void ledger.fetchNextPage();
  };
  const oldest =
    hasMore && payments.length ? payments[payments.length - 1].at : null;
  const weeks = moneyWeeks({
    daily: daily.data?.daily ?? [],
    sittings: upcoming,
    payments,
    tier,
    now,
    zone,
  });
  const chosen = weeks.find(w => w.offset === week) ?? weeks[WEEKS_AHEAD];
  const b = balance.data as Payout | undefined;
  const live = b && !b.error ? b : null;
  const arrival = payoutDay(live?.nextPayoutArrivalDate, zone);
  const payout =
    live?.connected && live.nextPayoutAmountCents && arrival != null
      ? {
          amountCents: live.nextPayoutAmountCents,
          arrival,
          currency: live.currency ?? undefined,
        }
      : null;
  const partial = hasMore && (oldest == null || oldest > chosen.start);
  const words = weekWords(chosen, { tier, payout, partial, now, zone });
  const usesBooked =
    chosen.offset > 0 ||
    (chosen.offset === 0 && !payout && !!chosen.bookedCents);
  const collect = toCollect(sittings);
  const owed = collect.list.filter(s => !hidden.has(s.id));
  const owedCents = owed.reduce((sum, s) => sum + s.remainingCents, 0);
  const owedLoading = !ready || before.isLoading || calendar.isLoading;
  const owedError = !!(before.error || calendar.error);
  const aheadCents = bookedAheadCents(upcoming, now, tier, zone);
  const onQuote = quotesWaiting(
    (board.data as { items?: BoardItem[] } | undefined)?.items,
    now
  );
  const feeRate = PAYMENT_TIERS[tier].artistFeeRate;
  const aheadTo = fmtDate(
    dayStart(weeks[weeks.length - 1].end, zone, -1),
    zone
  ).slice(4);
  const loading =
    !ready || daily.isLoading || calendar.isLoading || status.isLoading;
  const failed = daily.error || calendar.error || before.error || status.error;
  // the server leaves cash and bank transfers out of what is not paid out yet; say so when some are listed
  const inHand = payments.some(p => p.offPlatform && !p.isRefund);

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
            spoken: weekSpoken(v, known),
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
            b && !b.connected && !b.error ? (b.pendingAmountCents ?? 0) : 0
          }
          cashLeftOut={inHand}
          payout={payout}
          zone={zone}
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
            spoken={`Booked ahead, ${formatAud(aheadCents)} ${planFeeWords(tier)}, to ${aheadTo}${onQuote ? `. ${onQuote} more on a quote, waiting for the deposit` : ""}`}
            wrap={feeRate > 0 || onQuote > 0}
            sub={
              <>
                <i className="tf-money-key-hatch" aria-hidden="true" />
                {feeRate > 0 ? `after fees, to ${aheadTo}` : `to ${aheadTo}`}
                {onQuote ? ` · ${onQuote} on a quote` : null}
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
        zone={zone}
        tier={tier}
        open={openWeek}
        onToggle={() => setOpenWeek(v => !v)}
        onPayment={setPayment}
        partial={partial}
        known={known}
        onLoadMore={hasMore && !practice ? loadMore : undefined}
        loadingMore={loadingMore}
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
          {!ready || history.isLoading ? (
            <p className="tf-sub" role="status">
              Loading your payments
            </p>
          ) : history.error || historyError ? (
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
          {ready &&
          !history.isLoading &&
          !history.error &&
          (payments.length > SHOWN || (more && hasMore && !practice)) ? (
            <div className="tf-money-more">
              {/* the first Show more opens the list; later ones read the next, older page */}
              {!more || (hasMore && !practice) ? (
                <Button
                  kind="quiet"
                  small
                  disabled={loadingMore}
                  onClick={() => (more ? loadMore() : setMore(true))}
                >
                  {loadingMore ? "Loading more" : "Show more"}
                </Button>
              ) : null}
              {more ? (
                <Button kind="quiet" small onClick={() => setMore(false)}>
                  Show fewer
                </Button>
              ) : null}
            </div>
          ) : null}
        </Card>
      </section>

      <section className="tf-money-section">
        <SectionLabel
          trail={
            known
              ? `${planLabel(tier)}, ${feeRate ? `${feeRate * 100}% artist fee` : "no artist fee"}`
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

      <PaymentSheet
        payment={payment}
        onClose={() => setPayment(null)}
        payments={payments}
        onOpenPayment={setPayment}
      />
    </FlowScreen>
  );
}

function WeekSection({
  w,
  now,
  zone,
  tier,
  open,
  onToggle,
  onPayment,
  partial,
  known,
  onLoadMore,
  loadingMore = false,
}: {
  w: MoneyWeek;
  now: number;
  zone: string;
  tier: ReturnType<typeof resolvePaymentTier>;
  open: boolean;
  onToggle: () => void;
  onPayment: (p: PaymentView) => void;
  partial: boolean;
  /** The plan is read, so booked money after its fee can be shown. */
  known: boolean;
  /** Reads the next, older page of payments, when there is one. */
  onLoadMore?: () => void;
  loadingMore?: boolean;
}) {
  const older =
    partial && onLoadMore ? (
      <div className="tf-money-more">
        <Button kind="quiet" small disabled={loadingMore} onClick={onLoadMore}>
          {loadingMore ? "Loading more" : "Load older payments"}
        </Button>
      </div>
    ) : null;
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
                ? "This week is older than the payments read so far."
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
                  Older payments from this week are still to be read.
                </p>
              ) : fee > 0 ? (
                <p className="tf-money-note">
                  {formatAud(w.earnedCents)} to you after {formatAud(fee)} in
                  artist fees
                </p>
              ) : null}
            </>
          )}
          {older}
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
                <SittingRow key={s.id} s={s} now={now} zone={zone} />
              ))}
            </div>
            {showAll(w.coming.length)}
            {known ? (
              <p className="tf-money-note">
                {w.bookedCents
                  ? `${formatAud(w.bookedCents)} to you ${planFeeWords(tier)}`
                  : "A$0 still to come"}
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
