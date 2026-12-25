import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { useArtistWallpaper } from "../../design/wallpaper";
import { messagePreview } from "../../data/messagePresentation";
import {
  SessionPlanCheckoutSheet,
  BalanceCheckoutSheet,
} from "../../pages/Checkout";
import {
  Button,
  Card,
  Chips,
  IconButton,
  StatusLine,
  Steps,
  TextField,
  Toggle,
} from "../controls";
import { cx } from "../cx";
import { Figure, Money } from "../Figure";
import { FlowScreen } from "../FlowScreen";
import { Icon, type IconName } from "../icons";
import { formatAud } from "../money";
import { Photo } from "../Photo";
import { AvatarOrb, Ring } from "../Ring";
import { SplitBar } from "../SplitBar";
import { toast } from "../Toast";
import { readableError } from "../useConfirmed";
import { AftercareSheet } from "./AftercareSheet";
import { careOf } from "./aftercare";
import { FormsSheet } from "./FormsSheet";
import {
  amount,
  balanceDue,
  bookingFee,
  bookingSteps,
  depositDue,
  isBookNow,
  planPayBy,
  artistWord,
  capital,
  firstName,
  isUnconfirmed,
  fmtDay,
  fmtWhen,
  consultIdea,
  gatherBookings,
  headline,
  paidOf,
  pickFocus,
  sittingOf,
  sittingSteps,
  statusWords,
  waitFor,
  offerFor,
  offerNewsWords,
  movableSitting,
  waitServices,
  canCheckIn,
  arrivalWords,
  checkedIn,
  paidInFull,
  moveRequestFor,
  moveStage,
  moveSummary,
  withdrawnWords,
  offerHoldWords,
  type Booking,
  type ClientPlan,
  type ClientSitting,
  type FreeStartsAnswer,
  type MoveRequest,
  type WaitEntry,
} from "./bookingView";
import { PAYING_EVENT, isBalancePaying, markBalancePaying } from "./payingMark";
import { OfferTakeWays } from "../pay/OfferPick";
import { ZoneNote } from "../pay/ZoneNote";
import { getBusinessTimezone } from "@shared/utils/timezone";
import "./client.css";

type Sheet =
  | { kind: "forms"; sitting: ClientSitting }
  | { kind: "care"; sitting: ClientSitting }
  | { kind: "deposit"; planId: number; conversationId: number }
  | { kind: "balance"; sitting: ClientSitting }
  | null;

const GONE = ["cancelled", "no-show"];
const useNow = () => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);
  return now;
};

/* ---------------------------------------------------------------- pieces */
function RingTile({
  title,
  sub,
  said,
  value,
  label,
  glyph,
  onClick,
}: {
  title: string;
  sub: ReactNode;
  said?: string;
  value: number;
  label?: string;
  glyph?: IconName;
  onClick?: () => void;
}) {
  const inner = (
    <>
      <Ring
        value={value}
        size={68}
        tone="paid"
        label={glyph ? undefined : label}
        title={title}
      >
        {glyph ? (
          <span className="tf-mb-ring-glyph" aria-hidden="true">
            <Icon name={glyph} size={22} />
          </span>
        ) : undefined}
      </Ring>
      <span className="tf-mb-ring-title">{title}</span>
      <span className="tf-mb-ring-sub">{sub}</span>
    </>
  );
  return onClick ? (
    <Card
      tight
      className="tf-mb-ring"
      onClick={onClick}
      aria-label={`${title}, ${said ?? sub}`}
    >
      {inner}
    </Card>
  ) : (
    <Card tight className="tf-mb-ring is-idle">
      {inner}
    </Card>
  );
}

function Group({
  id,
  icon,
  title,
  sub,
  dot,
  open,
  onToggle,
  children,
}: {
  id: string;
  icon: IconName;
  title: string;
  sub: ReactNode;
  dot?: "paid" | "waiting" | "attention" | null;
  open: string | null;
  onToggle: (id: string) => void;
  children: ReactNode;
}) {
  const isOpen = open === id;
  const body = `tf-mb-group-${id}`;
  return (
    <section
      className={cx(
        "tf-card tf-card--flush tf-mb-group",
        isOpen && "is-open",
        open && !isOpen && "is-dim"
      )}
      data-group={id}
    >
      <button
        type="button"
        className="tf-mb-group-head"
        aria-expanded={isOpen}
        aria-controls={body}
        onClick={() => onToggle(id)}
      >
        <span className="tf-mb-ico" aria-hidden="true">
          <Icon name={icon} size={20} />
        </span>
        <span className="tf-mb-group-main">
          <span className="tf-mb-group-title">
            {title}
            {dot ? (
              <i className={`tf-dot tf-dot--${dot}`} aria-hidden="true" />
            ) : null}
          </span>
          <span className={cx("tf-mb-group-sub", !isOpen && "tf-clip")}>
            {sub}
          </span>
        </span>
        <span className="tf-mb-chev" aria-hidden="true">
          <Icon name="down" size={18} />
        </span>
      </button>
      {isOpen ? (
        <div className="tf-mb-group-body" id={body}>
          {children}
        </div>
      ) : null}
    </section>
  );
}

function sittingMoneyText(s: ClientSitting, pendingPlan: boolean): string {
  if (s.status === "cancelled") return "Cancelled";
  if (s.status === "no-show") return "Missed";
  if (pendingPlan) return `${amount(s.estimateCents)}, deposit to hold it`;
  if (isUnconfirmed(s)) return `${amount(s.estimateCents)}, not confirmed yet`;
  if (s.balanceDueCents === 0) return `${amount(s.estimateCents)} paid`;
  if (s.status === "completed") return `${amount(s.balanceDueCents)} to pay`;
  return `${amount(s.amountPaidCents)} paid, ${amount(s.balanceDueCents)} on the day`;
}

/* ---------------------------------------------------------------- the screen */
/**
 * My booking: the client's home. One booking is in focus, chosen from all their bookings with every
 * artist (what owes money first, then a quote, the next sitting, healing, a request); the others sit in
 * a quiet list below, with the way to all bookings, vouchers, purchases, earlier-time offers and Discover.
 * The figure, the steps and the three rings say where it is up to; the one Next card says what to do.
 */
export function MyBooking() {
  const { user } = useAuth();
  const now = useNow();
  const search = useSearch();
  const [, go] = useLocation();
  const qs = new URLSearchParams(search);
  const wanted = qs.get("booking");
  // a balance paid by card on this device, waiting for the server (see payingMark.ts)
  const [payingTick, setPayingTick] = useState(0);
  const [payingNow, setPayingNow] = useState(false);
  useEffect(() => {
    const on = () => setPayingTick(n => n + 1);
    window.addEventListener(PAYING_EVENT, on);
    return () => window.removeEventListener(PAYING_EVENT, on);
  }, []);

  const upcoming = trpc.appointments.getClientBookings.useQuery(
    { tab: "upcoming" },
    { refetchInterval: payingNow ? 4000 : false }
  );
  const past = trpc.appointments.getClientBookings.useQuery({ tab: "past" });
  const plans = trpc.sessionPlans.getByClient.useQuery();
  const conversations = trpc.conversations.list.useQuery(undefined, {
    refetchInterval: 30000,
  });
  const waitlist = trpc.waitlist.list.useQuery();
  const history = trpc.clientProfile.getConsentForms.useQuery();

  const bookings = useMemo(
    () =>
      gatherBookings(
        {
          sittings: [
            ...((upcoming.data?.appointments ?? []) as ClientSitting[]),
            ...((past.data?.appointments ?? []) as ClientSitting[]),
          ],
          plans: (plans.data ?? []) as unknown as ClientPlan[],
          requests: upcoming.data?.pendingRequests ?? [],
          consults: upcoming.data?.pendingConsults ?? [],
          zones: upcoming.data?.artistTimeZones ?? null,
        },
        now
      ),
    [upcoming.data, past.data, plans.data, now]
  );
  const { focus: b, others } = pickFocus(bookings, now, wanted);
  const paying =
    b?.stage === "owing" && !!b.sitting && isBalancePaying(b.sitting, now);
  useEffect(() => setPayingNow(paying), [paying, payingTick]);

  // the plan of the sitting just finished, else the plan ahead of the next confirmed sitting
  const careSitting =
    b?.lastDone ?? (b?.next?.status === "confirmed" ? b.next : null);
  const care = trpc.aftercare.getForBooking.useQuery(
    { appointmentId: careSitting?.id ?? 0 },
    { enabled: !!careSitting }
  );
  const careData = care.data
    ? careOf({
        phases: care.data.template?.phases,
        totalDays: care.data.totalDays,
        daysSince: care.data.daysSince,
        isHealed: care.data.isHealed,
        upcoming: care.data.upcoming,
      })
    : null;
  /** The healing under way: none before the sitting, when the plan is only read ahead. */
  const healing = careData && !careData.upcoming ? careData : null;
  const artistId = b?.artistId ?? b?.plan?.artist.id ?? null;
  const settings = trpc.artistSettings.getPublicByArtistId.useQuery(
    { artistId: artistId ?? "" },
    { enabled: !!artistId }
  );
  // the artist's wallpaper while their booking is open, only when they share it; the client's own
  // comes back on leaving
  useArtistWallpaper(artistId ? settings.data?.wallpaper : null);

  const [open, setOpen] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const toggle = (id: string) => setOpen(o => (o === id ? null : id));
  useEffect(() => setOpen(null), [b?.key]);

  const refresh = () => {
    void upcoming.refetch();
    void past.refetch();
    void plans.refetch();
    void waitlist.refetch();
    void history.refetch();
  };

  const conv = (conversations.data ?? []).find(c => c.id === b?.conversationId);
  const unread = (conversations.data ?? []).reduce(
    (n, c) => n + (c.unreadCount || 0),
    0
  );
  const slug =
    (conv?.otherUser as { publicSlug?: string | null } | undefined)
      ?.publicSlug ?? null;
  const chat = b?.conversationId
    ? `/chat/${b.conversationId}`
    : "/conversations";
  const artistHref = slug ? `/${slug}` : chat;

  // the forms the screen is about: the next sitting's, else an owing one still to come
  const formsSitting =
    b?.next ??
    (b?.sitting &&
    b.sitting.status !== "completed" &&
    !GONE.includes(b.sitting.status)
      ? b.sitting
      : null);
  const signedHere = (history.data ?? []).filter(
    f => f.appointmentId === formsSitting?.id && f.status === "signed"
  ).length;
  const formsDue = formsSitting?.pendingFormCount ?? 0;

  // ?action=forms opens the forms for the sitting in focus, once
  const acted = useRef("");
  useEffect(() => {
    if (qs.get("action") !== "forms" || !formsSitting) return;
    const k = `${b?.key}:${formsSitting.id}`;
    if (acted.current === k) return;
    acted.current = k;
    setSheet({ kind: "forms", sitting: formsSitting });
  }, [search, formsSitting?.id, b?.key]);
  // ?action=aftercare (an aftercare check-in) opens the plan of the sitting just finished, once
  useEffect(() => {
    const done = b?.lastDone;
    if (qs.get("action") !== "aftercare" || !done) return;
    const k = `care:${b?.key}:${done.id}`;
    if (acted.current === k) return;
    acted.current = k;
    setSheet({ kind: "care", sitting: done });
  }, [search, b?.lastDone?.id, b?.key]);

  // a booking with no sitting yet takes its artist's zone from the conversation, so it waits for that
  const loading =
    upcoming.isLoading ||
    plans.isLoading ||
    (!!b && !b.timeZone && conversations.isLoading);
  const failed = upcoming.error || plans.error;

  const header = (
    <header className="tf-mb-top">
      {b && !loading && !failed ? (
        <Link
          href={artistHref}
          className="tf-mb-orb"
          aria-label={`${b.artistName}${slug ? ", open their page" : ", open messages"}`}
        >
          <AvatarOrb
            name={b.artistName}
            src={conv?.otherUser?.avatar}
            size={44}
          />
          <span className="tf-mb-orb-text">
            <span className="tf-mb-orb-name">{firstName(b.artistName)}</span>
            <span className="tf-mb-orb-sub">
              {b.sitting?.studioName ||
                settings.data?.businessName ||
                b.artistName}
            </span>
          </span>
        </Link>
      ) : (
        <span className="tf-mb-orb-name tf-mb-hello">Tattoi</span>
      )}
      <span className="tf-mb-top-side">
        <IconButton
          icon="message"
          label="Messages"
          glass
          badge={unread || undefined}
          href="/conversations"
        />
        <Link
          href="/settings"
          className="tf-mb-me"
          aria-label="Your profile and settings"
        >
          <AvatarOrb name={user?.name} src={user?.avatar} size={40} />
        </Link>
      </span>
    </header>
  );

  const more = (
    <nav className="tf-mb-more" aria-label="More">
      {[
        {
          href: "/bookings",
          icon: "calendar" as IconName,
          label: "All bookings",
        },
        {
          href: "/bookings#vouchers",
          icon: "tag" as IconName,
          label: "Vouchers and offers",
        },
        { href: "/purchases", icon: "box" as IconName, label: "Purchases" },
        {
          href: "/waitlist",
          icon: "hourglass" as IconName,
          label: "Earlier-time offers",
        },
        {
          href: "/discover",
          icon: "search" as IconName,
          label: "Discover artists",
        },
      ].map(l => (
        <Link key={l.href} href={l.href} className="tf-mb-more-link">
          <Icon name={l.icon} size={18} />
          <span>{l.label}</span>
          <Icon name="forward" size={16} className="tf-mb-more-chev" />
        </Link>
      ))}
    </nav>
  );

  if (loading || failed || !b) {
    return (
      <FlowScreen name="my-booking" tourTitle="My booking">
        {header}
        {loading ? (
          <p className="tf-sub" role="status">
            Loading your bookings…
          </p>
        ) : failed ? (
          <Card className="tf-stack" role="alert">
            <p>
              Your bookings could not be loaded. Check your connection and try
              again.
            </p>
            <Button onClick={refresh}>Try again</Button>
          </Card>
        ) : (
          <>
            <Figure caption="Find an artist and send them your idea. This page follows it from quote to healed.">
              Hello
            </Figure>
            <Button kind="primary" big block href="/discover">
              Discover artists
            </Button>
          </>
        )}
        {more}
      </FlowScreen>
    );
  }

  const told = headline(
    b,
    now,
    healing
      ? {
          day: healing.day,
          totalDays: healing.totalDays,
          isHealed: healing.healed,
        }
      : null
  );
  const head = paying
    ? {
        figure: "Confirming",
        caption: `your payment for ${sittingOf(b.sitting) || "your sitting"}`,
        sentence:
          "Your payment is being confirmed. Please do not pay again; this page updates by itself.",
      }
    : told;
  const perSitting = sittingSteps(b, now);
  const steps = bookingSteps(b);
  const paid = paidOf(b);
  const phase = healing ? healing.phases[healing.index] : null;
  const artist = artistWord(b.artistName);
  const Artist = capital(artist);
  const notice = settings.data?.rescheduleNoticePeriodHours ?? null;
  const entries = (waitlist.data ?? []) as WaitEntry[];
  const wait = waitFor(entries, b.conversationId);
  const openOffer = offerFor(entries, b.conversationId, now);
  const offerNews = offerNewsWords(entries, b.conversationId, now);
  const allSittings = [
    ...((upcoming.data?.appointments ?? []) as ClientSitting[]),
  ];
  // times said before a sitting exists are on the artist's clock, never this device's
  const zone = getBusinessTimezone(
    b.timeZone ??
      (conv as { artistTimeZone?: string | null } | undefined)?.artistTimeZone
  );
  const pendingPlan = !!(b.plan?.requiresDeposit || b.plan?.paymentState);
  const lapsed = b.stage === "lapsed";
  // a quote with no sittings lists its proposed dates, on the artist's clock
  const quoteDates = (pendingPlan || lapsed) && !b.sittings.length;
  const acceptedOffer = entries.find(
    e =>
      e.conversationId === b.conversationId &&
      e.status === "accepted" &&
      e.planStatus === "pending" &&
      e.sessionPlanId
  );

  /* ----------------------------------------------------------- the one Next card */
  const next = ((): {
    title: string;
    text: ReactNode;
    label: string;
    go?: () => void;
    href?: string;
    quiet?: boolean;
  } => {
    if (paying)
      return {
        title: "Checking your payment",
        text: "Your card payment went through on this device. It shows here as paid once it is confirmed; you do not need to pay again.",
        label: "Check payment status",
        go: refresh,
        quiet: true,
      };
    if (b.stage === "owing" && b.sitting) {
      const d = balanceDue(b.sitting);
      const s = b.sitting;
      return {
        title: "Pay the balance",
        text: `${formatAud(d.dueCents)} balance plus ${formatAud(d.feeCents)} booking fee, for ${sittingOf(s) || "your sitting"} on ${fmtDay(s.startsAt, s.timeZone)}.`,
        label: `Pay ${formatAud(d.totalCents)}`,
        ...(s.paymentRequest
          ? { href: `/pay/${s.paymentRequest.token}` }
          : { go: () => setSheet({ kind: "balance", sitting: s }) }),
      };
    }
    if (b.stage === "confirming" && b.plan)
      return {
        title: "Checking your payment",
        text:
          b.plan.paymentState === "unverified"
            ? "We could not check this payment just now. If you have paid, please do not pay again; this page checks again by itself."
            : "Your payment was sent. The date is held as soon as it is confirmed; you do not need to pay again.",
        label: "Check payment status",
        go: () =>
          setSheet({
            kind: "deposit",
            planId: b.plan!.id,
            conversationId: b.conversationId ?? 0,
          }),
        quiet: true,
      };
    if (b.stage === "quote" && b.plan) {
      const d = depositDue(b.plan);
      const whole = d.depositCents >= b.plan.totalEstimateCents;
      // a quote that holds its dates says until when; past it the dates are let go
      const payBy = planPayBy(b.plan, now, b.next?.timeZone ?? zone);
      // a time booked without a quote is held for a few minutes while it is paid for
      const by = payBy
        ? ` ${payBy} to keep ${isBookNow(b.plan) ? "this time" : "these dates"}.`
        : "";
      return {
        title: whole ? "Pay for your booking" : "Pay the deposit",
        text: whole
          ? `${formatAud(d.depositCents)} plus ${formatAud(d.feeCents)} booking fee. This pays for the whole booking.${by}`
          : `${formatAud(d.depositCents)} deposit plus ${formatAud(d.feeCents)} booking fee. The rest is paid ${b.plan.items.length > 1 ? "on each sitting day" : "on the day"}, with its own booking fee.${by}`,
        label: `${whole ? "Pay" : "Pay deposit"} ${formatAud(d.totalCents)}`,
        go: () =>
          setSheet({
            kind: "deposit",
            planId: b.plan!.id,
            conversationId: b.conversationId ?? 0,
          }),
      };
    }
    if (b.stage === "lapsed" && b.plan) {
      const at = b.plan.lapsedAt || b.plan.expiresAt;
      return {
        title: "Ask for new dates",
        text: `The deposit was not paid${at ? ` by ${fmtWhen(at, zone)}` : " in time"}, so ${artist} let these dates go. If a payment went through after that, it is refunded. Message ${artist} to ask for new dates.`,
        label: `Message ${artist}`,
        href: chat,
      };
    }
    if (formsSitting && formsDue > 0)
      return {
        title: "Sign your forms",
        text: `${Artist}'s ${formsDue === 1 ? "form" : `${formsDue} forms`} for ${sittingOf(formsSitting) || "your sitting"} on ${fmtDay(formsSitting.startsAt, formsSitting.timeZone)}. Read, answer and sign once.`,
        label: "Sign forms",
        go: () => setSheet({ kind: "forms", sitting: formsSitting }),
      };
    if (
      (b.stage === "today" || b.stage === "chair") &&
      b.sitting &&
      b.sitting.balanceDueCents > 0
    ) {
      const d = balanceDue(b.sitting);
      return {
        title: "Pay the balance",
        text: `${formatAud(d.dueCents)} balance plus ${formatAud(d.feeCents)} booking fee. Pay now or after your sitting.`,
        label: `Pay balance ${formatAud(d.totalCents)}`,
        go: () => setSheet({ kind: "balance", sitting: b.sitting! }),
      };
    }
    if (
      b.stage === "healing" &&
      careSitting &&
      healing &&
      care.data?.template &&
      !care.data.isHealed
    )
      return {
        title: phase
          ? `Day ${healing.day}, ${phase.label.toLowerCase()}`
          : `Day ${healing.day} of healing`,
        text: phase?.instruction || `Follow ${artist}'s aftercare plan.`,
        label: "Today's aftercare",
        go: () => setSheet({ kind: "care", sitting: careSitting }),
      };
    if (b.stage === "chair" && b.sitting)
      return {
        title: "Enjoy your sitting",
        text: `You are checked in with ${artist}.${paidInFull(b.sitting) ? " Everything for this sitting is paid." : ""}`,
        label: `Message ${artist}`,
        href: chat,
        quiet: true,
      };
    if (b.stage === "unconfirmed" && b.sitting)
      return {
        title: `Waiting for ${artist}`,
        text: `${Artist} has not confirmed ${fmtWhen(b.sitting.startsAt, b.sitting.timeZone)} yet. If they have asked for a deposit, it is in your messages.`,
        label: `Message ${artist}`,
        href: chat,
        quiet: true,
      };
    if (b.stage === "request" || b.stage === "consult")
      return {
        title: "Nothing to do yet",
        text: `Add anything you forgot in a message to ${artist}.`,
        label: `Message ${artist}`,
        href: chat,
        quiet: true,
      };
    if ((b.stage === "booked" || b.stage === "today") && b.sitting)
      return {
        title: "You are all set",
        text: `See you ${fmtWhen(b.sitting.startsAt, b.sitting.timeZone)}${b.sitting.studioName ? ` at ${b.sitting.studioName}` : ""}.${b.sitting.balanceDueCents ? " The balance is paid on the day." : ""}`,
        label: `Message ${artist}`,
        href: chat,
        quiet: true,
      };
    return {
      title: "Thinking about the next one",
      text: `Your details are saved, so a new idea for ${artist} takes a moment.`,
      label: slug ? `Open ${artist}'s page` : "Discover artists",
      href: slug ? `/${slug}` : "/discover",
      quiet: true,
    };
  })();

  /* ----------------------------------------------------------- groups */
  const live = b.sittings.filter(s => !GONE.includes(s.status));
  const stillCents = Math.max(0, paid.totalCents - paid.paidCents);
  const feesLeft = pendingPlan
    ? (b.plan?.items ?? []).reduce(
        (n, it) => n + bookingFee(it.estimateCents - it.depositCents),
        0
      )
    : live.reduce((n, s) => n + bookingFee(s.balanceDueCents), 0);
  const dep = b.plan && pendingPlan ? depositDue(b.plan) : null;
  const address = settings.data?.businessAddress || null;

  const tattoo = (
    <>
      {b.imageUrl ? (
        <Photo src={b.imageUrl} alt={b.title} ratio="16 / 9" radius={16} />
      ) : null}
      {b.request || b.consult ? (
        <>
          <p className="tf-mb-idea">
            {b.request?.description ||
              (b.consult && consultIdea(b.consult)) ||
              "Your tattoo idea"}
          </p>
          <p className="tf-cap">
            {Artist} will reply with a price and a date in your messages.
          </p>
        </>
      ) : (
        <>
          <div className="tf-line tf-line--between tf-line--top">
            <div className="tf-grow">
              <div className="tf-mb-strong">{b.title}</div>
              <div className="tf-sub">
                {(quoteDates ? b.plan!.items.length : live.length) === 1
                  ? "1 sitting"
                  : `${quoteDates ? b.plan!.items.length : live.length} sittings`}
              </div>
            </div>
            <div className="tf-mb-total">
              <div className="tf-mb-strong tf-num">
                {amount(paid.totalCents)}
              </div>
              <div className="tf-sub">in total</div>
            </div>
          </div>
          {lapsed ? (
            <p className="tf-cap">
              This quote lapsed, so these dates are not held. If a payment went
              through after that, it is refunded.
            </p>
          ) : (
            <>
              <SplitBar
                height={10}
                label="Your money"
                parts={
                  dep && dep.depositCents >= paid.totalCents
                    ? [
                        {
                          value: dep.depositCents,
                          tone: "accent",
                          label: "All now",
                          amount: `${amount(dep.depositCents)} + ${formatAud(dep.feeCents)} fee`,
                          always: true,
                        },
                      ]
                    : dep
                      ? [
                          {
                            value: dep.depositCents,
                            tone: "accent",
                            label: "Deposit now",
                            amount: `${amount(dep.depositCents)} + ${formatAud(dep.feeCents)} fee`,
                          },
                          {
                            value: Math.max(
                              0,
                              paid.totalCents - dep.depositCents
                            ),
                            tone: "hatch",
                            label: "On the days",
                            amount: `${amount(Math.max(0, paid.totalCents - dep.depositCents))} + ${formatAud(feesLeft)} fees`,
                          },
                        ]
                      : [
                          {
                            value: paid.paidCents,
                            tone: "paid",
                            label: "Paid",
                            amount: amount(paid.paidCents),
                            always: true,
                          },
                          {
                            value: stillCents,
                            tone: "hatch",
                            label: "Still to pay",
                            amount: stillCents
                              ? `${amount(stillCents)} + ${formatAud(feesLeft)} fees`
                              : amount(0),
                            always: true,
                          },
                        ]
                }
              />
              <p className="tf-cap">
                The booking fee is 3.4% of each payment, at least A$5, and is
                paid by you.
              </p>
            </>
          )}
          <ol className="tf-mb-sits" aria-label="Sittings">
            {(quoteDates
              ? b.plan!.items.map(it => ({
                  key: it.id,
                  when: fmtWhen(it.startsAt, zone),
                  sub: lapsed
                    ? `${amount(it.estimateCents)}, date let go`
                    : `${amount(it.estimateCents)}, deposit to hold it`,
                  cls: lapsed ? "is-gone" : "",
                  tag: lapsed ? "Let go" : "Not held yet",
                }))
              : b.sittings.map(s => {
                  const gone = GONE.includes(s.status);
                  const isNext = s.id === b.sitting?.id;
                  return {
                    key: s.id,
                    when: fmtWhen(s.startsAt, s.timeZone),
                    sub: `${sittingOf(s, true) ? `${sittingOf(s, true)}. ` : ""}${sittingMoneyText(s, pendingPlan)}`,
                    cls: gone
                      ? "is-gone"
                      : s.status === "completed" && !s.balanceDueCents
                        ? "is-done"
                        : isNext
                          ? "is-next"
                          : "",
                    tag: gone
                      ? null
                      : isNext
                        ? s.status === "completed"
                          ? "Done"
                          : b.stage === "chair"
                            ? "In the chair"
                            : b.stage === "today"
                              ? "Today"
                              : pendingPlan
                                ? "Not held yet"
                                : isUnconfirmed(s)
                                  ? "Not confirmed"
                                  : "Next"
                        : null,
                  };
                })
            ).map(r => (
              <li key={r.key} className={cx("tf-mb-sit", r.cls)}>
                <i className="tf-mb-sit-dot" aria-hidden="true" />
                <div className="tf-mb-sit-main">
                  <div className="tf-mb-sit-when">{r.when}</div>
                  <div className="tf-sub">{r.sub}</div>
                </div>
                {r.tag ? <span className="tf-mb-sit-tag">{r.tag}</span> : null}
              </li>
            ))}
          </ol>
        </>
      )}
      {b.sitting?.studioName || address ? (
        <div className="tf-mb-place">
          <span className="tf-mb-ico" aria-hidden="true">
            <Icon name="pin" size={20} />
          </span>
          <div className="tf-grow">
            <div className="tf-mb-strong">
              {b.sitting?.studioName ||
                settings.data?.businessName ||
                b.artistName}
            </div>
            {address ? <div className="tf-sub">{address}</div> : null}
          </div>
        </div>
      ) : null}
      {b.conversationId && !b.request && !b.consult ? (
        <Button
          block
          href={`/projects/${b.conversationId}?project=${encodeURIComponent(b.key)}${b.sitting ? `&session=${b.sitting.id}` : ""}`}
        >
          Payments, files and details
        </Button>
      ) : null}
    </>
  );

  const last = conv?.lastMessage as
    | {
        content?: string | null;
        messageType?: string | null;
        senderId?: string | null;
      }
    | undefined;
  const lastText = last
    ? `${last.senderId === user?.id ? "You: " : ""}${messagePreview(last.content, last.messageType)}`
    : `Ask ${artist} anything`;

  return (
    <FlowScreen name="my-booking" tourTitle="My booking">
      {header}

      <div className="tf-mb-figure">
        <Figure
          caption={head.caption}
          small={typeof head.figure === "string" && head.figure.length > 10}
        >
          {typeof head.figure === "string" ? (
            head.figure
          ) : (
            <Money cents={head.figure.cents} format={formatAud} />
          )}
        </Figure>
      </div>

      <div className="tf-mb-timeline">
        {perSitting ? (
          <Steps
            labels={perSitting.labels}
            subs={perSitting.subs}
            current={perSitting.current}
            label="Your sittings"
          />
        ) : (
          <Steps
            labels={steps.labels}
            current={steps.current}
            label="Where your booking is up to"
          />
        )}
        <p className="tf-mb-sentence">{head.sentence}</p>
        {/* an offered time names the zone on its own card */}
        {(b.sitting || quoteDates) && !openOffer && !acceptedOffer ? (
          <ZoneNote
            timeZone={b.sitting?.timeZone ?? zone}
            className="tf-mb-centre"
          />
        ) : null}
      </div>

      {!b.request && !b.consult ? (
        <div className="tf-mb-rings">
          <RingTile
            title="Paid"
            value={paid.totalCents ? paid.paidCents / paid.totalCents : 0}
            label={`${paid.totalCents ? Math.round((paid.paidCents / paid.totalCents) * 100) : 0}%`}
            sub={
              <>
                <span>{amount(paid.paidCents)}</span>{" "}
                <span>of {amount(paid.totalCents)}</span>
              </>
            }
            said={`${amount(paid.paidCents)} of ${amount(paid.totalCents)}`}
            onClick={() => setOpen("tattoo")}
          />
          <RingTile
            title="Forms"
            value={formsSitting && !formsDue && signedHere ? 1 : 0}
            glyph={formsSitting && !formsDue && signedHere ? "check" : "edit"}
            sub={
              !formsSitting
                ? pendingPlan
                  ? "After the deposit"
                  : "None to sign"
                : formsDue
                  ? `${formsDue} to sign`
                  : signedHere
                    ? "Signed"
                    : "None yet"
            }
            onClick={
              formsSitting
                ? () => setSheet({ kind: "forms", sitting: formsSitting })
                : undefined
            }
          />
          <RingTile
            title="Healing"
            value={
              healing
                ? healing.healed
                  ? 1
                  : healing.day / healing.totalDays
                : 0
            }
            label={
              healing
                ? healing.healed
                  ? "Done"
                  : `Day ${healing.day}`
                : undefined
            }
            glyph={healing ? undefined : "leaf"}
            sub={
              healing
                ? healing.healed
                  ? `All ${healing.totalDays} days`
                  : (phase?.label ?? "Healing")
                : careData?.upcoming
                  ? "Read your plan"
                  : "After your sitting"
            }
            onClick={
              careSitting && care.data?.template
                ? () => setSheet({ kind: "care", sitting: careSitting })
                : undefined
            }
          />
        </div>
      ) : null}

      <section
        className="tf-card tf-card--strong tf-mb-next"
        aria-labelledby="tf-mb-next"
      >
        <h2 className="tf-over" id="tf-mb-next">
          Next
        </h2>
        <h3 className="tf-mb-next-title">{next.title}</h3>
        <p className="tf-mb-next-text">{next.text}</p>
        <Button
          kind={next.quiet ? undefined : "primary"}
          big
          block
          href={next.href}
          onClick={next.go}
        >
          {next.label}
        </Button>
      </section>

      {b.sitting &&
      (b.stage === "today" || b.stage === "chair" || checkedIn(b.sitting)) ? (
        <ArriveLine sitting={b.sitting} now={now} onArrived={refresh} />
      ) : null}

      <OfferCard
        booking={b}
        zone={zone}
        entry={openOffer}
        accepted={acceptedOffer ?? null}
        news={offerNews}
        sittings={allSittings}
        onReview={(planId, conversationId) =>
          setSheet({ kind: "deposit", planId, conversationId })
        }
        onChanged={() => void waitlist.refetch()}
        onMoved={refresh}
      />

      <div className={cx("tf-mb-groups", open && "has-open")}>
        <Group
          id="tattoo"
          icon="image"
          title={b.request || b.consult ? "My idea" : "My tattoo"}
          sub={
            b.request
              ? b.request.description || "Your tattoo idea"
              : `${b.title}${b.sitting ? `, ${sittingOf(b.sitting) ? `${sittingOf(b.sitting)}, ` : ""}${fmtDay(b.sitting.startsAt, b.sitting.timeZone)}` : ""}`
          }
          open={open}
          onToggle={toggle}
        >
          {tattoo}
        </Group>
        {b.conversationId ? (
          <Group
            id="messages"
            icon="message"
            title="Messages"
            dot={conv?.unreadCount ? "attention" : null}
            sub={
              conv?.unreadCount
                ? `${conv.unreadCount} new. ${lastText}`
                : lastText
            }
            open={open}
            onToggle={toggle}
          >
            <p className="tf-sub">
              {last
                ? lastText
                : `No messages yet. Ask ${artist} anything about your tattoo.`}
            </p>
            <Button block icon="message" href={chat}>
              Open conversation
            </Button>
          </Group>
        ) : null}
        {b.next && b.conversationId && !canAskToMove() ? (
          <Group
            id="move"
            icon="calendar"
            title="Need to move?"
            sub={`${Artist} moves sittings for you`}
            open={open}
            onToggle={toggle}
          >
            <p className="tf-sub">
              Ask {artist} in a message and they will send you a new time to
              accept.
            </p>
            <Button block icon="message" href={chat}>
              Message {artist}
            </Button>
          </Group>
        ) : b.next && b.conversationId ? (
          <MoveGroup
            booking={b}
            sitting={b.next}
            chat={chat}
            notice={notice}
            open={open}
            onToggle={toggle}
            onMoved={refresh}
          />
        ) : null}
        {b.conversationId &&
        [
          "quote",
          "confirming",
          "unconfirmed",
          "booked",
          "today",
          "owing",
        ].includes(b.stage) &&
        (b.next || pendingPlan) ? (
          <WaitGroup
            booking={b}
            entry={wait}
            services={waitServices(settings.data?.services)}
            open={open}
            onToggle={toggle}
            onChanged={() => void waitlist.refetch()}
          />
        ) : null}
      </div>

      {others.length ? (
        <section className="tf-mb-others" aria-labelledby="tf-mb-others">
          <h2 className="tf-over" id="tf-mb-others">
            Your other bookings
          </h2>
          {others.map(o => (
            <Card
              key={o.key}
              tight
              className="tf-mb-other"
              onClick={() => go(`/home?booking=${encodeURIComponent(o.key)}`)}
              aria-label={`${o.title} with ${o.artistName}, ${statusWords(o)}. Show this booking`}
            >
              <AvatarOrb name={o.artistName} size={40} />
              <span className="tf-grow tf-mb-other-text">
                <span className="tf-mb-strong">{o.title}</span>
                <span className="tf-sub">
                  {o.artistName} · {statusWords(o)}
                </span>
              </span>
              {o.stage === "owing" || o.stage === "quote" ? (
                <i
                  className={`tf-dot tf-dot--${o.stage === "owing" ? "attention" : "waiting"}`}
                  aria-hidden="true"
                />
              ) : null}
              <Icon name="forward" size={16} />
            </Card>
          ))}
        </section>
      ) : null}

      {more}

      <FormsSheet
        open={sheet?.kind === "forms"}
        onClose={() => setSheet(null)}
        appointmentId={
          sheet?.kind === "forms"
            ? sheet.sitting.id
            : (formsSitting?.id ?? null)
        }
        artistName={b.artistName}
        sittingLine={
          sheet?.kind === "forms"
            ? `${sittingOf(sheet.sitting, true) ? `${sittingOf(sheet.sitting, true)}, ` : ""}${fmtWhen(sheet.sitting.startsAt, sheet.sitting.timeZone)}`
            : null
        }
        onSigned={refresh}
      />
      <AftercareSheet
        open={sheet?.kind === "care"}
        onClose={() => setSheet(null)}
        appointmentId={
          sheet?.kind === "care" ? sheet.sitting.id : (careSitting?.id ?? null)
        }
        conversationId={b.conversationId}
        artistName={b.artistName}
        caption={
          careSitting
            ? `${b.title}${sittingOf(careSitting) ? `, ${sittingOf(careSitting)}` : ""}, ${fmtDay(careSitting.completedAt || careSitting.endsAt, careSitting.timeZone)}`
            : null
        }
        onMessage={() => go(chat)}
      />
      {sheet?.kind === "deposit" ? (
        <SessionPlanCheckoutSheet
          sessionPlanId={sheet.planId}
          conversationId={sheet.conversationId}
          onClose={() => {
            setSheet(null);
            refresh();
          }}
        />
      ) : null}
      {sheet?.kind === "balance" ? (
        <BalanceCheckoutSheet
          open
          onClose={() => {
            setSheet(null);
            refresh();
          }}
          appointmentId={sheet.sitting.id}
          balanceDueCents={sheet.sitting.balanceDueCents}
          artistName={b.artistName}
          projectName={b.title}
          onSent={() =>
            markBalancePaying({
              appointmentId: sheet.sitting.id,
              balanceDueCents: sheet.sitting.balanceDueCents,
              requestId: sheet.sitting.paymentRequest?.id ?? null,
            })
          }
        />
      ) : null}
    </FlowScreen>
  );
}

/* ---------------------------------------------------------------- asking to move */
/**
 * Need to move? The client picks a free start (reschedules.freeStarts) and asks, every time on the
 * sitting's own clock, so the time it has, the free ones and the one asked for all compare;
 * the artist agrees or declines in the thread, and nothing moves until they agree. While the ask waits
 * it can be withdrawn here. Inside the artist's notice, or for a sitting that is not confirmed, the
 * server's words say why and the way is a message.
 */
/** Whether this build's API can ask to move (it always can; a stand-in API in a test may not). */
const canAskToMove = () =>
  typeof (trpc as { reschedules?: { freeStarts?: { useQuery?: unknown } } })
    .reschedules?.freeStarts?.useQuery === "function";

function MoveGroup({
  booking: b,
  sitting,
  chat,
  notice,
  open,
  onToggle,
  onMoved,
}: {
  booking: Booking;
  sitting: ClientSitting;
  chat: string;
  notice: number | null;
  open: string | null;
  onToggle: (id: string) => void;
  onMoved: () => void;
}) {
  const now = useNow();
  const artist = artistWord(b.artistName);
  const Artist = capital(artist);
  const isOpen = open === "move";
  const requests = trpc.reschedules.list.useQuery(undefined, {
    refetchInterval: isOpen ? 15000 : 60000,
  });
  const waiting = moveRequestFor(
    requests.data as MoveRequest[] | undefined,
    sitting.id,
    now
  );
  const free = trpc.reschedules.freeStarts.useQuery(
    { appointmentId: sitting.id },
    { enabled: isOpen && !waiting && !isUnconfirmed(sitting) }
  );
  const freeData = free.data as FreeStartsAnswer | undefined;
  const [day, setDay] = useState<string | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  useEffect(() => {
    setDay(null);
    setPick(null);
  }, [sitting.id]);
  const after = () => {
    setPick(null);
    void requests.refetch();
    void free.refetch();
    onMoved();
  };
  const ask = trpc.reschedules.ask.useMutation({
    onSuccess: () => {
      toast(`Asked ${artist} to move your sitting`);
      after();
    },
    onError: () => void free.refetch(),
  });
  // the ask being withdrawn, as it was when tapped: the answer may say it had already been agreed
  const withdrawing = useRef<MoveRequest | null>(null);
  const withdraw = trpc.reschedules.resolve.useMutation({
    onSuccess: (res: { status?: string } | undefined) => {
      toast(
        withdrawnWords(
          res?.status,
          b.artistName,
          withdrawing.current?.startsAt ?? sitting.startsAt,
          sitting.timeZone
        ),
        res?.status === "accepted" ? { tone: "attention" } : undefined
      );
      after();
    },
  });
  const stage = moveStage({
    sitting,
    requests: requests.data as MoveRequest[] | undefined,
    free: freeData,
    now,
  });
  // the server's own figure, else what the artist's public settings say
  const hours = freeData?.noticeHours ?? notice;
  const days = stage.kind === "open" ? stage.days : [];
  const shownDay = days.find(d => d.key === day) ?? days[0] ?? null;
  const busy = ask.isPending || withdraw.isPending;
  const error = ask.error || withdraw.error;
  const message = (
    <Button block icon="message" href={chat}>
      Message {artist}
    </Button>
  );
  return (
    <Group
      id="move"
      icon="calendar"
      title="Need to move?"
      dot={
        stage.kind === "asked" || stage.kind === "proposed" ? "waiting" : null
      }
      sub={moveSummary(stage, b.artistName, sitting.timeZone)}
      open={open}
      onToggle={onToggle}
    >
      <p className="tf-sub">
        Now:{" "}
        <span className="tf-mb-strong">
          {fmtWhen(sitting.startsAt, sitting.timeZone)}
        </span>
      </p>
      {stage.kind === "asked" ? (
        <>
          <StatusLine tone="waiting">
            Asked for {fmtWhen(stage.request.startsAt, sitting.timeZone)}
          </StatusLine>
          <p className="tf-sub">
            {Artist} has until{" "}
            {fmtWhen(stage.request.expiresAt, sitting.timeZone)} to answer. Your
            sitting stays at {fmtWhen(sitting.startsAt, sitting.timeZone)}{" "}
            unless they agree.
          </p>
          <Button
            block
            disabled={busy}
            onClick={() => {
              if (busy) return;
              withdrawing.current = stage.request;
              withdraw.mutate({ id: stage.request.id, action: "withdraw" });
            }}
          >
            {withdraw.isPending ? "Withdrawing…" : "Withdraw request"}
          </Button>
        </>
      ) : stage.kind === "proposed" ? (
        <>
          <StatusLine tone="waiting">
            {Artist} proposed{" "}
            {fmtWhen(stage.request.startsAt, sitting.timeZone)}
          </StatusLine>
          <p className="tf-sub">
            Agree or decline it in your messages. Your sitting stays as it is
            until you agree.
          </p>
          <Button block kind="primary" icon="message" href={chat}>
            Answer in messages
          </Button>
        </>
      ) : stage.kind === "closed" ? (
        <>
          <p className="tf-sub" role="status">
            {stage.reason}
          </p>
          {message}
        </>
      ) : free.error ? (
        <>
          <p className="tf-sub" role="alert">
            Free times could not be loaded. {readableError(free.error)}
          </p>
          <Button block onClick={() => void free.refetch()}>
            Try again
          </Button>
          {message}
        </>
      ) : stage.kind === "loading" ? (
        <p className="tf-sub" role="status">
          Finding {artist}’s free times…
        </p>
      ) : stage.kind === "full" ? (
        <>
          <p className="tf-sub">
            {Artist} has no free time of this length in the next four weeks.
            Message them to find another time.
          </p>
          {message}
        </>
      ) : (
        <>
          <p className="tf-sub">
            Choose a free time and {artist} agrees or declines. Your sitting
            stays as it is until they agree.
            {hours
              ? ` ${Artist} asks for ${hours} hours of notice to move a sitting.`
              : ""}
          </p>
          <Chips
            label="Day"
            scroll
            value={shownDay?.key ?? null}
            onChange={key => {
              setDay(key);
              setPick(null);
            }}
            options={days.map(d => ({
              value: d.key,
              label: d.label,
              sub: `${d.times.length} ${d.times.length === 1 ? "time" : "times"}`,
            }))}
          />
          {shownDay ? (
            <Chips
              label={`Times on ${shownDay.label}`}
              value={pick}
              onChange={setPick}
              options={shownDay.times.map(t => ({
                value: t.iso,
                label: t.label,
              }))}
            />
          ) : null}
          <Button
            block
            kind="primary"
            disabled={!pick || busy}
            onClick={() => {
              if (!pick || busy) return;
              ask.mutate({ appointmentId: sitting.id, startsAt: pick });
            }}
          >
            {ask.isPending
              ? "Asking…"
              : pick
                ? `Ask for ${fmtWhen(pick, sitting.timeZone)}`
                : "Choose a time"}
          </Button>
          {message}
        </>
      )}
      {error ? (
        <p className="tf-hint tf-hint--bad" role="alert">
          {readableError(error)}
        </p>
      ) : null}
    </Group>
  );
}

/* ---------------------------------------------------------------- arriving */
/**
 * On the sitting's day: "I have arrived" checks the client in (appointments.update, clientArrived),
 * and once in, "In the chair since 10:04 am" from the server's own arrival time. The server allows it
 * only on the sitting's day; its refusal is shown as it is.
 */
function ArriveLine({
  sitting,
  now,
  onArrived,
}: {
  sitting: ClientSitting;
  now: number;
  onArrived: () => void;
}) {
  const arrive = trpc.appointments.update.useMutation({
    onSuccess: () => onArrived(),
  });
  const words = arrivalWords(sitting);
  if (words)
    return (
      <section className="tf-card tf-mb-arrive" aria-label="Arrived">
        <StatusLine tone="paid">{words}</StatusLine>
      </section>
    );
  if (!canCheckIn(sitting, now)) return null;
  return (
    <section className="tf-card tf-mb-arrive" aria-label="Arriving">
      <p className="tf-sub">
        At the studio? Let {firstName(sitting.artist.name)} know you are here.
      </p>
      <Button
        block
        disabled={arrive.isPending}
        onClick={() => {
          if (arrive.isPending) return;
          arrive.mutate({ id: sitting.id, clientArrived: 1 });
        }}
      >
        {arrive.isPending ? "Checking you in…" : "I have arrived"}
      </Button>
      {arrive.error ? (
        <p className="tf-hint tf-hint--bad" role="alert">
          {readableError(arrive.error)}
        </p>
      ) : null}
    </section>
  );
}

/* ---------------------------------------------------------------- earlier time */
function WaitGroup({
  booking: b,
  entry,
  services,
  open,
  onToggle,
  onChanged,
}: {
  booking: Booking;
  entry: WaitEntry | null;
  /** The artist's services a client can name; empty hides the choice. */
  services: string[];
  open: string | null;
  onToggle: (id: string) => void;
  onChanged: () => void;
}) {
  const artist = artistWord(b.artistName);
  const [note, setNote] = useState("");
  const [service, setService] = useState<string | null>(null);
  // whether the client chose a service in this edit: only then is it sent, so a service list that
  // has not loaded, or no longer names the saved service, never clears it
  const [serviceChosen, setServiceChosen] = useState(false);
  // editing the note and service of a place already held
  const [editing, setEditing] = useState(false);
  const join = trpc.waitlist.join.useMutation({ onSuccess: onChanged });
  const save = trpc.waitlist.join.useMutation({
    onSuccess: (res: { updated?: boolean } | undefined) => {
      setEditing(false);
      toast(
        res?.updated === false
          ? "Nothing changed: an offer is waiting for your answer"
          : "Saved"
      );
      onChanged();
    },
  });
  const leave = trpc.waitlist.leave.useMutation({
    onSuccess: () => {
      toast("Taken off the earlier-time list");
      onChanged();
    },
  });
  const on = !!entry;
  const busy = join.isPending || leave.isPending || save.isPending;
  const held = !!b.next && !(b.plan?.requiresDeposit || b.plan?.paymentState);
  const error = join.error || leave.error || save.error;
  const known = (name: string | null | undefined) =>
    name && services.includes(name) ? name : null;
  const serviceChips = services.length ? (
    <Chips
      label="What you are waiting for"
      value={service ?? ""}
      onChange={v => {
        setService(v ? v : null);
        setServiceChosen(true);
      }}
      options={[
        { value: "", label: "Anything" },
        ...services.map(n => ({ value: n, label: n })),
      ]}
    />
  ) : null;
  return (
    <Group
      id="wait"
      icon="hourglass"
      title="Earlier time"
      dot={on ? "paid" : null}
      sub={
        on ? "On. You hear if one opens" : "Tell me if an earlier time opens"
      }
      open={open}
      onToggle={onToggle}
    >
      <div className="tf-mb-share">
        <div className="tf-grow">
          <div className="tf-mb-strong" id="tf-mb-wait">
            Tell me if an earlier time opens
          </div>
          <div className="tf-sub">
            {held
              ? "Your booking stays as it is unless you take one."
              : "Your quote stays exactly as it is."}
          </div>
        </div>
        <Toggle
          checked={on}
          labelledBy="tf-mb-wait"
          disabled={busy || !b.conversationId}
          onChange={next => {
            if (busy || !b.conversationId) return;
            if (next)
              join.mutate({
                conversationId: b.conversationId,
                note: note.trim(),
                ...(service ? { serviceName: service } : {}),
              });
            else if (entry) leave.mutate({ id: entry.id });
          }}
        />
      </div>
      {!on ? (
        <>
          {serviceChips}
          <TextField
            label={`A note for ${artist} (optional)`}
            value={note}
            onChange={setNote}
            maxLength={500}
            placeholder="Mornings suit me best"
            hint="Sent with your request to join. You can change it later here."
          />
        </>
      ) : editing && entry!.status === "waiting" ? (
        <>
          {serviceChips}
          <TextField
            label={`Your note for ${artist}`}
            value={note}
            onChange={setNote}
            maxLength={500}
            placeholder="Mornings suit me best"
          />
          <div className="tf-line">
            <Button
              kind="primary"
              disabled={busy || !b.conversationId}
              onClick={() => {
                if (busy || !b.conversationId) return;
                save.mutate({
                  conversationId: b.conversationId,
                  note: note.trim(),
                  // left out, the server keeps the service already saved
                  ...(services.length && serviceChosen
                    ? { serviceName: service }
                    : {}),
                });
              }}
            >
              {save.isPending ? "Saving…" : "Save"}
            </Button>
            <Button disabled={busy} onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <>
          <StatusLine tone="paid">
            {entry!.status === "offered"
              ? "A time has opened for you"
              : "On the list"}
          </StatusLine>
          {entry!.serviceName ? (
            <p className="tf-sub">Waiting for: {entry!.serviceName}</p>
          ) : null}
          {entry!.note ? (
            <p className="tf-sub">Your note: {entry!.note}</p>
          ) : null}
          {entry!.status === "waiting" ? (
            <Button
              small
              icon="edit"
              disabled={busy}
              onClick={() => {
                setNote(entry!.note ?? "");
                setService(known(entry!.serviceName));
                setServiceChosen(false);
                setEditing(true);
              }}
            >
              Change note or service
            </Button>
          ) : null}
          <p className="tf-cap">
            If a time opens, {artist} offers it to the people waiting. The first
            to take it and pay the deposit gets it.
          </p>
        </>
      )}
      {error ? (
        <p className="tf-hint tf-hint--bad" role="alert">
          {readableError(error)}
        </p>
      ) : null}
    </Group>
  );
}

function OfferCard({
  booking: b,
  zone,
  entry,
  accepted,
  news,
  sittings,
  onReview,
  onChanged,
  onMoved,
}: {
  booking: Booking;
  /** The artist's zone: an offered time is theirs. */
  zone: string;
  entry: WaitEntry | null;
  accepted: WaitEntry | null;
  /** What closed an offer here lately: taken by someone else, refunded, closed. */
  news: { tone: "attention" | "waiting"; text: string } | null;
  /** The client's sittings still to come, for taking the time instead of one. */
  sittings: readonly ClientSitting[];
  onReview: (planId: number, conversationId: number) => void;
  onChanged: () => void;
  onMoved: () => void;
}) {
  if (accepted?.sessionPlanId)
    return (
      <section
        className="tf-card tf-card--strong tf-mb-offer"
        aria-label="Earlier time you took"
      >
        <StatusLine tone="waiting">
          {accepted.source === "slot_offer"
            ? "Last-minute time waiting for its deposit"
            : "Earlier time waiting for its deposit"}
        </StatusLine>
        {accepted.startsAt ? (
          <div className="tf-mb-offer-when">
            {fmtWhen(accepted.startsAt, zone)}
          </div>
        ) : null}
        <ZoneNote timeZone={zone} />
        <Button
          kind="primary"
          big
          block
          onClick={() =>
            onReview(accepted.sessionPlanId!, accepted.conversationId)
          }
        >
          Review the deposit
        </Button>
        <p className="tf-cap tf-mb-centre">
          {offerHoldWords(
            accepted,
            accepted.keptUntil ? fmtWhen(accepted.keptUntil, zone) : null
          )}
        </p>
      </section>
    );
  if (!entry || entry.status !== "offered" || entry.expired || !entry.startsAt)
    return news ? (
      <section
        className="tf-card tf-mb-offer"
        aria-label="An offered time has closed"
      >
        <StatusLine tone={news.tone}>{news.text}</StatusLine>
      </section>
    ) : null;
  return (
    <OpenOffer
      booking={b}
      zone={zone}
      entry={{ ...entry, startsAt: entry.startsAt }}
      sittings={sittings}
      onReview={onReview}
      onChanged={onChanged}
      onMoved={onMoved}
    />
  );
}

/**
 * An offer still open: take it as a new booking (accept, then the deposit), or instead of a later
 * sitting of the same length (takeAsMove). Its own component, so the screens that never show an open
 * offer never reach for these calls.
 */
function OpenOffer({
  booking: b,
  zone,
  entry,
  sittings,
  onReview,
  onChanged,
  onMoved,
}: {
  booking: Booking;
  zone: string;
  entry: WaitEntry & { startsAt: string };
  sittings: readonly ClientSitting[];
  onReview: (planId: number, conversationId: number) => void;
  onChanged: () => void;
  onMoved: () => void;
}) {
  const accept = trpc.waitlist.accept.useMutation();
  const move = trpc.waitlist.takeAsMove.useMutation();
  const artist = artistWord(b.artistName);
  const slot = entry.source === "slot_offer";
  const deposit = entry.depositCents ?? 0;
  const fee = bookingFee(deposit);
  const until = entry.expiresAt ? fmtWhen(entry.expiresAt, zone) : null;
  const held = !!b.next && !(b.plan?.requiresDeposit || b.plan?.paymentState);
  const from = movableSitting(entry, sittings);
  const list = entry.listEstimateCents ?? 0;
  const off =
    slot && entry.estimateCents && list > entry.estimateCents
      ? list - entry.estimateCents
      : 0;
  const busy = accept.isPending || move.isPending;
  const offerId = entry.id;
  const conversationId = entry.conversationId;
  return (
    <section
      className="tf-card tf-card--strong tf-mb-offer"
      aria-label={slot ? "A last-minute time" : "An earlier time has opened"}
    >
      <div className="tf-line tf-line--between">
        <StatusLine tone="waiting">
          {slot ? "A last-minute time" : "An earlier time opened"}
        </StatusLine>
        {/* a time kept for them says so, with the same moment, below */}
        {until && !entry.keptUntil ? (
          <span className="tf-cap">Open until {until}</span>
        ) : null}
      </div>
      <div className="tf-mb-offer-when">{fmtWhen(entry.startsAt, zone)}</div>
      <ZoneNote timeZone={zone} />
      <p className="tf-sub">
        {entry.serviceName && slot ? `${entry.serviceName}, ` : ""}
        {entry.durationMinutes
          ? `${Math.round((entry.durationMinutes / 60) * 10) / 10} h, `
          : ""}
        {entry.estimateCents
          ? off
            ? `${amount(entry.estimateCents)} (usually ${amount(list)}). `
            : `${amount(entry.estimateCents)}. `
          : ""}
        {deposit
          ? `Deposit ${formatAud(deposit)} plus ${formatAud(fee)} booking fee.`
          : ""}
      </p>
      <OfferTakeWays
        moveFrom={from ? fmtWhen(from.startsAt, from.timeZone) : null}
        busy={busy}
        pending={accept.isPending ? "deposit" : move.isPending ? "move" : null}
        onDeposit={() => {
          if (busy) return;
          accept.mutate(
            { id: offerId },
            {
              onSuccess: d => {
                onChanged();
                onReview(d.sessionPlanId, conversationId);
              },
              onError: e => {
                toast(readableError(e), { tone: "attention" });
                onChanged();
              },
            }
          );
        }}
        onMove={() => {
          if (busy || !from) return;
          move.mutate(
            { id: offerId, appointmentId: from.id },
            {
              onSuccess: d => {
                toast(
                  `Your booking moved to ${fmtWhen(d?.startsAt ?? entry.startsAt!, from.timeZone)}`
                );
                onMoved();
              },
              onError: e => {
                toast(readableError(e), { tone: "attention" });
                onChanged();
              },
            }
          );
        }}
      />
      <p className="tf-cap tf-mb-centre">
        {offerHoldWords(
          entry,
          entry.keptUntil ? fmtWhen(entry.keptUntil, zone) : null
        )}
      </p>
      {from || held ? (
        <p className="tf-cap tf-mb-centre">
          {from
            ? `Or book it as well: your ${fmtDay(from.startsAt, from.timeZone)} sitting stays unless you choose to move it.`
            : `This is a separate booking. Your ${fmtDay(b.next!.startsAt, b.next!.timeZone)} sitting stays as it is unless you change it with ${artist}.`}
        </p>
      ) : null}
    </section>
  );
}
