/* Pure rules for the Sitting, Move and More sheets: one sitting read from the rows the server already
   sends (a calendar row and the project summary), its phase, the readiness cells, the balance words,
   the later sittings a cancel can include, the deposit payment a refund would come from, and free
   times grouped by day for Move. Kept apart so it can be tested without the API. */
import { instant } from "@/features/workspace/bookingPresentation";
import { formatAudShort } from "../money";
import * as scheduling from "../scheduling";
import { nowPhase, toSitting, type HomeSitting } from "../home/homeData";
import type { Tone } from "../controls";
import {
  trackRequest,
  type TrackedLatest,
  type TrackedPending,
  type Tracker,
} from "../thread/requestTracker";

const MIN = 60000;
const DAY = 24 * 60 * MIN;

type Row = Record<string, any>;

/** What a caller knows when it opens a sitting. Only the id is needed; the rest saves a lookup. */
export interface SittingRef {
  appointmentId: number;
  conversationId?: number | null;
  /** When it starts, so its calendar day can be read straight away. */
  startsAt?: string | number | Date | null;
  /** The calendar row the caller already holds (Calendar, Home). */
  row?: Row | null;
  /**
   * Opens Fill this day on the caller's own screen, for a cancelled sitting's free time. Calendar passes
   * it: a link to the calendar it is already on would change the address and nothing else. `dayKey` is
   * the sitting's day on the artist's clock. Without it, "Fill this time" links to the calendar.
   */
  onFill?: (start: number, dayKey: string) => void;
  /** Opens straight onto a step: "noshow" asks about the no-show (Home's Now card, once they are late). */
  then?: "noshow";
}

/** The parts of projects.summary the sheets read. */
export interface SummaryLike {
  conversationId?: number;
  client?: { id?: string; name?: string | null; avatar?: string | null } | null;
  sessions?: readonly SummarySession[];
  forms?: readonly {
    id: number;
    appointmentId: number | null;
    status: string;
  }[];
  history?: readonly SummaryPayment[];
}
export interface SummarySession {
  id: number;
  timeZone?: string | null;
  title?: string | null;
  projectName?: string | null;
  startsAt: string;
  endsAt: string;
  status: string;
  sessionPlanId?: number | null;
  /** The plan fee really taken on this sitting's payments; the artist's view only. */
  planFeeCents?: number;
  sessionIndex?: number | null;
  sessionTotal?: number | null;
  estimateCents: number;
  paidCents: number;
  remainingCents: number;
  paymentStatus?: string | null;
  pendingRequest?: {
    id: number;
    amountCents: number;
    expiresAt: string | null;
    /** The artist's tracking (projects.summary sends it to the artist only). */
    createdAt?: string | null;
    lastSentAt?: string | null;
    sendCount?: number | null;
    seenAt?: string | null;
  } | null;
  /** The sitting's newest link whatever became of it (artist only): for "Paid" and "Lapsed". */
  latestRequest?: TrackedLatest | null;
}
export interface SummaryPayment {
  id: number;
  type: string;
  amountCents: number;
  method?: string | null;
  createdAt?: string | Date | null;
  sittingIds?: readonly number[];
}

export type SittingPhase =
  | "pending"
  | "ahead"
  | "today"
  | "due"
  | "missed"
  | "chair"
  | "owing"
  | "paid"
  | "cancelled"
  | "noshow";

/** One sitting as the sheets show it. `home` is the same sitting in the shape the Now card takes. */
export interface SittingView {
  id: number;
  home: HomeSitting;
  conversationId: number | null;
  clientAvatar: string | null;
  /** The zone its times are read and judged in: the artist's saved one, else (until known) its own. */
  timeZone: string;
  phase: SittingPhase;
  /** Forms on this sitting, or null when no query says (no conversation, or not loaded). */
  forms: { total: number; unsigned: number } | null;
  /**
   * The balance request that is out; undefined until the project has loaded. For the artist it
   * carries when it was sent and seen, for the Send again tracker.
   */
  pendingRequest: SittingRequest | null | undefined;
  /** The newest link of the sitting whatever became of it (artist only), or null. */
  latestRequest: TrackedLatest | null;
  /** Sittings of the same project finished so far, and how many it has. */
  done: number;
  total: number;
  external: boolean;
}

/** The open balance request as the sheets use it: its amount, and for the artist its tracking. */
export type SittingRequest = { amountCents: number } & Partial<
  Omit<TrackedPending, "amountCents">
>;

/** Keeps the tracking fields only when the server sent them, so a client view stays as it was. */
function sittingRequest(
  request: NonNullable<SummarySession["pendingRequest"]>
): SittingRequest {
  const out: SittingRequest = { amountCents: request.amountCents };
  if (request.lastSentAt !== undefined || request.seenAt !== undefined) {
    out.id = request.id;
    out.expiresAt = request.expiresAt;
    out.createdAt = request.createdAt ?? null;
    out.lastSentAt = request.lastSentAt ?? null;
    out.sendCount = request.sendCount ?? null;
    out.seenAt = request.seenAt ?? null;
  }
  return out;
}

/**
 * The open link a calendar row carries (getArtistCalendar sends it to the artist, with its tracking and
 * never its token): undefined when the row does not say, null when no link is out or it has lapsed.
 */
export function rowRequest(
  row: Row | null | undefined
): SittingRequest | null | undefined {
  if (!row || row.pendingRequest === undefined) return undefined;
  const link = row.pendingRequest as Row | null;
  if (!link || link.expired) return null;
  return {
    id: Number(link.id),
    amountCents: Number(link.amountCents) || 0,
    expiresAt: link.expiresAt ?? null,
    createdAt: link.createdAt ?? null,
    lastSentAt: link.lastSentAt ?? null,
    sendCount: link.sendCount ?? null,
    seenAt: link.seenAt ?? null,
  };
}

/** Sent, Seen or Lapsed for the open link, Paid for a paid one, on the artist's clock; else null. */
export function linkTracker(v: SittingView, now: number): Tracker | null {
  const pending =
    v.pendingRequest && typeof v.pendingRequest.id === "number"
      ? { ...v.pendingRequest, id: v.pendingRequest.id }
      : null;
  return trackRequest(
    { pending, latest: v.latestRequest },
    new Date(now),
    v.timeZone
  );
}

/** "Paid" or "Lapsed" for the sitting's newest link, when the artist has it; else null. */
export function settledLink(v: SittingView, now: number): Tracker | null {
  if (v.pendingRequest) return null;
  const tracker = trackRequest(
    { latest: v.latestRequest },
    new Date(now),
    v.timeZone
  );
  return tracker && (tracker.state === "paid" || tracker.state === "lapsed")
    ? tracker
    : null;
}

const firstName = (name?: string | null) =>
  (name ?? "").trim().split(/\s+/)[0] || "Client";

/** Times from the database come without an offset and are UTC, as the server reads them. */
const ms = (value: string | number | Date) =>
  typeof value === "number" ? value : instant(value).getTime();

/** A calendar row that is a blocked time from a connected calendar, not a sitting. */
export function isExternalRow(row: Row | null | undefined): boolean {
  if (!row) return false;
  return (
    Number(row.id) < 0 ||
    !!row.isExternal ||
    row.source === "google" ||
    row.source === "external" ||
    String(row.id).startsWith("google")
  );
}

/** A summary session written as a calendar row, so one reader serves both. */
function rowOfSession(s: SummarySession, summary: SummaryLike): Row {
  return {
    id: s.id,
    conversationId: summary.conversationId,
    clientName: summary.client?.name,
    clientId: summary.client?.id,
    title: s.title,
    projectName: s.projectName,
    sessionIndex: s.sessionIndex,
    sessionTotal: s.sessionTotal,
    startTime: s.startsAt,
    endTime: s.endsAt,
    status: s.status,
    sessionPlanId: s.sessionPlanId,
    timeZone: s.timeZone,
  };
}

/** The phase that decides what the sheet offers. What counts as today is the day in `zone`. */
export function sittingPhase(
  s: HomeSitting,
  now: number,
  zone: string
): SittingPhase {
  if (s.status === "pending") return "pending";
  if (s.status === "cancelled") return "cancelled";
  if (s.status === "no-show") return "noshow";
  const phase = nowPhase(s, now, zone);
  // a status the app does not know is shown as closed, which the sheet draws as a past sitting
  return phase === "closed" ? "paid" : phase;
}

/**
 * Reads one sitting from whatever is known: the calendar row (photo, arrival, payment method) and the
 * project summary (forms, the balance request, every status). Money is the server's own reading of the
 * same columns: the summary's figures when it has loaded, else the row's (sittingMoney).
 */
export function readSitting(input: {
  id: number;
  row?: Row | null;
  summary?: SummaryLike | null;
  /** The artist's saved zone, once their settings have loaded. Until then the sitting's own stands in. */
  artistZone?: string | null;
  now: number;
}): SittingView | null {
  const { id, row, summary, now } = input;
  const session = summary?.sessions?.find(s => s.id === id) ?? null;
  if (!row && !session) return null;
  const base = row ?? rowOfSession(session!, summary!);
  const home = toSitting({
    ...base,
    clientName: base.clientName || base.client?.name || summary?.client?.name,
    // the summary knows statuses the calendar leaves out (pending, cancelled)
    ...(session
      ? {
          status: session.status,
          startTime: session.startsAt,
          endTime: session.endsAt,
          sessionPlanId: session.sessionPlanId ?? base.sessionPlanId,
          timeZone: session.timeZone ?? base.timeZone,
        }
      : null),
  });
  if (session) {
    home.estimateCents = session.estimateCents;
    home.paidCents = session.paidCents;
    home.remainingCents = session.remainingCents;
  }
  const zone = scheduling.scheduleZone(
    input.artistZone || home.timeZone || null
  );
  const formRows = summary?.forms?.filter(f => f.appointmentId === id);
  const plan = home.sessionPlanId
    ? (summary?.sessions ?? []).filter(
        s => s.sessionPlanId === home.sessionPlanId
      )
    : [];
  return {
    id,
    home,
    conversationId: home.conversationId ?? null,
    clientAvatar: summary?.client?.avatar ?? null,
    timeZone: zone,
    phase: sittingPhase(home, now, zone),
    forms: formRows
      ? {
          total: formRows.length,
          unsigned: formRows.filter(f => f.status !== "signed").length,
        }
      : null,
    // the summary when it has loaded; until then (or with no conversation) the calendar row's own
    pendingRequest: session
      ? session.pendingRequest
        ? sittingRequest(session.pendingRequest)
        : null
      : rowRequest(row),
    latestRequest: session?.latestRequest ?? null,
    done: plan.filter(s => s.status === "completed").length,
    total: Math.max(home.total, plan.length || 1),
    external: isExternalRow(row),
  };
}

/* ---------------------------------------------------------------- words */
/** "Today, 10:00 am to 2:00 pm", on the artist's clock. */
export function whenLine(v: SittingView, now: number): string {
  const s = v.home;
  return `${scheduling.dayLabel(s.start, v.timeZone, now)}, ${scheduling.timeLabel(s.start, v.timeZone)} to ${scheduling.timeLabel(s.end, v.timeZone)}`;
}
/** "Half sleeve, sitting 2 of 4". */
export function whatLine(v: SittingView): string {
  const s = v.home;
  return v.total > 1
    ? `${s.service}, sitting ${s.index} of ${v.total}`
    : s.service;
}
/** Where "Fill this time" goes: the calendar's Fill this day, on the sitting's own day. */
export function fillHref(v: SittingView): string {
  const day = scheduling.dayKeyOf(v.home.start, v.timeZone);
  return `/calendar?date=${day}T12:00&fill=1`;
}
export const firstOf = (v: SittingView) =>
  v.home.first || firstName(v.home.name);

export interface ReadyCell {
  label: string;
  value: string;
  tone?: Tone;
}

/** Deposit, Forms and Arrived, in a row. Forms is left out when no query says. */
export function readiness(v: SittingView): ReadyCell[] {
  const s = v.home;
  const cells: ReadyCell[] = [];
  if (s.paidCents > 0 && s.remainingCents <= 0 && v.phase !== "pending")
    cells.push({ label: "Payment", value: "Paid in full", tone: "paid" });
  else if (s.paidCents > 0)
    cells.push({
      label: "Deposit",
      value: `${formatAudShort(s.paidCents)} paid`,
      tone: "paid",
    });
  else
    cells.push({
      label: "Deposit",
      value: "Not paid yet",
      tone:
        v.phase === "cancelled" || v.phase === "noshow" ? undefined : "waiting",
    });
  if (v.forms) {
    if (!v.forms.total) cells.push({ label: "Forms", value: "None attached" });
    else if (!v.forms.unsigned)
      cells.push({ label: "Forms", value: "Signed", tone: "paid" });
    else
      cells.push({
        label: "Forms",
        value:
          v.forms.unsigned === v.forms.total
            ? "Not signed"
            : `${v.forms.unsigned} of ${v.forms.total} to sign`,
        tone: "waiting",
      });
  }
  const at = (t: number) => scheduling.timeLabel(t, v.timeZone);
  if (s.status === "completed")
    cells.push({
      label: "Finished",
      value: at(s.finishedAt ?? s.end),
      tone: "paid",
    });
  else if (s.arrived)
    cells.push({
      label: "Arrived",
      value: at(s.arrivedAt ?? s.start),
      tone: "paid",
    });
  else if (v.phase === "cancelled")
    cells.push({ label: "Arrived", value: "Cancelled" });
  else if (v.phase === "noshow")
    cells.push({ label: "Arrived", value: "No-show", tone: "attention" });
  else if (v.phase === "missed")
    cells.push({
      label: "Arrived",
      value: "Did not arrive",
      tone: "attention",
    });
  else
    cells.push({
      label: "Arrived",
      value:
        v.phase === "today" || v.phase === "due" ? "Not yet" : "On the day",
    });
  return cells;
}

export interface BalanceWords {
  /** null: draw the amount (`cents`) as money. */
  figure: string | null;
  cents: number;
  caption: string;
  /** The split bar, or null when it says nothing. */
  split: { paid: number; left: number; leftLabel: string } | null;
}

/** The one big figure and its split. All amounts are the server's own (see readSitting). */
export function balanceWords(v: SittingView, now: number): BalanceWords {
  const s = v.home;
  const first = firstOf(v);
  const day = scheduling.dayLabel(s.start, v.timeZone, now);
  const onDay = /^(Today|Tomorrow|Yesterday)$/.test(day)
    ? day.toLowerCase()
    : `on ${day}`;
  if (v.phase === "cancelled" || v.phase === "noshow")
    return {
      figure: v.phase === "noshow" ? "No-show" : "Cancelled",
      cents: 0,
      caption: s.paidCents
        ? `${formatAudShort(s.paidCents)} was paid on this sitting`
        : "Nothing had been paid",
      split: null,
    };
  if (v.phase === "pending")
    return {
      figure: null,
      cents: s.estimateCents,
      caption: "for this sitting. Nothing is paid yet",
      split: { paid: 0, left: s.estimateCents, leftLabel: "Still to pay" },
    };
  if (s.remainingCents <= 0)
    return {
      figure: "Paid",
      cents: 0,
      caption: `${formatAudShort(s.estimateCents)} in full${s.cash ? ", the balance in cash" : ""}`,
      split: { paid: s.paidCents, left: 0, leftLabel: "To pay" },
    };
  const caption =
    v.phase === "owing"
      ? v.pendingRequest
        ? `requested from ${first}`
        : `still to collect from ${first}`
      : v.phase === "missed"
        ? `was due ${onDay}`
        : `to collect ${onDay}`;
  const leftLabel =
    v.phase === "owing"
      ? v.pendingRequest
        ? "Requested"
        : "Still to collect"
      : v.phase === "missed"
        ? "Not collected"
        : v.phase === "today" || v.phase === "due" || v.phase === "chair"
          ? "To pay today"
          : "To pay on the day";
  return {
    figure: null,
    cents: s.remainingCents,
    caption,
    split: { paid: s.paidCents, left: s.remainingCents, leftLabel },
  };
}

/* ---------------------------------------------------------------- cancel and refund */
/**
 * The later sittings of the same project that "All remaining sittings" would cancel with this one:
 * still confirmed or waiting for a deposit, and starting after it. Finished and past ones never count.
 */
export function laterSittings(
  v: SittingView,
  summary: SummaryLike | null | undefined,
  now: number
): SummarySession[] {
  if (!v.home.sessionPlanId || !summary?.sessions) return [];
  return summary.sessions
    .filter(
      s =>
        s.id !== v.id &&
        s.sessionPlanId === v.home.sessionPlanId &&
        (s.status === "confirmed" || s.status === "pending") &&
        ms(s.startsAt) > v.home.start &&
        ms(s.startsAt) > now
    )
    .sort((a, b) => ms(a.startsAt) - ms(b.startsAt));
}

/** The deposit payment of this sitting, as the payment history links it; the one a refund comes from. */
export function depositPayment(
  v: SittingView,
  summary: SummaryLike | null | undefined
): SummaryPayment | null {
  const list = (summary?.history ?? []).filter(
    h =>
      h.type === "deposit" && h.sittingIds?.includes(v.id) && h.amountCents > 0
  );
  return list[list.length - 1] ?? null;
}

/* ---------------------------------------------------------------- Move */
export interface SlotDay {
  dayKey: string;
  label: string;
  starts: number[];
  /** A day added for a time picked by hand. */
  picked?: boolean;
}

/** Free times grouped by day, in time order, with a hand-picked time joined to its own day. */
export function groupSlots(
  slots: readonly { dayKey: string; start: number }[],
  timeZone: string,
  now: number,
  picked?: number | null
): SlotDay[] {
  const days: SlotDay[] = [];
  const byKey = new Map<string, SlotDay>();
  for (const slot of slots) {
    let day = byKey.get(slot.dayKey);
    if (!day) {
      day = {
        dayKey: slot.dayKey,
        label: scheduling.dayLabel(slot.start, timeZone, now),
        starts: [],
      };
      byKey.set(slot.dayKey, day);
      days.push(day);
    }
    if (!day.starts.includes(slot.start)) day.starts.push(slot.start);
  }
  if (picked != null && Number.isFinite(picked)) {
    const key = scheduling.dayKeyOf(picked, timeZone);
    const home = byKey.get(key);
    if (home) {
      if (!home.starts.includes(picked)) home.starts.push(picked);
      home.starts.sort((a, b) => a - b);
    } else {
      const at = days.findIndex(d => d.starts[0] > picked);
      const day: SlotDay = {
        dayKey: key,
        label: scheduling.dayLabel(picked, timeZone, now),
        starts: [picked],
        picked: true,
      };
      if (at < 0) days.push(day);
      else days.splice(at, 0, day);
    }
  }
  return days;
}

/**
 * The time Move offers first: the first free time at least a day away, so a move never lands on the
 * client without notice by default; else the first free time.
 */
export function proposedStart(
  slots: readonly { start: number }[],
  now: number
): number | null {
  return (slots.find(s => s.start >= now + DAY) ?? slots[0])?.start ?? null;
}

/**
 * True when another booking already holds any of this time. checkSlot names an hours problem before a
 * clash, so a hand-picked time outside hours is checked for clashes here as well.
 */
export function clashes(
  ctx: scheduling.ScheduleContext,
  start: number,
  minutes: number
): boolean {
  const end = start + minutes * MIN;
  return (ctx.busy ?? []).some(
    b =>
      (ctx.excludeAppointmentId == null ||
        b.appointmentId !== ctx.excludeAppointmentId) &&
      start < ms(b.end) &&
      end > ms(b.start)
  );
}

/** True when nothing else on the calendar has taken a cancelled sitting's time; null until it is known. */
export function timeIsFree(
  v: SittingView,
  rows: readonly Row[] | null | undefined
): boolean | null {
  if (!rows) return null;
  return !clashes(
    {
      workSchedule: null,
      timeZone: v.timeZone,
      now: 0,
      busy: scheduling.busyFromSittings(
        rows.filter(r => r?.startTime) as {
          id: number;
          startTime: string;
          endTime?: string;
          status?: string;
        }[]
      ),
      excludeAppointmentId: v.id,
    },
    v.home.start,
    v.home.minutes
  );
}

/** The server's refusals that mean someone else holds the time: offer fresh free times. */
export function isTakenError(error: unknown): boolean {
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message)
      : "";
  // the server's clash words (server/services/busyTime.ts conflictMessage), held moves and offers too
  return /already booked|held for another client|checking out for this time|held for a move request|offered to someone on your waitlist/i.test(
    message
  );
}

/** The server's refusal while an earlier proposed time is still waiting for the client's answer. */
export function isAwaitingError(error: unknown): boolean {
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message)
      : "";
  return /already awaiting the client/i.test(message);
}

export const MOVE_LOOK_AHEAD_DAYS = 84;

/** One of the artist's notes about a client, as clientProfile.getClientNotes sends it. */
export interface NoteLike {
  id: string | number;
  note?: string | null;
  createdAt?: string | Date | null;
}

/** The newest note with words in it, to show on the sitting; null when there is none. */
export function latestNote(
  notes: readonly NoteLike[] | null | undefined
): { id: string; text: string; at: number | null } | null {
  let best: { id: string; text: string; at: number | null } | null = null;
  for (const n of notes ?? []) {
    const text = (n.note ?? "").trim();
    if (!text) continue;
    const t = n.createdAt ? ms(n.createdAt) : NaN;
    const at = Number.isFinite(t) ? t : null;
    // the server sends the newest first; a note without a date never beats one with
    if (!best || (at != null && (best.at == null || at > best.at)))
      best = { id: String(n.id), text, at };
  }
  return best;
}

/** Whether Remind them belongs on the sitting: confirmed, not started, with forms still to sign. */
export function canRemindForms(v: SittingView, now: number): boolean {
  return (
    v.home.status === "confirmed" &&
    v.home.start > now &&
    (v.forms?.unsigned ?? 0) > 0
  );
}
