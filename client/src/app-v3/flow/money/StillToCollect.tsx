import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useLocation } from "wouter";
import { linkSentWords, reachOf } from "@shared/paymentLinkReach";
import { trpc } from "@/lib/trpc";
import { AvatarOrb } from "../Ring";
import { Button, Card, SectionLabel, StatusLine } from "../controls";
import { Icon } from "../icons";
import { SlideBar, type SlideBarHandle } from "../SlideBar";
import { readableError, useConfirmed } from "../useConfirmed";
import { formatAud, formatAudShort } from "../money";
import { type HomeSitting } from "../home/homeData";
import { useArtistZone } from "../home/useArtistZone";
import { fmtDate, fmtDay } from "../home/zoneTime";
import { openSitting } from "../sitting";
import { Amount } from "./Payments";
import {
  trackRequest,
  type TrackedPending,
  type Tracker,
} from "../thread/requestTracker";
import { LinkTracker, SendAgain } from "../thread/SendAgain";

/** The server refuses a second link while one is pending and still within its 48 hours. */
function isLinkOnFile(error: unknown): boolean {
  const e = error as { data?: { code?: string }; message?: string } | null;
  return (
    e?.data?.code === "CONFLICT" && /already pending/i.test(e.message ?? "")
  );
}

/** Any other CONFLICT, such as a card payment going through on the lapsed link, in its own words. */
function conflictWords(error: unknown): string | null {
  const e = error as { data?: { code?: string }; message?: string } | null;
  return e?.data?.code === "CONFLICT" && !isLinkOnFile(error)
    ? readableError(error)
    : null;
}

/** How many conversations are checked for an open payment link. The rest say so. */
const CHECK_LIMIT = 12;

/*
 * Sittings the server refused a new link for (CONFLICT): it still holds an older pending link that
 * projects.summary hides after its 48 hours. Kept for the browser session so a reload does not offer
 * cash again for them.
 */
const ON_FILE_KEY = "tattoi.money.linkOnFile";
function readOnFile(): Set<number> {
  try {
    const raw = JSON.parse(sessionStorage.getItem(ON_FILE_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter(Number.isInteger) : []);
  } catch {
    return new Set();
  }
}
function writeOnFile(ids: Set<number>) {
  try {
    sessionStorage.setItem(ON_FILE_KEY, JSON.stringify([...ids]));
  } catch {
    // private mode or full storage: it is kept for this visit only
  }
}
/** For tests: forget the sittings seen with a link on file. */
export function resetLinkOnFile(): void {
  try {
    sessionStorage.removeItem(ON_FILE_KEY);
  } catch {
    // nothing stored
  }
}

/** The open link; for the artist the summary adds when it was sent and seen (the tracker). */
type Pending = {
  id: number;
  amountCents: number;
  expiresAt: string | null;
} & Partial<
  Pick<TrackedPending, "createdAt" | "lastSentAt" | "sendCount" | "seenAt">
>;
type Look =
  | { state: "loading" }
  | { state: "error"; retry: () => void }
  | { state: "none" }
  | {
      state: "ready";
      pending: Pending | null;
      /** The server's own remaining balance (sittingFinancials), when the summary has it. */
      remainingCents: number | null;
    };

/**
 * Finished sittings that still owe. Each row can message the client, ask for the balance by link when
 * no link is open, or record cash when no link is open. Cash is not offered while a link is open,
 * because the client may be paying by it at that moment. When cash is recorded, the server closes
 * every open link for the sitting, and refuses while a card payment is going through.
 */
export function StillToCollect({
  owed,
  now,
  onChanged,
  hidden,
  setHidden,
  loading = false,
  error = false,
  onRetry,
}: {
  owed: readonly HomeSitting[];
  now: number;
  onChanged: () => void;
  /** Sittings whose cash waits on its Undo. Held by the screen, so its figures leave them out too. */
  hidden: ReadonlySet<number>;
  setHidden: Dispatch<SetStateAction<Set<number>>>;
  /** The calendar rows are still loading, or could not be loaded. */
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
}) {
  const [, navigate] = useLocation();
  const { zone } = useArtistZone();
  const conversations = [
    ...new Set(
      owed.map(s => s.conversationId).filter((id): id is number => !!id)
    ),
  ].slice(0, CHECK_LIMIT);
  const summaries = trpc.useQueries(t =>
    conversations.map(id => t.projects.summary({ conversationId: id }))
  );
  const [sending, setSending] = useState<Set<number>>(new Set());
  // sittings the server says still hold a pending link that the summary no longer shows (it hides
  // links past their 48 hours, the server keeps them pending)
  const [onFile, setOnFileState] = useState<Set<number>>(readOnFile);
  const setOnFile = (fn: (prev: Set<number>) => Set<number>) =>
    setOnFileState(prev => {
      const next = fn(prev);
      writeOnFile(next);
      return next;
    });
  const [cashFor, setCashFor] = useState<number | null>(null);
  // the server's words when it refused a new link, by sitting, until the next try
  const [refused, setRefused] = useState<Map<number, string>>(new Map());
  const noteRefusal = (id: number, words: string | null) =>
    setRefused(prev => {
      if (!words && !prev.has(id)) return prev;
      const next = new Map(prev);
      if (words) next.set(id, words);
      else next.delete(id);
      return next;
    });
  const cashBar = useRef<SlideBarHandle>(null);
  const utils = trpc.useUtils();
  const cashPayment = trpc.dashboard.recordManualPayment.useMutation();
  const request = trpc.dashboard.requestPayment.useMutation();

  const look = (s: HomeSitting): Look => {
    if (!s.conversationId) return { state: "none" };
    const i = conversations.indexOf(s.conversationId);
    if (i < 0) return { state: "none" };
    const q = summaries[i];
    const data = q?.data as
      | {
          sessions?: {
            id: number;
            remainingCents?: number;
            pendingRequest?: Pending | null;
            /** The newest request past its 48 hours the server has not closed yet. */
            lapsedRequest?: Pending | null;
          }[];
        }
      | undefined;
    if (!data)
      return q?.error
        ? { state: "error", retry: () => void q.refetch() }
        : { state: "loading" };
    const row = data.sessions?.find(x => x.id === s.id);
    return {
      state: "ready",
      // a lapsed request is shown as lapsed by its expiry below
      pending: row?.pendingRequest ?? row?.lapsedRequest ?? null,
      remainingCents:
        typeof row?.remainingCents === "number" ? row.remainingCents : null,
    };
  };
  const refresh = () => {
    void utils.projects.summary.invalidate();
    onChanged();
  };
  const toggle = (
    set: (fn: (prev: Set<number>) => Set<number>) => void,
    id: number,
    on: boolean
  ) =>
    set(prev => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const cash = useConfirmed<{ s: HomeSitting; cents: number }>({
    run: v =>
      cashPayment.mutateAsync({
        appointmentId: v.s.id,
        amountCents: v.cents,
        paymentMethod: "cash",
      }),
    optimistic: v => {
      toggle(setHidden, v.s.id, true);
      return () => toggle(setHidden, v.s.id, false);
    },
    text: v => `Recording ${formatAudShort(v.cents)} cash from ${v.s.first}`,
    doneText: v => `${formatAudShort(v.cents)} cash from ${v.s.first} recorded`,
    undoneText: "Cash not recorded",
    onUndo: () => cashBar.current?.reset(),
    onError: () => {
      cashBar.current?.reset();
      refresh();
    },
    onDone: () => {
      setCashFor(null);
      refresh();
    },
  });
  const ask = useConfirmed<{ s: HomeSitting; cents: number }>({
    run: v =>
      request.mutateAsync({
        appointmentId: v.s.id,
        amountCents: v.cents,
        completeSession: false,
      }),
    optimistic: v => {
      noteRefusal(v.s.id, null);
      toggle(setSending, v.s.id, true);
      return () => toggle(setSending, v.s.id, false);
    },
    text: v => `Sending ${v.s.first} a link for ${formatAudShort(v.cents)}`,
    doneText: (v, result) => linkSentWords(v.s.first, reachOf(result)),
    undoneText: "Nothing was sent",
    // a link sent elsewhere in the meantime is refused (CONFLICT): show it as it is now
    onError: (error, v) => {
      if (isLinkOnFile(error)) toggle(setOnFile, v.s.id, true);
      noteRefusal(v.s.id, conflictWords(error));
      refresh();
    },
    // "Sending" stays until the summary shows the new link, so the row never flickers back
    onDone: (_result, v) => {
      onChanged();
      void utils.projects.summary
        .invalidate()
        .finally(() => toggle(setSending, v.s.id, false));
    },
  });

  const rows = owed.filter(s => !hidden.has(s.id));
  // the artist's Sent / Seen tracker for each row's open link, worked out as the rows are drawn
  const trackers = new Map<number, Tracker | null>();
  const unchecked = owed.some(
    s => s.conversationId && !conversations.includes(s.conversationId)
  );

  // the heading follows the rows, so cash waiting on its Undo is already left out
  const heading = (
    <SectionLabel
      trail={
        rows.length
          ? formatAud(rows.reduce((sum, s) => sum + s.remainingCents, 0))
          : null
      }
    >
      Still to collect
    </SectionLabel>
  );
  if (error && !rows.length)
    return (
      <>
        {heading}
        <Card className="tf-money-card">
          <div className="tf-money-empty" role="alert">
            <p className="tf-sub">Could not check what is still owed.</p>
            {onRetry ? (
              <Button small onClick={onRetry}>
                Try again
              </Button>
            ) : null}
          </div>
        </Card>
      </>
    );
  if (loading && !rows.length)
    return (
      <>
        {heading}
        <Card className="tf-money-card">
          <p className="tf-sub" role="status">
            Checking what is still owed
          </p>
        </Card>
      </>
    );
  if (!rows.length)
    return (
      <>
        {heading}
        <Card className="tf-money-card">
          <StatusLine tone="paid">
            Nothing to collect. Every finished sitting is paid.
          </StatusLine>
        </Card>
      </>
    );

  return (
    <>
      {heading}
      <Card className="tf-money-card">
        {rows.map(s => {
          const l = look(s);
          const due =
            l.state === "ready" && l.remainingCents != null
              ? l.remainingCents
              : s.remainingCents;
          const isSending = sending.has(s.id);
          const sentLink = l.state === "ready" ? l.pending : null;
          const expires = sentLink?.expiresAt
            ? new Date(sentLink.expiresAt.replace(" ", "T") + "Z").getTime()
            : null;
          // past its 48 hours the link can no longer be paid; sending a new one closes it
          const lapsed = !!sentLink && expires != null && expires <= now;
          const pending = lapsed ? null : sentLink;
          if (pending)
            trackers.set(s.id, trackRequest({ pending }, new Date(now), zone));
          const stuck = !pending && !lapsed && onFile.has(s.id);
          const refusal = refused.get(s.id);
          const state = isSending
            ? "Sending the payment link"
            : l.state === "loading"
              ? "Checking for a payment link"
              : l.state === "error"
                ? "Could not check for a payment link"
                : l.state === "none"
                  ? "Open the sitting to collect"
                  : pending
                    ? `Link sent for ${formatAudShort(pending.amountCents)}, not paid yet${expires ? `. It works until ${fmtDate(expires, zone)}` : ""}`
                    : lapsed
                      ? "Link lapsed · Send a new one"
                      : stuck
                        ? "An earlier payment link is still on file"
                        : "No open payment link";
          const free =
            l.state === "ready" && !pending && !stuck && !isSending && due > 0;
          return (
            <div key={s.id} className="tf-money-owed">
              <div className="tf-money-owed-row">
                <AvatarOrb name={s.name} size={40} />
                <button
                  type="button"
                  className="tf-money-owed-open"
                  aria-label={`${s.name} owes ${formatAud(due)}. Open the sitting`}
                  onClick={() =>
                    openSitting({
                      appointmentId: s.id,
                      conversationId: s.conversationId ?? undefined,
                    })
                  }
                >
                  <span className="tf-row-main">
                    <span className="tf-row-title">{s.name}</span>
                    <span className="tf-row-sub">
                      {s.service} · {fmtDay(s.start, now, zone)}
                    </span>
                  </span>
                  <Amount text={formatAud(due)} tone="waiting" sub="Owing" />
                </button>
              </div>
              <p className="tf-money-owed-state">
                <Icon
                  name={pending || stuck || lapsed ? "link" : "clock"}
                  size={16}
                />
                {state}
              </p>
              {refusal ? (
                <p className="tf-money-owed-why" role="status">
                  {refusal}
                </p>
              ) : null}
              {pending ? (
                <LinkTracker
                  tracker={trackers.get(s.id) ?? null}
                  className="tf-money-owed-why"
                />
              ) : null}
              {pending ? (
                <p className="tf-money-owed-why">
                  Mark cash is off while this link is open, because {s.first}{" "}
                  may be paying by it right now. Ask {s.first} to pay by the
                  link.
                </p>
              ) : stuck ? (
                <p className="tf-money-owed-why">
                  Tattoi still holds a payment link sent earlier for this
                  sitting, so a new one cannot be sent, and cash is not offered
                  in case {s.first} still has it open. Message {s.first} to ask
                  how they will pay.
                </p>
              ) : null}
              {l.state === "error" ? (
                <div className="tf-money-acts">
                  <Button small onClick={l.retry}>
                    Try again
                  </Button>
                </div>
              ) : null}
              {cashFor === s.id && free ? (
                <div className="tf-money-cash">
                  <p className="tf-money-note">
                    Cash goes straight to you, with no fees. This closes{" "}
                    {s.first}’s balance of {formatAud(due)} and any payment link
                    still open for it.
                  </p>
                  <SlideBar
                    ref={cashBar}
                    label={`Slide to mark ${formatAudShort(due)} as cash`}
                    held={cash.state === "held"}
                    doneLabel={
                      cash.state === "held"
                        ? "Recording in a moment"
                        : "Recorded"
                    }
                    onConfirm={() => cash.confirm({ s, cents: due })}
                  />
                  <div className="tf-money-more">
                    <Button
                      kind="quiet"
                      small
                      disabled={cash.pending}
                      onClick={() => setCashFor(null)}
                    >
                      Not now
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="tf-money-acts">
                  {s.conversationId ? (
                    <Button
                      small
                      aria-label={`Message ${s.first}`}
                      onClick={() => navigate(`/chat/${s.conversationId}`)}
                    >
                      Message
                    </Button>
                  ) : null}
                  {pending ? (
                    <SendAgain
                      tracker={trackers.get(s.id) ?? null}
                      first={s.first}
                      noteClassName="tf-money-owed-why"
                      onSent={onChanged}
                    />
                  ) : null}
                  {free ? (
                    <>
                      <Button
                        small
                        disabled={ask.pending || cash.pending}
                        aria-label={`Send ${s.first} a payment link for ${formatAud(due)}`}
                        onClick={() => ask.confirm({ s, cents: due })}
                      >
                        Send link
                      </Button>
                      <Button
                        small
                        disabled={ask.pending || cash.pending}
                        aria-label={`Mark ${formatAud(due)} from ${s.first} as paid in cash`}
                        onClick={() => setCashFor(s.id)}
                      >
                        Mark cash
                      </Button>
                    </>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}
        {error ? (
          <div className="tf-money-empty" role="alert">
            <p className="tf-sub">
              Some sittings could not be checked, so this list may be short.
            </p>
            {onRetry ? (
              <Button small onClick={onRetry}>
                Try again
              </Button>
            ) : null}
          </div>
        ) : null}
        {unchecked ? (
          <p className="tf-money-note">
            Open a sitting to collect from the clients further down: Money
            checks payment links for the first {CHECK_LIMIT}.
          </p>
        ) : null}
      </Card>
    </>
  );
}
