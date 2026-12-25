/**
 * What the Messages list and the Thread show, worked out from the server's own rows. Pure: no React,
 * no queries. When a message was sent is shown on the reader's own clock. A sitting's time and a quote's
 * deadline are the artist's: those take the artist's zone.
 */
import { instant } from "@/features/workspace/bookingPresentation";
import { formatAud } from "../money";
import type { Tone } from "../controls";
import { notConfirmedYet } from "../../data/projectProgress";
import { dayKeyOf, scheduleZone, whenLabel } from "../scheduling";

export type Side = "artist" | "client";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86400000;

/** A server time ("2026-12-18 09:30:00" in UTC, or ISO) as a Date. Null for a missing or broken value. */
export function when(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = instant(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** "Yyyy-mm-dd" on the reader's clock. */
export function dayKey(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${m}-${d}`;
}

/** Whole days from `now` to `date` on the reader's clock: 0 today, -1 yesterday, 1 tomorrow. */
export function dayDiff(date: Date, now: Date): number {
  const a = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((a.getTime() - b.getTime()) / DAY_MS);
}

/** "10:40 am". */
export function clockTime(date: Date): string {
  const h = date.getHours();
  const m = String(date.getMinutes()).padStart(2, "0");
  return `${h % 12 || 12}:${m} ${h < 12 ? "am" : "pm"}`;
}

/** "Tue 15 Dec", with the year when it is not this year: "Tue 15 Dec 2025". */
export function shortDate(date: Date, now: Date): string {
  const year =
    date.getFullYear() !== now.getFullYear() ? ` ${date.getFullYear()}` : "";
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}${year}`;
}

/** The day above a run of messages: "Today", "Yesterday", "Tomorrow" or "Tue 15 Dec". */
export function dayLabel(date: Date, now: Date): string {
  const diff = dayDiff(date, now);
  if (diff === 0) return "Today";
  if (diff === -1) return "Yesterday";
  if (diff === 1) return "Tomorrow";
  return shortDate(date, now);
}

/** The time on a list row: "10:40 am" today, "Yesterday", else the date. */
export function listTime(
  value: string | Date | null | undefined,
  now: Date
): string {
  const date = when(value);
  if (!date) return "";
  const diff = dayDiff(date, now);
  if (diff === 0) return clockTime(date);
  if (diff === -1) return "Yesterday";
  return shortDate(date, now);
}

/**
 * A sitting's time or a quote's deadline on the artist's clock: "Today 10:00 am" or "Sat 19 Dec, 10:00
 * am", with the year when it is not this year. Today is the artist's today.
 */
export function artistTime(date: Date, now: Date, zone: string): string {
  const words = whenLabel(date, zone, now);
  const year = dayKeyOf(date, zone).slice(0, 4);
  return year === dayKeyOf(now, zone).slice(0, 4)
    ? words
    : words.replace(", ", ` ${year}, `);
}

/** The first word of a name, for "Waiting for Mia". */
export function firstName(name: string | null | undefined): string {
  const first = String(name || "")
    .trim()
    .split(/\s+/)[0];
  return first || "them";
}

export function plural(n: number, one: string, more = `${one}s`): string {
  return `${n} ${n === 1 ? one : more}`;
}

/* ---------------------------------------------------------------- the Messages list */

/** The big figure and the line under it. */
export function listFigure(
  rows: ReadonlyArray<{ unreadCount?: number | null; name: string }>,
  side: Side
): { figure: string; caption: string } {
  const unread = rows.reduce((n, r) => n + Math.max(0, r.unreadCount || 0), 0);
  const waiting = rows
    .filter(r => (r.unreadCount || 0) > 0)
    .map(r => firstName(r.name));
  if (!rows.length)
    return {
      figure: "No messages",
      caption:
        side === "artist"
          ? "Your conversations with clients will appear here."
          : "Send an artist your idea and the conversation starts here.",
    };
  if (!unread)
    return {
      figure: "All read",
      caption:
        side === "artist"
          ? `${plural(rows.length, "conversation")}, nothing waiting on you`
          : rows.length === 1
            ? `Your conversation with ${firstName(rows[0].name)}`
            : `${plural(rows.length, "conversation")}, all caught up`,
    };
  const names =
    waiting.length <= 2
      ? waiting.join(" and ")
      : `${waiting.slice(0, 2).join(", ")} and ${waiting.length - 2} more`;
  return { figure: `${unread} unread`, caption: `From ${names}` };
}

/** "You: " before the person's own words on a list row. */
export function rowPreview(
  preview: string,
  last: { senderId?: string | null; messageType?: string | null } | null,
  meId: string | null | undefined
): string {
  if (
    last &&
    meId &&
    last.senderId === meId &&
    (last.messageType === "text" || last.messageType === "image")
  )
    return `You: ${preview}`;
  return preview;
}

/* ---------------------------------------------------------------- message search */

/** The fewest characters the list searches message words for; fewer only filters names. */
export const SEARCH_MIN_CHARS = 2;
/** The most characters the server takes in a search, counted as zod does (UTF-16 units). */
export const SEARCH_MAX_CHARS = 100;
/** How long the list waits after the last key before asking the server. */
export const SEARCH_DEBOUNCE_MS = 250;

/** The words to search messages for, or null while there are too few to ask the server. */
export function messageSearchTerm(text: string): string | null {
  // the server's max(100) counts UTF-16 units, so an emoji counts as 2; cut between characters only
  let cut = "";
  for (const ch of Array.from(text.trim())) {
    if (cut.length + ch.length > SEARCH_MAX_CHARS) break;
    cut += ch;
  }
  const term = cut.trim();
  return term.length >= SEARCH_MIN_CHARS ? term : null;
}

/** One match as the server sends it (conversations.search): no names, the list adds them. */
export interface MessageSearchHit {
  messageId: number;
  conversationId: number;
  createdAt: string | null;
  fromMe: boolean;
  snippet: string;
}

/** A match ready for the list: who it is with, when, and the words with the match marked. */
export interface MessageSearchRow {
  key: string;
  messageId: number;
  conversationId: number;
  name: string;
  avatar: string | null;
  time: string;
  /** "You: " for the reader's own words. */
  prefix: string;
  parts: { text: string; match: boolean }[];
  label: string;
  href: string;
}

/** The snippet cut into plain and matching pieces, matching as the server does (ignoring case). */
export function markMatches(
  snippet: string,
  term: string
): { text: string; match: boolean }[] {
  // the snippet's whitespace is folded to single spaces, so the words are folded the same way
  const needle = term.trim().replace(/\s+/g, " ").toLowerCase();
  if (!needle) return snippet ? [{ text: snippet, match: false }] : [];
  const lower = snippet.toLowerCase();
  // lower-casing can change a few characters' length; then the snippet is shown unmarked
  if (lower.length !== snippet.length) return [{ text: snippet, match: false }];
  const parts: { text: string; match: boolean }[] = [];
  let from = 0;
  for (
    let at = lower.indexOf(needle);
    at >= 0;
    at = lower.indexOf(needle, from)
  ) {
    if (at > from) parts.push({ text: snippet.slice(from, at), match: false });
    parts.push({ text: snippet.slice(at, at + needle.length), match: true });
    from = at + needle.length;
  }
  if (from < snippet.length)
    parts.push({ text: snippet.slice(from), match: false });
  return parts;
}

/** Where a match opens: its conversation, scrolled to the message. */
export function messageHref(conversationId: number, messageId: number): string {
  return `/chat/${conversationId}?message=${messageId}`;
}

/** The message a thread address asks to be shown ("?message=123"), or null. */
export function messageFromSearch(search: string): number | null {
  const raw = new URLSearchParams(search).get("message");
  if (!raw || !/^\d{1,12}$/.test(raw)) return null;
  const id = Number(raw);
  return id > 0 ? id : null;
}

/**
 * The server's matches joined with the reader's own conversation list for names and photos (the list
 * already keeps the contact-privacy rules), newest first as the server sent them.
 */
export function messageSearchRows(
  hits: readonly MessageSearchHit[],
  conversations: ReadonlyArray<{
    id: number;
    otherUser?: { name?: string | null; avatar?: string | null } | null;
  }>,
  term: string,
  now: Date
): MessageSearchRow[] {
  const byId = new Map(conversations.map(c => [c.id, c]));
  return hits.map(hit => {
    const other = byId.get(hit.conversationId)?.otherUser;
    const name = other?.name || "Conversation";
    const time = listTime(hit.createdAt, now);
    const prefix = hit.fromMe ? "You: " : "";
    return {
      key: `${hit.conversationId}-${hit.messageId}`,
      messageId: hit.messageId,
      conversationId: hit.conversationId,
      name,
      avatar: other?.avatar || null,
      time,
      prefix,
      parts: markMatches(hit.snippet, term),
      label: `${name}${time ? `, ${time}` : ""}: ${prefix}${hit.snippet}`,
      href: messageHref(hit.conversationId, hit.messageId),
    };
  });
}

/* ---------------------------------------------------------------- the stream */

export interface StreamMessage {
  id: number;
  senderId: string;
  createdAt: string | null;
  messageType: string;
}

export type StreamEntry<M extends StreamMessage> =
  | { kind: "day"; key: string; label: string }
  | {
      kind: "message";
      key: string;
      message: M;
      /** Close the run: the time (and read state) goes under this message. */
      endsRun: boolean;
      /** Messages in the run this one closes, oldest first. */
      run: M[];
    };

const RUN_GAP_MS = 10 * 60000;

/**
 * Day lines and runs. A run is consecutive written messages (text and photos) from one person within
 * ten minutes on one day; the time is shown once, under the last of them. Cards and pills stand alone.
 */
export function layoutStream<M extends StreamMessage>(
  messages: readonly M[],
  now: Date,
  isWritten: (m: M) => boolean
): StreamEntry<M>[] {
  const out: StreamEntry<M>[] = [];
  let lastDay = "";
  let run: M[] = [];
  messages.forEach((m, i) => {
    const date = when(m.createdAt);
    const key = date ? dayKey(date) : lastDay;
    if (date && key !== lastDay) {
      lastDay = key;
      out.push({ kind: "day", key: `day-${key}`, label: dayLabel(date, now) });
    }
    const written = isWritten(m);
    if (written) run.push(m);
    const next = messages[i + 1];
    const nextDate = next ? when(next.createdAt) : null;
    const endsRun =
      written &&
      (!next ||
        !isWritten(next) ||
        next.senderId !== m.senderId ||
        !date ||
        !nextDate ||
        nextDate.getTime() - date.getTime() > RUN_GAP_MS ||
        dayKey(nextDate) !== key);
    out.push({
      kind: "message",
      key: `m-${m.id}`,
      message: m,
      endsRun,
      run: endsRun ? run : [],
    });
    if (endsRun || !written) run = [];
  });
  return out;
}

/** The tone of a system line. Colour always comes with the words. */
export function pillTone(text: string): Tone | null {
  if (/\b(reminder|link sent)\b/i.test(text)) return null;
  if (
    /could not|cancel|refund|no-show|no show|lapsed|declin|withdrawn|expired/i.test(
      text
    )
  )
    return "attention";
  if (
    /\b(deposit paid|balance paid|paid in (full|cash)|forms? signed|booked|accepted|confirmed)\b/i.test(
      text
    )
  )
    return "paid";
  return null;
}

/* ---------------------------------------------------------------- held quotes */

/** "Remind now" waits this long after the last reminder, as the server does (sessionPlans.remind). */
export const REMIND_GAP_MS = 12 * 60 * 60000;

/** True once a quote with a hold has run out. A quote with no expiry never lapses. */
export function quoteLapsed(
  expiresAt: string | Date | null | undefined,
  now: Date
): boolean {
  const at = when(expiresAt);
  return !!at && at.getTime() <= now.getTime();
}

/**
 * The deadline line of a quote that holds its dates, while it is still open: "Pay by Sat 19 Dec,
 * 10:00 am" for the client, "Dates held until Sat 19 Dec, 10:00 am" for the artist. Null without a
 * hold or once it has run out.
 */
export function payByLine(
  expiresAt: string | Date | null | undefined,
  side: Side,
  now: Date,
  /** The artist's zone. */
  zone: string
): string | null {
  const at = when(expiresAt);
  if (!at || at.getTime() <= now.getTime()) return null;
  const words = artistTime(at, now, zone);
  return side === "client" ? `Pay by ${words}` : `Dates held until ${words}`;
}

/** The artist's chase line: "Reminded today 10:40 am". Null before any reminder. */
export function chaseLine(
  nudgedAt: string | Date | null | undefined,
  now: Date,
  /** The artist's zone: only they see it. */
  zone: string
): string | null {
  const at = when(nudgedAt);
  if (!at) return null;
  return `Reminded ${artistTime(at, now, zone).replace(/^(Today|Yesterday)/, d => d.toLowerCase())}`;
}

/** "Remind now" is open: no reminder in the last 12 hours. */
export function canRemind(
  nudgedAt: string | Date | null | undefined,
  now: Date
): boolean {
  const at = when(nudgedAt);
  return !at || now.getTime() - at.getTime() >= REMIND_GAP_MS;
}

/* ---------------------------------------------------------------- the request card */

export interface RequestSummary {
  /** The client's own words. */
  idea: string;
  /** Placement, size, timeframe and styles, as the request gave them. */
  facts: { label: string; value: string }[];
}

const FACT_LABELS = ["Style", "Placement", "Size", "Timeframe"];
const NOT_GIVEN = /^(to discuss|flexible|not sure yet)$/i;

/**
 * The summary the server writes when a request arrives (funnel.submitPublicBooking): a first line,
 * a blank line, the description, then "Style:", "Placement:", "Size:" and "Timeframe:" lines.
 * Anything else is not a request summary and stays a plain line.
 */
export function readRequestSummary(text: string): RequestSummary | null {
  const match = /^New booking request from [^\n]*\n\n([\s\S]*)$/.exec(
    String(text || "")
  );
  if (!match) return null;
  const lines = match[1].split("\n");
  const facts: RequestSummary["facts"] = [];
  while (lines.length) {
    const last = lines[lines.length - 1];
    const fact = /^(Style|Placement|Size|Timeframe): (.*)$/.exec(last);
    if (!fact) break;
    lines.pop();
    const value = fact[2].trim();
    if (value && !NOT_GIVEN.test(value))
      facts.unshift({ label: fact[1], value });
  }
  facts.sort(
    (a, b) => FACT_LABELS.indexOf(a.label) - FACT_LABELS.indexOf(b.label)
  );
  return { idea: lines.join("\n").trim(), facts };
}

/**
 * The request card from the booking_request metadata the server writes on a request (the public form
 * and a signed-in request alike): the facts come from the metadata, the client's words from the
 * message itself. Null when the metadata is not a request's.
 */
export function requestSummaryFromMetadata(
  meta: Record<string, unknown>,
  content: string
): RequestSummary | null {
  if (meta.type !== "booking_request") return null;
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() && !NOT_GIVEN.test(value.trim())
      ? value.trim()
      : null;
  const styles = Array.isArray(meta.styles)
    ? meta.styles
        .map(text)
        .filter((style): style is string => !!style)
        .join(", ")
    : null;
  const facts: RequestSummary["facts"] = [];
  for (const [label, value] of [
    ["Style", styles || null],
    ["Placement", text(meta.placement)],
    ["Size", text(meta.size)],
    ["Timeframe", text(meta.timeframe)],
  ] as const)
    if (value) facts.push({ label, value });
  return { idea: requestIdea(content), facts };
}

/**
 * The client's own words in a request message. The public form's summary is read as before; a
 * signed-in request is its subject, a blank line, any detail lines, then "Description:" and the words.
 */
function requestIdea(content: string): string {
  const prose = readRequestSummary(content);
  if (prose) return prose.idea;
  const value = String(content || "");
  const marker = value.indexOf("\nDescription:\n");
  if (marker >= 0)
    return value.slice(marker + "\nDescription:\n".length).trim();
  const gap = value.indexOf("\n\n");
  return (gap >= 0 ? value.slice(gap + 2) : value).trim();
}

/* ---------------------------------------------------------------- the pinned line */

export interface PinSession {
  id: number;
  status: string;
  startsAt: string;
  endsAt?: string | null;
  sessionIndex?: number | null;
  sessionTotal?: number | null;
  remainingCents: number;
  /** The zone the sitting was booked in. */
  timeZone?: string | null;
  paymentStatus?: string | null;
  pendingRequest?: { amountCents: number } | null;
}
/**
 * The clock a sitting is said on. The artist reads it on their saved zone, as on Home and in Messages,
 * and on the sitting's own only until that is known. The client always reads the sitting's own.
 */
export const sittingZone = (
  side: Side,
  own: string | null | undefined,
  artistZone: string | null | undefined
) => scheduleZone((side === "artist" && artistZone) || own);

export interface PinPlan {
  id: number;
  status: string;
  requiresDeposit?: boolean | null;
  paymentState?: string | null;
}
export interface Pin {
  text: string;
  tone: Tone | null;
  /** Show the calendar icon: the line names a sitting. */
  calendar: boolean;
  /** The sitting the line is about, if any. */
  sessionId: number | null;
}

export function sittingWords(
  s: Pick<PinSession, "sessionIndex" | "sessionTotal">
): string {
  return (s.sessionTotal || 0) > 1
    ? `sitting ${s.sessionIndex || 1} of ${s.sessionTotal}`
    : "your sitting";
}

/**
 * The line under the name: the most pressing thing wins. Money asked for, then a deposit on its way,
 * then the next sitting, then a quote waiting for its deposit.
 */
export function pinnedLine(input: {
  side: Side;
  sessions: readonly PinSession[];
  plans: readonly PinPlan[];
  next: PinSession | null | undefined;
  offerName?: string | null;
  clientName?: string | null;
  /** The artist's saved zone (projects.summary artistTimeZone). Only the artist's side reads it. */
  artistZone?: string | null;
  now: Date;
}): Pin {
  const { side, sessions, plans, next, now } = input;
  const asked = sessions
    .filter(
      s =>
        !!s.pendingRequest &&
        s.remainingCents > 0 &&
        s.paymentStatus !== "fully_paid" &&
        !["cancelled", "no-show"].includes(s.status)
    )
    .at(-1);
  if (asked)
    return {
      text: `Balance due, ${formatAud(asked.remainingCents)}`,
      tone: "waiting",
      calendar: false,
      sessionId: asked.id,
    };
  if (plans.some(p => p.status === "pending" && p.paymentState))
    return {
      text: "Deposit confirming",
      tone: "waiting",
      calendar: false,
      sessionId: null,
    };
  if (input.offerName)
    return {
      text: `Offer open: ${input.offerName}`,
      tone: "waiting",
      calendar: false,
      sessionId: null,
    };
  const start = next ? when(next.startsAt) : null;
  if (next && start) {
    const unconfirmed = notConfirmedYet(next);
    const words = unconfirmed
      ? "not confirmed yet"
      : (next.sessionTotal || 0) > 1
        ? `sitting ${next.sessionIndex || 1} of ${next.sessionTotal}`
        : "next sitting";
    return {
      text: `${artistTime(start, now, sittingZone(side, next.timeZone, input.artistZone))}, ${words}`,
      tone: unconfirmed ? "waiting" : null,
      calendar: true,
      sessionId: next.id,
    };
  }
  if (plans.some(p => p.status === "pending" && p.requiresDeposit))
    return {
      text:
        side === "client"
          ? "Quote ready, deposit not paid yet"
          : `Quote sent, ${firstName(input.clientName)} has not paid the deposit yet`,
      tone: "waiting",
      calendar: false,
      sessionId: null,
    };
  return {
    text: "No sitting booked",
    tone: null,
    calendar: false,
    sessionId: null,
  };
}

/* ---------------------------------------------------------------- quick replies */

/**
 * A few words to start a reply with. They only go into the message box: nothing is sent until the
 * person presses Send, so they can change the words first.
 */
export function quickReplies(input: {
  side: Side;
  next: PinSession | null | undefined;
  pendingQuote: boolean;
  balanceDue: boolean;
  /** The artist's saved zone (projects.summary artistTimeZone). Only the artist's side reads it. */
  artistZone?: string | null;
  now: Date;
}): string[] {
  const start = input.next ? when(input.next.startsAt) : null;
  const zone = sittingZone(input.side, input.next?.timeZone, input.artistZone);
  const today = !!start && dayKeyOf(start, zone) === dayKeyOf(input.now, zone);
  if (input.side === "artist") {
    if (today)
      return [
        "Running 10 minutes late",
        "See you soon",
        "Eat well before you come in",
      ];
    if (input.pendingQuote)
      return ["Any questions about the quote?", "Thanks, got it"];
    if (start)
      return [
        "Thanks, got it",
        "See you then",
        "Can you send a photo of the spot?",
      ];
    return [
      "Thanks, got it",
      "Can you send a photo of the spot?",
      "How big are you thinking?",
    ];
  }
  if (today)
    return ["On my way", "Running a few minutes late", "What should I bring?"];
  if (input.balanceDue)
    return ["Thanks, I will pay that now", "Can I pay on the day?"];
  if (input.pendingQuote)
    return ["Thanks", "Is the date flexible?", "How much is left on the day?"];
  if (start) return ["Thanks", "What should I bring?", "Can I move my time?"];
  return ["Thanks", "How much would it cost?", "When is your next opening?"];
}

/* ---------------------------------------------------------------- a move request */
export type MoveAction = "accept" | "decline" | "withdraw";

export interface MoveRequestView {
  /** The small heading over the card. */
  over: string;
  /** The status line. */
  words: string;
  tone: Tone;
  /** What the reader may do now, in the order the buttons show. */
  actions: MoveAction[];
  /** The labels over the two times, and which of them is crossed out. */
  fromLabel: string;
  toLabel: string;
  struck: "from" | "to";
}

/**
 * How a move request reads to one side (reschedules.get). Whoever asked may withdraw it while it waits;
 * the other person agrees or declines. A client's ask changes only the time, never the money.
 */
export function moveRequestView(input: {
  status: string;
  initiator?: "artist" | "client" | null;
  isClient: boolean;
  /** From the server; worked out from who asked when it is missing. */
  canAnswer?: boolean;
  canWithdraw?: boolean;
}): MoveRequestView {
  const byClient = input.initiator === "client";
  const asked = input.isClient === byClient;
  const canAnswer = input.canAnswer ?? !asked;
  const canWithdraw = input.canWithdraw ?? asked;
  const over = byClient
    ? input.isClient
      ? "Your move request"
      : "Move request"
    : "Reschedule proposal";
  const moved = input.status === "accepted";
  const labels = moved
    ? { fromLabel: "From", toLabel: "To", struck: "from" as const }
    : input.status === "pending"
      ? { fromLabel: "Now", toLabel: "Asked for", struck: "from" as const }
      : { fromLabel: "Stays", toLabel: "Asked for", struck: "to" as const };
  if (input.status === "pending") {
    const actions: MoveAction[] = canAnswer
      ? ["accept", "decline"]
      : canWithdraw
        ? ["withdraw"]
        : [];
    const words = canAnswer
      ? "Waiting for your answer"
      : byClient
        ? "Waiting for your artist’s answer"
        : "Waiting for the client’s answer";
    return {
      over,
      words,
      tone: "waiting",
      actions,
      ...(byClient
        ? labels
        : { fromLabel: "From", toLabel: "To", struck: "from" as const }),
    };
  }
  if (moved)
    return {
      over,
      words: byClient
        ? "Agreed, the sitting has moved"
        : "Accepted, the date and balance are updated",
      tone: "paid",
      actions: [],
      ...labels,
    };
  const named = input.status.charAt(0).toUpperCase() + input.status.slice(1);
  const state = byClient && input.status === "expired" ? "Ran out" : named;
  return {
    over,
    words: byClient
      ? `${state}, the sitting stays as it is`
      : `${state}, the original booking is unchanged`,
    tone: "attention",
    actions: [],
    ...labels,
  };
}
