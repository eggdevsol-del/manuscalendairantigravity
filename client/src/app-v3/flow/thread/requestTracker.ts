/**
 * Where a payment link stands, in the artist's words: "Link sent 2 h ago", "Seen yesterday",
 * "Paid" or "Lapsed". Pure, so every screen that shows a link (the thread card, Still to collect,
 * the Now card and the sitting sheet) says the same thing from the same fields of projects.summary.
 * The tracking fields are only ever sent to the artist; with none of them this answers null.
 */
import { instant } from "@/features/workspace/bookingPresentation";

/** A sitting's open link as projects.summary gives it to the artist (pendingRequest). */
export type TrackedPending = {
  id: number;
  amountCents?: number;
  createdAt?: string | null;
  lastSentAt?: string | null;
  sendCount?: number | null;
  seenAt?: string | null;
  expiresAt?: string | null;
};

/** The sitting's newest link whatever became of it (latestRequest, artist only). */
export type TrackedLatest = {
  id: number;
  status: "pending" | "paid" | "expired" | "cancelled";
  amountCents?: number;
  createdAt?: string | null;
  lastSentAt?: string | null;
  seenAt?: string | null;
  paidAt?: string | null;
  expiresAt?: string | null;
};

export type TrackerState = "sent" | "seen" | "paid" | "lapsed";

export interface Tracker {
  state: TrackerState;
  /** "Link sent 2 h ago", "Seen yesterday", "Paid", "Lapsed". */
  label: string;
  /** 1 Sent, 2 Seen, 3 Paid: for a Sent / Seen / Paid stepper. */
  step: 1 | 2 | 3;
  /** The request the words are about. */
  requestId: number;
  /** True while the link is live, so the artist may send it again. */
  canSendAgain: boolean;
  /** How many times it has been sent, when known. */
  sendCount: number | null;
}

/** The most times one link is sent, the first send included (the server's limit). */
export const SEND_LIMIT = 5;

function read(value: string | null | undefined): Date | null {
  if (!value) return null;
  const at = instant(value);
  return Number.isFinite(at.getTime()) ? at : null;
}

/** "2026-12-18" on the clock of `timeZone` (the reader's when none is given). */
function dayOf(at: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-AU", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: timeZone || undefined,
  }).formatToParts(at);
  const part = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/**
 * How long ago, briefly: "just now", "5 min ago", "2 h ago", "yesterday", "Tue 15 Dec". Days are
 * counted on the clock of `timeZone`.
 */
export function ago(at: Date, now: Date, timeZone?: string): string {
  const ms = now.getTime() - at.getTime();
  if (ms < 60_000) return "just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins} min ago`;
  const today = dayOf(now, timeZone);
  const day = dayOf(at, timeZone);
  const yesterday = dayOf(new Date(now.getTime() - 86_400_000), timeZone);
  if (day === today) return `${Math.floor(mins / 60)} h ago`;
  if (day === yesterday) return "yesterday";
  return new Intl.DateTimeFormat("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: timeZone || undefined,
  })
    .format(at)
    .replace(",", "");
}

/** "Seen yesterday" reads well; "Seen 5 min ago" too. Same words after a verb. */
const after = (verb: string, at: Date, now: Date, timeZone?: string) =>
  `${verb} ${ago(at, now, timeZone)}`;

/**
 * The tracker for one sitting. The open link wins (sent or seen); otherwise the newest link says
 * Paid or Lapsed. A closed link (cash recorded, sitting cancelled) and a sitting with no link give
 * null, as does a client's summary, which never carries the tracking fields.
 */
export function trackRequest(
  link: {
    pending?: TrackedPending | null;
    latest?: TrackedLatest | null;
  },
  now: Date = new Date(),
  timeZone?: string
): Tracker | null {
  const { pending, latest } = link;
  if (pending) {
    // a client's summary carries none of the tracking fields: nothing to say
    if (
      pending.lastSentAt === undefined &&
      pending.createdAt === undefined &&
      pending.seenAt === undefined
    )
      return null;
    const expires = read(pending.expiresAt);
    const sentAt = read(pending.lastSentAt) ?? read(pending.createdAt);
    const sendCount = pending.sendCount ?? null;
    if (expires && expires <= now)
      return {
        state: "lapsed",
        label: "Lapsed",
        step: 1,
        requestId: pending.id,
        canSendAgain: false,
        sendCount,
      };
    const seenAt = read(pending.seenAt);
    if (seenAt)
      return {
        state: "seen",
        label: after("Seen", seenAt, now, timeZone),
        step: 2,
        requestId: pending.id,
        canSendAgain: true,
        sendCount,
      };
    return {
      state: "sent",
      label: sentAt ? after("Link sent", sentAt, now, timeZone) : "Link sent",
      step: 1,
      requestId: pending.id,
      canSendAgain: true,
      sendCount,
    };
  }
  if (!latest) return null;
  if (latest.status === "paid")
    return {
      state: "paid",
      label: "Paid",
      step: 3,
      requestId: latest.id,
      canSendAgain: false,
      sendCount: null,
    };
  const expires = read(latest.expiresAt);
  if (
    latest.status === "expired" ||
    (latest.status === "pending" && expires && expires <= now)
  )
    return {
      state: "lapsed",
      label: "Lapsed",
      step: 1,
      requestId: latest.id,
      canSendAgain: false,
      sendCount: null,
    };
  return null;
}

/** What Send again changes, in one line, for the confirmation under the button. */
export const SEND_AGAIN_NOTE =
  "Sends a fresh link. The one you sent before stops working.";
