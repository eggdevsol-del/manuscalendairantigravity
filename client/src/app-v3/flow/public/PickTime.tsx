import { useEffect, useRef, useState } from "react";
import type { CancellationPolicy } from "@shared/cancellationPolicy";
import { trpc } from "@/lib/trpc";
import { Button, Chips, StatusLine } from "../controls";
import { formatAud } from "../money";
import { BookNowPay } from "../pay/PlanPay";
import { bookNowPlan, planMoney } from "../pay/payWords";
import { FlowSheet, SheetFoot } from "../Sheet";
import type { PublicViewer } from "./ArtistPage";
import { openingDays, openingLabel, zoneWords } from "./request";

/** The most start times the sheet asks for, and the most on one day. */
export const PICK_LIMIT = 12;
export const PICK_PER_DAY = 3;
/** Where the sign-in page sends a person back to once they are signed in (lib/auth-session). */
export const RETURN_KEY = "tattoi-return-to";

/** A service the artist lets clients book now, as their page shows it. */
export interface BookNowService {
  name: string;
  priceCents: number;
  minutes: number;
}

/**
 * The address to come back to after signing in: the artist's page, with the service and the time
 * picked, so the sheet opens again on that time. Only a path on this site.
 */
export function returnPath(
  pathname: string,
  service: string,
  start: string | null
): string {
  const path =
    pathname.startsWith("/") && !pathname.startsWith("//") ? pathname : "/";
  const query = new URLSearchParams({ book: service });
  if (start) query.set("at", start);
  return `${path}?${query.toString()}`;
}

/**
 * The Pick a time sheet: the artist's next openings for one service they let clients book now, on the
 * artist's clock (booking.publicOpenings, 12 at most, 3 a day), then the deposit for the time picked.
 * A signed-out visitor is sent to sign in and brought back here with the same time. Nothing is held
 * until the client slides to pay; the server checks the time again then.
 */
export function PickTime({
  open,
  onClose,
  slug,
  artistName,
  artistAvatar,
  service,
  depositPercent,
  policy,
  viewer,
  initialStart,
  onRequest,
  onSignIn,
}: {
  open: boolean;
  onClose: () => void;
  slug: string;
  artistName: string;
  artistAvatar?: string | null;
  service: BookNowService;
  /** The deposit percentage the page shows (feed.getPublicArtistProfile depositPercent). */
  depositPercent: number;
  /** The artist's cancellation policy, shown before the deposit is paid. */
  policy?: CancellationPolicy | null;
  viewer: PublicViewer | null;
  /** A time picked before signing in. */
  initialStart?: string | null;
  /** Open the request form for this service instead. */
  onRequest?: () => void;
  /** Go to sign in, keeping the way back to this service and the time picked. */
  onSignIn: (start: string) => void;
}) {
  const [start, setStart] = useState<string>(initialStart ?? "");
  const [step, setStep] = useState<"pick" | "pay">("pick");
  const busy = useRef(false);
  useEffect(() => {
    if (!open) return;
    setStep("pick");
    setStart(initialStart ?? "");
  }, [open, initialStart, service.name]);

  const openings = trpc.booking.publicOpenings.useQuery(
    {
      slug,
      serviceName: service.name,
      limit: PICK_LIMIT,
      perDay: PICK_PER_DAY,
    },
    { enabled: open && !!slug, staleTime: 30_000, retry: false }
  );
  const zone = openings.data?.timeZone ?? "";
  const starts = openings.data?.starts ?? [];
  // a time the latest openings no longer offer is let go, so it is never sent stale
  useEffect(() => {
    if (start && openings.data !== undefined && !starts.includes(start))
      setStart("");
  });
  const days = zone ? openingDays(starts, zone) : [];
  const first = artistName.split(" ")[0] || artistName;
  let viewerZone = "";
  try {
    viewerZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    // no zone to compare: say nothing about it
  }
  const client = !viewer || viewer.role === "client";
  const m = planMoney(
    bookNowPlan(
      {
        serviceName: service.name,
        priceCents: service.priceCents,
        minutes: service.minutes,
        startsAt: start || new Date(0).toISOString(),
      },
      depositPercent
    )
  );

  const pickAgain = () => {
    setStart("");
    setStep("pick");
    void openings.refetch();
  };

  const body =
    step === "pay" && start && viewer ? (
      <BookNowPay
        artistSlug={slug}
        artistName={artistName}
        artistAvatar={artistAvatar}
        pick={{
          serviceName: service.name,
          priceCents: service.priceCents,
          minutes: service.minutes,
          startsAt: start,
        }}
        depositPercent={depositPercent}
        policy={policy}
        timeZone={zone}
        onClose={onClose}
        onBusy={on => (busy.current = on)}
        onPickAgain={pickAgain}
        onRequest={onRequest}
      />
    ) : (
      <>
        <p className="tf-sub">
          {service.name}, {formatAud(service.priceCents)}. A{" "}
          {formatAud(m.cashCents)} deposit and its booking fee book the time;
          the rest is paid on the day.
        </p>
        {openings.isLoading ? (
          <p className="tf-sub" role="status">
            Finding {first}’s next openings
          </p>
        ) : openings.isError ? (
          <div role="alert">
            <StatusLine tone="attention">
              The openings could not be loaded
            </StatusLine>
            <Button small onClick={() => void openings.refetch()}>
              Try again
            </Button>
          </div>
        ) : !days.length ? (
          <div role="status">
            <StatusLine tone="waiting">
              No openings to book right now
            </StatusLine>
            <p className="tf-sub">
              {first} has no free time for this in the next two weeks.
              {onRequest
                ? " Send a request and they will find you a time."
                : ""}
            </p>
          </div>
        ) : (
          days.map(day => (
            <div key={day.key}>
              <div className="tf-label pa-fold-note">
                <span>{day.label}</span>
              </div>
              <Chips
                label={`Times on ${day.label}`}
                options={day.starts}
                value={start || null}
                allowNone
                onChange={next => setStart(next ?? "")}
              />
            </div>
          ))
        )}
        {days.length && zone && viewerZone && viewerZone !== zone ? (
          <p className="tf-hint pa-fold-note">
            Times are in {zoneWords(zone)}.
          </p>
        ) : null}
        {!client ? (
          <p className="tf-sub" role="note">
            Use a client account to book.
          </p>
        ) : null}
        <SheetFoot>
          {!viewer ? (
            <Button
              kind="primary"
              big
              block
              disabled={!start}
              onClick={() => onSignIn(start)}
            >
              {start ? "Sign in to book this time" : "Pick a time"}
            </Button>
          ) : (
            <Button
              kind="primary"
              big
              block
              disabled={!start || !client}
              onClick={() => setStep("pay")}
            >
              {start ? `Book ${openingLabel(start, zone)}` : "Pick a time"}
            </Button>
          )}
          {onRequest ? (
            <Button kind="quiet" block onClick={onRequest}>
              Send a request instead
            </Button>
          ) : null}
        </SheetFoot>
      </>
    );

  return (
    <FlowSheet
      open={open}
      onClose={() => {
        if (!busy.current) onClose();
      }}
      tall
      title={step === "pay" ? "Book and pay" : "Pick a time"}
      className="pa-request"
    >
      {body}
    </FlowSheet>
  );
}
