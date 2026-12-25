import { useState, type ReactNode } from "react";
import { trpc } from "@/lib/trpc";
import { bookingDate } from "@/features/workspace/bookingPresentation";
import { cardTotal, includingFee } from "@shared/cardTotalWords";
import { getBusinessTimezone } from "@shared/utils/timezone";
import { hasReadMessage } from "@/features/chat/readReceipt";
import { BalanceCheckoutSheet } from "../../pages/Checkout";
import { Button, Card, KV, Steps, StatusDot, StatusLine } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icons";
import { formatAud, formatAudShort } from "../money";
import { Postcard } from "../Photo";
import {
  movableSitting,
  offerHoldWords,
  type ClientSitting,
} from "../client/bookingView";
import { whenText } from "../pay/payWords";
import { ZoneNote } from "../pay/ZoneNote";
import { useArtistZone } from "../home/useArtistZone";
import { trackRequest } from "./requestTracker";
import { LinkTracker, SendAgain } from "./SendAgain";
import {
  firstName,
  moveRequestView,
  pillTone,
  plural,
  sittingZone,
  when,
  type MoveAction,
  type RequestSummary,
  type Side,
} from "./threadData";

type Meta = Record<string, any>;

/** "Thu 24 Dec", on the clock of `timeZone`. */
function sittingDay(value: string, timeZone?: string | null): string {
  const date = when(value);
  if (!date) return "";
  return new Intl.DateTimeFormat("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: timeZone || undefined,
  })
    .format(date)
    .replace(",", "");
}

const SITTING_WORDS: Record<string, string> = {
  confirmed: "Booked",
  pending: "Awaiting confirmation",
  completed: "Done",
  cancelled: "Cancelled",
  "no-show": "No-show",
};

/** A system line in the stream, centred, with a dot only when the words name a state. */
export function Pill({ text }: { text: string }) {
  const tone = pillTone(text);
  return (
    <div className="tf-thr-pill">
      {tone ? <StatusDot tone={tone} /> : null}
      <span>{text}</span>
    </div>
  );
}

/** The line forms.remind writes: metadata `{ type: "forms_reminder", appointmentId, pendingForms }`. */
export const isFormsReminder = (metadata: Meta | null | undefined) =>
  metadata?.type === "forms_reminder";

/**
 * A forms reminder in the stream: the server's words, centred like any system line. The client also
 * gets the way to their forms for that sitting; the artist sees only that it was sent.
 */
export function FormsReminderLine({
  text,
  metadata,
  side,
  conversationId,
}: {
  text: string;
  metadata: Meta;
  side: Side;
  conversationId: number;
}) {
  const sittingId = Number(metadata.appointmentId) || 0;
  const href =
    side === "client" && sittingId && conversationId
      ? `/projects/${conversationId}?session=${sittingId}&action=forms`
      : null;
  return (
    <div className="tf-thr-pill" role="note" aria-label="Forms reminder">
      <Icon name="sign" size={16} />
      <span>{text}</span>
      {href ? (
        <Button small href={href} aria-label="Sign the forms for this sitting">
          Sign the forms
        </Button>
      ) : null}
    </div>
  );
}

/** Photos sent with a request (reference_grid, placement_grid). Each opens full size. */
export function PhotoSet({ urls, label }: { urls: string[]; label: string }) {
  return (
    <div className="tf-thr-photoset" role="group" aria-label={label}>
      <p className="tf-over">{label}</p>
      <div className={cx("tf-thr-photos", urls.length === 1 && "is-one")}>
        {urls.map((url, i) => (
          <a
            key={`${url}-${i}`}
            className="tf-thr-shot"
            href={url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${label.toLowerCase()} ${i + 1} of ${urls.length}`}
          >
            <img src={url} alt="" loading="lazy" />
          </a>
        ))}
      </div>
    </div>
  );
}

/**
 * A photo someone sent in the thread, opening full size, with the words they sent with it under it.
 * The caption is plain text: never a link or markup.
 */
export function PhotoMessage({
  url,
  caption,
  label,
}: {
  url: string;
  caption?: string;
  /** What the link says to a screen reader, e.g. "Your photo, open full size". */
  label: string;
}) {
  const shot = (
    <a
      className="tf-thr-shot tf-thr-shot--one"
      href={url}
      target="_blank"
      rel="noreferrer"
      aria-label={label}
    >
      <img src={url} alt={caption || ""} loading="lazy" />
    </a>
  );
  if (!caption) return shot;
  return (
    <figure className="tf-thr-photoset">
      {shot}
      <figcaption className="tf-thr-bubble">{caption}</figcaption>
    </figure>
  );
}

/**
 * The request that started the conversation, drawn from the summary the server wrote for it. The
 * artist can quote it from here; the client sees their own idea.
 */
export function RequestCard({
  summary,
  side,
  clientName,
  photo,
  onQuote,
}: {
  summary: RequestSummary;
  side: Side;
  clientName: string;
  photo?: string | null;
  /** Shown to the artist while no quote was made after the request. */
  onQuote?: () => void;
}) {
  const first = firstName(clientName);
  return (
    <Card flush strong className="tf-thr-card tf-thr-req">
      <Postcard
        wide
        src={photo || null}
        idea={photo ? undefined : summary.idea}
        name={side === "artist" ? `${first}’s idea` : "Your idea"}
        sub={summary.facts
          .filter(f => f.label === "Size" || f.label === "Timeframe")
          .map(f => f.value)
          .join(", ")}
        tag="Request"
      />
      <div className="tf-thr-req-body">
        {photo ? <p className="tf-thr-req-idea">{summary.idea}</p> : null}
        {summary.facts.some(
          f => f.label === "Style" || f.label === "Placement"
        ) ? (
          <ul className="tf-wrap tf-thr-req-facts" aria-label="Request details">
            {summary.facts
              .filter(f => f.label === "Style" || f.label === "Placement")
              .map(f => (
                <li key={f.label} className="tf-chip tf-chip--fact">
                  <span className="tf-sr">{f.label}: </span>
                  {f.value}
                </li>
              ))}
          </ul>
        ) : null}
        {onQuote ? (
          <Button kind="primary" big block icon="edit" onClick={onQuote}>
            Quote this
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

/** A booking proposal from the older booking flow. Still shown, and still opens its review sheet. */
export function LegacyBookingCard({
  conversationId,
  metadata,
  side = "client",
  onReview,
}: {
  conversationId: number;
  metadata: Meta;
  /** Who is reading: the artist reads sittings on their saved zone, the client on each sitting's own. */
  side?: Side;
  onReview: () => void;
}) {
  const query = trpc.projects.summary.useQuery({ conversationId });
  const ids = (
    Array.isArray(metadata.appointmentIds)
      ? metadata.appointmentIds
      : [metadata.appointmentId || metadata.bookingId || metadata.id]
  ).map(Number);
  const sessions = (query.data?.sessions || []).filter(s => ids.includes(s.id));
  const booked = sessions.some(s =>
    ["confirmed", "completed", "cancelled", "no-show"].includes(s.status)
  );
  const name =
    sessions.find(s => s.projectName)?.projectName ||
    metadata.serviceName ||
    "Tattoo sittings";
  const status = String(metadata.status || "pending");
  const closed = ["declined", "withdrawn", "cancelled"].includes(status);
  const dates: string[] = Array.isArray(metadata.dates)
    ? metadata.dates.filter((d: unknown): d is string => typeof d === "string")
    : [];
  return (
    <Card
      strong
      className={cx("tf-thr-card", closed && !booked && "tf-thr-card--closed")}
      aria-label={booked ? "Tattoo booking" : "Quote"}
    >
      <div className="tf-thr-card-head">
        <div className="tf-grow">
          <div className="tf-over">
            {booked ? "Tattoo booking" : "Quote"}
          </div>
          <h3 className="tf-thr-card-title">{name}</h3>
          {query.data?.location ? (
            <p className="tf-thr-fine">{query.data.location}</p>
          ) : null}
        </div>
        {typeof metadata.totalCost === "number" && !sessions.length ? (
          <div className="tf-thr-card-price">
            <span className="tf-num">
              {formatAudShort(Math.round(metadata.totalCost * 100))}
            </span>
            <small>proposed</small>
          </div>
        ) : null}
      </div>
      {query.error ? (
        <p className="tf-thr-fine" role="alert">
          The booking details couldn’t load.{" "}
          <button
            type="button"
            className="tf-thr-link"
            onClick={() => void query.refetch()}
          >
            Try again
          </button>
        </p>
      ) : null}
      <ul className="tf-thr-sits" aria-label="Sitting dates">
        {sessions.map((s, i) => (
          <li
            key={s.id}
            className={cx(
              "tf-thr-sit",
              s.status === "confirmed" && "is-held",
              s.status === "completed" && "is-done",
              (s.status === "cancelled" || s.status === "no-show") && "is-gone"
            )}
          >
            <i aria-hidden="true" />
            <span>
              <b>
                Sitting {s.sessionIndex || i + 1},{" "}
                {bookingDate(
                  s.startsAt,
                  sittingZone(side, s.timeZone, query.data?.artistTimeZone)
                )}
              </b>
              <small>
                {SITTING_WORDS[s.status] || s.status}
                {s.rescheduled ? ", moved" : ""},{" "}
                {Math.round(
                  (+new Date(s.endsAt) - +new Date(s.startsAt)) / 60000
                )}{" "}
                min. {formatAud(s.paidCents)} paid,{" "}
                {formatAud(s.remainingCents)} left
              </small>
            </span>
          </li>
        ))}
        {!sessions.length
          ? dates.map((date, i) => (
              <li
                key={`${date}-${i}`}
                className={cx("tf-thr-sit", closed && "is-gone")}
              >
                <i aria-hidden="true" />
                <span>
                  <b className={cx(closed && "tf-strike")}>
                    {bookingDate(
                      date,
                      sittingZone(
                        side,
                        query.data?.artistTimeZone,
                        query.data?.artistTimeZone
                      )
                    )}
                  </b>
                  <small>
                    Originally proposed
                    {typeof metadata.serviceDuration === "number"
                      ? `, ${metadata.serviceDuration} min`
                      : ""}
                  </small>
                </span>
              </li>
            ))
          : null}
      </ul>
      {sessions.length || dates.length ? (
        <ZoneNote
          timeZone={sittingZone(
            side,
            sessions[0]?.timeZone || query.data?.artistTimeZone,
            query.data?.artistTimeZone
          )}
          className="tf-thr-fine"
        />
      ) : null}
      {!sessions.length ? (
        <StatusLine
          tone={
            closed ? "attention" : status === "accepted" ? "paid" : "waiting"
          }
        >
          {(
            {
              pending: "Waiting for an answer",
              accepted: "Accepted",
              declined: "Declined",
              withdrawn: "Withdrawn",
              cancelled: "Cancelled",
            } as Record<string, string>
          )[status] || status}
        </StatusLine>
      ) : null}
      <div className="tf-thr-kvs">
        {sessions.length ? (
          <>
            <KV
              label="Estimate"
              value={formatAud(
                sessions.reduce((n, s) => n + s.estimateCents, 0)
              )}
            />
            <KV
              label="Paid"
              value={formatAud(sessions.reduce((n, s) => n + s.paidCents, 0))}
            />
            <KV
              label="Balance still to pay"
              value={formatAud(
                sessions.reduce((n, s) => n + s.remainingCents, 0)
              )}
              total
            />
          </>
        ) : (
          <>
            {typeof metadata.totalCost === "number" ? (
              <KV
                label="Proposed estimate"
                value={formatAud(Math.round(metadata.totalCost * 100))}
              />
            ) : null}
            {typeof metadata.depositAmount === "number" ? (
              <KV
                label="Proposed deposit"
                value={formatAud(Math.round(metadata.depositAmount * 100))}
              />
            ) : null}
          </>
        )}
      </div>
      {!booked &&
      !["declined", "withdrawn", "cancelled", "accepted"].includes(status) ? (
        <Button kind="white" block onClick={onReview}>
          Review quote
        </Button>
      ) : null}
    </Card>
  );
}

/**
 * The balance the artist asked for (messages.requestBalance). Sent, then Seen once the client has
 * read the message, then Paid once the server's sitting shows nothing left. The client pays through
 * the existing balance checkout; the amount and booking fee come from funnel.getBalanceInfo, the
 * same figures the checkout charges.
 */
export function PaymentRequestCard({
  conversationId,
  metadata,
  readBy,
  side,
  clientId,
  otherName,
  current,
}: {
  conversationId: number;
  metadata: Meta;
  readBy: string | null;
  side: Side;
  clientId: string | null | undefined;
  otherName: string;
  /** The newest request for this sitting: only it can be paid from here. */
  current: boolean;
}) {
  const bookingId = Number(metadata.bookingId || metadata.appointmentId) || 0;
  const summary = trpc.projects.summary.useQuery(
    { conversationId },
    { enabled: conversationId > 0 }
  );
  const session = summary.data?.sessions.find(s => s.id === bookingId);
  const zone = sittingZone(
    side,
    session?.timeZone,
    summary.data?.artistTimeZone
  );
  const paid =
    !!session &&
    (session.paymentStatus === "fully_paid" || session.remainingCents <= 0);
  // the payment page refuses these, so the card says so instead of offering to pay
  const over =
    !paid && !!session && ["cancelled", "no-show"].includes(session.status);
  const owed = session
    ? session.remainingCents
    : Number(metadata.amountCents) || 0;
  // An open payment request from the artist (dashboard.requestPayment) may ask for part of the
  // balance. The client pays exactly that, on its own link, as My booking does.
  const request = !paid ? session?.pendingRequest || null : null;
  const wantsInfo =
    side === "client" &&
    current &&
    bookingId > 0 &&
    !!session &&
    !paid &&
    !over &&
    !request;
  const info = trpc.funnel.getBalanceInfo.useQuery(
    { bookingId },
    { enabled: wantsInfo }
  );
  const [paying, setPaying] = useState(false);
  // the artist's own view of the open link: when it went, whether it was opened (never sent to
  // clients). Only the open link: an older link's Paid or Lapsed is not this request's, whose
  // balance is still owed and payable here while the sitting is not paid.
  const tracker =
    side === "artist" && session && !paid
      ? trackRequest({ pending: session.pendingRequest }, new Date(), zone)
      : null;
  const seen = hasReadMessage(readBy, clientId) || tracker?.state === "seen";
  const step = paid ? 3 : seen ? 2 : 1;
  const amount = paid
    ? Number(metadata.amountCents) || 0
    : request
      ? request.amountCents
      : owed;
  const title =
    metadata.sittingTitle ||
    session?.projectName ||
    (session ? `Sitting ${session.sessionIndex || 1}` : "Your sitting");
  const other = firstName(otherName);
  return (
    <Card strong className="tf-thr-card" aria-label="Balance request">
      <div className="tf-thr-card-head">
        <div className="tf-grow">
          <div className="tf-over">Balance request</div>
          <h3 className="tf-thr-card-title">
            {title}
            {session && (session.sessionTotal || 0) > 1
              ? `, ${session.sessionIndex} of ${session.sessionTotal}`
              : ""}
          </h3>
        </div>
        <div className="tf-thr-card-price">
          <span className="tf-num">{formatAud(amount)}</span>
          {session ? <small>{sittingDay(session.startsAt, zone)}</small> : null}
        </div>
      </div>
      <Steps
        labels={["Sent", "Seen", "Paid"]}
        current={step}
        label="Balance request progress"
      />
      {summary.error ? (
        <p className="tf-thr-fine" role="alert">
          The balance couldn’t load.{" "}
          <button
            type="button"
            className="tf-thr-link"
            onClick={() => void summary.refetch()}
          >
            Try again
          </button>
        </p>
      ) : null}
      {paid ? (
        <StatusLine tone="paid">Paid in full</StatusLine>
      ) : over ? (
        <p className="tf-thr-fine">
          {session?.status === "no-show"
            ? "Nothing to pay. This sitting was marked as a no-show."
            : "Nothing to pay. This sitting is cancelled."}
        </p>
      ) : !session ? null : side === "client" ? (
        current && request ? (
          <>
            <p className="tf-thr-pays">
              You pay{" "}
              <b className="tf-num">
                {formatAud(cardTotal(request.amountCents).totalCents)}
              </b>
              <small>
                {`${includingFee(request.amountCents)}. ${other} asked for ${
                  request.amountCents < owed
                    ? `${formatAud(request.amountCents)} of the ${formatAud(owed)} balance`
                    : `the ${formatAud(request.amountCents)} balance`
                }.`}
              </small>
            </p>
            <Button
              kind="white"
              big
              block
              icon="wallet"
              href={`/pay/${request.token}`}
            >
              {`Review and pay ${formatAud(cardTotal(request.amountCents).totalCents)}`}
            </Button>
          </>
        ) : current ? (
          <>
            {info.data ? (
              <p className="tf-thr-pays">
                You pay{" "}
                <b className="tf-num">
                  {formatAud(info.data.clientTotalCents)}
                </b>
                <small>
                  including the {formatAud(info.data.platformFeeCents)} booking
                  fee
                </small>
              </p>
            ) : info.isLoading ? (
              <p className="tf-thr-fine">Working out the booking fee…</p>
            ) : null}
            <Button
              kind="white"
              big
              block
              icon="wallet"
              onClick={() => setPaying(true)}
            >
              {info.data
                ? `Review and pay ${formatAud(info.data.clientTotalCents)}`
                : "Review and pay"}
            </Button>
          </>
        ) : (
          <p className="tf-thr-fine">
            A newer request below replaces this one.
          </p>
        )
      ) : (
        <>
          <StatusLine tone="waiting">
            {seen ? `${other} has seen it` : `Waiting for ${other} to open it`}
          </StatusLine>
          <LinkTracker tracker={tracker} />
          {current ? (
            <SendAgain
              tracker={tracker}
              first={other}
              label="Send the link again"
            />
          ) : null}
        </>
      )}
      <Button
        small
        kind="quiet"
        href={`/projects/${conversationId}${bookingId ? `?session=${bookingId}` : ""}`}
      >
        Open the booking
      </Button>
      {paying && session ? (
        <BalanceCheckoutSheet
          open
          onClose={() => {
            setPaying(false);
            void summary.refetch();
            void info.refetch();
          }}
          appointmentId={session.id}
          balanceDueCents={session.remainingCents}
          artistName={summary.data?.artist?.name || "Your artist"}
          projectName={String(title)}
        />
      ) : null}
    </Card>
  );
}

/** A sitting moved under a promotion's terms: what changed, and the way to the booking. */
export function RescheduleDepositCard({
  conversationId,
  metadata,
  text,
}: {
  conversationId: number;
  metadata: Meta;
  text: string;
}) {
  const id = metadata.bookingId || metadata.appointmentId;
  return (
    <Card strong className="tf-thr-card">
      <div className="tf-over">Rescheduled booking</div>
      <p className="tf-thr-card-text">{text}</p>
      <Button
        small
        kind="quiet"
        href={`/projects/${conversationId}${id ? `?session=${id}` : ""}`}
      >
        Open the booking
      </Button>
    </Card>
  );
}

/**
 * A request to move a sitting (reschedules.get). The artist proposes and the client agrees or declines,
 * or the client asks and the artist agrees or declines; whoever asked may withdraw it while it waits.
 * For an artist's proposal the words about what changes are the server's terms, as before; a client's
 * ask changes only the time.
 */
export function RescheduleCard({
  id,
  onChange,
}: {
  id: number;
  onChange: () => void;
}) {
  const q = trpc.reschedules.get.useQuery({ id }, { refetchInterval: 3000 });
  const resolve = trpc.reschedules.resolve.useMutation({
    onSuccess: () => {
      void q.refetch();
      onChange();
    },
  });
  const data = q.data;
  const t = data?.terms;
  const artist = useArtistZone({ enabled: !!data && !data.isClient });
  if (q.isLoading)
    return (
      <Card className="tf-thr-card" aria-busy="true">
        <p className="tf-sub">Loading the move…</p>
      </Card>
    );
  if (q.error || !data || !t)
    return (
      <Card className="tf-thr-card" role="alert">
        <p className="tf-sub">This move couldn’t load.</p>
        <Button small onClick={() => void q.refetch()}>
          Try again
        </Button>
      </Card>
    );
  const byClient = data.initiator === "client" || t.kind === "client_ask";
  const view = moveRequestView({
    status: data.status,
    initiator: byClient ? "client" : "artist",
    isClient: data.isClient,
    canAnswer: data.canAnswer,
    canWithdraw: data.canWithdraw,
  });
  const zone = artist.known ?? t.timeZone;
  const old = bookingDate(t.oldStart, zone);
  const next = bookingDate(t.newStart, zone);
  const until = bookingDate(data.expiresAt, zone);
  const act = (action: MoveAction) => resolve.mutate({ id, action });
  return (
    <Card strong className="tf-thr-card" aria-label={view.over}>
      <div className="tf-over">{view.over}</div>
      <h3 className="tf-thr-card-title">
        Sitting {t.sessionIndex}
        {t.offerName ? `, ${t.offerName}` : ""}
      </h3>
      <div className="tf-thr-move">
        <span>
          <small>{view.fromLabel}</small>
          <b className={cx(view.struck === "from" && "tf-strike")}>{old}</b>
        </span>
        <span className="tf-thr-move-arrow" aria-hidden="true">
          <Icon name="forward" size={18} />
        </span>
        <span>
          <small>{view.toLabel}</small>
          <b className={cx(view.struck === "to" && "tf-strike")}>{next}</b>
        </span>
      </div>
      <ZoneNote timeZone={zone} className="tf-thr-fine" />
      {byClient ? (
        <p className="tf-thr-fine">
          Only the time changes. The price and payments stay as they are.
        </p>
      ) : (
        <>
          <p className="tf-thr-fine">
            This date is outside the promotion’s eligible dates.{" "}
            {t.removedDiscountCents > 0
              ? `The ${formatAud(t.removedDiscountCents)} discount on this sitting will be removed.`
              : "Existing voucher credit stays applied."}{" "}
            Other sittings keep their current terms.
          </p>
          <div className="tf-thr-kvs">
            <KV
              label="Revised sitting total"
              value={formatAud(t.estimateCents)}
            />
            <KV label="Already credited" value={formatAud(t.paidCents)} />
            <KV
              label="Balance still to pay"
              value={formatAud(t.remainingCents)}
              total
            />
          </div>
        </>
      )}
      <StatusLine tone={view.tone}>{view.words}</StatusLine>
      {data.status === "pending" ? (
        <>
          <p className="tf-thr-fine">
            {byClient
              ? view.actions.includes("accept")
                ? `Agreeing moves the sitting to ${next}. Until you answer, the sitting stays where it is and ${next} is held until ${until}.`
                : `Your sitting stays at ${old} unless your artist agrees. ${next} is held for you until ${until}.`
              : `The original sitting stays booked until it is agreed. The proposed time is held until ${until}. Agreeing does not charge anything.`}
          </p>
          {view.actions.length ? (
            <div className="tf-thr-card-actions tf-thr-card-actions--fill">
              {view.actions.includes("accept") ? (
                <Button
                  kind="primary"
                  disabled={resolve.isPending}
                  aria-label={`Agree to move to ${next}`}
                  onClick={() => act("accept")}
                >
                  Agree
                </Button>
              ) : null}
              {view.actions.includes("decline") ? (
                <Button
                  disabled={resolve.isPending}
                  aria-label={`Decline the move to ${next}`}
                  onClick={() => act("decline")}
                >
                  Decline
                </Button>
              ) : null}
              {view.actions.includes("withdraw") ? (
                <Button
                  disabled={resolve.isPending}
                  onClick={() => act("withdraw")}
                >
                  {byClient ? "Withdraw my request" : "Withdraw the proposal"}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
      {resolve.error ? (
        <p className="tf-thr-fine" role="alert">
          {resolve.error.message || "That did not go through. Try again."}
        </p>
      ) : null}
    </Card>
  );
}

/** An invitation to join a studio. */
export function InviteCard({
  metadata,
  own,
  onChange,
}: {
  metadata: Meta;
  own: boolean;
  onChange: () => void;
}) {
  const mutation = trpc.studios.respondToInvite.useMutation({
    onSuccess: onChange,
  });
  const status = String(metadata.status || "pending");
  const inviteId = Number(metadata.inviteId);
  return (
    <Card strong className="tf-thr-card" aria-label="Studio invitation">
      <div className="tf-over">Studio invitation</div>
      <h3 className="tf-thr-card-title">{metadata.studioName || "A studio"}</h3>
      <StatusLine
        tone={
          status === "accepted"
            ? "paid"
            : status === "declined"
              ? "attention"
              : "waiting"
        }
      >
        {(
          {
            pending: "Waiting for an answer",
            accepted: "Joined",
            declined: "Declined",
          } as Record<string, string>
        )[status] || status}
      </StatusLine>
      {!own && status === "pending" && inviteId > 0 ? (
        <div className="tf-thr-card-actions tf-thr-card-actions--fill">
          <Button
            kind="primary"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate({ inviteId, response: "accept" })}
          >
            Join studio
          </Button>
          <Button
            disabled={mutation.isPending}
            onClick={() => mutation.mutate({ inviteId, response: "decline" })}
          >
            Decline
          </Button>
        </div>
      ) : null}
      {mutation.error ? (
        <p className="tf-thr-fine" role="alert">
          {mutation.error.message}
        </p>
      ) : null}
    </Card>
  );
}

/** A plain card around a part drawn elsewhere (the offer card), so it sits in the stream like the rest. */
export function CardFrame({
  children,
  label,
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <div className="tf-thr-frame" role="group" aria-label={label}>
      {children}
    </div>
  );
}

/** "Thu 24 Dec, 10:00 am" on the artist's clock. */
function offerWhen(value: unknown, timeZone: string): string {
  const date = typeof value === "string" ? when(value) : null;
  return date ? whenText(date, timeZone) : "";
}

/** One entry of waitlist.list as the card reads it (client view). */
interface OfferRow {
  id: number;
  status: string;
  expired?: boolean;
  conversationId?: number | null;
  sessionPlanId?: number | null;
  movedAppointmentId?: number | null;
  sharedOffer?: boolean;
  keptUntil?: string | null;
}

/** Whether this build has the move call and the client's bookings (some tests and twins do not). */
const CAN_MOVE =
  typeof (
    trpc as {
      waitlist?: { takeAsMove?: { useMutation?: unknown } };
      appointments?: { getClientBookings?: { useQuery?: unknown } };
    }
  ).waitlist?.takeAsMove?.useMutation === "function" &&
  typeof (
    trpc as {
      appointments?: { getClientBookings?: { useQuery?: unknown } };
    }
  ).appointments?.getClientBookings?.useQuery === "function";

interface OfferTakeProps {
  entryId: number;
  startsAt: string | null;
  minutes: number;
  conversationId: number | null;
  accept: { isPending: boolean; mutate: (input: { id: number }) => void };
  onChange: () => void;
}

/** The ways to take an open offer: as a new booking, and as a move when a sitting qualifies. */
function OfferTake(props: OfferTakeProps) {
  return CAN_MOVE && props.conversationId ? (
    <OfferTakeWithMove {...props} conversationId={props.conversationId} />
  ) : (
    <OfferTakeButtons {...props} from={null} move={null} />
  );
}

/**
 * Reads the client's booked sittings only while an offer is open, to find one this time could
 * replace (movableSitting: this artist's conversation, booked, later and the same length).
 */
function OfferTakeWithMove(props: OfferTakeProps & { conversationId: number }) {
  const bookings = trpc.appointments.getClientBookings.useQuery({
    tab: "upcoming",
  });
  const move = trpc.waitlist.takeAsMove.useMutation({
    onSuccess: props.onChange,
  });
  const from =
    props.startsAt && props.minutes
      ? movableSitting(
          {
            startsAt: props.startsAt,
            durationMinutes: props.minutes,
            conversationId: props.conversationId,
          },
          ((bookings.data?.appointments ?? []) as ClientSitting[]).filter(
            s => !!s.startsAt && !!s.endsAt
          )
        )
      : null;
  return <OfferTakeButtons {...props} from={from} move={move} />;
}

function OfferTakeButtons({
  entryId,
  accept,
  from,
  move,
}: OfferTakeProps & {
  from: ClientSitting | null;
  move: {
    isPending: boolean;
    error: { message: string } | null;
    mutate: (input: { id: number; appointmentId: number }) => void;
  } | null;
}) {
  const busy = accept.isPending || !!move?.isPending;
  const canMove = !!from && !!move;
  return (
    <>
      <div className="tf-thr-card-actions tf-thr-card-actions--fill">
        {canMove ? (
          <Button
            kind="primary"
            disabled={busy}
            aria-describedby={`offer-${entryId}-move`}
            onClick={() => {
              if (!busy) move!.mutate({ id: entryId, appointmentId: from!.id });
            }}
          >
            {move!.isPending
              ? "Moving your sitting…"
              : "Take it, move my sitting"}
          </Button>
        ) : null}
        <Button
          kind={canMove ? undefined : "primary"}
          disabled={busy}
          onClick={() => {
            if (!busy) accept.mutate({ id: entryId });
          }}
        >
          {accept.isPending
            ? "Checking the time…"
            : "Take it, review the deposit"}
        </Button>
      </div>
      {canMove ? (
        <p className="tf-thr-fine" id={`offer-${entryId}-move`}>
          {`Moving keeps what you paid for your ${sittingDay(from!.startsAt, from!.timeZone)} sitting, with no new deposit. Or book it as well, and that sitting stays.`}
        </p>
      ) : null}
      {move?.error ? (
        <p className="tf-thr-fine" role="alert">
          {move.error.message}
        </p>
      ) : null}
    </>
  );
}

/**
 * A time offered to the client, from the waitlist or as a last-minute slot (metadata written by the
 * server: entryId, startsAt, durationMinutes, estimateCents, listEstimateCents, depositCents, expiresAt).
 * Times are on the artist's clock, the zone named when the reader is elsewhere. The client can take it here as a new booking: the quote
 * then appears below in the thread with its deposit. When they already have a booked sitting with this
 * artist that the time could replace (later, the same length), they can instead take it as a move of
 * that sitting (waitlist.takeAsMove): it keeps its payments and no new deposit is asked. The artist
 * sees what was sent.
 */
export function WaitlistOfferCard({
  metadata,
  side,
  onChange,
}: {
  metadata: Meta;
  side: Side;
  onChange: () => void;
}) {
  const slot = metadata.source === "slot_offer";
  const entryId = Number(metadata.entryId) || 0;
  const list = trpc.waitlist.list.useQuery(undefined, {
    enabled: side === "client" && entryId > 0,
  });
  const accept = trpc.waitlist.accept.useMutation({ onSuccess: onChange });
  const row = ((list.data ?? []) as OfferRow[]).find(r => r.id === entryId);
  const estimate = Number(metadata.estimateCents) || 0;
  const usual = Number(metadata.listEstimateCents) || 0;
  const deposit = Number(metadata.depositCents) || 0;
  const minutes = Number(metadata.durationMinutes) || 0;
  // the artist reads their own saved clock; the client the one the offer was sent on
  const artist = useArtistZone({ enabled: side === "artist" });
  const zone =
    artist.known ??
    getBusinessTimezone(
      typeof metadata.timeZone === "string" ? metadata.timeZone : null
    );
  const expires = when(metadata.expiresAt);
  const lapsed = !!expires && +expires <= Date.now();
  const open =
    side === "client" && row?.status === "offered" && !row.expired && !lapsed;
  const state =
    side === "artist"
      ? lapsed
        ? { tone: "waiting" as const, text: "Closed" }
        : { tone: "waiting" as const, text: "Sent" }
      : !row
        ? lapsed
          ? { tone: "waiting" as const, text: "This offer has closed" }
          : null
        : row.status === "accepted" && row.movedAppointmentId
          ? { tone: "paid" as const, text: "Your booking moved to this time" }
          : row.status === "accepted"
            ? {
                tone: "waiting" as const,
                text: "Taken. Pay the deposit in the quote below",
              }
            : open
              ? null
              : { tone: "waiting" as const, text: "This offer has closed" };
  return (
    <Card
      strong
      className="tf-thr-card"
      role="group"
      aria-label={slot ? "A last-minute time" : "An earlier time"}
    >
      <div className="tf-over">
        {slot ? "A last-minute time" : "An earlier time"}
      </div>
      <h3 className="tf-thr-card-title">
        {offerWhen(metadata.startsAt, zone)}
      </h3>
      <div className="tf-thr-card-text">
        {metadata.serviceName ? (
          <KV label="Service" value={String(metadata.serviceName)} />
        ) : null}
        {minutes ? (
          <KV
            label="Length"
            value={
              minutes % 60
                ? `${Math.floor(minutes / 60)} h ${minutes % 60} min`
                : `${minutes / 60} h`
            }
          />
        ) : null}
        {estimate ? (
          <KV
            label="Price"
            value={
              slot && usual > estimate
                ? `${formatAud(estimate)}, usually ${formatAud(usual)}`
                : formatAud(estimate)
            }
          />
        ) : null}
        {/* a booking moved here keeps its own deposit: there is none to pay for this */}
        {deposit && !row?.movedAppointmentId ? (
          <KV label="Deposit to book it" value={formatAud(deposit)} />
        ) : null}
        {/* while it can still be taken: once moved, accepted or closed, the client sees its state */}
        {expires && !lapsed && (side === "artist" || open) ? (
          <KV label="Open until" value={offerWhen(metadata.expiresAt, zone)} />
        ) : null}
      </div>
      <ZoneNote timeZone={zone} className="tf-thr-fine" />
      {state ? <StatusLine tone={state.tone}>{state.text}</StatusLine> : null}
      {open ? (
        <OfferTake
          entryId={entryId}
          startsAt={
            typeof metadata.startsAt === "string" ? metadata.startsAt : null
          }
          minutes={minutes}
          conversationId={row?.conversationId ?? null}
          accept={accept}
          onChange={onChange}
        />
      ) : null}
      {open ? (
        <p className="tf-thr-fine">
          {offerHoldWords(
            {
              source: slot ? "slot_offer" : null,
              sharedOffer: row?.sharedOffer,
            },
            row?.keptUntil ? offerWhen(row.keptUntil, zone) : null
          )}
        </p>
      ) : null}
      {accept.error ? (
        <p className="tf-thr-fine" role="alert">
          {accept.error.message}
        </p>
      ) : null}
    </Card>
  );
}

/** A client took an offered time instead of their booking: the line, and the way to the booking. */
export function MovedLine({
  text,
  metadata,
  conversationId,
}: {
  text: string;
  metadata: Meta;
  conversationId: number;
}) {
  const sittingId = Number(metadata.appointmentId) || 0;
  return (
    <div className="tf-thr-pill" role="note" aria-label="Booking moved">
      <Icon name="calendar" size={16} />
      <span>{text}</span>
      {sittingId && conversationId ? (
        <Button
          small
          href={`/projects/${conversationId}?session=${sittingId}`}
          aria-label="Open the moved booking"
        >
          Open the booking
        </Button>
      ) : null}
    </div>
  );
}
