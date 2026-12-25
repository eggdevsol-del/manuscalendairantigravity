import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Link, useLocation } from "wouter";
import { getAssetUrl } from "@/lib/assets";
import { usePractice } from "@/features/practice/PracticeContext";
import { trpc } from "@/lib/trpc";
import { Button, Card, StatusDot } from "../controls";
import { cx } from "../cx";
import { Figure, Money } from "../Figure";
import { NowCard, rowRequestExtras, type SittingExtras } from "../home/NowCard";
import { Icon, type IconName } from "../icons";
import { formatAud, formatAudShort } from "../money";
import { Photo } from "../Photo";
import { AvatarOrb, hueOf } from "../Ring";
import { FlowSheet } from "../Sheet";
import {
  checkInOf,
  checkInTone,
  type StoredCheckIn,
} from "../client/aftercare";
import * as scheduling from "../scheduling";
import { SplitBar } from "../SplitBar";
import { MoreSheet, type MoreMode } from "./MoreSheet";
import { MoveSheet } from "./MoveSheet";
import { RemindForms } from "./RemindForms";
import { sittingActions } from "./sessionRules";
import {
  balanceWords,
  linkTracker,
  settledLink,
  canRemindForms,
  depositPayment,
  fillHref,
  firstOf,
  latestNote,
  readiness,
  timeIsFree,
  whatLine,
  whenLine,
  type NoteLike,
  type SittingRef,
  type SittingView,
} from "./sittingData";
import {
  closeSitting,
  joinHosts,
  leaveHosts,
  useLeadHost,
  useOpenSitting,
} from "./sittingStore";
import { useSitting, type SittingData } from "./useSitting";
import { fmtDay } from "../home/zoneTime";
import { LinkTracker } from "../thread/SendAgain";
import "../home/home.css";
import "./sitting.css";
import "./remind.css";

function Hero({
  v,
  now,
  inPage,
}: {
  v: SittingView;
  now: number;
  inPage?: boolean;
}) {
  const s = v.home;
  const ring = v.total > 1 ? v.done / v.total : undefined;
  const photo = s.imageUrl ? getAssetUrl(s.imageUrl) : null;
  return (
    <header
      className={cx(
        "tf-sit-hero",
        inPage && "tf-sit-hero--page",
        !photo && "tf-sit-hero--plain"
      )}
      style={{ "--hue": hueOf(s.name) } as CSSProperties}
    >
      {photo ? (
        <Photo
          className="tf-sit-hero-photo"
          src={photo}
          alt=""
          ratio="auto"
          eager
        />
      ) : null}
      <div className="tf-sit-hero-shade" aria-hidden="true" />
      <div className="tf-sit-hero-text">
        <AvatarOrb
          name={s.name}
          src={v.clientAvatar ? getAssetUrl(v.clientAvatar) : null}
          size={64}
          ring={
            ring == null
              ? undefined
              : { value: ring, label: `${v.done} of ${v.total} sittings done` }
          }
          className="tf-sit-hero-orb"
        />
        <div className="tf-grow">
          <h2 className="tf-sit-hero-name">{s.name}</h2>
          <p className="tf-sit-hero-line">{whatLine(v)}</p>
          <p className="tf-sit-hero-line tf-sit-hero-when">
            {whenLine(v, now)}
          </p>
        </div>
      </div>
    </header>
  );
}

function Readiness({ v }: { v: SittingView }) {
  const cells = readiness(v);
  return (
    <div
      className="tf-sit-ready"
      role="group"
      aria-label="Ready for the sitting"
      style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}
    >
      {cells.map(c => (
        <div className="tf-sit-ready-cell" key={c.label}>
          <span className="tf-sit-ready-label">
            <StatusDot tone={c.tone} ring={!c.tone} />
            {c.label}
          </span>
          <span className="tf-sit-ready-value">{c.value}</span>
        </div>
      ))}
    </div>
  );
}

/** Forms still to sign before a confirmed sitting, and a way to remind the client. */
function FormsToSign({
  v,
  onChanged,
}: {
  v: SittingView;
  onChanged: () => void;
}) {
  const left = v.forms?.unsigned ?? 0;
  const first = firstOf(v);
  return (
    <Card tight className="tf-sit-forms">
      <span className="tf-grow tf-sit-forms-text">
        <span className="tf-sit-forms-line">
          {left === 1 ? "1 form to sign" : `${left} forms to sign`}
        </span>
        <span className="tf-cap">
          Remind them sends {first} a message and a notification.
        </span>
      </span>
      <RemindForms
        appointmentId={v.id}
        first={first}
        small
        onChanged={onChanged}
      />
    </Card>
  );
}

type NoteProps = {
  clientId: string;
  now: number;
  /** The artist's zone. */
  zone: string;
};
/** The artist's newest note about the client, read when the sheet opens. Only the artist sees it. */
function LatestNote(props: NoteProps) {
  // a host that cannot reach the notes API (a test double without it) draws nothing
  const api = (trpc as { clientProfile?: { getClientNotes?: unknown } })
    .clientProfile?.getClientNotes;
  return api ? <LatestNoteCard {...props} /> : null;
}

function LatestNoteCard({ clientId, now, zone }: NoteProps) {
  const notes = trpc.clientProfile.getClientNotes.useQuery(
    { clientId },
    // a person who is not one of the artist's clients has no notes to read
    { retry: (count, error) => error?.data?.code !== "FORBIDDEN" && count < 2 }
  );
  const note = latestNote(notes.data as NoteLike[] | undefined);
  if (!note) return null;
  return (
    <Card tight className="tf-sit-note" role="region" aria-label="Your note">
      <span className="tf-over">Your note</span>
      <p className="tf-sit-note-text">{note.text}</p>
      <span className="tf-cap">
        {note.at != null
          ? `${fmtDay(note.at, now, zone)}. Only you see this.`
          : "Only you see this."}
      </span>
    </Card>
  );
}

/**
 * The client's aftercare check-ins on a finished sitting, day by day. Only the artist and the client
 * see them; nobody is notified when one comes in. Hidden in practice (no stored check-ins there yet)
 * and on a host whose API has no check-ins (a test double without it).
 */
function CheckInStrip({
  appointmentId,
  first,
}: {
  appointmentId: number;
  first: string;
}) {
  const practice = usePractice();
  const api = (trpc as { aftercare?: { checkIns?: unknown } }).aftercare
    ?.checkIns;
  return api && !practice ? (
    <CheckInList appointmentId={appointmentId} first={first} />
  ) : null;
}

function CheckInList({
  appointmentId,
  first,
}: {
  appointmentId: number;
  first: string;
}) {
  const list = trpc.aftercare.checkIns.useQuery(
    { appointmentId },
    { retry: (count, error) => error?.data?.code !== "FORBIDDEN" && count < 2 }
  );
  if (list.isLoading) return null;
  const rows = (list.data ?? []) as StoredCheckIn[];
  return (
    <Card
      tight
      className="tf-sit-note tf-sit-checkins"
      role="region"
      aria-label="Healing check-ins"
    >
      <span className="tf-over">Healing check-ins</span>
      {list.error ? (
        <p className="tf-sub" role="alert">
          The check-ins could not be loaded.
        </p>
      ) : rows.length ? (
        <ul className="tf-stack" aria-label={`${first}’s check-ins`}>
          {rows.map(row => (
            <li key={row.day} className="tf-line">
              <StatusDot tone={checkInTone(row.state)} />
              <span className="tf-grow">
                <span className="tf-sit-note-text">
                  Day {row.day}: {checkInOf(row.state) ?? row.state}
                </span>
                {row.note ? <span className="tf-cap"> {row.note}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="tf-sub">
          {first} has not checked in yet. Their daily check-ins show here.
        </p>
      )}
      <span className="tf-cap">
        Only you and {first} see these. You are not notified of them.
      </span>
    </Card>
  );
}

/**
 * What the Now card is told about forms and the balance request. The calendar row carries the open
 * link (and whether it has lapsed), so the card knows it before the project summary loads, and for a
 * sitting with no conversation at all; the summary adds the forms.
 */
export function nowExtras(
  v: SittingView,
  data: Pick<SittingData, "dayRows" | "summaryLoading" | "error">
): SittingExtras | undefined {
  const row = data.dayRows?.find(r => r?.id === v.id);
  const fromRow = rowRequestExtras(row);
  if (!v.conversationId)
    return fromRow ? { ...fromRow, requestLoad: "ready" } : undefined;
  if (data.summaryLoading)
    return fromRow
      ? { ...fromRow, requestLoad: "ready" }
      : { requestLoad: "loading" };
  return {
    forms: v.forms?.total,
    unsignedForms: v.forms?.unsigned,
    pendingRequest: v.pendingRequest,
    // the summary leaves a lapsed link out; the row still names it, so the card says it lapsed
    lapsedRequest: v.pendingRequest ? null : (fromRow?.lapsedRequest ?? null),
    requestLoad: data.error ? "error" : "ready",
  };
}

function Balance({ v, now }: { v: SittingView; now: number }) {
  const b = balanceWords(v, now);
  // the newest payment link once it is no longer open: Paid or Lapsed (the artist's view only;
  // an open one is tracked on the Now card below, with Send again)
  // an open link outside the owing card (sent before the day): Sent or Seen, from the calendar row
  const shown =
    settledLink(v, now) ?? (v.phase !== "owing" ? linkTracker(v, now) : null);
  return (
    <div className="tf-sit-balance">
      {shown ? (
        <LinkTracker
          tracker={{ ...shown, label: `Payment link: ${shown.label}` }}
          className="tf-cap"
        />
      ) : null}
      <Figure
        as="p"
        small={b.figure != null && b.figure.length > 6}
        caption={b.caption}
      >
        {b.figure ?? <Money cents={b.cents} short format={formatAud} />}
      </Figure>
      {b.split ? (
        <SplitBar
          height={12}
          label="This sitting"
          parts={[
            {
              value: b.split.paid,
              tone: "paid",
              label: "Paid",
              amount: formatAudShort(b.split.paid),
              always: b.split.paid > 0,
            },
            {
              value: b.split.left,
              tone: "hatch",
              label: b.split.leftLabel,
              amount: formatAudShort(b.split.left),
            },
          ]}
        />
      ) : null}
    </div>
  );
}

/** "Fill this time": the opener's own Fill this day when it gave one, else a link to the calendar's. */
export function FillButton({
  v,
  onFill,
}: {
  v: SittingView;
  onFill?: () => void;
}) {
  return onFill ? (
    <Button kind="primary" big icon="calendar" onClick={onFill}>
      Fill this time
    </Button>
  ) : (
    <Button kind="primary" big icon="calendar" href={fillHref(v)}>
      Fill this time
    </Button>
  );
}

/** The card where the Now card would be, for a sitting that is not going ahead or not paid for yet. */
function StateCard({
  v,
  now,
  free,
  dayFailed,
  onFill,
}: {
  v: SittingView;
  now: number;
  /** Nothing else has taken its time since; null while that is being checked or could not be. */
  free: boolean | null;
  /** The day's calendar could not be read, so `free` will stay unknown. */
  dayFailed: boolean;
  /** Opens Fill this day where the sheet was opened; without it the button links to the calendar. */
  onFill?: () => void;
}) {
  const first = firstOf(v);
  const s = v.home;
  let over: string;
  let tone: "attention" | "waiting" | undefined;
  let body: ReactNode;
  if (v.phase === "pending") {
    over = "Waiting for the deposit";
    tone = "waiting";
    body = (
      <>
        <p className="tf-now-title">{first} has not paid yet</p>
        <p className="tf-sub">
          The sitting is confirmed once the deposit is paid. Arrived and Finish
          show here then.
        </p>
      </>
    );
  } else if (v.phase === "cancelled" && s.end > now && free) {
    over = "Cancelled";
    tone = "attention";
    body = (
      <>
        <p className="tf-now-title">This time is free again</p>
        <p className="tf-sub">{whenLine(v, now)}.</p>
        <FillButton v={v} onFill={onFill} />
      </>
    );
  } else if (v.phase === "cancelled" && s.end > now && free == null) {
    over = "Cancelled";
    tone = "attention";
    body = dayFailed ? (
      <>
        <p className="tf-now-title">This sitting was cancelled</p>
        <p className="tf-sub">
          Your calendar for that day could not be checked, so it is not known
          whether the time is still free.
        </p>
      </>
    ) : (
      <p className="tf-now-title" role="status">
        Checking your calendar
      </p>
    );
  } else {
    over = v.phase === "noshow" ? "No-show" : "Cancelled";
    tone = "attention";
    body = (
      <p className="tf-now-title">
        {v.phase === "noshow" && s.end > now
          ? "Marked as a no-show"
          : v.phase === "cancelled" && s.end > now
            ? "The time has been filled"
            : "Nothing more to do"}
      </p>
    );
  }
  return (
    <Card
      className="tf-now tf-sit-state"
      role="region"
      aria-label={`Now: ${first}, ${over}`}
    >
      <div className="tf-now-over">
        <StatusDot tone={tone} />
        <span className="tf-over">{over}</span>
      </div>
      {body}
    </Card>
  );
}

function Act({
  icon,
  label,
  onClick,
  href,
  aria,
}: {
  icon: IconName;
  label: string;
  onClick?: () => void;
  href?: string;
  aria?: string;
}) {
  const inner = (
    <>
      <Icon name={icon} size={22} />
      <span>{label}</span>
    </>
  );
  return href ? (
    <Link
      className="tf-sit-act"
      href={href}
      aria-label={aria}
      onClick={onClick}
    >
      {inner}
    </Link>
  ) : (
    <button
      type="button"
      className="tf-sit-act"
      onClick={onClick}
      aria-label={aria}
    >
      {inner}
    </button>
  );
}

export interface SittingContentProps {
  sitting: SittingRef;
  /** Drawn on the sitting's own page (Booking) rather than in the sheet: no link back to that page. */
  inPage?: boolean;
  /** Where Message goes. Defaults to the conversation. */
  messageHref?: string;
  /** Navigate within the app: links go through it so the sheet's history stays right. */
  onNavigate?: (href: string) => void;
  /** Close the surrounding sheet. */
  onClose?: () => void;
}

/**
 * The Sitting: big photo, who, what and when, Deposit, Forms and Arrived, the money split, the Now card
 * for the step at hand, and Message, Move and More. The same content in the sheet and on Booking.
 */
export function SittingContent(props: SittingContentProps) {
  const data = useSitting(props.sitting);
  return <SittingBody {...props} data={data} />;
}

type Stacked = { kind: "move" } | { kind: "more"; mode?: MoreMode } | null;

export function SittingBody({
  data,
  sitting,
  inPage,
  messageHref,
  onClose,
}: SittingContentProps & { data: SittingData }) {
  const { view: v, load, now } = data;
  const [stacked, setStacked] = useState<Stacked>(null);
  const [totals, setTotals] = useState<Record<number, number>>({});
  const previewTotal = useCallback((id: number, cents: number | null) => {
    setTotals(t => {
      const next = { ...t };
      if (cents == null) delete next[id];
      else next[id] = cents;
      return next;
    });
  }, []);
  // the sheet on top closes when this sitting changes to another
  const id = v?.id;
  useEffect(() => setStacked(null), [id]);
  // Home's No-show opens the sitting with the no-show question on top, once the sitting has drawn
  // (after the reset above, which runs as the sitting arrives)
  const askNoShow = sitting.then === "noshow" && !!v;
  useEffect(() => {
    if (askNoShow) setStacked({ kind: "more", mode: "noshow" });
  }, [askNoShow]);

  if (!v) {
    if (load === "loading")
      return (
        <div className="tf-sit-wait" role="status" aria-live="polite">
          <span className="tf-sit-wait-hero" aria-hidden="true" />
          <span className="tf-sr">Loading the sitting</span>
        </div>
      );
    return (
      <Card
        className="tf-sit-notice"
        role={load === "error" ? "alert" : "status"}
      >
        <p className="tf-h">
          {load === "error"
            ? "This sitting could not be loaded"
            : "This sitting is no longer here"}
        </p>
        <p className="tf-sub">
          {load === "error"
            ? "Check the connection and try again."
            : "It may have been moved to another day or removed."}
        </p>
        {load === "error" ? (
          <Button block onClick={data.retry}>
            Try again
          </Button>
        ) : onClose ? (
          <Button block onClick={onClose}>
            Close
          </Button>
        ) : null}
      </Card>
    );
  }
  if (v.external)
    return (
      <Card className="tf-sit-notice" role="status">
        <p className="tf-h">{v.home.name}</p>
        <p className="tf-sub">
          Time blocked in another calendar. Manage it in that calendar.
        </p>
      </Card>
    );

  const s =
    totals[v.id] == null
      ? v.home
      : {
          ...v.home,
          estimateCents: totals[v.id],
          remainingCents: Math.max(0, totals[v.id] - v.home.paidCents),
        };
  const shown: SittingView = { ...v, home: s };
  const first = firstOf(v);
  const actions = sittingActions({
    startsAt: new Date(s.start).toISOString(),
    status: s.status,
    remainingCents: s.remainingCents,
    pendingRequest: v.pendingRequest,
  });
  const canMove = s.status === "confirmed" && !s.arrived;
  // once the client is in the chair it is neither a no-show nor a cancel, as on the Now card
  const canMore =
    !s.arrived && (actions.includes("cancel") || actions.includes("no-show"));
  const refundable =
    (v.phase === "cancelled" || v.phase === "noshow") &&
    !!depositPayment(v, data.summary);
  const live = s.status === "confirmed" || s.status === "completed";
  const message =
    messageHref ?? (v.conversationId ? `/chat/${v.conversationId}` : undefined);
  const opener = sitting.onFill;
  const fill = opener
    ? () => {
        setStacked(null);
        onClose?.();
        opener(v.home.start, scheduling.dayKeyOf(v.home.start, v.timeZone));
      }
    : undefined;
  const bookingHref =
    !inPage && v.conversationId
      ? `/projects/${v.conversationId}?session=${v.id}`
      : undefined;
  const clientId = v.home.clientId ?? data.summary?.client?.id ?? null;

  return (
    <div className={cx("tf-sit", inPage && "tf-sit--page")}>
      <Hero v={shown} now={now} inPage={inPage} />
      <Readiness v={shown} />
      {canRemindForms(shown, now) ? (
        <FormsToSign v={shown} onChanged={data.refresh} />
      ) : null}
      {clientId ? (
        <LatestNote clientId={clientId} now={now} zone={v.timeZone} />
      ) : null}
      {s.status === "completed" ? (
        <CheckInStrip appointmentId={v.id} first={first} />
      ) : null}
      <Balance v={shown} now={now} />
      {live ? (
        <NowCard
          sitting={s}
          now={now}
          zone={v.timeZone}
          tier={data.tier}
          header={false}
          extras={nowExtras(v, data)}
          onChanged={data.refresh}
          onPreviewTotal={previewTotal}
          onNoShow={() => setStacked({ kind: "more", mode: "noshow" })}
        />
      ) : (
        <StateCard
          v={shown}
          now={now}
          free={timeIsFree(v, data.dayRows)}
          dayFailed={!!data.dayError}
          onFill={fill}
        />
      )}
      <div
        className="tf-sit-acts"
        role="group"
        aria-label={`More for ${first}’s sitting`}
      >
        {message ? (
          <Act
            icon="message"
            label="Message"
            href={message}
            aria={`Message ${first}`}
            onClick={onClose}
          />
        ) : null}
        {canMove ? (
          <Act
            icon="move"
            label="Move"
            aria={`Move ${first}’s sitting`}
            onClick={() => setStacked({ kind: "move" })}
          />
        ) : null}
        {canMore ? (
          <Act
            icon="more"
            label="More"
            aria={`Cancel or change ${first}’s sitting`}
            onClick={() => setStacked({ kind: "more" })}
          />
        ) : refundable ? (
          <Act
            icon="refund"
            label="Refund"
            aria={`Refund ${first}’s deposit`}
            onClick={() => setStacked({ kind: "more", mode: "refund" })}
          />
        ) : null}
        {bookingHref ? (
          <Act
            icon="info"
            label="Booking"
            href={bookingHref}
            aria={`Open ${first}’s booking`}
            onClick={onClose}
          />
        ) : null}
      </div>
      <MoveSheet
        open={stacked?.kind === "move"}
        data={data}
        onClose={() => setStacked(null)}
      />
      <MoreSheet
        open={stacked?.kind === "more"}
        mode={stacked?.kind === "more" ? stacked.mode : undefined}
        data={data}
        onClose={() => setStacked(null)}
        onMove={() => setStacked({ kind: "move" })}
        onFill={fill}
      />
    </div>
  );
}

/**
 * Draws the Sitting sheet opened with openSitting(). Mount it once near the root of the artist's app;
 * a second one mounted elsewhere waits and draws nothing while the first is there.
 */
export function SittingSheetHost() {
  const [me, setMe] = useState<number | null>(null);
  useEffect(() => {
    const id = joinHosts();
    setMe(id);
    return () => leaveHosts(id);
  }, []);
  const lead = useLeadHost();
  const open = useOpenSitting();
  const [path] = useLocation();
  // the sitting that is closing stays drawn while the sheet falls
  const [last, setLast] = useState(open);
  const openedAt = useRef(path);
  if (open && open !== last) {
    openedAt.current = path;
    setLast(open);
  }
  // following a link out of the sheet (Message, Fill this time) leaves it behind
  useEffect(() => {
    if (open && path !== openedAt.current) closeSitting();
  }, [path, open]);
  if (me == null || lead !== me) return null;
  const shown = open ?? last;
  return (
    <FlowSheet
      open={!!open}
      onClose={closeSitting}
      bare
      label="Sitting"
      className="tf-sheet--sit"
    >
      {shown ? (
        <SittingContent
          key={`${shown.appointmentId}-${shown.then ?? ""}`}
          sitting={shown}
          onClose={closeSitting}
        />
      ) : null}
    </FlowSheet>
  );
}
