import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { bookingProjectKey } from "../../../../shared/clientBookingGroups";
import { ClientOffers } from "../components/Offers";
import {
  nextProjectSitting,
  notConfirmedYet,
  orderedProjectGroups,
} from "../data/projectProgress";
import { Button, Card, Row, SectionLabel, StatusChip } from "../flow/controls";
import { FlowScreen, TopBar } from "../flow/FlowScreen";
import { Icon } from "../flow/icons";
import { formatAud } from "../flow/money";
import { prefersReducedMotion } from "../flow/motion";
import {
  amount,
  bookingFee,
  consultIdea,
  fmtWhen,
} from "../flow/client/bookingView";
import "../flow/client/client.css";
import { SessionPlanCheckoutSheet } from "./Checkout";

/**
 * All bookings (/bookings): every project with every artist, quotes and payment requests, forms to sign,
 * requests and consultations, vouchers and offers, and completed projects. My booking (/home) shows one
 * booking at a time; this is the whole list behind it.
 */
export default function ClientBookings() {
  const bookings = trpc.appointments.getClientBookings.useQuery({
    tab: "upcoming",
  });
  const past = trpc.appointments.getClientBookings.useQuery({ tab: "past" });
  const plans = trpc.sessionPlans.getByClient.useQuery();
  const [plan, setPlan] = useState<{
    id: number;
    conversationId: number;
  } | null>(null);
  const [showDone, setShowDone] = useState(false);
  const pending = (plans.data || []).filter(
    p => p.paymentState || (p.requiresDeposit ?? p.status === "pending")
  );
  const appointments = bookings.data?.appointments || [];
  const standaloneProposals = pending.filter(
    p => !appointments.some(a => a.sessionPlanId === p.id)
  );
  const groups = orderedProjectGroups(appointments);
  const completedGroups = orderedProjectGroups(past.data?.appointments || []);
  const requests = bookings.data?.pendingRequests || [];
  const consults = bookings.data?.pendingConsults || [];
  const next = nextProjectSitting(appointments);
  const dueForms = appointments.filter(
    a =>
      a.pendingFormCount > 0 &&
      a.conversationId &&
      !["completed", "cancelled", "no-show"].includes(a.status)
  );
  const formHref = (a: (typeof appointments)[number]) =>
    `/projects/${a.conversationId}?session=${a.id}&action=forms`;
  const formRow = (a: (typeof appointments)[number], isNext = false) => (
    <Row
      key={a.id}
      href={formHref(a)}
      lead={
        <span className="tf-mb-ico" aria-hidden="true">
          <Icon name="sign" size={20} />
        </span>
      }
      title={
        isNext ? "Forms needed for your next sitting" : "Complete sitting forms"
      }
      sub={`${a.artist.name} · ${fmtWhen(a.startsAt, a.timeZone)} · ${a.pendingFormCount} ${a.pendingFormCount === 1 ? "form" : "forms"} to sign${isNext && notConfirmedYet(a) ? " · Not confirmed yet" : ""}`}
      chevron
    />
  );
  const openPlan = (p: (typeof pending)[number]) =>
    setPlan({ id: p.id, conversationId: p.conversationId || 0 });
  const planRow = (p: (typeof pending)[number], title?: string) => {
    const fee = p.platformFeeCents ?? bookingFee(p.depositTotalCents);
    return (
      <Row
        key={p.id}
        onClick={() => openPlan(p)}
        title={
          title ??
          (p.paymentState
            ? "Check payment status"
            : "Review quote and pay the deposit")
        }
        sub={
          p.paymentState
            ? "Your payment is being confirmed. Please do not pay again."
            : `${formatAud(p.depositTotalCents)} deposit plus ${formatAud(fee)} booking fee`
        }
        chevron
      />
    );
  };

  const projectCards = (
    list: ReturnType<typeof orderedProjectGroups<(typeof appointments)[number]>>
  ) =>
    list.map(sittings => {
      const first = sittings[0];
      const key = bookingProjectKey(first);
      const upcoming = nextProjectSitting(sittings);
      const proposal = pending.find(p => p.id === first.sessionPlanId);
      const title =
        sittings.find(a => a.projectName)?.projectName ||
        first.serviceName ||
        "Tattoo project";
      return (
        <Card key={key} className="tf-mb-project">
          <div className="tf-line tf-line--between tf-line--top">
            <div className="tf-grow">
              <div className="tf-mb-strong">{title}</div>
              <div className="tf-sub">{first.artist.name}</div>
            </div>
            <span className="tf-cap">
              {sittings.filter(a => a.status === "completed").length} of{" "}
              {sittings.length} done
            </span>
          </div>
          <ol className="tf-mb-sits" aria-label="Project dates">
            {sittings.map(a => (
              <li
                key={a.id}
                className={
                  ["cancelled", "no-show"].includes(a.status)
                    ? "tf-mb-sit is-gone"
                    : a.status === "completed"
                      ? "tf-mb-sit is-done"
                      : a.id === upcoming?.id
                        ? "tf-mb-sit is-next"
                        : "tf-mb-sit"
                }
              >
                <i className="tf-mb-sit-dot" aria-hidden="true" />
                <div className="tf-mb-sit-main">
                  <div className="tf-mb-sit-when">
                    {a.startsAt
                      ? fmtWhen(a.startsAt, a.timeZone)
                      : "Date to be arranged"}
                  </div>
                  <div className="tf-sub">
                    {a.balanceDueCents > 0
                      ? `${amount(a.balanceDueCents)} still to pay`
                      : a.status === "completed"
                        ? "Paid"
                        : ""}
                  </div>
                </div>
                {a.id === upcoming?.id && notConfirmedYet(a) ? (
                  <StatusChip tone="waiting">Not confirmed yet</StatusChip>
                ) : a.rescheduled ? (
                  <StatusChip tone="waiting">Rescheduled</StatusChip>
                ) : a.status === "completed" ? (
                  <StatusChip tone="paid">Done</StatusChip>
                ) : a.id === upcoming?.id ? (
                  <span className="tf-mb-sit-tag">Next</span>
                ) : null}
              </li>
            ))}
          </ol>
          {proposal ? planRow(proposal) : null}
          {sittings
            .filter(a => a.paymentRequest)
            .map(a => (
              <Row
                key={a.id}
                href={`/pay/${a.paymentRequest!.token}`}
                title={`Payment requested · ${formatAud(a.paymentRequest!.amountCents)}`}
                sub={`Plus ${formatAud(bookingFee(a.paymentRequest!.amountCents))} booking fee`}
                chevron
              />
            ))}
          <div className="tf-mb-project-links">
            <Button small href={`/home?booking=${encodeURIComponent(key)}`}>
              Show on My booking
            </Button>
            {first.conversationId ? (
              <Button
                small
                kind="quiet"
                href={`/projects/${first.conversationId}?project=${encodeURIComponent(key)}`}
              >
                Details and payments
              </Button>
            ) : null}
          </div>
        </Card>
      );
    });

  const loading = bookings.isLoading || plans.isLoading;
  const error = bookings.error || plans.error;
  // /bookings#vouchers (from My booking) lands on the vouchers once the sections above have their
  // height. The vouchers load on their own, so for a moment the page may be too short to bring them
  // up: it lands again as they grow, until the client scrolls or touches the page themselves.
  const landed = useRef(false);
  const [asked, setAsked] = useState(0);
  // an alert about a voucher, tapped while this page is already open, only changes the address
  useEffect(() => {
    const again = () => {
      if (window.location.hash !== "#vouchers") return;
      // a sheet opening here adds its own entry at this same address: the page stays where it is
      if (window.history.state?.tfSheet) return;
      landed.current = false;
      setAsked(n => n + 1);
    };
    window.addEventListener("hashchange", again);
    window.addEventListener("pushState", again);
    return () => {
      window.removeEventListener("hashchange", again);
      window.removeEventListener("pushState", again);
    };
  }, []);
  useEffect(() => {
    if (loading || landed.current) return;
    if (typeof window === "undefined" || window.location.hash !== "#vouchers")
      return;
    const section = document.getElementById("vouchers");
    if (!section) return;
    landed.current = true;
    const land = (smooth: boolean) =>
      section.scrollIntoView?.({
        block: "start",
        behavior: smooth && !prefersReducedMotion() ? "smooth" : "auto",
      });
    land(true);
    if (typeof ResizeObserver === "undefined") return;
    const grow = new ResizeObserver(() => land(false));
    grow.observe(section);
    const stop = () => {
      grow.disconnect();
      clearTimeout(timer);
      for (const e of ["wheel", "touchstart", "keydown", "pointerdown"])
        window.removeEventListener(e, stop, true);
    };
    const timer = setTimeout(stop, 2500);
    for (const e of ["wheel", "touchstart", "keydown", "pointerdown"])
      window.addEventListener(e, stop, true);
    return stop;
  }, [loading, asked]);
  const nothing =
    !loading &&
    !error &&
    !groups.length &&
    !pending.length &&
    !requests.length &&
    !consults.length;

  return (
    <FlowScreen name="bookings" tourTitle="All bookings">
      <TopBar back="/home" title="All bookings" />
      {loading ? (
        <p className="tf-sub" role="status">
          Loading your bookings…
        </p>
      ) : null}
      {error ? (
        <Card className="tf-stack" role="alert">
          <p>
            Your bookings could not be loaded. Check your connection and try
            again.
          </p>
          <Button
            onClick={() => {
              void bookings.refetch();
              void plans.refetch();
            }}
          >
            Try again
          </Button>
        </Card>
      ) : null}

      {dueForms.length ? (
        <>
          {next && dueForms.some(a => a.id === next.id) ? (
            <Card flush className="tf-mb-list">
              {formRow(next, true)}
            </Card>
          ) : null}
          {dueForms.some(a => a.id !== next?.id) ? (
            <section
              aria-label="Forms for other sittings"
              className="tf-mb-section"
            >
              <SectionLabel>Forms for other sittings</SectionLabel>
              <Card flush className="tf-mb-list">
                {dueForms.filter(a => a.id !== next?.id).map(a => formRow(a))}
              </Card>
            </section>
          ) : null}
        </>
      ) : null}

      {standaloneProposals.length ? (
        <section aria-label="Quotes" className="tf-mb-section">
          <SectionLabel>Quotes</SectionLabel>
          <Card flush className="tf-mb-list">
            {standaloneProposals.map(p =>
              planRow(
                p,
                `${p.projectName || "Quote"} · ${p.artist?.name || "Your artist"}`
              )
            )}
          </Card>
        </section>
      ) : null}

      {groups.length ? (
        <section aria-label="Your projects" className="tf-mb-section">
          <SectionLabel>Your projects</SectionLabel>
          {projectCards(groups)}
        </section>
      ) : null}

      {requests.length || consults.length ? (
        <section
          aria-label="Requests with your artists"
          className="tf-mb-section"
        >
          <SectionLabel>Requests with your artists</SectionLabel>
          <Card flush className="tf-mb-list">
            {requests.map(r => (
              <Row
                key={`r${r.id}`}
                href={
                  r.conversationId
                    ? `/chat/${r.conversationId}`
                    : "/conversations"
                }
                title={`Request with ${r.artistName}`}
                sub={
                  r.description ||
                  "Your tattoo idea. Dates appear when your artist sends a quote."
                }
                chevron
              />
            ))}
            {consults.map(c => (
              <Row
                key={`c${c.id}`}
                href={
                  c.conversationId
                    ? `/chat/${c.conversationId}`
                    : "/conversations"
                }
                title={`Request with ${c.artistName}`}
                sub={
                  consultIdea(c) ??
                  "Your tattoo idea. Dates appear when your artist sends a quote."
                }
                chevron
              />
            ))}
          </Card>
        </section>
      ) : null}

      <section
        id="vouchers"
        aria-label="Vouchers and offers"
        className="tf-mb-section tf-mb-legacy"
      >
        <ClientOffers />
      </section>

      {nothing ? (
        <Card className="tf-stack">
          <p className="tf-mb-strong">No active bookings or requests</p>
          <p className="tf-sub">
            Send an idea through your artist&rsquo;s booking link. Your request
            and its progress will appear here.
          </p>
          <Button href="/discover">Discover artists</Button>
        </Card>
      ) : null}

      <section aria-label="Completed projects" className="tf-mb-section">
        <button
          type="button"
          className="tf-card tf-mb-group-head tf-mb-done-toggle"
          aria-expanded={showDone}
          onClick={() => setShowDone(o => !o)}
        >
          <span className="tf-mb-group-main">
            <span className="tf-mb-group-title">
              Completed projects
              {past.data ? ` · ${completedGroups.length}` : ""}
            </span>
          </span>
          <span className="tf-mb-chev" aria-hidden="true">
            <Icon name="down" size={18} />
          </span>
        </button>
        {showDone ? (
          past.isLoading ? (
            <p className="tf-sub" role="status">
              Loading…
            </p>
          ) : past.error ? (
            <Button onClick={() => void past.refetch()}>Try again</Button>
          ) : completedGroups.length ? (
            projectCards(completedGroups)
          ) : (
            <p className="tf-sub">No completed projects yet.</p>
          )
        ) : null}
      </section>

      <Card flush className="tf-mb-list">
        <Row href="/waitlist" title="Earlier-time offers" chevron />
        <Row href="/purchases" title="Your purchases" chevron />
        <Row href="/discover" title="Explore artists" chevron />
      </Card>

      {plan ? (
        <SessionPlanCheckoutSheet
          sessionPlanId={plan.id}
          conversationId={plan.conversationId}
          onClose={() => {
            setPlan(null);
            void plans.refetch();
            void bookings.refetch();
          }}
        />
      ) : null}
    </FlowScreen>
  );
}
