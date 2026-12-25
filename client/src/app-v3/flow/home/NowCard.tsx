import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Link } from "wouter";
import type { PaymentTier } from "@shared/fees";
import { reachOf, requestedWords } from "@shared/paymentLinkReach";
import { getAssetUrl } from "@/lib/assets";
import { trpc } from "@/lib/trpc";
import { SessionActions } from "../../pages/SessionActions";
import {
  Button,
  Card,
  Chip,
  KV,
  StatusDot,
  StatusLine,
  Steps,
  type Tone,
} from "../controls";
import { cx } from "../cx";
import { FillBar } from "../FillBar";
import { Icon } from "../icons";
import { formatAud, formatAudShort } from "../money";
import { hueOf, initialsOf } from "../Ring";
import { SlideBar, type SlideBarHandle } from "../SlideBar";
import { toast, undoPill } from "../Toast";
import { hasHeld, readableError, useConfirmed } from "../useConfirmed";
import {
  ARRIVAL_WINDOW,
  adjustRange,
  balanceMoney,
  canArrive,
  chairNumbers,
  nowPhase,
  sittingHref,
  type HomeSitting,
  type RowPendingRequest,
} from "./homeData";
import { fmtDate, fmtRange, fmtTime } from "./zoneTime";
import { nb, type Load } from "./HomeTop";
import { trackRequest, type TrackedPending } from "../thread/requestTracker";
import { LinkTracker, SendAgain } from "../thread/SendAgain";
import { dayKeyOf, scheduleZone } from "../scheduling";
import {
  describeOutsideHours,
  outsideHoursFromError,
} from "@shared/businessHours";

/** What Home knows about a sitting beyond its calendar row. `undefined` means not known yet. */
export interface SittingExtras {
  /** Forms still to sign. */
  unsignedForms?: number;
  /** Forms on the sitting at all: none means there is nothing to say about forms. */
  forms?: number;
  /**
   * The balance request that is out, or null when there is none. Past `expiresAt` it has lapsed.
   * For the artist, projects.summary adds when it was sent and seen (the Send again tracker).
   */
  pendingRequest?:
    | ({ amountCents: number; expiresAt?: string | null } & Partial<
        Omit<TrackedPending, "amountCents" | "expiresAt">
      >)
    | null;
  /**
   * The newest request past its 48 hours that the server has not closed yet (projects.summary
   * leaves it out of `pendingRequest`, so a client is never sent to it). Shown as lapsed.
   */
  lapsedRequest?: { amountCents: number; expiresAt?: string | null } | null;
  /** How the project behind the forms and the balance request has loaded. */
  requestLoad?: Load;
}

export type { RowPendingRequest };

/**
 * The balance request of a sitting read from its calendar row, in the shape the Now card takes, so
 * no project summary is needed for it. A link past its 48 hours is the lapsed one. Undefined when the
 * row does not say (a server from before rows carried it): ask the summary then.
 */
export function rowRequestExtras(
  row: { pendingRequest?: RowPendingRequest | null } | null | undefined
): Pick<SittingExtras, "pendingRequest" | "lapsedRequest"> | undefined {
  if (!row || row.pendingRequest === undefined) return undefined;
  const link = row.pendingRequest;
  if (!link) return { pendingRequest: null, lapsedRequest: null };
  const tracked = {
    id: link.id,
    amountCents: link.amountCents,
    createdAt: link.createdAt ?? null,
    lastSentAt: link.lastSentAt ?? null,
    sendCount: link.sendCount ?? null,
    seenAt: link.seenAt ?? null,
    expiresAt: link.expiresAt ?? null,
  };
  return link.expired
    ? { pendingRequest: null, lapsedRequest: tracked }
    : { pendingRequest: tracked, lapsedRequest: null };
}

/**
 * The sitting's own day, on its own clock (the business default when it has none): Arrived is only taken on
 * that day, as the server rules.
 */
export function isSittingDay(
  s: { start: number; timeZone?: string | null },
  now: number
): boolean {
  const zone = scheduleZone(s.timeZone);
  return dayKeyOf(now, zone) === dayKeyOf(s.start, zone);
}

/** A request past its 48 hours can no longer be paid; the server closes it when a new one is sent. */
const hasLapsed = (
  request: { expiresAt?: string | null } | null | undefined,
  now: number
) =>
  !!request?.expiresAt && storedTime(request.expiresAt) <= now;

/** A stored time: a database time ("YYYY-MM-DD HH:MM:SS", UTC) or an ISO time with its zone. */
function storedTime(value: string): number {
  const text = value.trim();
  return /([zZ]|[+-]\d\d:?\d\d)$/.test(text)
    ? new Date(text).getTime()
    : new Date(text.replace(" ", "T") + "Z").getTime();
}

const HOUR_MS = 3600000;

/** A CONFLICT is the server saying no in words written for the artist; show them as given. */
const conflictWords = (error: unknown): string | null =>
  (error as { data?: { code?: string } } | null)?.data?.code === "CONFLICT"
    ? readableError(error)
    : null;

/** The server finishes the sitting but sends no request when nothing was left to pay by then. */
const nothingSent = (result: unknown) =>
  (result as { requestId?: number | null } | null)?.requestId == null;

/**
 * The server finished the sitting but could not close the lapsed link yet (a payment on it is
 * going through, or Stripe did not answer), so it sent no new one. Its words, or null.
 */
const linkRefusalOf = (result: unknown): string | null => {
  const words = (result as { linkRefusal?: unknown } | null)?.linkRefusal;
  return typeof words === "string" && words ? readableError(words) : null;
};

export interface NowCardProps {
  sitting: HomeSitting;
  now: number;
  /** The artist's saved zone. Left out, the card is read on the zone the sitting was booked in. */
  zone?: string;
  tier: PaymentTier;
  extras?: SittingExtras;
  /** Load the calendar again after something changed. */
  onChanged: () => Promise<unknown> | void;
  /** Show a new total at once while the change is held; null puts the server's total back. */
  onPreviewTotal: (sittingId: number, cents: number | null) => void;
  /** Draw the photo, name and time at the top. Off inside the Sitting sheet, which shows them itself. */
  header?: boolean;
  /** Open the sitting in place of following its link (the Sitting sheet). */
  onOpen?: () => void;
  /** Ask about a no-show in place of the confirmation this card opens itself. */
  onNoShow?: () => void;
}

/** Time in the chair, redrawn each second so the bar never looks stuck. */
function ChairBar({ sitting, zone }: { sitting: HomeSitting; zone: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const n = chairNumbers(sitting, now, zone);
  return (
    <div
      className={cx("tf-now-prog", n.over && "is-over")}
      role="progressbar"
      aria-label="Time in the chair"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(n.progress * 100)}
      aria-valuetext={`${n.inText}, ${n.leftText}`}
    >
      <div className="tf-now-prog-text">
        <span>{nb(n.inText)}</span>
        <span className="tf-now-prog-left">{nb(n.leftText)}</span>
      </div>
      <div className="tf-now-prog-track">
        <div
          className="tf-now-prog-bar"
          style={{ width: `${n.progress * 100}%` }}
        />
      </div>
    </div>
  );
}

function Thumb({ sitting }: { sitting: HomeSitting }) {
  const [failed, setFailed] = useState(false);
  const src = sitting.imageUrl && !failed ? getAssetUrl(sitting.imageUrl) : "";
  return (
    <span
      className="tf-now-thumb"
      aria-hidden="true"
      style={{ "--hue": hueOf(sitting.name) } as CSSProperties}
    >
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          onError={() => setFailed(true)}
        />
      ) : (
        initialsOf(sitting.name)
      )}
    </span>
  );
}

/** The way into the sitting: its own sheet when one is given, else its page. */
function HeadLink({
  sitting: s,
  zone,
  onOpen,
  children,
}: {
  sitting: HomeSitting;
  zone: string;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const label = `Open ${s.first}’s sitting, to move or cancel it`;
  return onOpen ? (
    <button
      type="button"
      className="tf-now-head"
      aria-label={label}
      onClick={onOpen}
    >
      {children}
    </button>
  ) : (
    <Link href={sittingHref(s, zone)} className="tf-now-head" aria-label={label}>
      {children}
    </Link>
  );
}

type Panel = "adjust" | "cash" | null;

/**
 * The Now card: the sitting that matters this minute and its one next step. Arrived is sent at once
 * and can be taken back. Finishing, recording cash and changing the total are held for the Undo
 * window before anything is sent (useConfirmed), because the server cannot reverse them.
 */
export function NowCard({
  sitting: s,
  now,
  zone = scheduleZone(s.timeZone),
  tier,
  extras: given,
  onChanged,
  onPreviewTotal,
  header = true,
  onOpen,
  onNoShow,
}: NowCardProps) {
  const phase = nowPhase(s, now, zone);
  // the calendar row says which link is out, so no project needs asking for it
  const fromRow =
    s.request === undefined
      ? undefined
      : rowRequestExtras({ pendingRequest: s.request });
  const extras: SittingExtras | undefined = fromRow
    ? { ...given, ...fromRow, requestLoad: "ready" }
    : given;
  const [panel, setPanel] = useState<Panel>(null);
  const [noShow, setNoShow] = useState(false);
  // the server's words when it refused to send the balance request, until the next try
  const [refusal, setRefusal] = useState<string | null>(null);
  // the server's words when it refused Arrived (not the sitting's day, no longer booked)
  const [arriveRefusal, setArriveRefusal] = useState<string | null>(null);
  // why Add an hour was refused: the time is taken, or it runs past the working day (which the
  // artist may confirm for this one time)
  const [extendRefusal, setExtendRefusal] = useState<{
    words: string;
    confirmKey?: string;
    end: number;
  } | null>(null);
  const finishBar = useRef<SlideBarHandle>(null);
  const cashBar = useRef<SlideBarHandle>(null);
  const requestBar = useRef<SlideBarHandle>(null);
  const lastPhase = useRef(phase);
  const fresh = lastPhase.current !== phase;
  useEffect(() => {
    lastPhase.current = phase;
    setPanel(null);
    setRefusal(null);
    setArriveRefusal(null);
    setExtendRefusal(null);
  }, [phase]);

  const update = trpc.appointments.update.useMutation();
  const request = trpc.dashboard.requestPayment.useMutation();
  const cashPayment = trpc.dashboard.recordManualPayment.useMutation();
  const due = s.remainingCents;
  const money = balanceMoney(due, tier);
  const changed = () => void onChanged();

  /* Arrived: sent at once, and Undo really takes it back. The server sets the arrival time on its own
     clock and takes it only on the sitting's day. */
  const arrive = () => {
    setArriveRefusal(null);
    update.mutate(
      {
        id: s.id,
        clientArrived: 1,
        status: "confirmed",
      },
      {
        onSuccess: () => {
          changed();
          undoPill(
            `${s.first} is in the chair`,
            () => {
              update.mutate(
                { id: s.id, clientArrived: 0 },
                {
                  onSuccess: changed,
                  onError: error =>
                    toast(readableError(error), { tone: "attention" }),
                }
              );
            },
            { undone: "Taking the arrival back" }
          );
        },
        onError: error => {
          const words = readableError(error);
          // a refusal stays on the card, where Arrived was
          const code = (error as { data?: { code?: string } } | null)?.data
            ?.code;
          if (code === "BAD_REQUEST" || code === "CONFLICT")
            setArriveRefusal(words);
          else toast(words, { tone: "attention", ms: 5000 });
          changed();
        },
      }
    );
  };
  const onTheDay = isSittingDay(s, now);

  /* Finish: with a balance it finishes the sitting and sends the request in one step on the server. */
  const finish = useConfirmed<{ dueCents: number; paysCents: number }>({
    run: v =>
      v.dueCents > 0
        ? request.mutateAsync({
            appointmentId: s.id,
            amountCents: v.dueCents,
            completeSession: true,
          })
        : update.mutateAsync({
            id: s.id,
            status: "completed",
            actualEndTime: new Date().toISOString(),
          }),
    text: v =>
      v.dueCents > 0
        ? `Finishing, and asking ${s.first} for ${formatAudShort(v.dueCents)}`
        : `Finishing ${s.first}’s sitting`,
    doneText: (v, result) =>
      v.dueCents <= 0
        ? "Sitting finished"
        : linkRefusalOf(result)
          ? "" // said below, as a warning
          : nothingSent(result)
            ? "Sitting finished. Nothing was left to pay"
            : requestedWords(formatAud(v.paysCents), s.first, reachOf(result)),
    undoneText: "Not finished. Nothing was sent",
    onUndo: () => finishBar.current?.reset(),
    onError: () => finishBar.current?.reset(),
    onDone: result => {
      const words = linkRefusalOf(result);
      // never talk over another action's Undo pill: that would end its window early
      if (words && !hasHeld())
        toast(`Sitting finished. No new link was sent. ${words}`, {
          tone: "attention",
          ms: 8000,
        });
      changed();
    },
  });

  /* A finished sitting with no request out: send one. */
  const ask = useConfirmed<{ dueCents: number; paysCents: number }>({
    run: v =>
      request.mutateAsync({
        appointmentId: s.id,
        amountCents: v.dueCents,
        completeSession: true,
      }),
    text: v => `Asking ${s.first} for ${formatAudShort(v.dueCents)}`,
    doneText: (v, result) =>
      linkRefusalOf(result)
        ? "" // shown on the card instead
        : nothingSent(result)
          ? "Nothing was left to pay"
          : requestedWords(formatAud(v.paysCents), s.first, reachOf(result)),
    undoneText: "Nothing was sent",
    onUndo: () => requestBar.current?.reset(),
    onError: error => {
      requestBar.current?.reset();
      setRefusal(conflictWords(error));
    },
    onDone: result => {
      const words = linkRefusalOf(result);
      if (words) {
        requestBar.current?.reset();
        setRefusal(words);
      }
      changed();
    },
  });

  const cash = useConfirmed<number>({
    run: cents =>
      cashPayment.mutateAsync({
        appointmentId: s.id,
        amountCents: cents,
        paymentMethod: "cash",
      }),
    text: cents => `Recording ${formatAudShort(cents)} in cash`,
    doneText: cents => `${formatAudShort(cents)} cash recorded`,
    undoneText: "Cash not recorded",
    onUndo: () => cashBar.current?.reset(),
    onError: () => cashBar.current?.reset(),
    onDone: () => {
      setPanel(null);
      changed();
    },
  });

  /* A newer change sends the held one at once; only the newest may put the server's total back. */
  const latestAdjust = useRef(0);
  const adjust = useConfirmed<{ cents: number; turn: number }>({
    // the server keeps prices in dollars and works the cents out again itself
    run: v => update.mutateAsync({ id: s.id, price: v.cents / 100 }),
    optimistic: v => {
      onPreviewTotal(s.id, v.cents);
      return () => {
        if (latestAdjust.current === v.turn) onPreviewTotal(s.id, null);
      };
    },
    text: v => `Changing the total to ${formatAudShort(v.cents)}`,
    doneText: v => `Total is now ${formatAudShort(v.cents)}`,
    undoneText: "Total left as it was",
    onDone: async (_result, v) => {
      await onChanged();
      if (latestAdjust.current === v.turn) onPreviewTotal(s.id, null);
    },
  });
  const changeTotal = (cents: number) =>
    adjust.confirm({ cents, turn: ++latestAdjust.current });

  /* Add an hour: only the end moves, so the price stays as it is. The server checks the hour is free
     and inside the working day, and tells the client the new end. */
  const extend = useConfirmed<{ end: number; confirmed: string[] }>({
    run: v =>
      update.mutateAsync({
        id: s.id,
        endTime: new Date(v.end).toISOString(),
        ...(v.confirmed.length ? { confirmedOutsideHours: v.confirmed } : {}),
      }),
    optimistic: () => {
      setExtendRefusal(null);
    },
    text: v => `Adding an hour, to ${fmtTime(v.end, zone)}`,
    doneText: v => `${s.first}’s sitting now ends at ${fmtTime(v.end, zone)}`,
    undoneText: "No hour added. Nothing was sent",
    onError: (error, v) => {
      const issue = outsideHoursFromError(error)?.[0];
      setExtendRefusal(
        issue
          ? {
              words: `${describeOutsideHours(issue)}.`,
              // the server's key covers exactly this start and the new end
              confirmKey: issue.key,
              end: v.end,
            }
          : { words: readableError(error), end: v.end }
      );
    },
    onDone: () => changed(),
  });
  const addHour = (confirmed: string[] = []) =>
    extend.confirm({ end: s.end + HOUR_MS, confirmed });

  const busy = finish.pending || ask.pending || cash.pending || extend.pending;
  const toggle = (id: Exclude<Panel, null>) =>
    setPanel(open => (open === id ? null : id));
  /* Escape closes an open Adjust or cash panel before it closes anything else */
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !panel) return;
    e.preventDefault();
    e.stopPropagation();
    setPanel(null);
  };

  let over = "";
  let tone: Tone | "accent" | undefined;
  let body: ReactNode = null;

  const panelChip = (id: Exclude<Panel, null>, label: string) => (
    <Chip
      on={panel === id}
      icon={id === "adjust" ? "edit" : "cash"}
      disabled={busy}
      onClick={() => toggle(id)}
    >
      {label}
    </Chip>
  );

  const cashPanel =
    panel === "cash" && due > 0 ? (
      <div className="tf-now-panel">
        <p className="tf-sub">
          {s.first} pays you {formatAud(due)} by hand. Nothing is charged
          through the app, and the balance is marked as paid.
        </p>
        <SlideBar
          ref={cashBar}
          label={`Slide to record ${formatAudShort(due)} in cash`}
          held={cash.state === "held"}
          doneLabel={
            cash.state === "held" ? "Recording in a moment" : "Recorded"
          }
          disabled={finish.pending || ask.pending}
          onConfirm={() => cash.confirm(due)}
        />
      </div>
    ) : null;

  if (phase === "today" || phase === "due" || phase === "missed") {
    const late = phase !== "today";
    over = late
      ? phase === "missed"
        ? "Missed"
        : "Due now"
      : `Next up, ${fmtTime(s.start, zone)}`;
    tone = late ? "attention" : undefined;
    const forms =
      extras?.forms == null
        ? null
        : !extras.forms
          ? null
          : extras.unsignedForms
            ? "Forms not signed yet"
            : "Forms signed";
    const moneyWords = due
      ? `${formatAudShort(due)} to collect`
      : "Paid in full";
    body = (
      <>
        <p className="tf-now-title">
          {nb(
            late
              ? `${s.first} was due ${phase === "missed" ? `on ${fmtDate(s.start, zone)} ` : ""}at ${fmtTime(s.start, zone)}`
              : forms
                ? `${forms}. ${moneyWords}`
                : moneyWords
          )}
        </p>
        {!onTheDay ? (
          <p className="tf-cap">
            {nb("Arrived can only be marked on the day of the sitting.")}
          </p>
        ) : canArrive(s, now) ? (
          <Button
            kind="primary"
            big
            icon="check"
            disabled={update.isPending}
            onClick={arrive}
          >
            {update.isPending
              ? "Saving"
              : late
                ? `${s.first} has arrived`
                : "Arrived"}
          </Button>
        ) : (
          <p className="tf-cap">
            {nb(`Arrived opens at ${fmtTime(s.start - ARRIVAL_WINDOW, zone)}`)}
          </p>
        )}
        {arriveRefusal ? (
          <p className="tf-cap" role="status">
            {arriveRefusal}
          </p>
        ) : null}
        {late ? (
          <div className="tf-now-chips">
            <Button
              small
              onClick={() => (onNoShow ? onNoShow() : setNoShow(true))}
              aria-label={`Mark ${s.first} as a no-show`}
            >
              No-show
            </Button>
            <span className="tf-cap">
              {s.paidCents
                ? `${formatAudShort(s.paidCents)} has been paid`
                : "Nothing has been paid"}
            </span>
          </div>
        ) : null}
      </>
    );
  } else if (phase === "chair") {
    over = "In the chair";
    tone = "accent";
    const range = adjustRange(s);
    body = (
      <>
        <ChairBar sitting={s} zone={zone} />
        {/* with the cash panel open there is one slide on the card, not two that look alike */}
        {now < s.start ? (
          // the server finishes a sitting only once its booked start has passed
          <p className="tf-cap">{nb(`Finish opens at ${fmtTime(s.start, zone)}`)}</p>
        ) : panel === "cash" && due > 0 ? (
          <button
            type="button"
            className="tf-now-instead"
            onClick={() => setPanel(null)}
          >
            <Icon name="link" size={18} />
            <span>Request by link instead</span>
            <Icon name="forward" size={16} />
          </button>
        ) : (
          <SlideBar
            ref={finishBar}
            label={
              due > 0
                ? `Slide to finish, request ${formatAudShort(due)}`
                : "Slide to finish"
            }
            held={finish.state === "held"}
            doneLabel={
              finish.state === "held"
                ? due > 0
                  ? "Requesting in a moment"
                  : "Finishing in a moment"
                : due > 0
                  ? "Requested"
                  : "Finished"
            }
            disabled={cash.pending || adjust.pending}
            onConfirm={() =>
              finish.confirm({
                dueCents: due,
                paysCents: money.clientPaysCents,
              })
            }
          />
        )}
        <div className="tf-now-chips tf-now-chips--pair">
          {panelChip("adjust", "Adjust")}
          {due > 0 ? (
            panelChip("cash", "Paid in cash")
          ) : (
            <StatusLine tone="paid">
              {s.cash ? "Paid in cash" : "Paid in full"}
            </StatusLine>
          )}
        </div>
        <div className="tf-now-chips">
          <Button
            small
            icon="clock"
            disabled={busy || adjust.pending}
            aria-label={`Add an hour: ${s.first} finishes at ${fmtTime(s.end + HOUR_MS, zone)}`}
            onClick={() => addHour()}
          >
            Add an hour
          </Button>
          <span className="tf-cap">
            {nb(
              `Finishes at ${fmtTime(s.end + HOUR_MS, zone)} instead. The price stays the same`
            )}
          </span>
        </div>
        {extendRefusal ? (
          <div className="tf-now-chips" role="alert">
            <span className="tf-cap">
              {extendRefusal.confirmKey
                ? `Until ${fmtTime(extendRefusal.end, zone)} is outside your hours. ${extendRefusal.words}`
                : extendRefusal.words}
            </span>
            {extendRefusal.confirmKey ? (
              <Button
                small
                disabled={busy}
                onClick={() => addHour([extendRefusal.confirmKey!])}
              >
                Add it anyway
              </Button>
            ) : null}
          </div>
        ) : null}
        {panel === "adjust" ? (
          <div className="tf-now-panel">
            <KV label="Total now" value={formatAud(s.estimateCents)} />
            <FillBar
              label="Total"
              steps
              value={range.value}
              min={range.min}
              max={range.max}
              step={range.step}
              format={formatAudShort}
              disabled={busy}
              onChange={cents => {
                if (cents !== s.estimateCents) changeTotal(cents);
              }}
            />
            <div>
              <KV label="To collect" value={formatAud(due)} />
              <KV
                label={`${s.first} pays, with the booking fee`}
                value={formatAud(money.clientPaysCents)}
              />
            </div>
          </div>
        ) : (
          cashPanel
        )}
      </>
    );
  } else if (phase === "owing") {
    // undefined while the request is being looked up; a lapsed one the server still holds counts
    const out =
      extras?.pendingRequest === undefined
        ? undefined
        : (extras.pendingRequest ?? extras.lapsedRequest ?? null);
    const lapsed = hasLapsed(out, now);
    // a lapsed request is no longer out: the card offers to send a new one
    const sent = lapsed ? null : out;
    // the artist's tracker for the link that is out: sent when, seen when, Send again
    const live = extras?.pendingRequest;
    // days in "Seen yesterday" are counted on the clock the card is read on
    const tracker =
      sent && live && typeof live.id === "number"
        ? trackRequest(
            { pending: { ...live, id: live.id } },
            new Date(now),
            zone
          )
        : null;
    // undefined: the request has not been looked up yet, so the card does not offer to send one
    const known = out !== undefined;
    // the calendar row can say what is out even with no conversation to look in
    const lookup: "none" | Load = known
      ? "ready"
      : !s.conversationId
        ? "none"
        : (extras?.requestLoad ?? "loading");
    tone = "waiting";
    over = sent ? "Balance requested" : "Balance to collect";
    body = (
      <>
        {lapsed ? (
          <p className="tf-cap" role="status">
            Link lapsed · Send a new one
          </p>
        ) : null}
        {sent && tracker ? (
          <Steps
            labels={["Sent", "Seen", "Paid"]}
            current={tracker.step}
            subs={[
              formatAudShort(sent.amountCents),
              tracker.state === "seen" ? "Opened" : "Not yet",
              "Waiting",
            ]}
            label={
              tracker.state === "seen"
                ? "Balance request: sent and seen, not paid yet"
                : "Balance request: sent, not seen yet"
            }
          />
        ) : sent ? (
          <Steps
            labels={["Sent", "Paid"]}
            current={1}
            subs={[formatAudShort(sent.amountCents), "Waiting"]}
            label="Balance request: sent, not paid yet"
          />
        ) : null}
        {sent ? <LinkTracker tracker={tracker} className="tf-cap" /> : null}
        {sent ? (
          <SendAgain
            tracker={tracker}
            first={s.first}
            noteClassName="tf-cap"
            onSent={changed}
          />
        ) : null}
        <p className="tf-sub">
          {nb(
            `${s.first} pays ${formatAud(money.clientPaysCents)} with the booking fee. You receive ${formatAud(money.artistGetsCents)}.`
          )}
        </p>
        {lookup === "error" ? (
          <div className="tf-now-chips" role="alert">
            <span className="tf-cap">Could not check the balance request.</span>
            <Button small onClick={changed}>
              Try again
            </Button>
          </div>
        ) : lookup === "none" ? (
          <p className="tf-cap">
            This sitting has no conversation, so Home cannot check for a balance
            request. Cash can still be recorded here.
          </p>
        ) : null}
        {refusal ? (
          <p className="tf-cap" role="status">
            {refusal}
          </p>
        ) : null}
        {known && !sent && panel !== "cash" ? (
          <SlideBar
            ref={requestBar}
            label={
              lapsed
                ? `Slide to send a new request for ${formatAudShort(due)}`
                : `Slide to request ${formatAudShort(due)}`
            }
            held={ask.state === "held"}
            doneLabel={
              ask.state === "held" ? "Requesting in a moment" : "Requested"
            }
            disabled={cash.pending}
            onConfirm={() => {
              setRefusal(null);
              ask.confirm({ dueCents: due, paysCents: money.clientPaysCents });
            }}
          />
        ) : null}
        <div className="tf-now-chips">{panelChip("cash", "Paid in cash")}</div>
        {cashPanel}
      </>
    );
  } else if (phase === "paid") {
    over = "Paid";
    tone = "paid";
    body = (
      <p className="tf-sub">
        {s.cash
          ? `${formatAudShort(s.estimateCents)} paid in full, the balance in cash.`
          : `${formatAudShort(s.estimateCents)} paid in full.`}
      </p>
    );
  } else {
    over = phase === "ahead" ? "Coming up" : "Closed";
    body = (
      <p className="tf-sub">
        {phase === "ahead"
          ? "Arrived and Finish show here on the day."
          : "Nothing more to do here."}
      </p>
    );
  }

  return (
    <Card
      className={cx("tf-now", `tf-now--${phase}`, fresh && "is-fresh")}
      role="region"
      aria-label={`Now: ${s.first}, ${over}`}
      onKeyDown={onKeyDown}
    >
      {header ? (
        <HeadLink sitting={s} zone={zone} onOpen={onOpen}>
          <Thumb sitting={s} />
          <span className="tf-grow">
            <span className="tf-now-name tf-clip">{s.name}</span>
            <span className="tf-cap tf-clip">
              {s.total > 1 ? `Sitting ${s.index} of ${s.total}` : s.service},{" "}
              {fmtRange(s.start, s.end, zone)}
            </span>
          </span>
          <Icon name="forward" size={18} />
        </HeadLink>
      ) : null}
      <div className="tf-now-over">
        <StatusDot tone={tone} />
        <span className="tf-over">{over}</span>
      </div>
      {body}
      {noShow ? (
        <SessionActions
          session={{
            id: s.id,
            startsAt: new Date(s.start).toISOString(),
            endsAt: new Date(s.end).toISOString(),
            timeZone: zone,
            status: s.status,
            remainingCents: s.remainingCents,
            sessionPlanId: s.sessionPlanId,
          }}
          initialMode="no-show"
          onChange={changed}
          onClose={() => setNoShow(false)}
        />
      ) : null}
    </Card>
  );
}

/** A finished, paid sitting as one line, once someone else is due. */
export function PaidLine({
  sitting: s,
  onOpen,
  zone = scheduleZone(s.timeZone),
}: {
  sitting: HomeSitting;
  /** The artist's saved zone, for the calendar day the line opens. */
  zone?: string;
  /** Open the sitting in the Sitting sheet in place of following its link. */
  onOpen?: () => void;
}) {
  const text = s.cash
    ? `${s.first} is paid in full, the balance in cash`
    : `${s.first} is paid in full`;
  return (
    <Card
      {...(onOpen ? { onClick: onOpen } : { href: sittingHref(s, zone) })}
      className="tf-now-paidline"
      aria-label={`${text}. Open ${s.first}’s sitting`}
    >
      <StatusDot tone="paid" />
      <span className="tf-grow">{text}</span>
      <Icon name="forward" size={16} />
    </Card>
  );
}
