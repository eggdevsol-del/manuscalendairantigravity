/* Pure rules for the artist's Home: who is next, the three rings, the Now card's phase, what needs the
   artist, and the three-day calendar miniature. Everything is worked out from the rows the server
   already sends; money comes from the shared fee rules. Kept apart so it can be tested without the API. */
import {
  calculateTransactionFees,
  resolvePaymentTier,
  type PaymentTier,
} from "@shared/fees";
import { instant } from "@/features/workspace/bookingPresentation";
import { isExternalEvent, sittingMoney } from "../../design/landingData";
import { projectTitle } from "../../design/lockHome";
import { formatAud, formatAudShort } from "../money";
import * as scheduling from "../scheduling";
import {
  dayDiff,
  dayStart,
  fmtAgo,
  fmtDate,
  fmtDay,
  fmtDayTime,
  fmtRange,
  fmtTime,
  fmtWeekday,
} from "./zoneTime";

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/* ---------------------------------------------------------------- words for time */
const ms = (value: string | Date) => instant(value).getTime();

/** "1 h 20 m", "4 h", "20 m". */
export function fmtDuration(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes));
  const h = Math.floor(whole / 60);
  const m = whole % 60;
  return h && m ? `${h} h ${m} m` : h ? `${h} h` : `${m} m`;
}
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const firstName = (name?: string | null) =>
  (name ?? "").trim().split(/\s+/)[0] || "Client";
/** A stored time as milliseconds, or null when it is missing or not a date. */
export function timeOf(value: unknown): number | null {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const t = ms(value);
  return Number.isFinite(t) ? t : null;
}

/* ---------------------------------------------------------------- one sitting */
export interface HomeSitting {
  id: number;
  conversationId: number | null;
  clientId: string | null;
  name: string;
  first: string;
  service: string;
  index: number;
  total: number;
  start: number;
  end: number;
  minutes: number;
  status: string;
  arrived: boolean;
  arrivedAt: number | null;
  finishedAt: number | null;
  estimateCents: number;
  paidCents: number;
  remainingCents: number;
  /** The deposit asked for, in cents, when the calendar row says; what a no-show's message calls
   *  "deposit kept". */
  depositCents?: number;
  /** The balance was taken by hand. */
  cash: boolean;
  imageUrl: string | null;
  sessionPlanId: number | null;
  timeZone: string | null;
  /**
   * The balance link that is out, as the calendar row carries it (with the artist's tracking, never
   * its token), or null when none is. Left out when the row does not say: the project is asked then.
   */
  request?: RowPendingRequest | null;
}

/**
 * A sitting's open payment link as its calendar row carries it (appointments.getArtistCalendar):
 * the artist's tracking fields and whether it has lapsed. Never its token.
 */
export interface RowPendingRequest {
  id: number;
  amountCents: number;
  createdAt?: string | null;
  lastSentAt?: string | null;
  sendCount?: number | null;
  seenAt?: string | null;
  expiresAt?: string | null;
  expired?: boolean;
}

/** The row's open link, or null; undefined when the row does not carry one at all. */
function rowRequest(value: unknown): RowPendingRequest | null | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object") return null;
  const link = value as Record<string, unknown>;
  if (typeof link.id !== "number" || typeof link.amountCents !== "number")
    return null;
  const text = (key: string) =>
    typeof link[key] === "string" ? (link[key] as string) : null;
  return {
    id: link.id,
    amountCents: link.amountCents,
    createdAt: text("createdAt"),
    lastSentAt: text("lastSentAt"),
    sendCount: typeof link.sendCount === "number" ? link.sendCount : null,
    seenAt: text("seenAt"),
    expiresAt: text("expiresAt"),
    expired: link.expired === true,
  };
}

/** The sitting's balance link while it can still be paid, from its calendar row; null otherwise. */
export function liveRequest(
  s: Pick<HomeSitting, "request">,
  now: number
): RowPendingRequest | null {
  const link = s.request;
  if (!link || link.expired) return null;
  const ends = link.expiresAt ? timeOf(link.expiresAt) : null;
  return ends != null && ends <= now ? null : link;
}

/** Blocked time from a connected calendar: it takes room in the day but is nobody's sitting. */
export interface BusyTime {
  start: number;
  end: number;
}

type Row = Record<string, any>;

/** A calendar row as Home reads it. Money is read the way the server reads it (sittingMoney). */
export function toSitting(row: Row): HomeSitting {
  const start = ms(row.startTime);
  const end = row.endTime ? ms(row.endTime) : start + 2 * HOUR;
  const money = sittingMoney(row as Parameters<typeof sittingMoney>[0]);
  const name = String(row.clientName || row.client?.name || "Client");
  return {
    id: row.id,
    conversationId: row.conversationId || null,
    clientId: row.clientId ?? null,
    name,
    first: firstName(name),
    service:
      projectTitle(row.projectName, row.serviceName, row.title) ?? "Sitting",
    index: Math.max(1, Number(row.sessionIndex) || 1),
    total: Math.max(1, Number(row.sessionTotal) || 1),
    start,
    end,
    minutes: Math.max(1, Math.round((end - start) / MIN)),
    status: String(row.status ?? ""),
    arrived: !!row.clientArrived,
    arrivedAt: timeOf(row.actualStartTime),
    finishedAt: timeOf(row.actualEndTime),
    ...money,
    cash: row.paymentMethod === "cash",
    imageUrl: row.imageUrl || null,
    sessionPlanId: row.sessionPlanId ?? null,
    timeZone: row.timeZone ?? null,
    // only when the row says: a sitting read from the project summary has no deposit figure
    ...(row.depositAmount != null && Number.isFinite(Number(row.depositAmount))
      ? {
          depositCents: Math.max(
            0,
            Math.round(Number(row.depositAmount) * 100)
          ),
        }
      : {}),
    // only when the row says: an older server's rows leave it to the project summary
    ...(row.pendingRequest !== undefined
      ? { request: rowRequest(row.pendingRequest) }
      : {}),
  };
}

/** Splits the calendar's rows into sittings and blocked time, each in time order. */
export function readCalendar(rows: Row[]): {
  sittings: HomeSitting[];
  busy: BusyTime[];
} {
  const sittings: HomeSitting[] = [];
  const busy: BusyTime[] = [];
  for (const row of rows) {
    if (!row || !row.startTime) continue;
    if (isExternalEvent(row as { id: unknown })) {
      const start = ms(row.startTime);
      const end = row.endTime ? ms(row.endTime) : start + HOUR;
      if (Number.isFinite(start) && end > start) busy.push({ start, end });
    } else if (Number.isFinite(ms(row.startTime)))
      sittings.push(toSitting(row));
  }
  sittings.sort((a, b) => a.start - b.start);
  busy.sort((a, b) => a.start - b.start);
  return { sittings, busy };
}

const live = (s: HomeSitting) =>
  s.status === "confirmed" || s.status === "completed";
/** Today's sittings that are going ahead or done. */
export const todays = (sittings: HomeSitting[], now: number, zone: string) =>
  sittings.filter(s => live(s) && dayDiff(s.start, now, zone) === 0);
/** Who is in the chair right now: arrived and not finished. */
export const inChair = (sittings: HomeSitting[], now: number, zone: string) =>
  todays(sittings, now, zone).find(
    s => s.status === "confirmed" && s.arrived
  ) ?? null;
export const sittingLine = (s: HomeSitting) =>
  s.total > 1 ? `sitting ${s.index} of ${s.total}` : s.service;
/** The sitting's own page, where it can be moved or cancelled. The calendar's day is on the artist's clock. */
export const sittingHref = (s: HomeSitting, zone: string) =>
  s.conversationId
    ? `/projects/${s.conversationId}?session=${s.id}`
    : `/calendar?date=${scheduling.dayKeyOf(s.start, zone)}T12:00&appointment=${s.id}`;

/* ---------------------------------------------------------------- the big figure */
export interface WhoNext {
  kind: "chair" | "due" | "soon" | "later" | "free";
  sitting: HomeSitting | null;
  figure: string;
  caption: string;
}

/** The one figure on Home: time left in the chair, the countdown to the next sitting, or when the day frees up. */
export function whoNext(
  sittings: HomeSitting[],
  now: number,
  zone: string
): WhoNext {
  const today = todays(sittings, now, zone);
  const collect = today.reduce((sum, s) => sum + s.remainingCents, 0);
  const cap = collect
    ? `${formatAudShort(collect)} to collect today`
    : today.length
      ? "Nothing left to collect today"
      : "Nothing to collect today";
  const chair = inChair(sittings, now, zone);
  if (chair) {
    const left = Math.round((chair.end - now) / MIN);
    return {
      kind: "chair",
      sitting: chair,
      figure: left > 0 ? `${fmtDuration(left)} left` : "Time is up",
      caption: `${chair.first}, ${sittingLine(chair)}. ${
        chair.remainingCents
          ? `${formatAudShort(chair.remainingCents)} to collect`
          : "Paid in full"
      }`,
    };
  }
  const next = today.find(s => s.status === "confirmed" && !s.arrived);
  if (next) {
    const mins = Math.ceil((next.start - now) / MIN);
    if (mins <= 0)
      return {
        kind: "due",
        sitting: next,
        figure: `${next.first} is due`,
        caption: `Booked for ${fmtTime(next.start, zone)}. ${cap}`,
      };
    if (mins <= 90)
      return {
        kind: "soon",
        sitting: next,
        figure: fmtDuration(mins),
        caption: `until ${next.first}, ${fmtRange(next.start, next.end, zone)}. ${cap}`,
      };
    return {
      kind: "later",
      sitting: next,
      figure: `${next.first} at ${fmtTime(next.start, zone).replace(/ (am|pm)$/, "")}`,
      caption: `${next.service}, ${fmtRange(next.start, next.end, zone)}. ${cap}`,
    };
  }
  const later = sittings.find(s => s.status === "confirmed" && s.start > now);
  if (!later)
    return {
      kind: "free",
      sitting: null,
      // today's sittings are finished: the day was booked, so it is done, not empty
      figure: today.length ? "Done for today" : "Nothing booked",
      caption: cap,
    };
  const n = dayDiff(later.start, now, zone);
  const until =
    n === 0
      ? fmtTime(later.start, zone)
      : n === 1
        ? "tomorrow"
        : n < 7
          ? fmtWeekday(later.start, zone)
          : fmtDate(later.start, zone);
  return {
    kind: "free",
    sitting: later,
    figure: `Free until ${until}`,
    caption: `Next is ${later.first}, ${fmtDayTime(later.start, now, zone)}. ${cap}`,
  };
}

/* ---------------------------------------------------------------- rings */
/** Bookable minutes of the artist's day that `at` falls on, read on their clock as the server reads hours. */
const workMinutesOn = (schedule: unknown, timeZone: string, at: number) =>
  scheduling.workMinutes(schedule, timeZone, scheduling.dayKeyOf(at, timeZone));
const oneDecimal = (minutes: number) =>
  String(Math.round(minutes / 6) / 10).replace(/\.0$/, "");

export interface ChairRing {
  bookedMinutes: number;
  doneMinutes: number;
  /** What the ring is measured against: today's working hours, or the booked time when that is longer. */
  wholeMinutes: number;
  progress: number;
  done: number;
  label: string;
  spoken: string;
}

/**
 * Chair today. The ring is the day's booked chair time against the artist's own working hours for
 * today (opening hours less breaks); the thin inner arc is how much of it is already done (finished
 * sittings, plus the time so far of whoever is in the chair). On a day off, or a day booked past its
 * hours, the booked time is the whole.
 */
export function chairRing(
  sittings: HomeSitting[],
  schedule: unknown,
  now: number,
  timeZone: string
): ChairRing {
  let booked = 0;
  let done = 0;
  for (const s of todays(sittings, now, timeZone)) {
    booked += s.minutes;
    if (s.status === "completed") done += s.minutes;
    else if (s.arrived)
      done += Math.max(0, Math.min(s.minutes, (now - s.start) / MIN));
  }
  const work = workMinutesOn(schedule, timeZone, now);
  const whole = Math.max(work, booked);
  const offDay = work === 0;
  const label = !booked
    ? offDay
      ? "Day off"
      : "Nothing booked"
    : `${oneDecimal(booked)} of ${oneDecimal(whole)} h`;
  return {
    bookedMinutes: booked,
    doneMinutes: Math.round(done),
    wholeMinutes: whole,
    progress: whole ? booked / whole : 0,
    done: whole ? done / whole : 0,
    label,
    spoken: !booked
      ? label
      : `${fmtDuration(booked)} booked of ${fmtDuration(whole)}${
          offDay || booked > work ? "" : " working"
        }, ${fmtDuration(done)} done`,
  };
}

/** Midnight on the Monday of the artist's week that `now` falls in. */
export function weekStart(now: number, zone: string): number {
  const weekday = new Date(scheduling.dayKeyOf(now, zone)).getUTCDay();
  return dayStart(now, zone, -((weekday + 6) % 7));
}

/**
 * Booked ahead: the one rule for Home and Money, in the artist's weeks. Money still to come from
 * confirmed sittings that start in this week (from Monday) or the eight weeks after it, counting only
 * what is left to pay on each, after the plan's fee on that payment (shared/fees). A finished sitting
 * that still owes is money to collect, not money booked ahead, so it is left out.
 */
export function bookedAhead(
  sittings: Pick<HomeSitting, "status" | "start" | "remainingCents">[],
  now: number,
  tier: PaymentTier,
  zone: string
): number {
  const monday = weekStart(now, zone);
  const until = dayStart(monday, zone, 63);
  return sittings
    .filter(
      s =>
        s.status === "confirmed" &&
        s.remainingCents > 0 &&
        s.start >= monday &&
        s.start < until
    )
    .reduce(
      (sum, s) =>
        sum +
        calculateTransactionFees(s.remainingCents, tier).artistPayoutCents,
      0
    );
}

export interface BookedRing {
  cents: number;
  progress: number;
  label: string;
}

/**
 * Booked ahead. The amount is bookedAhead(). The ring is how full the next
 * eight weeks are: booked minutes against working minutes over the 56 days from today.
 */
export function bookedRing(
  sittings: HomeSitting[],
  schedule: unknown,
  tier: PaymentTier,
  now: number,
  timeZone: string
): BookedRing {
  const cents = bookedAhead(sittings, now, tier, timeZone);
  const key0 = scheduling.dayKeyOf(now, timeZone);
  let work = 0;
  for (let i = 0; i < 56; i++)
    work += scheduling.workMinutes(
      schedule,
      timeZone,
      scheduling.addDays(key0, i)
    );
  const until = scheduling.instantAt(scheduling.addDays(key0, 56), 0, timeZone);
  const booked = sittings
    .filter(s => s.status === "confirmed" && s.start >= now && s.start < until)
    .reduce((sum, s) => sum + s.minutes, 0);
  return {
    cents,
    progress: work ? Math.min(1, booked / work) : 0,
    label: formatAudShort(cents),
  };
}

export const tierOf = (subscriptionTier?: string | null) =>
  resolvePaymentTier(subscriptionTier);

/* ---------------------------------------------------------------- the Now card */
export type NowPhase =
  | "today"
  | "due"
  | "chair"
  | "owing"
  | "paid"
  | "missed"
  | "ahead"
  | "closed";

/**
 * Where a sitting is in its day, on the artist's clock: the zone asked for, else the one the sitting was
 * booked in. Cancelled and unpaid sittings are not sent to Home, so "closed" is only a guard.
 */
export function nowPhase(
  s: HomeSitting,
  now: number,
  zone: string = scheduling.scheduleZone(s.timeZone)
): NowPhase {
  if (s.status === "completed") return s.remainingCents > 0 ? "owing" : "paid";
  if (s.status !== "confirmed") return "closed";
  if (s.arrived) return "chair";
  const today = dayDiff(s.start, now, zone) === 0;
  if (now >= s.start) return today ? "due" : "missed";
  return today ? "today" : "ahead";
}

/**
 * Who the Now card is about: whoever is in the chair, else today's finished sitting that still owes,
 * else one finished in the last half hour, else the next one today, else today's last.
 */
export function pickNow(
  sittings: HomeSitting[],
  now: number,
  zone: string
): HomeSitting | null {
  const chair = inChair(sittings, now, zone);
  if (chair) return chair;
  const list = todays(sittings, now, zone);
  const next = list.find(s => s.status === "confirmed");
  const done = list.filter(s => s.status === "completed");
  const owing = done.filter(s => s.remainingCents > 0).pop();
  if (owing) return owing;
  const last = done[done.length - 1];
  if (last && now - (last.finishedAt ?? last.end) < 30 * MIN) return last;
  return next ?? last ?? null;
}

export interface NowCards {
  /** A finished, paid sitting shrinks to this one line once someone else is due. */
  paidLine: HomeSitting | null;
  cards: HomeSitting[];
}

/** Arrived is offered from 15 minutes before the start, as on the sitting's own page (sittingNextStep). */
export const ARRIVAL_WINDOW = 15 * MIN;
/** Whether the client can be marked as arrived yet. */
export const canArrive = (s: HomeSitting, now: number) =>
  s.status === "confirmed" && !s.arrived && now >= s.start - ARRIVAL_WINDOW;

/**
 * The card for now, and whoever is next today, so Arrived is never a screen away. While someone is in
 * the chair the next client gets a card too once their arrival window opens, so an overrunning sitting
 * never hides the next arrival.
 */
export function nowCards(
  sittings: HomeSitting[],
  now: number,
  zone: string
): NowCards {
  const s = pickNow(sittings, now, zone);
  if (!s) return { paidLine: null, cards: [] };
  const next =
    todays(sittings, now, zone).find(
      x => x.status === "confirmed" && !x.arrived && x.id !== s.id
    ) ?? null;
  if (s.status === "completed" && next)
    return s.remainingCents > 0
      ? { paidLine: null, cards: [s, next] }
      : { paidLine: s, cards: [next] };
  if (s.status === "confirmed" && s.arrived && next && canArrive(next, now))
    return { paidLine: null, cards: [s, next] };
  return { paidLine: null, cards: [s] };
}

/** Time in the chair, for the progress bar. */
export function chairNumbers(s: HomeSitting, now: number, zone: string) {
  const total = Math.max(1, s.end - s.start);
  const left = Math.round((s.end - now) / MIN);
  const since =
    s.arrivedAt != null && s.arrivedAt <= now ? s.arrivedAt : s.start;
  const inMinutes = Math.max(0, Math.round((now - since) / MIN));
  return {
    progress: Math.max(0.02, Math.min(1, (now - s.start) / total)),
    inText: `${fmtDuration(inMinutes)} in the chair`,
    leftText:
      left > 0
        ? `Ends ${fmtTime(s.end, zone)}`
        : left > -1
          ? "Time is up"
          : `${fmtDuration(-left)} over`,
    over: left <= 0,
  };
}

/** What a balance costs the client and brings the artist, by the rules the server charges with. */
export function balanceMoney(remainingCents: number, tier: PaymentTier) {
  if (remainingCents <= 0) return { clientPaysCents: 0, artistGetsCents: 0 };
  const fees = calculateTransactionFees(remainingCents, tier);
  return {
    clientPaysCents: fees.clientTotalCents,
    artistGetsCents: fees.artistPayoutCents,
  };
}

/** The limits of the Adjust bar, in cents: never below what has been paid, in steps of A$50. */
export function adjustRange(s: HomeSitting) {
  const step = 5000;
  const min = Math.ceil(Math.max(s.paidCents, step) / step) * step;
  const max = Math.max(
    200000,
    Math.ceil((s.estimateCents * 1.5) / 50000) * 50000,
    min + step
  );
  return {
    step,
    min,
    max,
    value: Math.min(max, Math.max(min, s.estimateCents)),
  };
}

/* ---------------------------------------------------------------- needs you */
export type NeedKind = "late" | "unpaid" | "forms";
export interface Need {
  id: string;
  kind: NeedKind;
  tone: "attention" | "waiting";
  sitting: HomeSitting;
  title: string;
  detail: string;
  /** A few words for the group's summary line. */
  short: string;
}

/**
 * Only what the app could not settle itself, from what Home can see: a client 30 minutes late and not
 * marked as arrived (for a day), a finished sitting still owing 20 hours on, and forms unsigned within
 * 48 hours of the sitting. `unsigned` holds the count of unsigned forms for each sitting that has been
 * checked; a sitting that is not in it is not guessed at.
 */
export function needsYou(
  sittings: HomeSitting[],
  unsigned: ReadonlyMap<number, number>,
  now: number,
  zone: string
): Need[] {
  const out: Need[] = [];
  for (const s of sittings) {
    const own = `${s.first}${/s$/i.test(s.first) ? "’" : "’s"}`;
    if (
      s.status === "confirmed" &&
      !s.arrived &&
      now > s.start + 30 * MIN &&
      now < s.start + DAY
    )
      out.push({
        id: `late-${s.id}`,
        kind: "late",
        tone: "attention",
        sitting: s,
        title: `${s.first} has not arrived`,
        detail: `Booked for ${
          dayDiff(s.start, now, zone) === 0
            ? fmtTime(s.start, zone)
            : fmtDayTime(s.start, now, zone).toLowerCase()
        }`,
        short: `${s.first} has not arrived`,
      });
    if (
      s.status === "confirmed" &&
      (unsigned.get(s.id) ?? 0) > 0 &&
      s.end > now &&
      s.start - now < 48 * HOUR
    )
      out.push({
        id: `forms-${s.id}`,
        kind: "forms",
        tone: "waiting",
        sitting: s,
        title: `${s.first} has not signed the forms`,
        detail: `${s.service}, ${fmtDayTime(s.start, now, zone)}`,
        short: `${own} forms`,
      });
    if (
      s.status === "completed" &&
      s.remainingCents > 0 &&
      now - (s.finishedAt ?? s.end) > 20 * HOUR
    )
      out.push({
        id: `unpaid-${s.id}`,
        kind: "unpaid",
        tone: "attention",
        sitting: s,
        title: `${s.first} still owes ${formatAud(s.remainingCents)}`,
        detail: `${s.service}, ${fmtDay(s.start, now, zone)}`,
        short: `${s.first} owes ${formatAudShort(s.remainingCents)}`,
      });
  }
  const order: NeedKind[] = ["late", "unpaid", "forms"];
  return out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

/* ---------------------------------------------------------------- clients asking to move */
/** A live move request as reschedules.list sends it. */
export interface MoveAsk {
  id: number;
  appointmentId: number;
  conversationId: number;
  initiator: "artist" | "client";
  startsAt: string;
  endsAt: string;
  expiresAt: string;
  oldStartsAt: string | null;
  sessionIndex: number | null;
  isClient: boolean;
  otherName: string | null;
}
export interface MoveNeed {
  id: string;
  requestId: number;
  conversationId: number;
  tone: "waiting";
  title: string;
  detail: string;
  /** A few words for the group's summary line. */
  short: string;
}

/**
 * The clients waiting for the artist's answer to a move they asked for, the soonest to run out first.
 * The artist's own proposals wait on the client, so they are not here; nor is anything already run out.
 */
export function moveNeeds(
  rows: readonly MoveAsk[] | null | undefined,
  now: number,
  zone: string
): MoveNeed[] {
  return (rows ?? [])
    .filter(
      r =>
        r.initiator === "client" &&
        !r.isClient &&
        (timeOf(r.expiresAt) ?? 0) > now &&
        timeOf(r.startsAt) != null
    )
    .sort((a, b) => ms(a.expiresAt) - ms(b.expiresAt))
    .map(r => {
      const first = firstName(r.otherName);
      const from = timeOf(r.oldStartsAt);
      const to = ms(r.startsAt);
      return {
        id: `move-${r.id}`,
        requestId: r.id,
        conversationId: r.conversationId,
        tone: "waiting" as const,
        title: `${first} asked to move`,
        detail: `${from != null ? `From ${fmtDayTime(from, now, zone)} to` : "To"} ${fmtDayTime(to, now, zone)}. Answer by ${fmtDayTime(ms(r.expiresAt), now, zone).replace(/^(Today|Tomorrow)/, w => w.toLowerCase())}`,
        short: `${first} asked to move`,
      };
    });
}

/**
 * The closed Needs you group and Home's ring, counting the clients' move asks with the other needs:
 * how many, the summary line and the tone. A client waiting for an answer needs the artist as much as a
 * late client does, so it is never "All clear" while one waits.
 */
export function needsTally(
  needs: readonly Pick<Need, "short">[],
  moves: readonly Pick<MoveNeed, "short">[],
  formsPartial = false
): { count: number; summary: string; tone: "attention" | undefined } {
  const all = [...needs, ...moves];
  return {
    count: all.length,
    summary: all.length
      ? all.map(n => n.short).join(", ")
      : formsPartial
        ? "No one late, nothing overdue"
        : "All clear",
    tone: all.length ? "attention" : undefined,
  };
}

/* ---------------------------------------------------------------- quotes waiting for a deposit */

/**
 * Where a quote stands while it waits for its deposit (sessionPlans.artistBoard with includeLapsed):
 * - waiting   sent, holds nothing (the artist does not hold quoted dates), never lapses
 * - held      its dates are held, less than half the hold gone
 * - ending    half the hold is gone, or 12 hours or less are left
 * - lapsed    the hold ran out (or the server closed it): the dates are free again, send it again?
 * - requoted  it lapsed and the artist has since sent a new quote in the same conversation
 */
export type QuotePhase = "waiting" | "held" | "ending" | "lapsed" | "requoted";

export interface QuoteCard {
  planId: number;
  conversationId: number | null;
  clientId: string | null;
  name: string;
  first: string;
  phase: QuotePhase;
  tone: "attention" | "waiting" | null;
  title: string;
  detail: string;
  /** A few words for a group's summary line. */
  short: string;
  sittings: number;
  /** The first proposed sitting, epoch ms. */
  firstStart: number;
  expiresAt: number | null;
  nudgedAt: number | null;
  /** The client opened the checkout. */
  hasCheckout: boolean;
}

const QUOTE_ORDER: QuotePhase[] = [
  "lapsed",
  "ending",
  "held",
  "waiting",
  "requoted",
];

/**
 * One card per quote from the board's rows (one row per proposed sitting), most pressing first. No
 * money is named: the words are the same in the app stores' builds.
 */
export function quoteCards(
  rows: readonly Row[],
  now: number,
  zone: string
): QuoteCard[] {
  const plans = new Map<number, Row[]>();
  for (const row of rows) {
    if (typeof row.planId !== "number") continue;
    plans.set(row.planId, [...(plans.get(row.planId) ?? []), row]);
  }
  const out: QuoteCard[] = [];
  for (const [planId, items] of plans) {
    const row = items[0];
    const starts = items
      .map(i => timeOf(i.startsAt))
      .filter((t): t is number => t != null);
    if (!starts.length) continue;
    const name = String(row.clientName || "Client");
    const first = firstName(name);
    const own = `${first}${/s$/i.test(first) ? "’" : "’s"}`;
    const expiresAt = timeOf(row.expiresAt);
    const nudgedAt = timeOf(row.nudgedAt);
    const createdAt = timeOf(row.createdAt);
    const reminded =
      nudgedAt != null
        ? `reminded ${fmtAgo(nudgedAt, now, zone).toLowerCase()}`
        : "";
    let phase: QuotePhase;
    if (row.status === "lapsed") phase = row.requoted ? "requoted" : "lapsed";
    else if (expiresAt == null) phase = "waiting";
    else if (expiresAt <= now) phase = "lapsed";
    else {
      const half =
        createdAt != null && createdAt < expiresAt
          ? createdAt + (expiresAt - createdAt) / 2
          : expiresAt;
      phase = now >= half || expiresAt - now <= 12 * HOUR ? "ending" : "held";
    }
    const words: Record<
      QuotePhase,
      Pick<QuoteCard, "tone" | "title" | "detail" | "short">
    > = {
      waiting: {
        tone: "waiting",
        title: `${first} has not paid the deposit yet`,
        detail: [
          createdAt != null
            ? `Quote sent ${fmtAgo(createdAt, now, zone).toLowerCase()}`
            : "Quote sent",
          reminded,
        ]
          .filter(Boolean)
          .join(", "),
        short: `${own} quote`,
      },
      held: {
        tone: "waiting",
        title: `${own} dates are held`,
        detail: [`Until ${fmtDayTime(expiresAt ?? now, now, zone)}`, reminded]
          .filter(Boolean)
          .join(", "),
        short: `${own} quote`,
      },
      ending: {
        tone: "attention",
        title: `${own} hold ends ${fmtDayTime(expiresAt ?? now, now, zone).replace(/^(Today|Tomorrow)/, d => d.toLowerCase())}`,
        detail: reminded
          ? `No deposit yet, ${reminded}`
          : "No deposit yet, not reminded",
        short: `${own} hold ends soon`,
      },
      lapsed: {
        tone: "attention",
        title: `${own} quote lapsed`,
        detail: "The dates are free again. Send it again if they still want it",
        short: `${own} quote lapsed`,
      },
      requoted: {
        tone: null,
        title: `${first} has a new quote`,
        detail: "Sent after the last one lapsed",
        short: `${own} new quote`,
      },
    };
    out.push({
      planId,
      conversationId: row.conversationId ?? null,
      clientId: row.clientId ?? null,
      name,
      first,
      phase,
      ...words[phase],
      sittings: new Set(items.map(i => i.sessionIndex)).size,
      firstStart: Math.min(...starts),
      expiresAt,
      nudgedAt,
      hasCheckout: !!row.hasCheckout,
    });
  }
  return out.sort(
    (a, b) =>
      QUOTE_ORDER.indexOf(a.phase) - QUOTE_ORDER.indexOf(b.phase) ||
      (a.expiresAt ?? a.firstStart) - (b.expiresAt ?? b.firstStart) ||
      a.planId - b.planId
  );
}

/** How far back Home and Money look for a finished sitting that still owes, in days: one reach for both. */
export const OWED_DAYS = 180;

/** The first instant of that reach, on the artist's calendar. */
export const owedSince = (now: number, zone: string) =>
  dayStart(now, zone, -OWED_DAYS);

/** Finished sittings with something still to pay. */
export function toCollect(sittings: HomeSitting[]) {
  const list = sittings.filter(
    s => s.status === "completed" && s.remainingCents > 0
  );
  return {
    list,
    cents: list.reduce((sum, s) => sum + s.remainingCents, 0),
    from:
      list.length === 1
        ? `from ${list[0].first}`
        : `from ${plural(new Set(list.map(s => s.clientId ?? s.name)).size, "client")}`,
  };
}

/* ---------------------------------------------------------------- the calendar miniature */
/** 20 px an hour: half the scale of the real calendar. */
export const MINI_PX_PER_MINUTE = 20 / 60;

export interface MiniDay {
  day: number;
  /** "2026-12-15", for the calendar's address. */
  key: string;
  isToday: boolean;
  open: boolean;
  /** What a closed day is. */
  closed: "Design day" | "Personal day" | "Day off" | null;
  sittings: HomeSitting[];
  busy: BusyTime[];
  /** Open stretches of at least two hours inside working hours, in minutes from midnight. */
  free: { startMin: number; minutes: number }[];
  freeMinutes: number;
  cents: number;
  /** For screen readers: "2 sittings, A$1,200, 2 h free". */
  words: string;
}

const minuteOf = (t: number, day: number) => Math.round((t - day) / MIN);

/**
 * Today and the two days after, with the hours the three share so their columns line up. Days, hours
 * and free time are read on the artist's clock by the scheduling rules, so the free stretches shown are
 * the ones Calendar and Quote would offer: split by breaks, and today from the next start mark.
 */
export function miniDays(
  sittings: HomeSitting[],
  busy: BusyTime[],
  schedule: unknown,
  now: number,
  timeZone: string
): { days: MiniDay[]; lo: number; hi: number } {
  const key0 = scheduling.dayKeyOf(now, timeZone);
  let lo: number | null = null;
  let hi: number | null = null;
  const stretch = (a: number, b: number) => {
    lo = lo == null ? a : Math.min(lo, a);
    hi = hi == null ? b : Math.max(hi, b);
  };
  const ctx: scheduling.ScheduleContext = {
    workSchedule: schedule,
    timeZone,
    now,
    busy: [
      ...sittings.filter(live).map(s => ({
        id: s.id,
        appointmentId: s.id,
        start: s.start,
        end: s.end,
      })),
      ...busy,
    ],
  };
  const days = [0, 1, 2].map(i => {
    const key = scheduling.addDays(key0, i);
    const day = scheduling.instantAt(key, 0, timeZone);
    const next = scheduling.instantAt(scheduling.addDays(key, 1), 0, timeZone);
    const hours = scheduling.dayHours(schedule, timeZone, key);
    const mine = sittings.filter(
      s => live(s) && s.start >= day && s.start < next
    );
    const blocked = busy.filter(b => b.start < next && b.end > day);
    if (hours.opensAt != null && hours.closesAt != null)
      stretch(hours.opensAt, hours.closesAt);
    for (const s of mine)
      stretch(minuteOf(s.start, day), Math.min(1440, minuteOf(s.end, day)));
    const blocks = scheduling.freeBlocks(ctx, key);
    const freeMinutes = blocks.reduce((sum, b) => sum + b.minutes, 0);
    const free: MiniDay["free"] = blocks
      .filter(b => b.minutes >= 120)
      .map(b => ({ startMin: minuteOf(b.start, day), minutes: b.minutes }));
    const cents = mine.reduce((sum, s) => sum + s.estimateCents, 0);
    const closed = hours.open
      ? null
      : hours.kind === "design"
        ? "Design day"
        : hours.kind === "personal"
          ? "Personal day"
          : "Day off";
    const words = [
      mine.length
        ? `${plural(mine.length, "sitting")}${cents ? `, ${formatAudShort(cents)}` : ""}`
        : (closed?.toLowerCase() ?? "nothing booked"),
      hours.open && freeMinutes ? `${fmtDuration(freeMinutes)} free` : null,
    ]
      .filter(Boolean)
      .join(", ");
    return {
      day,
      key,
      isToday: i === 0,
      open: hours.open,
      closed: closed as MiniDay["closed"],
      sittings: mine,
      busy: blocked,
      free,
      freeMinutes,
      cents,
      words,
    };
  });
  const from = lo ?? 600;
  const to = hi ?? 1080;
  return {
    days,
    lo: Math.floor(from / 60) * 60,
    hi: Math.max(Math.ceil(to / 60) * 60, Math.floor(from / 60) * 60 + 120),
  };
}

/* ---------------------------------------------------------------- requests */
export interface RequestCard {
  id: number;
  /** A signed-in client's request: it is in their conversation. Null for one with a lead. */
  consultationId: number | null;
  conversationId: number | null;
  name: string;
  first: string;
  photo: string | null;
  /** "Medium, within a month": the size and when, as the client gave them. */
  sub: string;
  idea: string;
  ago: string;
  label: string;
}

const tidy = (value: unknown) => {
  const text = String(value ?? "")
    .replace(/[-_]+/g, " ")
    .trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
};
const firstPhoto = (value: unknown): string | null => {
  const item = Array.isArray(value) ? value[0] : null;
  if (typeof item === "string") return item;
  if (item && typeof item === "object" && "url" in item)
    return String((item as { url: unknown }).url);
  return null;
};

/** New requests as postcards, newest first. The rows are requestRow's, one for each request. */
export function requestCards(
  leads: Row[],
  now: number,
  zone: string
): RequestCard[] {
  return leads
    .filter(l => l && l.status === "new")
    .map(l => {
      const name = String(l.clientName || l.clientFirstName || "New client");
      const first = l.clientFirstName
        ? String(l.clientFirstName)
        : firstName(name);
      const size = tidy(l.estimatedSize);
      const when = tidy(l.preferredTimeframe).toLowerCase();
      const sub =
        [size, when].filter(Boolean).join(", ") ||
        tidy(l.placement) ||
        tidy(l.projectType) ||
        "Tattoo request";
      const at = timeOf(l.createdAt);
      const ago = at == null ? "" : fmtAgo(at, now, zone);
      return {
        id: Number(l.id),
        consultationId: l.consultationId ?? null,
        conversationId: l.conversationId ?? null,
        name,
        first,
        photo: firstPhoto(l.referenceImages),
        sub,
        idea: String(l.projectDescription || "").trim(),
        ago,
        at: at ?? 0,
        label: `Request from ${name}, ${sub.charAt(0).toLowerCase()}${sub.slice(1)}${ago ? `, ${ago.toLowerCase()}` : ""}. ${l.consultationId ? "Open it" : "Quote them"}`,
      };
    })
    .sort((a, b) => b.at - a.at)
    .map(({ at: _at, ...card }) => card);
}

/* ---------------------------------------------------------------- money this week */
/** Net received since Monday, from the daily earnings (dates are in the artist's own time zone). */
export function receivedThisWeek(
  daily: { date: string; netCents: number }[],
  now: number,
  zone: string
) {
  const to = scheduling.dayKeyOf(now, zone);
  const from = scheduling.dayKeyOf(weekStart(now, zone), zone);
  return daily
    .filter(d => d.date >= from && d.date <= to)
    .reduce((sum, d) => sum + (d.netCents || 0), 0);
}

export { plural };
