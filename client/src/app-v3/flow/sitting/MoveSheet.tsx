import { useEffect, useMemo, useRef, useState } from "react";
import { describeOutsideHours, outsideHoursKey } from "@shared/businessHours";
import { RESCHEDULE_HOLD_HOURS } from "@shared/reschedule";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { useOutsideHours } from "../../components/OutsideHoursConfirm";
import { Button, Card, Chip, StatusDot, Toggle } from "../controls";
import { Icon } from "../icons";
import { formatAud } from "../money";
import { prefersReducedMotion } from "../motion";
import { FlowSheet, SheetFoot } from "../Sheet";
import { SlideBar, type SlideBarHandle } from "../SlideBar";
import * as scheduling from "../scheduling";
import { readableError, useConfirmed } from "../useConfirmed";
import {
  MOVE_LOOK_AHEAD_DAYS,
  firstOf,
  groupSlots,
  isAwaitingError,
  isTakenError,
  proposedStart,
  type SittingView,
} from "./sittingData";
import { CalendarPick } from "../calendar/CalendarPick";
import { useServerFreeTime } from "../calendar/useRiverData";
import { TypedTime } from "./TypedTime";
import type { SittingData } from "./useSitting";

const MIN = 60000;
const DAY = 24 * 60 * MIN;

/** What the server sends back when moving needs the client's approval of a promotion's new terms. */
interface ApprovalTerms {
  oldEstimateCents: number;
  estimateCents: number;
  paidCents: number;
  remainingCents: number;
}
type MoveResult =
  | { success?: boolean; requiresApproval?: false }
  | { success?: boolean; requiresApproval: true; terms?: ApprovalTerms };
interface MoveVars {
  start: number;
  approval: boolean;
  keepPromotion: boolean;
  confirmed: string[];
}

const messageOf = (error: unknown) =>
  error && typeof error === "object" && "message" in error
    ? String((error as { message: unknown }).message)
    : "";

/**
 * The server refused the time because something holds it: a booking, a held move request, a quote or
 * an offer to the waitlist. Its words say which.
 */
export function isClash(error: unknown): boolean {
  return (
    isTakenError(error) ||
    /held for a move request|offered to someone on your waitlist/i.test(
      messageOf(error)
    )
  );
}

/** The server's words for a clash, or plain words when it gave none. */
export function clashWords(error: unknown): string {
  const words = messageOf(error).trim();
  if (!words || /^internal/i.test(words))
    return "That time has just been taken.";
  return /[.!?]$/.test(words) ? words : `${words}.`;
}

/** A move request waiting on the sitting, as its calendar row carries it. */
export interface PendingMove {
  id: number;
  /** The artist proposed a time, or the client asked for one. */
  initiator: "artist" | "client";
  startsAt: number;
  endsAt: number;
  expiresAt: number;
}

const timeOfValue = (value: unknown): number | null => {
  if (typeof value !== "string" || !value) return null;
  const text = value.trim();
  const t = new Date(
    /([zZ]|[+-]\d\d:?\d\d)$/.test(text) ? text : `${text.replace(" ", "T")}Z`
  ).getTime();
  return Number.isFinite(t) ? t : null;
};

/**
 * The waiting move request a calendar row carries (getArtistCalendar's pendingMove), or null. One that
 * has run out holds nothing any more and is left out.
 */
export function pendingMoveOf(
  row: Record<string, unknown> | null | undefined,
  now: number
): PendingMove | null {
  const raw = row?.pendingMove as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw.id !== "number") return null;
  const startsAt = timeOfValue(raw.startsAt);
  const endsAt = timeOfValue(raw.endsAt);
  const expiresAt = timeOfValue(raw.expiresAt);
  if (startsAt == null || endsAt == null || expiresAt == null) return null;
  if (expiresAt <= now) return null;
  return {
    id: raw.id,
    initiator: raw.initiator === "client" ? "client" : "artist",
    startsAt,
    endsAt,
    expiresAt,
  };
}

export interface MoveSheetProps {
  open: boolean;
  data: SittingData;
  onClose: () => void;
}

/** Move: the next free times on the artist's hours, an earlier time, another day, then slide. */
export function MoveSheet({ open, data, onClose }: MoveSheetProps) {
  const v = data.view;
  return (
    <FlowSheet
      open={open && !!v}
      onClose={onClose}
      title={v ? `Move ${firstOf(v)}’s sitting` : "Move"}
      className="tf-sheet--sit-move"
    >
      {open && v ? <MoveBody v={v} data={data} onClose={onClose} /> : null}
    </FlowSheet>
  );
}

function MoveBody({
  v,
  data,
  onClose,
}: {
  v: SittingView;
  data: SittingData;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const s = v.home;
  const first = firstOf(v);
  const now = data.now;
  const zone = v.timeZone;
  const length = s.end - s.start;
  const minutes = Math.round(length / MIN);
  // the weeks the free times come from, read once when the sheet opens
  const [span] = useState(() => {
    const today = Math.floor(Date.now() / DAY) * DAY;
    return {
      start: new Date(today - DAY),
      end: new Date(today + (MOVE_LOOK_AHEAD_DAYS + 2) * DAY),
    };
  });
  const calendar = trpc.appointments.getArtistCalendar.useQuery(
    { artistId: user?.id ?? "", startDate: span.start, endDate: span.end },
    { enabled: !!user?.id }
  );
  // the starts the server would take and what holds the rest: held moves and offers included
  const server = useServerFreeTime({
    from: +span.start,
    to: Math.max(+span.end, s.start + (MOVE_LOOK_AHEAD_DAYS + 2) * DAY),
    minutes,
    excludeAppointmentId: v.id,
  });
  const reschedule = trpc.appointments.reschedule.useMutation();
  const resolve = trpc.reschedules.resolve.useMutation();
  const workSchedule = data.settings?.workSchedule;
  const ctx = useMemo<scheduling.ScheduleContext>(
    () => ({
      workSchedule,
      timeZone: zone,
      now,
      busy: [
        ...scheduling.busyFromSittings(
          ((calendar.data ?? []) as Record<string, any>[]).filter(
            r => r?.startTime
          ) as {
            id: number;
            startTime: string;
            endTime?: string;
            status?: string;
          }[]
        ),
        ...server.busy,
      ],
      excludeAppointmentId: v.id,
    }),
    [workSchedule, zone, now, calendar.data, server.busy, v.id]
  );
  // a move request waiting on this sitting, from its own calendar row: no other query is needed
  const rowOf = (rows: unknown) =>
    (rows as Record<string, unknown>[] | null | undefined)?.find(
      r => r?.id === v.id
    );
  const [closedMove, setClosedMove] = useState<number | null>(null);
  const foundMove = pendingMoveOf(
    rowOf(calendar.data) ?? rowOf(data.dayRows),
    now
  );
  const waitingMove =
    foundMove && foundMove.id !== closedMove ? foundMove : null;
  // the server could not say which starts it would take: the times come from the calendar and the
  // hours alone, and the move is still checked by the server when it is sent
  const serverDown = !!server.error && !server.noHours;
  // with no working hours the server has no times to give; a time picked by hand still goes
  const ready =
    !!calendar.data &&
    !!data.settings &&
    (server.ready || server.noHours || serverDown);
  const loadFailed = !!calendar.error || !!data.settingsError;
  /** Only starts the server returned are suggested, while it can say. */
  const offered = serverDown ? undefined : (t: number) => server.allowed.has(t);
  const later = useMemo(
    () =>
      ready
        ? scheduling
            .freeSlots(ctx, {
              minutes,
              limit: 7,
              perDay: 2,
              from: s.start,
              days: MOVE_LOOK_AHEAD_DAYS,
              accept: offered,
            })
            .filter(x => x.start > s.start)
            .slice(0, 6)
        : [],
    // offered reads server.allowed
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ready, ctx, minutes, s.start, server.allowed, serverDown]
  );
  const earlier = useMemo(
    () =>
      ready && s.start > now
        ? scheduling
            .freeSlots(ctx, {
              minutes,
              limit: 6,
              perDay: 2,
              days: MOVE_LOOK_AHEAD_DAYS,
              accept: offered,
            })
            .filter(x => x.start < s.start)
            .slice(0, 4)
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ready, ctx, minutes, s.start, now, server.allowed, serverDown]
  );

  /** undefined: offer the proposed time. null: nothing chosen. */
  const [chosen, setChosen] = useState<number | null | undefined>(undefined);
  const [picked, setPicked] = useState<number | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);
  const [picking, setPicking] = useState(false);
  const [showTyped, setShowTyped] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** The server still holds an earlier proposed time that the client has not answered. */
  const [awaiting, setAwaiting] = useState(false);
  const termsRef = useRef<HTMLDivElement>(null);
  const [terms, setTerms] = useState<ApprovalTerms | null>(null);
  const [keepPromotion, setKeepPromotion] = useState(false);
  const [result, setResult] = useState<
    | { kind: "moved"; from: number; to: number }
    | { kind: "asked"; to: number }
    | null
  >(null);
  const bar = useRef<SlideBarHandle>(null);
  const [moveRefusal, setMoveRefusal] = useState<string | null>(null);
  /** Whether this move also closed a request that was waiting, for the words after it. */
  const [closedByMove, setClosedByMove] = useState(false);

  /* Withdraw the artist's own proposal, or decline the client's ask. Held for Undo like every action
     that reaches the client; the held time is free again once it goes. */
  const answer = useConfirmed<PendingMove>({
    run: p =>
      resolve.mutateAsync({
        id: p.id,
        action: p.initiator === "client" ? "decline" : "withdraw",
      }),
    optimistic: () => setMoveRefusal(null),
    text: p =>
      p.initiator === "client"
        ? `Declining ${first}’s move request`
        : "Withdrawing your move request",
    doneText: p =>
      p.initiator === "client"
        ? `${first}’s move request declined`
        : "Move request withdrawn",
    undoneText: "Nothing was sent",
    onError: error => setMoveRefusal(readableError(error)),
    onDone: (_r, p) => {
      setClosedMove(p.id);
      void data.refresh();
      void calendar.refetch();
      void server.refetch();
    },
  });

  const start = chosen === undefined ? proposedStart(later, now) : chosen;
  const hours = useOutsideHours(
    start != null
      ? [{ start: new Date(start), end: new Date(start + length) }]
      : [],
    workSchedule,
    zone
  );
  const issue = start != null ? (hours.issues[0] ?? null) : null;

  const choose = (value: number) => {
    setChosen(value);
    setTerms(null);
    setKeepPromotion(false);
    setNotice(null);
    setAwaiting(false);
  };
  /** A time from the calendar or typed by hand joins the list on its own day. */
  const pickHere = (t: number) => {
    setPicked(later.some(x => x.start === t) ? null : t);
    choose(t);
  };
  const when = (t: number) => scheduling.whenLabel(t, zone, now);
  const range = (t: number) =>
    `${scheduling.dayLabel(t, zone, now)}, ${scheduling.timeLabel(t, zone)} to ${scheduling.timeLabel(t + length, zone)}`;

  const move = useConfirmed<MoveVars, MoveResult>({
    run: x =>
      reschedule.mutateAsync({
        appointmentId: v.id,
        newStartTime: new Date(x.start).toISOString(),
        newEndTime: new Date(x.start + length).toISOString(),
        allowOutsideOfferDates: x.keepPromotion,
        requestApproval: x.approval,
        confirmedOutsideHours: x.confirmed,
      }) as Promise<MoveResult>,
    text: x =>
      x.approval
        ? `Sending ${first} the new time to approve`
        : `Moving ${first} to ${when(x.start)}`,
    doneText: (x, r) =>
      r.requiresApproval
        ? "terms" in r && r.terms
          ? `Not moved. ${first} needs to approve the new price first`
          : `Sent to ${first} to approve`
        : `Moved to ${when(x.start)}`,
    undoneText: "Not moved. Nothing was sent",
    onUndo: () => bar.current?.reset(),
    onDone: (r, x) => {
      if (r.requiresApproval && "terms" in r && r.terms) {
        setTerms(r.terms);
        bar.current?.reset();
        return;
      }
      setAwaiting(false);
      if (!r.requiresApproval && waitingMove) {
        // the server closed the waiting request with the move
        setClosedByMove(true);
        setClosedMove(waitingMove.id);
      }
      setResult(
        r.requiresApproval
          ? { kind: "asked", to: x.start }
          : { kind: "moved", from: s.start, to: x.start }
      );
      void data.refresh();
    },
    onError: error => {
      bar.current?.reset();
      // hours changed since they were loaded: the same one-line warning asks again
      if (hours.refuse(error)) return;
      if (isAwaitingError(error)) {
        setAwaiting(true);
        return;
      }
      if (isClash(error)) {
        setChosen(undefined);
        setPicked(null);
        setTerms(null);
        // the server says what holds the time; the free times are read again
        setNotice(`${clashWords(error)} Here are the free times now.`);
        void calendar.refetch();
        void server.refetch();
      }
    },
  });

  // the approval card arrives below the times: bring it into view and put focus on it
  useEffect(() => {
    if (!terms) return;
    const el = termsRef.current;
    el?.scrollIntoView?.({
      block: "nearest",
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
    el?.focus({ preventScroll: true });
  }, [terms]);

  // a finished move closes the sheet by itself; a request for approval waits to be read
  useEffect(() => {
    if (result?.kind !== "moved") return;
    const t = setTimeout(onClose, prefersReducedMotion() ? 900 : 1600);
    return () => clearTimeout(t);
  }, [result, onClose]);

  if (result)
    return (
      <div className="tf-sit-result" role="status">
        <span className="tf-sit-result-tick" aria-hidden="true">
          <Icon name="check" size={30} />
        </span>
        <h3 className="tf-title">
          {result.kind === "moved" ? "Moved" : `Sent to ${first} to approve`}
        </h3>
        <p className="tf-sit-was">
          <span className="tf-strike">{range(s.start)}</span>
          <span className="tf-sit-was-new">
            <Icon name="arrow-right" size={18} />
            <span>{range(result.to)}</span>
          </span>
        </p>
        <p className="tf-sub">
          {result.kind === "moved"
            ? closedByMove
              ? "Payments stay as they are. The move request that was waiting is closed."
              : "Payments stay as they are."
            : `The sitting stays where it is until ${first} accepts. The new time is held for up to ${RESCHEDULE_HOLD_HOURS} hours, and nothing is charged.`}
        </p>
        {result.kind === "asked" ? (
          <Button block onClick={onClose}>
            Close
          </Button>
        ) : null}
      </div>
    );

  if (s.status !== "confirmed" || s.arrived)
    return (
      <Card className="tf-sit-notice" role="status">
        <p className="tf-h">This sitting can no longer be moved</p>
        <p className="tf-sub">
          {s.arrived
            ? `${first} has already arrived.`
            : s.status === "pending"
              ? "It moves once the deposit is paid and it is confirmed."
              : "Only a confirmed sitting can be moved."}
        </p>
        <Button block onClick={onClose}>
          Close
        </Button>
      </Card>
    );

  const days = groupSlots(later, zone, now, picked);
  const earlyDays = groupSlots(earlier, zone, now);
  const earlierOpen = showEarlier || earlier.some(x => x.start === start);
  const chip = (t: number) => (
    <Chip
      key={t}
      on={start === t}
      onClick={() => choose(t)}
      disabled={move.pending}
      label={scheduling.whenLabel(t, zone, now)}
    >
      {scheduling.timeLabel(t, zone)}
    </Chip>
  );
  const anyway = !!issue && !terms;
  const label =
    start == null
      ? "Pick a time first"
      : terms
        ? keepPromotion
          ? "Slide to move, keep the promotion"
          : `Slide to send to ${first} to approve`
        : anyway
          ? "Slide to move anyway"
          : `Slide to move to ${when(start)}`;
  const unset =
    start != null ? scheduling.checkSlot(ctx, start, minutes) : null;

  return (
    <>
      <div
        className="tf-sit-was"
        aria-label={`From ${range(s.start)}${start != null ? ` to ${range(start)}` : ""}`}
      >
        <span className="tf-strike">{range(s.start)}</span>
        {start != null ? (
          <span className="tf-sit-was-new" key={start}>
            <Icon name="arrow-right" size={18} />
            <span>{range(start)}</span>
          </span>
        ) : null}
      </div>
      {notice ? (
        <p className="tf-sit-warn" role="alert">
          <StatusDot tone="waiting" />
          <span>{notice}</span>
        </p>
      ) : null}
      {waitingMove ? (
        <Card className="tf-sit-notice" role="status">
          <p className="tf-h">A move request is waiting</p>
          <p className="tf-sub">
            {waitingMove.initiator === "client"
              ? `${first} asked to move to ${range(waitingMove.startsAt)}. That time is held for them until ${when(waitingMove.expiresAt)}.`
              : `You proposed ${range(waitingMove.startsAt)}. ${first} has until ${when(waitingMove.expiresAt)} to answer.`}{" "}
            Moving the sitting here closes the request.
          </p>
          {moveRefusal ? (
            <p className="tf-sit-warn" role="alert">
              <StatusDot tone="waiting" />
              <span>{moveRefusal}</span>
            </p>
          ) : null}
          <Button
            block
            disabled={answer.pending || move.pending}
            aria-label={
              waitingMove.initiator === "client"
                ? `Decline ${first}’s move request`
                : "Withdraw your move request"
            }
            onClick={() => answer.confirm(waitingMove)}
          >
            {waitingMove.initiator === "client" ? "Decline" : "Withdraw"}
          </Button>
        </Card>
      ) : null}
      {awaiting ? (
        <Card className="tf-sit-notice" role="alert">
          <p className="tf-h">{first} has not answered yet</p>
          <p className="tf-sub">
            The last time you proposed is still waiting for {first}. Wait for
            the answer, or withdraw it in your thread to propose another.
          </p>
          {v.conversationId ? (
            <Button block icon="message" href={`/chat/${v.conversationId}`}>
              Message {first}
            </Button>
          ) : null}
        </Card>
      ) : null}
      <Card>
        <div className="tf-stack">
          <p className="tf-over">
            Next free, {scheduling.durationLabel(minutes)} each
          </p>
          {!ready ? (
            loadFailed ? (
              <div className="tf-sit-inline-error" role="alert">
                <p className="tf-sub">Your free times could not be loaded.</p>
                <Button
                  small
                  onClick={() => {
                    if (calendar.error) void calendar.refetch();
                    if (server.error) void server.refetch();
                    data.retry();
                  }}
                >
                  Try again
                </Button>
              </div>
            ) : (
              <div className="tf-sit-slots-wait" role="status">
                <span className="tf-sr">Finding free times</span>
              </div>
            )
          ) : (
            <div
              className="tf-sit-slots"
              role="group"
              aria-label={`Free times of ${scheduling.durationLabel(minutes)}`}
            >
              {days.map(d => (
                <div className="tf-sit-slot-day" key={d.dayKey}>
                  <span className="tf-sit-slot-label">
                    {d.label}
                    {d.picked ? <small>Your pick</small> : null}
                  </span>
                  <div className="tf-wrap">{d.starts.map(chip)}</div>
                </div>
              ))}
              {!days.length ? (
                <p className="tf-sub">
                  {scheduling.workMinutes(
                    workSchedule,
                    zone,
                    scheduling.dayKeyOf(now, zone)
                  ) ||
                  later.length ||
                  earlier.length
                    ? `No free time of ${scheduling.durationLabel(minutes)} in your hours after this one in the next ${Math.round(MOVE_LOOK_AHEAD_DAYS / 7)} weeks. Pick another day below.`
                    : `No free times to suggest: your working hours may not be set up. Pick a day and a time below.`}
                </p>
              ) : null}
            </div>
          )}
          {ready && serverDown ? (
            <div className="tf-sit-inline-error" role="status">
              <p className="tf-sub">
                Held times could not be checked just now, so a time here may
                still be taken. It is checked again when you move.
              </p>
              <Button small onClick={() => void server.refetch()}>
                Check again
              </Button>
            </div>
          ) : null}
          {earlier.length ? (
            <>
              <div className="tf-line tf-line--between tf-sit-other">
                <Chip
                  on={earlierOpen}
                  icon="undo"
                  onClick={() => {
                    if (earlierOpen && earlier.some(x => x.start === start))
                      setChosen(null);
                    setShowEarlier(!earlierOpen);
                  }}
                >
                  Earlier
                </Chip>
                <span className="tf-cap">
                  {earlier.length === 1
                    ? "1 free time"
                    : `${earlier.length} free times`}{" "}
                  before {scheduling.dayLabel(s.start, zone, now)}
                </span>
              </div>
              {earlierOpen ? (
                <div
                  className="tf-sit-slots"
                  role="group"
                  aria-label="Earlier free times"
                >
                  {earlyDays.map(d => (
                    <div className="tf-sit-slot-day" key={d.dayKey}>
                      <span className="tf-sit-slot-label">{d.label}</span>
                      <div className="tf-wrap">{d.starts.map(chip)}</div>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
          <div className="tf-line tf-line--between tf-sit-other">
            <Chip icon="calendar" onClick={() => setPicking(true)}>
              Other day
            </Chip>
            <span className="tf-cap">Pick from your calendar</span>
          </div>
          <div className="tf-line tf-line--between tf-sit-other">
            <Chip
              on={showTyped}
              icon="clock"
              onClick={() => setShowTyped(o => !o)}
            >
              Type a time
            </Chip>
            <span className="tf-cap">Outside your hours too</span>
          </div>
          {showTyped && ready ? (
            <TypedTime
              ctx={ctx}
              minutes={minutes}
              current={s.start}
              initialDay={
                start != null ? scheduling.dayKeyOf(start, zone) : undefined
              }
              onPick={pickHere}
            />
          ) : null}
        </div>
      </Card>
      {terms ? (
        <div
          ref={termsRef}
          tabIndex={-1}
          className="tf-sit-terms-wrap"
          role="group"
          aria-label="Client approval needed"
        >
          <Card className="tf-sit-terms">
            <div className="tf-stack">
              <p className="tf-h">{first} needs to approve this move</p>
              <p className="tf-sub">
                The new time is outside the dates of the promotion on this
                booking. Without it the sitting costs{" "}
                {formatAud(terms.estimateCents)} instead of{" "}
                {formatAud(terms.oldEstimateCents)}.{" "}
                {formatAud(terms.paidCents)} is paid, so{" "}
                {formatAud(terms.remainingCents)} would be left.
              </p>
              <p className="tf-sub">
                The sitting stays where it is until {first} accepts. The new
                time is held for up to {RESCHEDULE_HOLD_HOURS} hours, and
                nothing is charged.
              </p>
              <div className="tf-line tf-line--between">
                <span className="tf-grow" id="tf-sit-keep">
                  <span className="tf-sit-panel-title">Keep the promotion</span>
                  <span className="tf-cap tf-sit-block">
                    Move it now at the promotion price, without asking {first}
                  </span>
                </span>
                <Toggle
                  checked={keepPromotion}
                  labelledBy="tf-sit-keep"
                  disabled={move.pending}
                  onChange={setKeepPromotion}
                />
              </div>
            </div>
          </Card>
        </div>
      ) : null}
      <CalendarPick
        open={picking}
        onClose={() => setPicking(false)}
        minutes={minutes}
        excludeAppointmentId={v.id}
        who={first}
        title={`Move ${first} to`}
        onPick={t => {
          setPicking(false);
          if (t !== s.start) pickHere(t);
        }}
      />
      <SheetFoot>
        {anyway && issue ? (
          <p className="tf-sit-warn" role="note">
            <StatusDot tone="waiting" />
            <span>
              {scheduling.dayLabel(issue.startsAt, zone, now)},{" "}
              {scheduling.timeLabel(issue.startsAt, zone)}:{" "}
              {describeOutsideHours(issue)}.
            </span>
          </p>
        ) : unset && !unset.ok && unset.reason === "unset" ? (
          <p className="tf-sit-warn" role="note">
            <StatusDot tone="waiting" />
            <span>{unset.message}.</span>
          </p>
        ) : null}
        <SlideBar
          ref={bar}
          key={start ?? "none"}
          label={label}
          held={move.state === "held"}
          doneLabel={move.state === "held" ? "Moving in a moment" : "Sent"}
          disabled={start == null || !ready}
          hint={
            start == null
              ? undefined
              : terms && !keepPromotion
                ? `${first} gets the new terms in your thread.`
                : v.conversationId
                  ? `${first} is told in your thread. Payments stay as they are.`
                  : `${first} is told. Payments stay as they are.`
          }
          onConfirm={() => {
            if (start == null) return { ok: false, quiet: true };
            return move.confirm({
              start,
              approval: !!terms && !keepPromotion,
              keepPromotion: !!terms && keepPromotion,
              // the slide is the confirmation for this exact time, as "Book anyway" was
              confirmed: issue
                ? [outsideHoursKey(new Date(start), new Date(start + length))]
                : [],
            });
          }}
        />
      </SheetFoot>
    </>
  );
}
