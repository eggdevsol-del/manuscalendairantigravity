import { NumericInput } from "@/components/ui/numeric-input";
import { useEffect, useRef, useState } from "react";
import { useSearch } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { PAYMENT_TIERS, resolvePaymentTier, roundCents } from "@shared/fees";
import { ZoneNote } from "../flow/pay/ZoneNote";
import { LATEST_TYPED, UNREADABLE_TIME, typedInstant } from "../flow/typedTime";
import {
  bookingDate,
  money,
  zoneName,
} from "@/features/workspace/bookingPresentation";
import { getBusinessTimezone } from "@shared/utils/timezone";
import { SheetShell } from "@/components/ui/overlays/sheet-shell";
import { SessionPlanCheckoutSheet } from "./Checkout";
import { LiveStage } from "../design/live";
import { initials } from "../design/LockParts";
import {
  Action,
  ActionLink,
  Feedback,
  Panel,
  Screen,
  Status,
} from "../design/primitives";
import {
  OutsideHoursConfirm,
  useOutsideHours,
} from "../components/OutsideHoursConfirm";
/** A time on the artist's clock, or a short wait while that clock is being read. */
function OfferTime({ at, zone }: { at: string; zone: string | null }) {
  return <>{zone ? bookingDate(at, zone) : "Checking the time"}</>;
}

export default function Waitlist() {
  const { user } = useAuth();
  const artist = user?.role === "artist" || user?.role === "admin";
  const settings = trpc.artistSettings.get.useQuery(undefined, {
    enabled: artist,
  });
  const config =
    PAYMENT_TIERS[resolvePaymentTier(settings.data?.subscriptionTier)];
  const query = trpc.waitlist.list.useQuery(undefined, {
    refetchInterval: 30000,
  });
  // every time here is on the artist's clock: their own saved zone, or for a client the zone of the
  // artist each offer came from, read with the conversation it is in
  const conversations = trpc.conversations.list.useQuery(undefined, {
    enabled: !artist,
  });
  const zone = getBusinessTimezone(settings.data?.timeZone);
  // null until it is known: no time is said on a clock that may be the wrong one
  const zoneOf = (conversationId: number | null) => {
    if (artist) return settings.data ? zone : null;
    const from = conversations.data?.find(c => c.id === conversationId);
    return from ? getBusinessTimezone(from.artistTimeZone) : null;
  };
  // the artist's last-minute slot offers are a posted time, not people waiting: the calendar shows
  // them, with their count and discount, so this list shows only who joined the waitlist
  const shown = query.data?.filter(
    row => !(artist && row.source === "slot_offer")
  );
  const [offering, setOffering] = useState<number | null>(null);
  const [checkout, setCheckout] = useState<{
    id: number;
    conversationId: number;
  } | null>(null);
  const [withdraw, setWithdraw] = useState<number | null>(null);
  const [draft, setDraft] = useState({
    startsAt: "",
    duration: "60",
    estimate: "",
    deposit: "",
    expiry: "24",
  });
  const offer = trpc.waitlist.offer.useMutation({
    onSuccess: () => {
      startOffer(null);
      void query.refetch();
    },
    onError: e => {
      const asked = hours.refuse(e);
      setAsked(asked);
      if (asked) setHoursAttention(n => n + 1);
    },
  });
  const accept = trpc.waitlist.accept.useMutation({
    onSuccess: (data, variables) => {
      const row = query.data?.find(row => row.id === variables.id);
      if (row)
        setCheckout({
          id: data.sessionPlanId,
          conversationId: row.conversationId,
        });
      void query.refetch();
    },
  });
  const leave = trpc.waitlist.leave.useMutation({
    onSuccess: () => {
      setWithdraw(null);
      void query.refetch();
    },
  });
  // "Fill this day" on the calendar links here with ?offer=<entry>&start=<local time> to pre-fill the offer.
  const search = useSearch();
  const linked = useRef(new URLSearchParams(search));
  useEffect(() => {
    const id = Number(linked.current.get("offer"));
    if (!id || !query.data?.some(row => row.id === id)) return;
    setDraft(d => ({ ...d, startsAt: linked.current.get("start") || "" }));
    startOffer(id);
    linked.current = new URLSearchParams();
  }, [query.data]);
  // An outside-hours refusal the offer sheet can ask about is answered there, not shown as a failure.
  const [asked, setAsked] = useState(false);
  const offerError = offer.error && !asked ? offer.error : null;
  const error = offerError || accept.error || leave.error;
  // null while the time is empty or cannot be read: it is never worked out or sent then
  const startsAt = typedInstant(draft.startsAt, zone);
  const offered = new Date(startsAt ?? NaN);
  const hours = useOutsideHours(
    offering !== null && startsAt
      ? [
          {
            start: offered,
            end: new Date(+offered + Number(draft.duration) * 60000),
          },
        ]
      : [],
    settings.data?.workSchedule,
    zone
  );
  const [hoursAttention, setHoursAttention] = useState(0);
  const [held, setHeld] = useState(false);
  // Each offer is asked about its own sitting: an answer given for one never carries to the next.
  const startOffer = (id: number | null) => {
    hours.reset();
    setHeld(false);
    setOffering(id);
  };
  return (
    <Screen
      title={artist ? "Cancellation waitlist" : "Earlier appointments"}
      subtitle={
        artist
          ? "Offer a space to a client who’s ready for it."
          : "Offers from your artist when a space opens up."
      }
      back={artist ? "/business" : "/bookings"}
    >
      <Feedback
        loading={query.isLoading}
        error={query.error}
        onRetry={() => query.refetch()}
      />
      <Feedback
        error={artist ? settings.error : conversations.error}
        onRetry={() => (artist ? settings : conversations).refetch()}
      />
      {error && <p role="alert">{error.message}</p>}
      {artist && <WaitingRow rows={shown || []} />}
      {shown?.length === 0 && (
        <Panel>
          <p>
            {artist
              ? "No clients have joined yet. Clients can opt in from their booking workspace."
              : "Open your booking workspace to join your artist’s cancellation waitlist."}
          </p>
        </Panel>
      )}
      {shown?.map(row => (
        <Panel key={row.id}>
          <div className="v3-inline">
            <h2>{row.name || (artist ? "Client" : "Artist")}</h2>
            <Status
              tone={row.planStatus === "accepted" ? "success" : "neutral"}
            >
              {row.planStatus === "accepted"
                ? "Booked"
                : row.expired
                  ? "Expired"
                  : row.status === "accepted"
                    ? "Awaiting deposit"
                    : row.status}
            </Status>
          </div>
          {row.note && <p>{row.note}</p>}
          {row.startsAt && (
            <p>
              <OfferTime at={row.startsAt} zone={zoneOf(row.conversationId)} />{" "}
              · {row.durationMinutes} minutes
            </p>
          )}
          {row.estimateCents != null && (
            <dl className="v3-facts">
              <div>
                <dt>Session estimate</dt>
                <dd>{money(row.estimateCents)}</dd>
              </div>
              <div>
                <dt>Deposit</dt>
                <dd>{money(row.depositCents || 0)} plus platform fee</dd>
              </div>
            </dl>
          )}
          {row.status === "offered" && row.expiresAt && (
            <p className="v3-muted">
              Respond by{" "}
              <OfferTime at={row.expiresAt} zone={zoneOf(row.conversationId)} />
              . Dates are confirmed after payment and availability is checked
              again.
            </p>
          )}
          {row.startsAt && zoneOf(row.conversationId) && (
            <ZoneNote
              timeZone={zoneOf(row.conversationId)}
              className="v3-muted"
            />
          )}
          <div className="v3-inline">
            {artist &&
              ["waiting", "offered", "declined"].includes(row.status) && (
                <Action
                  onClick={() => {
                    setDraft({
                      startsAt: "",
                      duration: "60",
                      estimate: "",
                      deposit: "",
                      expiry: "24",
                    });
                    offer.reset();
                    startOffer(row.id);
                  }}
                >
                  Offer a time
                </Action>
              )}
            {!artist && row.status === "offered" && !row.expired && (
              <Action
                disabled={accept.isPending}
                onClick={() => accept.mutate({ id: row.id })}
              >
                {accept.isPending
                  ? "Checking availability…"
                  : "Accept offer & review deposit"}
              </Action>
            )}
            {!artist &&
              row.status === "accepted" &&
              row.planStatus === "pending" &&
              row.sessionPlanId && (
                <Action
                  onClick={() =>
                    setCheckout({
                      id: row.sessionPlanId!,
                      conversationId: row.conversationId,
                    })
                  }
                >
                  Continue to deposit
                </Action>
              )}
            {["waiting", "offered"].includes(row.status) && (
              <Action
                tone="quiet"
                onClick={() => {
                  leave.reset();
                  setWithdraw(row.id);
                }}
              >
                {artist ? "Withdraw" : "Leave waitlist"}
              </Action>
            )}
            <ActionLink href={`/chat/${row.conversationId}`}>
              Message
            </ActionLink>
          </div>
        </Panel>
      ))}
      {offering !== null && (
        <SheetShell
          isOpen
          title="Offer an available time"
          onClose={() => {
            if (!offer.isPending) setOffering(null);
          }}
        >
          <form
            className="v3-form"
            onSubmit={e => {
              e.preventDefault();
              if (!startsAt) return;
              if (hours.pending.length) {
                setHeld(true);
                setHoursAttention(n => n + 1);
                return;
              }
              offer.mutate({
                confirmedOutsideHours: hours.confirmed,
                timeZone: zone,
                id: offering,
                startsAt,
                durationMinutes: Number(draft.duration),
                estimateCents: Math.round(Number(draft.estimate) * 100),
                depositCents: config.depositCustomisable
                  ? Math.round(Number(draft.deposit) * 100)
                  : roundCents(
                      (Math.round(Number(draft.estimate) * 100) *
                        config.defaultDepositPercent) /
                        100
                    ),
                expiresInHours: Number(draft.expiry),
              });
            }}
          >
            <p>
              The client reviews the price and pays the deposit before the
              session is confirmed.
            </p>
            <fieldset
              disabled={
                offer.isPending || settings.isLoading || !!settings.error
              }
            >
              <label>
                Date and time
                <input
                  aria-label="Offer date and time"
                  type="datetime-local"
                  required
                  max={LATEST_TYPED}
                  value={draft.startsAt}
                  onChange={e =>
                    setDraft({ ...draft, startsAt: e.target.value })
                  }
                />
                <small>{zoneName(zone)}</small>
              </label>
              {draft.startsAt && !startsAt && (
                <p role="alert">{UNREADABLE_TIME}</p>
              )}
              {(
                [
                  ["duration", "Duration in minutes", 15, 1440, 1],
                  ["estimate", "Session estimate · AUD", 1, 100000, 0.01],
                  [
                    "deposit",
                    "Deposit · AUD",
                    1,
                    Number(draft.estimate) || 100000,
                    0.01,
                  ],
                  ["expiry", "Offer valid for hours", 1, 72, 1],
                ] as const
              ).map(([key, label, min, max, step]) => (
                <label key={key}>
                  {label}
                  <NumericInput
                    type="number"
                    required
                    min={min}
                    max={max}
                    step={step}
                    readOnly={key === "deposit" && !config.depositCustomisable}
                    value={
                      key === "deposit" && !config.depositCustomisable
                        ? (
                            roundCents(
                              (Math.round(Number(draft.estimate) * 100) *
                                config.defaultDepositPercent) /
                                100
                            ) / 100
                          ).toFixed(2)
                        : draft[key]
                    }
                    onChange={e =>
                      setDraft({ ...draft, [key]: e.target.value })
                    }
                  />
                </label>
              ))}
              {!config.depositCustomisable && (
                <p className="v3-muted">
                  Free plan deposits are fixed at {config.defaultDepositPercent}
                  %.
                </p>
              )}
              <Feedback
                error={settings.error}
                onRetry={() => settings.refetch()}
              />
              <OutsideHoursConfirm
                issues={hours.issues}
                confirmed={hours.confirmed}
                onToggle={hours.toggle}
                attention={hoursAttention}
              />
              {held && hours.pending.length > 0 && (
                <p role="alert">
                  Confirm this sitting outside your business hours, or change
                  the time.
                </p>
              )}
              {offerError && <p role="alert">{offerError.message}</p>}
              <Action type="submit">
                {offer.isPending ? "Sending…" : "Send offer"}
              </Action>
            </fieldset>
          </form>
        </SheetShell>
      )}
      {withdraw !== null && (
        <SheetShell
          isOpen
          title={
            artist ? "Withdraw this waitlist entry?" : "Leave this waitlist?"
          }
          onClose={() => {
            if (!leave.isPending) setWithdraw(null);
          }}
        >
          <div className="v3-stack">
            <p>Existing confirmed appointments stay booked.</p>
            {leave.error && <p role="alert">{leave.error.message}</p>}
            <Action
              tone="danger"
              disabled={leave.isPending}
              onClick={() => leave.mutate({ id: withdraw })}
            >
              {leave.isPending
                ? "Updating…"
                : artist
                  ? "Withdraw entry"
                  : "Leave waitlist"}
            </Action>
            <Action
              tone="secondary"
              disabled={leave.isPending}
              onClick={() => setWithdraw(null)}
            >
              Keep waiting
            </Action>
          </div>
        </SheetShell>
      )}
      {checkout && (
        <SessionPlanCheckoutSheet
          sessionPlanId={checkout.id}
          conversationId={checkout.conversationId}
          onClose={() => {
            setCheckout(null);
            void query.refetch();
          }}
        />
      )}
    </Screen>
  );
}

/** Everyone ready to come in sooner, as a row of faces: who is waiting and who has an offer. */
function WaitingRow({
  rows,
}: {
  rows: {
    id: number;
    name: string | null;
    status: string;
    expired?: boolean;
  }[];
}) {
  const ready = rows.filter(
    r => ["waiting", "offered"].includes(r.status) && !r.expired
  );
  if (!ready.length) return null;
  const offered = ready.filter(r => r.status === "offered").length;
  return (
    <LiveStage
      className="iosm-detail-stage"
      label={`${ready.length} ready to come in sooner${offered ? `, ${offered} with an offer` : ""}`}
    >
      <ul className="iosm-wl-row">
        {ready.map(r => (
          <li key={r.id}>
            <span className="iosm-orb-face">
              {initials(r.name || "Client")}
            </span>
            <b>{(r.name || "Client").split(" ")[0]}</b>
            <small>{r.status === "offered" ? "Offer sent" : "Waiting"}</small>
          </li>
        ))}
      </ul>
      <p className="iosm-stage-cap">
        Ready to come in sooner if a space opens up.
      </p>
    </LiveStage>
  );
}
