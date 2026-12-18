/* Pure rules for the client's My booking screen. The app lets a client hold bookings with several
   artists, so the rows the server already sends (appointments.getClientBookings, sessionPlans.getByClient,
   waitlist.list) are first gathered into bookings, then one is put in focus: a sitting that owes money,
   else a quote waiting for its deposit, else the next sitting, else a tattoo that is healing, else the
   latest request. Money comes from the shared fee rules (shared/fees), the same ones the server charges
   with. Kept apart from React so it can be tested without the API. */
import { calculateTransactionFees } from "@shared/fees";
import { bookingProjectKey } from "@shared/clientBookingGroups";
import { instant } from "@/features/workspace/bookingPresentation";
import { projectTitle } from "../../design/lockHome";
import { formatAud, formatAudShort } from "../money";

const DAY = 24 * 60 * 60 * 1000;
/** How long after a sitting the screen still looks after it, before the artist's aftercare says it is healed. */
export const HEALING_LOOKBACK_DAYS = 60;

/* ---------------------------------------------------------------- the rows, as the server sends them */
export interface ClientSitting {
  id: number;
  sessionPlanId: number | null;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  durationMinutes?: number;
  status: string;
  title?: string | null;
  projectName: string | null;
  sessionIndex: number | null;
  sessionTotal: number | null;
  serviceName: string | null;
  studioName: string | null;
  artist: { id: string; name: string };
  amountPaidCents: number;
  /** The deposit recorded as paid for this sitting, in cents (0 until it is). */
  depositPaidCents?: number;
  estimateCents: number;
  balanceDueCents: number;
  /** pending_deposit, deposit_paid, fully_paid or refunded, as the server stores it. */
  paymentStatus?: string | null;
  paymentRequest: { id: number; amountCents: number; token: string } | null;
  pendingFormCount: number;
  completedAt: string | null;
  conversationId: number | null;
  imageUrl?: string | null;
  rescheduled?: boolean;
  /** When the client was checked in (Arrived), on the server's clock; null before. */
  arrivedAt?: string | null;
}
export interface ClientPlan {
  id: number;
  status: string;
  conversationId: number | null;
  projectName: string | null;
  totalEstimateCents: number;
  depositTotalCents: number;
  platformFeeCents: number | null;
  paymentState?: string | null;
  requiresDeposit?: boolean;
  /** When a quote that holds its dates lets them go; null when it holds nothing and never lapses. */
  expiresAt?: string | null;
  items: {
    id: number;
    sessionIndex: number;
    startsAt: string;
    durationMinutes: number;
    estimateCents: number;
    depositCents: number;
  }[];
  artist: { id: string; name: string | null };
  createdAt?: string | null;
}
export interface ClientRequest {
  id: number;
  artistName: string;
  description: string | null;
  status: string;
  conversationId: number | null;
}
export interface ClientConsult {
  id: number;
  artistName: string;
  subject?: string | null;
  conversationId: number | null;
}
export interface WaitEntry {
  id: number;
  conversationId: number;
  note: string | null;
  status: string;
  startsAt: string | null;
  durationMinutes: number | null;
  estimateCents: number | null;
  depositCents: number | null;
  expiresAt: string | null;
  sessionPlanId: number | null;
  planStatus: string | null;
  expired: boolean;
  /** 'slot_offer': a last-minute time the artist posted; 'waitlist' (or left out): they joined. */
  source?: "waitlist" | "slot_offer" | null;
  /** A slot offer's usual price, for the discount. */
  listEstimateCents?: number | null;
  serviceName?: string | null;
  /** The sitting an offer moved, when it was taken instead of a booking. */
  movedAppointmentId?: number | null;
  /** What last closed an offer in this conversation, in the last two days. */
  news?: OfferNews | null;
}

/** waitlist.list's line about an offer that closed lately (client view). */
export interface OfferNews {
  kind: "taken" | "refunded" | "closed" | "withdrawn" | "moved";
  at: string;
  text: string;
}

/* ---------------------------------------------------------------- bookings */
export type Stage =
  | "request"
  | "consult"
  | "quote"
  | "confirming"
  | "unconfirmed"
  | "owing"
  | "today"
  | "booked"
  | "healing"
  | "done"
  | "cancelled";

export interface Booking {
  /** "plan:301", "session:503", "request:71", "consult:9": the address of the booking. */
  key: string;
  artistName: string;
  artistId: string | null;
  conversationId: number | null;
  title: string;
  /** Every sitting of the booking, earliest first. */
  sittings: ClientSitting[];
  plan: ClientPlan | null;
  request: ClientRequest | null;
  consult: ClientConsult | null;
  imageUrl: string | null;
  stage: Stage;
  /** The sitting the screen is about: the owing one, else the next, else the last one done. */
  sitting: ClientSitting | null;
  /** The next sitting that is still to come. */
  next: ClientSitting | null;
  /** The last sitting that was finished. */
  lastDone: ClientSitting | null;
}

const GONE = ["cancelled", "no-show"];
const ms = (v: string) => instant(v).getTime();
const isOwing = (s: ClientSitting) =>
  !GONE.includes(s.status) &&
  (!!s.paymentRequest || (s.status === "completed" && s.balanceDueCents > 0));
const isAhead = (s: ClientSitting, now: number) =>
  !GONE.includes(s.status) && s.status !== "completed" && ms(s.endsAt) > now;
/**
 * A sitting the server has not confirmed: still "pending" (appointments.create and bookProject make
 * them so, with paymentStatus pending_deposit, until the deposit is received or the artist confirms).
 * paymentStatus alone is not the test: some confirm paths record the deposit without touching it.
 */
export const isUnconfirmed = (s: ClientSitting) =>
  s.status === "pending" &&
  !s.depositPaidCents &&
  (s.paymentStatus == null || s.paymentStatus === "pending_deposit");

/** The day a time falls on, where the sitting is: "2026-12-18". */
export function dayKey(t: number, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(t));
}
/** Whole days from today to a sitting's day, counted on calendar days where the sitting is. */
export function daysTo(start: string, now: number, timeZone?: string): number {
  const a = Date.parse(dayKey(ms(start), timeZone) + "T00:00:00Z");
  const b = Date.parse(dayKey(now, timeZone) + "T00:00:00Z");
  return Math.round((a - b) / DAY);
}

function stageOf(
  b: Omit<Booking, "stage" | "sitting" | "next" | "lastDone">,
  now: number
): Pick<Booking, "stage" | "sitting" | "next" | "lastDone"> {
  const live = b.sittings.filter(s => !GONE.includes(s.status));
  const next = live.find(s => isAhead(s, now)) ?? null;
  const done = live.filter(s => s.status === "completed");
  const lastDone = done[done.length - 1] ?? null;
  const owing = live.find(isOwing) ?? null;
  if (b.request) return { stage: "request", sitting: null, next, lastDone };
  if (b.consult) return { stage: "consult", sitting: null, next, lastDone };
  if (owing) return { stage: "owing", sitting: owing, next, lastDone };
  if (b.plan?.paymentState)
    return { stage: "confirming", sitting: next, next, lastDone };
  if (b.plan?.requiresDeposit)
    return { stage: "quote", sitting: next, next, lastDone };
  if (next && isUnconfirmed(next))
    return { stage: "unconfirmed", sitting: next, next, lastDone };
  if (next)
    return {
      stage:
        daysTo(next.startsAt, now, next.timeZone) <= 0 ? "today" : "booked",
      sitting: next,
      next,
      lastDone,
    };
  if (lastDone) {
    const since = (now - ms(lastDone.completedAt || lastDone.endsAt)) / DAY;
    return {
      stage: since <= HEALING_LOOKBACK_DAYS ? "healing" : "done",
      sitting: lastDone,
      next,
      lastDone,
    };
  }
  return {
    stage: "cancelled",
    sitting: b.sittings[b.sittings.length - 1] ?? null,
    next,
    lastDone,
  };
}

/** Lead statuses that mean the artist has sent a quote for the request. */
const QUOTED = [
  "proposal_sent",
  "proposal_accepted",
  "deposit_requested",
  "deposit_pending",
];

/** A held quote's hold has run out: it can no longer be paid, even before the server closes it. */
export function planRanOut(
  plan: Pick<ClientPlan, "expiresAt" | "paymentState">,
  now: number
): boolean {
  if (plan.paymentState || !plan.expiresAt) return false;
  const at = ms(plan.expiresAt);
  return Number.isFinite(at) && at <= now;
}

/** "Pay by Sat 26 Dec, 10:00 am", while a held quote is still open; null otherwise. */
export function planPayBy(
  plan: Pick<ClientPlan, "expiresAt" | "paymentState">,
  now: number,
  timeZone?: string | null
): string | null {
  if (!plan.expiresAt || plan.paymentState || planRanOut(plan, now))
    return null;
  return `Pay by ${fmtWhen(plan.expiresAt, timeZone ?? undefined)}`;
}

/** Gathers the server's rows into bookings: one per plan (or lone sitting), request and consultation. */
export function gatherBookings(
  input: {
    sittings: ClientSitting[];
    plans: ClientPlan[];
    requests?: ClientRequest[];
    consults?: ClientConsult[];
  },
  now: number
): Booking[] {
  // a quote whose hold ran out is closed here at once: nothing in it asks for a deposit
  input = {
    ...input,
    plans: input.plans.map(p =>
      p.requiresDeposit && planRanOut(p, now)
        ? { ...p, requiresDeposit: false }
        : p
    ),
  };
  const byKey = new Map<string, ClientSitting[]>();
  const seen = new Set<number>();
  for (const s of [...input.sittings].sort(
    (a, b) => ms(a.startsAt) - ms(b.startsAt)
  )) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    const key = bookingProjectKey(s);
    byKey.set(key, [...(byKey.get(key) ?? []), s]);
  }
  const out: Booking[] = [];
  const add = (b: Omit<Booking, "stage" | "sitting" | "next" | "lastDone">) =>
    out.push({ ...b, ...stageOf(b, now) });
  for (const [key, sittings] of Array.from(byKey)) {
    const first = sittings[0];
    const plan = input.plans.find(p => p.id === first.sessionPlanId) ?? null;
    add({
      key,
      artistName: first.artist.name,
      artistId: first.artist.id,
      conversationId: first.conversationId,
      title:
        projectTitle(
          ...sittings.map(s => s.projectName),
          plan?.projectName,
          first.serviceName,
          first.title
        ) ?? "Your tattoo",
      sittings,
      plan,
      request: null,
      consult: null,
      imageUrl: sittings.find(s => s.imageUrl)?.imageUrl ?? null,
    });
  }
  // a quote with no sittings yet (or a deposit still being confirmed) is a booking of its own
  for (const plan of input.plans) {
    if (byKey.has(`plan:${plan.id}`)) continue;
    if (!plan.paymentState && !plan.requiresDeposit) continue;
    add({
      key: `plan:${plan.id}`,
      artistName: plan.artist.name || "Your artist",
      artistId: plan.artist.id,
      conversationId: plan.conversationId,
      title: projectTitle(plan.projectName) ?? "Your quote",
      sittings: [],
      plan,
      request: null,
      consult: null,
      imageUrl: null,
    });
  }
  // A request the artist has answered with a quote is that quote's booking, not another one. One
  // conversation is kept per artist and client, so a finished or healing booking there says nothing
  // about a returning client's new request: only a quote still open, or a quoted request whose
  // sittings are still to come, counts as its answer.
  const quoted = new Set(
    out
      .filter(b => b.plan && (b.plan.requiresDeposit || b.plan.paymentState))
      .map(b => b.conversationId)
  );
  const live = new Set(
    out
      .filter(b => !["healing", "done", "cancelled"].includes(b.stage))
      .map(b => b.conversationId)
  );
  for (const r of input.requests ?? []) {
    const c = r.conversationId;
    if (c && (quoted.has(c) || (QUOTED.includes(r.status) && live.has(c))))
      continue;
    add({
      key: `request:${r.id}`,
      artistName: r.artistName,
      artistId: null,
      conversationId: r.conversationId,
      title: "Your request",
      sittings: [],
      plan: null,
      request: r,
      consult: null,
      imageUrl: null,
    });
  }
  for (const c of input.consults ?? [])
    add({
      key: `consult:${c.id}`,
      artistName: c.artistName,
      artistId: null,
      conversationId: c.conversationId,
      title: "Consultation",
      sittings: [],
      plan: null,
      request: null,
      consult: c,
      imageUrl: null,
    });
  return out;
}

/** A quote's first date, from its sittings or its plan items. */
export function firstDate(b: Booking): string | null {
  return b.next?.startsAt ?? b.plan?.items[0]?.startsAt ?? null;
}

const RANK: Record<Stage, number> = {
  owing: 0,
  quote: 1,
  confirming: 1,
  unconfirmed: 1,
  today: 2,
  booked: 2,
  healing: 3,
  request: 4,
  consult: 5,
  done: 6,
  cancelled: 7,
};

/**
 * The bookings in the order the screen offers them: what owes money, then quotes, then the next sitting,
 * then healing, then requests. Within a kind: the soonest sitting, the newest quote or request.
 */
export function orderBookings(list: Booking[], now: number): Booking[] {
  const when = (b: Booking) => {
    if (b.stage === "owing" && b.sitting) return ms(b.sitting.startsAt);
    if (
      b.stage === "today" ||
      b.stage === "booked" ||
      b.stage === "unconfirmed"
    )
      return b.next ? ms(b.next.startsAt) : Infinity;
    if (b.stage === "healing" || b.stage === "done")
      return b.lastDone ? now - ms(b.lastDone.endsAt) : Infinity;
    if (b.plan) return -(b.plan.id || 0);
    return -Number(b.key.split(":")[1] || 0);
  };
  return [...list].sort(
    (a, b) => RANK[a.stage] - RANK[b.stage] || when(a) - when(b)
  );
}

/** The booking in focus: the one named in the address when it exists, else the first in order. */
export function pickFocus(
  list: Booking[],
  now: number,
  wanted?: string | null
): { focus: Booking | null; others: Booking[] } {
  const ordered = orderBookings(list, now).filter(b => b.stage !== "cancelled");
  const focus =
    (wanted && ordered.find(b => b.key === wanted)) || ordered[0] || null;
  return { focus, others: ordered.filter(b => b !== focus) };
}

/* ---------------------------------------------------------------- money */
/** The booking fee the client pays on top of an amount: 3.4 %, at least A$5 (shared/fees). Same on every tier. */
export const bookingFee = (cents: number) =>
  cents > 0 ? calculateTransactionFees(cents, "free").platformFeeCents : 0;

/** What a sitting still owes, its booking fee and what the client pays for it. */
export function balanceDue(s: ClientSitting) {
  const dueCents = s.paymentRequest?.amountCents ?? s.balanceDueCents;
  const feeCents = bookingFee(dueCents);
  return { dueCents, feeCents, totalCents: dueCents + feeCents };
}

/** Paid so far against the whole booking (a quote counts as nothing paid of its total). */
export function paidOf(b: Booking) {
  const live = b.sittings.filter(s => !GONE.includes(s.status));
  if (!live.length && b.plan)
    return { paidCents: 0, totalCents: b.plan.totalEstimateCents };
  return {
    paidCents: live.reduce((n, s) => n + s.amountPaidCents, 0),
    totalCents: live.reduce((n, s) => n + s.estimateCents, 0),
  };
}

/** The deposit of a quote as the server sends it: the bundled deposit, its booking fee, the total today. */
export function depositDue(plan: ClientPlan) {
  const feeCents = plan.platformFeeCents ?? bookingFee(plan.depositTotalCents);
  return {
    depositCents: plan.depositTotalCents,
    feeCents,
    totalCents: plan.depositTotalCents + feeCents,
  };
}

/* ---------------------------------------------------------------- words */
/** The name the server falls back to when it has none: kept whole, never cut to "Your". */
export const NO_ARTIST = "Your artist";
export const firstName = (name: string) =>
  name.trim() === NO_ARTIST ? NO_ARTIST : name.trim().split(/\s+/)[0] || name;
/** The artist in the middle of a sentence: "Mia", or "your artist" when there is no name. */
export const artistWord = (name: string | null | undefined) =>
  name?.trim()
    ? firstName(name) === NO_ARTIST
      ? "your artist"
      : firstName(name)
    : "your artist";
/** A sentence's first letter in capitals: "Your artist will…". */
export const capital = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);
export const amount = (c: number) =>
  c % 100 === 0 ? formatAudShort(c) : formatAud(c);

/** "Thu 24 Dec, 10:00 am", where the sitting is. */
export function fmtWhen(start: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  })
    .format(instant(start))
    .replace(/^(\w{3}),/, "$1")
    .replace(/[\u202f\u00a0]/g, " ")
    .replace(/(\d)\s?(am|pm)/i, (_, d, ap) => `${d} ${ap.toLowerCase()}`);
}
/** "Thu 24 Dec". */
export function fmtDay(start: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone,
  })
    .format(instant(start))
    .replace(/^(\w{3}),/, "$1");
}
/** "10:00 am". */
export function fmtClock(start: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-AU", {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  })
    .format(instant(start))
    .replace(/[\u202f\u00a0]/g, " ")
    .toLowerCase();
}

/** "sitting 2 of 4" for a plan of several, else nothing. */
export function sittingOf(s: ClientSitting | null, capital = false): string {
  if (!s || !s.sessionTotal || s.sessionTotal < 2) return "";
  return `${capital ? "Sitting" : "sitting"} ${s.sessionIndex ?? 1} of ${s.sessionTotal}`;
}

export interface Headline {
  /** The one big figure: "6 days", "Today 10:00 am", or an amount in cents. */
  figure: string | { cents: number };
  caption: string;
  /** The one sentence under the steps. */
  sentence: string;
}

/** The figure, its caption and the sentence, from the booking's stage. Healing takes the day from aftercare. */
export function headline(
  b: Booking,
  now: number,
  care?: { day: number; totalDays: number; isHealed: boolean } | null
): Headline {
  const first = artistWord(b.artistName);
  const First = capital(first);
  const s = b.sitting;
  const tz = s?.timeZone;
  switch (b.stage) {
    case "request":
      return {
        figure: "Sent",
        caption: `Your idea is with ${first}`,
        sentence: `${First} is reading your idea. Their quote will show up here when it is ready.`,
      };
    case "consult":
      return {
        figure: "Consultation",
        caption: b.consult?.subject || `Waiting for ${first} to pick a time`,
        sentence: `${First} will reply in your messages with a time.`,
      };
    case "quote": {
      const date = firstDate(b);
      const d = depositDue(b.plan!);
      return {
        figure: { cents: d.totalCents },
        caption: date
          ? `to hold ${fmtWhen(date, b.next?.timeZone)}`
          : "deposit and booking fee",
        sentence: `${First} has quoted. Pay the deposit to hold your ${b.plan!.items.length > 1 ? "dates" : "date"}${
          b.plan!.expiresAt && !planRanOut(b.plan!, now)
            ? ` by ${fmtWhen(b.plan!.expiresAt, b.next?.timeZone)}`
            : ""
        }.`,
      };
    }
    case "confirming":
      return b.plan?.paymentState === "unverified"
        ? {
            figure: "Checking",
            caption: "your deposit payment",
            sentence:
              "We could not check this payment just now. If you have paid, please do not pay again; this page checks again by itself.",
          }
        : {
            figure: "Confirming",
            caption: "your deposit payment",
            sentence:
              "Your payment is being confirmed. Please do not pay again; this page updates by itself.",
          };
    case "unconfirmed": {
      const n = daysTo(s!.startsAt, now, tz);
      return {
        figure: n <= 0 ? "Today" : n === 1 ? "Tomorrow" : `${n} days`,
        caption: `${n > 1 ? "until " : ""}${fmtWhen(s!.startsAt, tz)}, not confirmed yet`,
        sentence: `Waiting for ${first} to confirm this date. It is not held until they confirm it or your deposit is received.`,
      };
    }
    case "owing": {
      const due = balanceDue(s!);
      const after = s!.status === "completed";
      return {
        figure: { cents: due.totalCents },
        caption: `to pay for ${sittingOf(s) || "your sitting"}${after ? "" : `, ${fmtDay(s!.startsAt, tz)}`}`,
        sentence: after
          ? "Sitting done. Pay the balance and you are finished for this one."
          : `${First} has asked for the balance of ${sittingOf(s) || "your sitting"}.`,
      };
    }
    case "today": {
      const due = s!.balanceDueCents;
      return {
        figure: `Today ${fmtClock(s!.startsAt, tz)}`,
        caption:
          [sittingOf(s, true), s!.studioName ? `at ${s!.studioName}` : ""]
            .filter(Boolean)
            .join(" ") || `With ${first}`,
        sentence: due
          ? "Your date is held. The balance is paid today."
          : "Your date is held and everything is paid.",
      };
    }
    case "booked": {
      const n = daysTo(s!.startsAt, now, tz);
      return {
        figure: n === 1 ? "Tomorrow" : `${n} days`,
        caption: `${n === 1 ? "" : "until "}${fmtWhen(s!.startsAt, tz)}${sittingOf(s) ? `, ${sittingOf(s)}` : ""}`,
        sentence: s!.balanceDueCents
          ? "Your date is held. Nothing more to pay until the day."
          : "Your date is held and everything is paid.",
      };
    }
    case "healing": {
      if (care && !care.isHealed)
        return {
          figure: `Day ${care.day}`,
          caption: `of ${care.totalDays} days of healing`,
          sentence: "All paid. Your tattoo is healing.",
        };
      if (care?.isHealed)
        return {
          figure: "Healed",
          caption: `${care.totalDays} days of aftercare done`,
          sentence: "All paid and all healed.",
        };
      return {
        figure: "Healing",
        caption: s ? `since ${fmtDay(s.completedAt || s.endsAt, tz)}` : "",
        sentence: "All paid. Your tattoo is healing.",
      };
    }
    case "done":
      return {
        figure: "All done",
        caption: s ? `finished ${fmtDay(s.completedAt || s.endsAt, tz)}` : "",
        sentence: "All paid and all healed.",
      };
    default:
      return {
        figure: "Cancelled",
        caption: `With ${first}`,
        sentence: "This booking was cancelled.",
      };
  }
}

/** The four booking steps and which one is being waited on. */
export function bookingSteps(b: Booking): {
  labels: string[];
  current: number;
} {
  const labels = [
    "Send your idea",
    `${capital(artistWord(b.artistName))} quotes`,
    "Pay the deposit",
    "Date held",
  ];
  const current =
    b.stage === "request" || b.stage === "consult"
      ? 1
      : b.stage === "quote" ||
          b.stage === "confirming" ||
          b.stage === "unconfirmed"
        ? 2
        : b.stage === "booked" || b.stage === "today" || b.stage === "owing"
          ? 3
          : 4;
  return { labels, current };
}

/** A plan of several held sittings is tracked sitting by sitting (at most four at a time). */
export function sittingSteps(
  b: Booking,
  now: number
): { labels: string[]; subs: string[]; current: number } | null {
  if (b.plan?.requiresDeposit || b.plan?.paymentState) return null;
  if (b.stage === "unconfirmed") return null;
  const live = b.sittings.filter(s => !GONE.includes(s.status));
  if (live.length < 2) return null;
  let cur = 0;
  while (cur < live.length && live[cur].status === "completed") cur++;
  const from = Math.max(0, Math.min(cur - 1, live.length - 4));
  const shown = live.slice(from, from + 4);
  return {
    labels: shown.map((s, i) => `Sitting ${s.sessionIndex ?? from + i + 1}`),
    subs: shown.map(s =>
      s.status === "completed"
        ? "Done"
        : daysTo(s.startsAt, now, s.timeZone) === 0
          ? "Today"
          : fmtDay(s.startsAt, s.timeZone)
    ),
    current: cur - from,
  };
}

/** One line for a booking in the switcher: "Owes A$620.40", "Quote waiting", "Thu 24 Dec". */
export function statusWords(b: Booking): string {
  switch (b.stage) {
    case "owing":
      return `${formatAud(balanceDue(b.sitting!).totalCents)} to pay`;
    case "quote":
      return "Quote waiting for its deposit";
    case "confirming":
      return "Payment being confirmed";
    case "unconfirmed":
      return `Not confirmed yet, ${fmtDay(b.sitting!.startsAt, b.sitting!.timeZone)}`;
    case "today":
      return `Today, ${fmtClock(b.sitting!.startsAt, b.sitting!.timeZone)}`;
    case "booked":
      return `Next ${fmtWhen(b.sitting!.startsAt, b.sitting!.timeZone)}`;
    case "healing":
      return "Healing";
    case "request":
      return "Request sent";
    case "consult":
      return "Consultation requested";
    case "done":
      return "All done";
    default:
      return "Cancelled";
  }
}

const isSlot = (e: WaitEntry) => e.source === "slot_offer";

/**
 * The client's place on the waitlist for a booking's conversation that is still live (waiting, or an
 * offer not yet run out). A last-minute slot offer is not a place on the waitlist and is never this.
 */
export function waitFor(
  entries: WaitEntry[],
  conversationId: number | null
): WaitEntry | null {
  if (!conversationId) return null;
  return (
    entries.find(
      e =>
        !isSlot(e) &&
        e.conversationId === conversationId &&
        (e.status === "waiting" || (e.status === "offered" && !e.expired))
    ) ?? null
  );
}

/**
 * The open offer in a conversation, from the waitlist or a last-minute slot: the one closing soonest.
 * Null when none is open (taken, closed or run out).
 */
export function offerFor(
  entries: WaitEntry[],
  conversationId: number | null,
  now: number
): WaitEntry | null {
  if (!conversationId) return null;
  return (
    entries
      .filter(
        e =>
          e.conversationId === conversationId &&
          e.status === "offered" &&
          !e.expired &&
          !!e.startsAt &&
          (!e.expiresAt || ms(e.expiresAt) > now)
      )
      .sort((a, b) => ms(a.expiresAt ?? "") - ms(b.expiresAt ?? ""))[0] ?? null
  );
}

/**
 * A booked sitting the offered time could replace: with the same artist's conversation, confirmed, the
 * same length as the offer and later than it. The soonest such sitting; null when there is none.
 */
export function movableSitting(
  offer: Pick<WaitEntry, "startsAt" | "durationMinutes" | "conversationId">,
  sittings: readonly ClientSitting[]
): ClientSitting | null {
  if (!offer.startsAt || !offer.durationMinutes) return null;
  const at = ms(offer.startsAt);
  return (
    sittings
      .filter(
        s =>
          s.conversationId === offer.conversationId &&
          s.status === "confirmed" &&
          ms(s.startsAt) > at &&
          Math.round((ms(s.endsAt) - ms(s.startsAt)) / 60000) ===
            offer.durationMinutes
      )
      .sort((a, b) => ms(a.startsAt) - ms(b.startsAt))[0] ?? null
  );
}

/** How long a closed offer is still mentioned on My booking. */
export const NEWS_FOR_MS = 48 * 60 * 60 * 1000;

/**
 * What My booking says about an offer that closed lately in a conversation: someone else took it, the
 * deposit is being refunded, or it closed. Null when there is nothing recent, or an offer is open again.
 */
export function offerNewsWords(
  entries: WaitEntry[],
  conversationId: number | null,
  now: number
): { tone: "attention" | "waiting"; text: string } | null {
  if (!conversationId) return null;
  if (offerFor(entries, conversationId, now)) return null;
  const news = entries
    .filter(e => e.conversationId === conversationId && e.news)
    .map(e => e.news!)
    .sort((a, b) => ms(b.at) - ms(a.at))[0];
  if (!news || !(now - ms(news.at) < NEWS_FOR_MS)) return null;
  const onList = !!waitFor(entries, conversationId);
  switch (news.kind) {
    case "taken":
      return {
        tone: "waiting",
        text: onList
          ? "That time was taken by someone else. You are still on the waitlist."
          : "That time was taken by someone else.",
      };
    case "refunded":
      // the server's own line says why: the time was taken, or the quote closed, just before payment
      return {
        tone: "attention",
        text:
          news.text.trim() ||
          "Your payment came too late to book this time. Your deposit is being refunded in full.",
      };
    case "withdrawn":
    case "closed":
      return {
        tone: "waiting",
        text: onList
          ? "That offer has closed. You are still on the waitlist."
          : "That offer has closed.",
      };
    default:
      return null;
  }
}

/** The artist's services a client can name when waiting for an earlier time (shown to clients only). */
export function waitServices(raw: unknown): string[] {
  let rows = raw;
  if (typeof rows === "string") {
    try {
      rows = JSON.parse(rows);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(rows)) return [];
  const out: string[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as { name?: unknown; showInFunnel?: unknown };
    if (r.showInFunnel === false) continue;
    const name = typeof r.name === "string" ? r.name.trim() : "";
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/* ---------------------------------------------------------------- asking to move */
/** A live move request as reschedules.list sends it (the fields this screen reads). */
export interface MoveRequest {
  id: number;
  appointmentId: number;
  initiator: "artist" | "client";
  startsAt: string;
  expiresAt: string;
}
/** What reschedules.freeStarts says about one sitting. */
export interface FreeStartsAnswer {
  timeZone: string;
  canAsk: boolean;
  reason: string | null;
  noticeHours: number;
  starts: string[];
}

/** Where "Need to move?" is up to for the sitting in focus. */
export type MoveStage =
  /** The client asked; the artist has not answered. */
  | { kind: "asked"; request: MoveRequest }
  /** The artist proposed a time; the client answers it in the thread. */
  | { kind: "proposed"; request: MoveRequest }
  /** Not a sitting the client can move here; the words say why. */
  | { kind: "closed"; reason: string }
  /** Free starts to choose from. */
  | { kind: "open"; days: MoveDay[] }
  /** Asking is open but there is no free time in the window. */
  | { kind: "full" }
  | { kind: "loading" };

export interface MoveDay {
  /** "2027-01-13", on the artist's clock. */
  key: string;
  /** "Wed 13 Jan". */
  label: string;
  /** Each start that day: the instant, and "10:00 am". */
  times: { iso: string; label: string }[];
}

/** The live request on a sitting, if any: the newest one that has not run out. */
export function moveRequestFor(
  requests: readonly MoveRequest[] | null | undefined,
  appointmentId: number,
  now: number
): MoveRequest | null {
  return (
    (requests ?? [])
      .filter(r => r.appointmentId === appointmentId && ms(r.expiresAt) > now)
      .sort((a, b) => b.id - a.id)[0] ?? null
  );
}

/** The free starts grouped by day on the artist's clock, in time order. */
export function startsByDay(starts: readonly string[], timeZone?: string) {
  const days: MoveDay[] = [];
  for (const iso of [...starts].sort((a, b) => ms(a) - ms(b))) {
    const key = dayKey(ms(iso), timeZone);
    let day = days[days.length - 1];
    if (!day || day.key !== key) {
      day = { key, label: fmtDay(iso, timeZone), times: [] };
      days.push(day);
    }
    day.times.push({ iso, label: fmtClock(iso, timeZone) });
  }
  return days;
}

/** Where the sitting's move is up to, from the client's requests and the free starts. */
export function moveStage(input: {
  sitting: ClientSitting;
  requests: readonly MoveRequest[] | null | undefined;
  free: FreeStartsAnswer | null | undefined;
  now: number;
}): MoveStage {
  const request = moveRequestFor(input.requests, input.sitting.id, input.now);
  if (request)
    return request.initiator === "client"
      ? { kind: "asked", request }
      : { kind: "proposed", request };
  if (isUnconfirmed(input.sitting))
    return {
      kind: "closed",
      reason:
        "This sitting is not confirmed yet. Message your artist to change the time.",
    };
  if (!input.free) return { kind: "loading" };
  if (!input.free.canAsk)
    return {
      kind: "closed",
      reason:
        input.free.reason ||
        "This sitting can no longer be moved here. Message your artist instead.",
    };
  const days = startsByDay(input.free.starts, input.free.timeZone);
  return days.length ? { kind: "open", days } : { kind: "full" };
}

/**
 * What the client is told after tapping Withdraw. The server answers with the request's status, which is
 * not 'withdrawn' when the artist answered first (or it ran out) a moment earlier: then the sitting may
 * have moved, and the words must say so.
 */
export function withdrawnWords(
  status: string | null | undefined,
  artistName: string,
  askedFor: string,
  timeZone?: string
): string {
  if (status === "withdrawn")
    return "Request withdrawn. Your sitting stays as it is";
  if (status === "accepted")
    return `${capital(artistWord(artistName))} had already agreed. Your sitting is now ${fmtWhen(askedFor, timeZone)}`;
  return "This request had already closed. Your sitting stays as it is";
}

/** The line under "Need to move?" without opening it. */
export function moveSummary(
  stage: MoveStage,
  artistName: string,
  timeZone?: string
): string {
  const Artist = capital(artistWord(artistName));
  if (stage.kind === "asked")
    return `Asked for ${fmtWhen(stage.request.startsAt, timeZone)}, waiting for ${artistWord(artistName)}`;
  if (stage.kind === "proposed")
    return `${Artist} proposed ${fmtWhen(stage.request.startsAt, timeZone)}`;
  return `Ask ${artistWord(artistName)} for another time`;
}

/* ---------------------------------------------------------------- arriving */
/**
 * Whether the client can say they have arrived for a sitting: only on its own day, on the sitting's
 * clock, while it is booked and before they have. The server checks the same and has the last word.
 */
export function canCheckIn(s: ClientSitting, now: number): boolean {
  if (s.status !== "confirmed" || s.arrivedAt) return false;
  return dayKey(now, s.timeZone) === dayKey(ms(s.startsAt), s.timeZone);
}

/** "In the chair since 10:04 am", from the server's arrival time; null before they arrive. */
export function arrivalWords(s: ClientSitting): string | null {
  if (!s.arrivedAt || !Number.isFinite(ms(s.arrivedAt))) return null;
  return `In the chair since ${fmtClock(s.arrivedAt, s.timeZone)}`;
}
