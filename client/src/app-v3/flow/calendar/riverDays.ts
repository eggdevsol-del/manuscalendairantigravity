/* The Calendar river as data: what each day of the endless list draws, in time order, worked out from
   the rows the server sends and the artist's own hours. Pure, so it can be tested without the API.

   Days are calendar days on the artist's clock ("yyyy-MM-dd" keys in their zone), never the device's.
   Free time, breaks and start times come from the scheduling rules, so the river, Fill this day, Quote
   and Move agree about what is free. Money comes from the server's own figures (sittingMoney) and the
   shared fee rules (fillWorth). */
import { instant } from "@/features/workspace/bookingPresentation";
import { isExternalEvent, sittingMoney } from "../../design/landingData";
import { projectTitle } from "../../design/lockHome";
import { formatAudShort } from "../money";
import type { SittingPay, SittingState } from "../Photo";
import * as scheduling from "../scheduling";

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG_WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/* ---------------------------------------------------------------- words */

/** The calendar date of a day key, at noon UTC, so its weekday and month read the same everywhere. */
const keyDate = (key: string) => new Date(`${key}T12:00:00Z`);
export const weekdayOf = (key: string) => keyDate(key).getUTCDay();
/** "Wed 16 Dec". */
export function dayShort(key: string): string {
  const d = keyDate(key);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)}`;
}
/** "Wednesday 16 December". */
export function dayLong(key: string): string {
  const d = keyDate(key);
  return `${LONG_WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
/** "2026-12" for a day key. */
export const monthOf = (key: string) => key.slice(0, 7);
/** "December" for "2026-12". */
export const monthName = (month: string) =>
  MONTHS[Number(month.slice(5, 7)) - 1] ?? "";

/** "1 h 30 m", "4 h", "20 m". */
export function fmtDuration(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes));
  const h = Math.floor(whole / 60);
  const m = whole % 60;
  return h && m ? `${h} h ${m} m` : h ? `${h} h` : `${m} m`;
}
/** As fmtDuration, held together on one line. */
export const durNoWrap = (minutes: number) =>
  fmtDuration(minutes).replace(/ /g, " ");

/** "3:00 to 5:00 pm": am or pm is said once when both ends share it. */
export function shortRange(start: number, end: number, zone: string): string {
  const a = scheduling.timeLabel(start, zone);
  const b = scheduling.timeLabel(end, zone);
  return `${a.slice(-2) === b.slice(-2) ? a.slice(0, -3) : a} to ${b}`;
}
/** "10:00 am to 2:00 pm". */
export const fullRange = (start: number, end: number, zone: string) =>
  `${scheduling.timeLabel(start, zone)} to ${scheduling.timeLabel(end, zone)}`;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const firstName = (name?: string | null) =>
  (name ?? "").trim().split(/\s+/)[0] || "Client";

/* ---------------------------------------------------------------- rows */

type Row = Record<string, any>;
const ms = (value: unknown): number => {
  if (typeof value !== "string" && !(value instanceof Date)) return NaN;
  return instant(value).getTime();
};

/** A booking as the river draws it. */
export interface RiverSitting {
  id: number;
  conversationId: number | null;
  artistId: string | null;
  name: string;
  first: string;
  service: string;
  index: number;
  total: number;
  start: number;
  end: number;
  minutes: number;
  status: string;
  state: SittingState;
  pay: SittingPay;
  estimateCents: number;
  imageUrl: string | null;
  /** The row as the server sent it, for the inspector. */
  row: Row;
}

/**
 * Time that takes room in the day but is not a booked sitting: an event from a connected calendar
 * (no kind), a quote waiting for its deposit ("pending"), or a time held for a move request ("hold").
 * The server holds the last two too, so free time never lights up under them, except a quote that holds
 * nothing (`unheld`): anyone can still book that time, so it is only a light marker in the day.
 */
export interface RiverBusy {
  key: string;
  title: string;
  start: number;
  end: number;
  kind?: "external" | "pending" | "hold";
  /** Whose it is, for a quote: the client's first name. */
  who?: string;
  /** A quote that holds its dates: when it lets them go, epoch ms. */
  heldUntil?: number;
  /** A quote whose dates are not held: it takes no room, and the time under it is free. */
  unheld?: true;
  /** A client booking this time themselves right now, not a quote. */
  bookNow?: true;
  planId?: number;
  conversationId?: number | null;
}

/** A row of sessionPlans.artistBoard: one proposed sitting of a quote still waiting for a deposit. */
export interface BoardRow {
  planId: number;
  conversationId?: number | null;
  clientName?: string | null;
  sessionIndex: number;
  startsAt: string;
  durationMinutes: number;
  /** When a quote that holds its dates lets them go; null or missing when it holds nothing. */
  expiresAt?: string | null;
  /** "pending", or "lapsed" when the board was asked for lapsed quotes too. */
  status?: string;
  /** The server keeps these dates from everyone else. Left out: only a time to let go says so. */
  holdsTime?: boolean;
  /** A client booking the time themselves, not a quote. */
  bookNow?: boolean;
}

/**
 * Quotes waiting for a deposit as the river draws them: one block per proposed sitting, known by its
 * plan and sitting, so the same quote from two overlapping queries is drawn once. A quote that holds
 * its dates carries when it lets them go ("held until …"); one that holds nothing is marked `unheld`,
 * as the server books over it; one whose hold has run out, or that lapsed, is not drawn: its dates are
 * free again. A client booking a time now holds it while they pay.
 */
export function readBoard(
  rows: readonly BoardRow[] | undefined,
  now: number = Date.now()
): RiverBusy[] {
  const out = new Map<string, RiverBusy>();
  for (const row of rows ?? []) {
    if (row.status && row.status !== "pending") continue;
    const start = ms(row.startsAt);
    const minutes = Number(row.durationMinutes) || 0;
    if (!Number.isFinite(start) || minutes <= 0) continue;
    const heldUntil = row.expiresAt ? ms(row.expiresAt) : NaN;
    if (Number.isFinite(heldUntil) && heldUntil <= now) continue;
    const holds = row.holdsTime ?? Number.isFinite(heldUntil);
    // a book-now that let its time go is closing: nothing to draw
    if (row.bookNow && !holds) continue;
    const key = `plan:${row.planId}:${row.sessionIndex}`;
    out.set(key, {
      key,
      kind: "pending",
      title: row.bookNow ? "Being booked now" : "Waiting for a deposit",
      who: firstName(row.clientName),
      ...(Number.isFinite(heldUntil) ? { heldUntil } : {}),
      ...(holds ? {} : { unheld: true as const }),
      ...(row.bookNow ? { bookNow: true as const } : {}),
      planId: row.planId,
      conversationId: row.conversationId ?? null,
      start,
      end: start + minutes * MIN,
    });
  }
  return [...out.values()].sort((a, b) => a.start - b.start);
}

/**
 * Times the server holds for a move request, from appointments.freeSlots' busy ranges, as the river
 * draws them: "Held until Thu 14 Jan, 3:00 pm". Sittings, offers and connected-calendar events in the
 * same answer are left out: the river already draws those from their own rows.
 */
export function readHolds(
  rows: readonly scheduling.ServerBusy[] | undefined,
  zone: string,
  now: number
): RiverBusy[] {
  const out = new Map<string, RiverBusy>();
  for (const row of rows ?? []) {
    if (row.kind !== "hold") continue;
    const start = ms(row.start as string);
    const end = ms(row.end as string);
    if (!Number.isFinite(start) || !(end > start)) continue;
    const key = `hold:${row.appointmentId ?? ""}:${start}`;
    out.set(key, {
      key,
      kind: "hold",
      title: scheduling.busyLabel(row, zone, now),
      start,
      end,
    });
  }
  return [...out.values()].sort((a, b) => a.start - b.start);
}

function toSitting(row: Row): RiverSitting {
  const start = ms(row.startTime);
  const end = row.endTime ? ms(row.endTime) : start + 2 * HOUR;
  const money = sittingMoney(row as Parameters<typeof sittingMoney>[0]);
  const name = String(row.clientName || row.client?.name || "Client");
  const status = String(row.status ?? "");
  const state: SittingState =
    status === "completed"
      ? "completed"
      : status === "pending"
        ? "pending"
        : status === "no-show"
          ? "no-show"
          : "confirmed";
  const pay: SittingPay =
    row.paymentStatus === "fully_paid" ||
    (money.estimateCents > 0 && money.remainingCents <= 0)
      ? "fully_paid"
      : row.paymentStatus === "deposit_paid" ||
          row.depositPaid ||
          money.paidCents > 0
        ? "deposit_paid"
        : "pending_deposit";
  return {
    id: Number(row.id),
    conversationId: row.conversationId || null,
    artistId: row.artistId ?? null,
    name,
    first: firstName(name),
    service:
      projectTitle(row.projectName, row.serviceName, row.title) ?? "Sitting",
    index: Math.max(1, Number(row.sessionIndex) || 1),
    total: Math.max(1, Number(row.sessionTotal) || 1),
    start,
    end,
    minutes: Math.max(1, Math.round((end - start) / MIN)),
    status,
    state,
    pay,
    // a no-show is worth what was kept, never its whole price: the rest is not coming
    estimateCents: state === "no-show" ? money.paidCents : money.estimateCents,
    imageUrl: row.imageUrl || null,
    row,
  };
}

/**
 * The calendar's rows as sittings and blocked time, without repeats. The same booking can arrive from
 * two overlapping queries (a studio's calendar and the artist's own); a connected calendar's event has
 * a new made-up id on every fetch, so it is known by its time and title instead.
 */
export function readRows(rows: readonly Row[]): {
  sittings: RiverSitting[];
  busy: RiverBusy[];
} {
  const sittings = new Map<number, RiverSitting>();
  const busy = new Map<string, RiverBusy>();
  for (const row of rows) {
    if (!row || row.status === "cancelled") continue;
    const start = ms(row.startTime);
    if (!Number.isFinite(start)) continue;
    if (isExternalEvent(row as { id: unknown })) {
      const end = row.endTime ? ms(row.endTime) : start + HOUR;
      if (!(end > start)) continue;
      const title = String(row.title || "Busy");
      const key = `${start}|${end}|${title}`;
      busy.set(key, { key, title, start, end });
    } else if (row.status === "pending") {
      // an older proposed time the client has not paid for: it holds the time, but it is not booked,
      // so it is never a sitting and never counted in the money
      const end = row.endTime ? ms(row.endTime) : start + 2 * HOUR;
      if (!(end > start)) continue;
      const key = `appt:${Number(row.id)}`;
      busy.set(key, {
        key,
        kind: "pending",
        title: "Waiting for a deposit",
        who: firstName(row.clientName || row.client?.name),
        conversationId: row.conversationId || null,
        start,
        end,
      });
    } else sittings.set(Number(row.id), toSitting(row));
  }
  return {
    sittings: [...sittings.values()].sort((a, b) => a.start - b.start),
    busy: [...busy.values()].sort((a, b) => a.start - b.start),
  };
}

/* ---------------------------------------------------------------- today's cancellations */

/** A sitting cancelled today, drawn as a quiet line: its time is open again. */
export interface RiverCancelled {
  id: number;
  name: string;
  first: string;
  service: string;
  start: number;
  end: number;
}

/** What the river says under today's sittings for each one cancelled today. */
export const CANCELLED_WORDS = "Cancelled, the time is open again";

/**
 * The sittings of day `key` (on the clock of `zone`) cancelled at or after `since`, from calendar rows
 * read with includeCancelledSince. In start order, each once. Rows that are not cancelled, connected
 * calendar events and rows without a cancel time are left out.
 */
export function readCancelled(
  rows: readonly Row[] | null | undefined,
  key: string,
  zone: string,
  since: number
): RiverCancelled[] {
  const out = new Map<number, RiverCancelled>();
  for (const row of rows ?? []) {
    if (!row || row.status !== "cancelled") continue;
    if (isExternalEvent(row as { id: unknown })) continue;
    const start = ms(row.startTime);
    const changed = ms(row.updatedAt);
    if (!Number.isFinite(start) || !Number.isFinite(changed)) continue;
    if (changed < since || scheduling.dayKeyOf(start, zone) !== key) continue;
    const end = row.endTime ? ms(row.endTime) : start + 2 * HOUR;
    const name = String(row.clientName || row.client?.name || "Client");
    out.set(Number(row.id), {
      id: Number(row.id),
      name,
      first: firstName(name),
      service:
        projectTitle(row.projectName, row.serviceName, row.title) ?? "Sitting",
      start,
      end: end > start ? end : start + 2 * HOUR,
    });
  }
  return [...out.values()].sort((a, b) => a.start - b.start || a.id - b.id);
}

/* ---------------------------------------------------------------- waitlist offers */

export interface WaitlistRow {
  id: number;
  conversationId: number;
  name?: string | null;
  note?: string | null;
  status: string;
  startsAt?: string | null;
  durationMinutes?: number | null;
  estimateCents?: number | null;
  depositCents?: number | null;
  expiresAt?: string | null;
  expired?: boolean;
  planStatus?: string | null;
  /** The quote made when the person accepted, while its deposit is unpaid. */
  sessionPlanId?: number | null;
  /** 'slot_offer': a last-minute time posted to many people, one row for all of them. */
  source?: "waitlist" | "slot_offer" | null;
  offerGroupId?: string | null;
  /** A slot offer's count and discount, as waitlist.list groups it. */
  slot?: SlotRow | null;
}

/** What waitlist.list says about one last-minute slot offer. */
export interface SlotRow {
  /** People it is still open to, plus anyone paying for it. */
  count: number;
  /** People who accepted and have not paid yet. */
  paying: number;
  listEstimateCents: number | null;
  discountCents: number;
}

/** A time offered from the waitlist and not yet paid for, as the river draws it. */
export interface RiverOffer {
  key: string;
  start: number;
  end: number;
  minutes: number;
  /** Who it went to. The server keeps one offer per person; offers for one time are drawn as one row. */
  people: {
    id: number;
    name: string;
    first: string;
    accepted: boolean;
    /** The quote an accepted offer became, so the river does not draw it a second time. */
    planId?: number | null;
  }[];
  /** The soonest any of them lapses, or null once someone has accepted. */
  expiresAt: number | null;
  /** A last-minute slot offer: how many it went to and the discount. Left out for waitlist offers. */
  slot?: SlotRow & {
    offerGroupId: string | null;
    estimateCents: number | null;
  };
}

/**
 * Times offered from the waitlist that still hold: an offer not yet lapsed, or one accepted whose
 * deposit is still unpaid (the session plan is pending). Once the deposit is paid it is a sitting.
 */
export function readOffers(
  rows: readonly WaitlistRow[] | undefined,
  now: number
): RiverOffer[] {
  const byStart = new Map<number, RiverOffer>();
  const slots: RiverOffer[] = [];
  for (const w of rows ?? []) {
    const offered =
      w.status === "offered" && !w.expired && ms(w.expiresAt ?? "") > now;
    const accepted = w.status === "accepted" && w.planStatus === "pending";
    if (!offered && !accepted) continue;
    const start = ms(w.startsAt ?? "");
    const minutes = Number(w.durationMinutes) || 0;
    if (!Number.isFinite(start) || minutes <= 0 || start + minutes * MIN <= now)
      continue;
    const name = String(w.name || "Client");
    if (w.source === "slot_offer" && w.slot) {
      // one row per slot, apart from waitlist offers for the same time
      slots.push({
        key: `slot:${w.offerGroupId ?? w.id}`,
        start,
        end: start + minutes * MIN,
        minutes,
        people: [
          {
            id: w.id,
            name,
            first: accepted ? firstName(name) : name,
            accepted,
            planId: accepted ? (w.sessionPlanId ?? null) : null,
          },
        ],
        expiresAt: offered ? ms(w.expiresAt ?? "") : null,
        slot: {
          ...w.slot,
          offerGroupId: w.offerGroupId ?? null,
          estimateCents: w.estimateCents ?? null,
        },
      });
      continue;
    }
    const entry = byStart.get(start) ?? {
      key: `offer:${start}`,
      start,
      end: start + minutes * MIN,
      minutes,
      people: [],
      expiresAt: null,
    };
    entry.end = Math.max(entry.end, start + minutes * MIN);
    entry.minutes = Math.round((entry.end - start) / MIN);
    entry.people.push({
      id: w.id,
      name,
      first: firstName(name),
      accepted,
      planId: accepted ? (w.sessionPlanId ?? null) : null,
    });
    if (offered) {
      const lapses = ms(w.expiresAt ?? "");
      entry.expiresAt =
        entry.expiresAt == null ? lapses : Math.min(entry.expiresAt, lapses);
    }
    byStart.set(start, entry);
  }
  for (const o of byStart.values())
    if (o.people.some(p => p.accepted)) o.expiresAt = null;
  return [...byStart.values(), ...slots].sort((a, b) => a.start - b.start);
}

/** "Waiting for Olivia to pay the deposit", "Offered to Olivia and Ben". */
/**
 * A sentence carried on after a comma ("9:00 am to 5:00 pm, open until ..."): a leading word is put in
 * lower case, but an amount ("A$200 off") or a name keeps its capital.
 */
export function afterComma(text: string): string {
  return /^[A-Z][a-z]/.test(text)
    ? text.charAt(0).toLowerCase() + text.slice(1)
    : text;
}

export function offerWords(o: RiverOffer, zone: string, now: number) {
  const taker = o.people.find(p => p.accepted);
  if (o.slot) {
    const off = o.slot.discountCents
      ? `${formatAudShort(o.slot.discountCents)} off. `
      : "";
    const many = `${o.slot.count} ${o.slot.count === 1 ? "person" : "people"}`;
    const open = o.expiresAt
      ? `Open until ${scheduling.whenLabel(o.expiresAt, zone, now)}`
      : "Waiting for a reply";
    return {
      title: taker ? `${taker.first} said yes` : `Last-minute, sent to ${many}`,
      sub: taker ? `${off}Waiting for the deposit` : `${off}${open}`,
      /** The sub without the discount, for a card that names the price and discount itself. */
      open,
    };
  }
  const names = o.people.map(p => p.first);
  const list =
    names.length <= 2
      ? names.join(" and ")
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return {
    title: taker ? `${taker.first} said yes` : `Offered to ${list}`,
    sub: taker
      ? "Waiting for the deposit"
      : o.expiresAt
        ? `Open until ${scheduling.whenLabel(o.expiresAt, zone, now)}`
        : "Waiting for a reply",
  };
}

/* ---------------------------------------------------------------- one day */

export interface DayInput {
  key: string;
  zone: string;
  now: number;
  workSchedule: unknown;
  services: readonly scheduling.PricedService[];
  /** This day's sittings (any artist when a studio is shown). */
  sittings: readonly RiverSitting[];
  busy: readonly RiverBusy[];
  offers: readonly RiverOffer[];
  /** Free time is worked out: the artist is looking at their own calendar and the day has loaded. */
  own: boolean;
  /** Past this day an empty working day is one thin row. */
  horizon: string;
}

export type Segment =
  | { kind: "sit"; s: number; e: number; sitting: RiverSitting }
  | { kind: "busy"; s: number; e: number; busy: RiverBusy }
  | { kind: "offer"; s: number; e: number; offer: RiverOffer }
  | {
      kind: "free";
      s: number;
      e: number;
      start: number;
      end: number;
      minutes: number;
      worthCents: number;
      /** The whole day is free: one block from opening to closing, breaks and all. */
      whole?: boolean;
    }
  | {
      kind: "gap";
      s: number;
      e: number;
      start: number;
      end: number;
      minutes: number;
      worthCents: number;
      /** An hour or more, worth something: it opens Fill. Shorter ones are only a note. */
      fill: boolean;
    }
  | { kind: "break"; s: number; e: number };

export interface Thin {
  why: string;
  /** Past the horizon: an open day that still opens Fill, with its free time and first start. */
  open?: { minutes: number; start: number };
}

export interface DayModel {
  key: string;
  isToday: boolean;
  past: boolean;
  isMonday: boolean;
  firstOfMonth: boolean;
  kind: scheduling.DayKind;
  open: boolean;
  /** Set for a day drawn as one thin row. */
  thin: Thin | null;
  segments: Segment[];
  /** Booked and bookable working minutes, for the day ring; work is 0 when the ring is not drawn. */
  bookedMinutes: number;
  workMinutes: number;
  cents: number;
  freeMinutes: number;
  worthCents: number;
  /** Free stretches of an hour or more, for Fill this day's "Which time". */
  blocks: (scheduling.FreeBlock & { worthCents: number })[];
}

/**
 * Busy time without the quotes an accepted waitlist offer became: the offer row already draws that
 * time ("accepted, deposit unpaid"), so its quote is not drawn again beside it.
 */
export function withoutOfferedPlans(
  busy: readonly RiverBusy[],
  offers: readonly RiverOffer[]
): readonly RiverBusy[] {
  const plans = new Set<number>();
  for (const o of offers)
    for (const p of o.people) if (p.accepted && p.planId) plans.add(p.planId);
  if (!plans.size) return busy;
  return busy.filter(
    b => !(b.kind === "pending" && b.planId && plans.has(b.planId))
  );
}

/**
 * Busy ranges for a day's free time: sittings, blocked time and offered times. A no-show's time is free,
 * as on the server (busyTime.ts frees it; a no-show is only marked once the sitting has started), so
 * the rest of its time can be filled. A quote that holds nothing (`unheld`) is free time too.
 */
export function busyFor(
  sittings: readonly RiverSitting[],
  busy: readonly RiverBusy[],
  offers: readonly RiverOffer[]
): scheduling.BusyRange[] {
  return [
    ...sittings
      .filter(s => s.status !== "cancelled" && s.status !== "no-show")
      .map(s => ({
        id: s.id,
        appointmentId: s.id,
        start: s.start,
        end: s.end,
      })),
    ...busy
      .filter(b => !b.unheld)
      .map(b => ({ id: b.key, start: b.start, end: b.end })),
    // an offered time is not booked on the server, but it has been promised: it is not free to offer again
    ...offers.map(o => ({ id: o.key, start: o.start, end: o.end })),
  ];
}

const closedWords = (kind: scheduling.DayKind) =>
  kind === "design"
    ? "Design day"
    : kind === "personal"
      ? "Personal day"
      : "Day off";

export function buildDay(given: DayInput): DayModel {
  const input = {
    ...given,
    busy: withoutOfferedPlans(given.busy, given.offers),
  };
  const { key, zone, now } = input;
  const today = scheduling.dayKeyOf(now, zone);
  const hours = scheduling.dayHours(input.workSchedule, zone, key);
  const minuteOf = (t: number) => scheduling.minuteOfDay(t, zone);
  const past = key < today;
  const ctx: scheduling.ScheduleContext = {
    workSchedule: input.workSchedule,
    timeZone: zone,
    now,
    busy: busyFor(input.sittings, input.busy, input.offers),
  };
  const raw = input.own ? scheduling.freeBlocks(ctx, key) : [];
  const blocks = raw.map(b => ({
    ...b,
    worthCents: scheduling.fillWorth(b.minutes, input.services),
  }));
  const freeMinutes = blocks.reduce((sum, b) => sum + b.minutes, 0);
  const worthCents = scheduling.fillWorth(freeMinutes, input.services);
  const cents = input.sittings.reduce((sum, s) => sum + s.estimateCents, 0);
  const base: DayModel = {
    key,
    isToday: key === today,
    past,
    isMonday: weekdayOf(key) === 1,
    firstOfMonth: key.endsWith("-01"),
    kind: hours.kind,
    open: hours.open,
    thin: null,
    segments: [],
    bookedMinutes: input.own ? scheduling.bookedMinutes(ctx, key) : 0,
    workMinutes: input.own ? hours.workMinutes : 0,
    cents,
    freeMinutes,
    worthCents,
    blocks: blocks.filter(b => b.minutes >= 60),
  };
  // quotes that hold nothing are drawn as light markers and leave the day as free as it is
  const marks = input.busy.filter(b => b.unheld);
  const empty =
    !input.sittings.length &&
    input.busy.length === marks.length &&
    !input.offers.length;

  if (empty && !marks.length && !base.isToday) {
    if (!input.own) return { ...base, thin: { why: "Nothing booked" } };
    if (!hours.open) return { ...base, thin: { why: closedWords(hours.kind) } };
    if (past) return { ...base, thin: { why: "Nothing booked" } };
    if (!blocks.length) return { ...base, thin: { why: "Full" } };
    if (key >= input.horizon)
      return {
        ...base,
        thin: {
          why: `Open, ${durNoWrap(freeMinutes)}`,
          open: { minutes: freeMinutes, start: blocks[0].start },
        },
      };
  }

  const segs: Segment[] = [];
  for (const s of input.sittings) {
    const from = minuteOf(s.start);
    let to = from + s.minutes;
    // today's no-show is drawn up to now: the rest of its time is free (busyFor) and drawn as such
    if (
      s.status === "no-show" &&
      key === today &&
      now < s.start + s.minutes * MIN
    )
      to = Math.min(to, Math.max(from + 1, minuteOf(now)));
    segs.push({ kind: "sit", s: from, e: to, sitting: s });
  }
  const midnight = dayStart(key, zone);
  for (const b of input.busy)
    segs.push({
      kind: "busy",
      s: Math.max(0, Math.round((b.start - midnight) / MIN)),
      e: Math.min(1440, Math.round((b.end - midnight) / MIN)),
      busy: b,
    });
  for (const o of input.offers)
    segs.push({
      kind: "offer",
      s: minuteOf(o.start),
      e: minuteOf(o.start) + o.minutes,
      offer: o,
    });
  if (empty && freeMinutes >= 120) {
    const first = raw[0];
    const last = raw[raw.length - 1];
    segs.push({
      kind: "free",
      whole: true,
      s: first.startMin,
      e: last.endMin,
      start: first.start,
      end: last.end,
      minutes: freeMinutes,
      worthCents,
    });
    return { ...base, segments: inOrder(segs) };
  }
  for (const b of raw) {
    const worth = scheduling.fillWorth(b.minutes, input.services);
    if (b.minutes >= 120)
      segs.push({
        kind: "free",
        s: b.startMin,
        e: b.endMin,
        start: b.start,
        end: b.end,
        minutes: b.minutes,
        worthCents: worth,
      });
    else
      segs.push({
        kind: "gap",
        s: b.startMin,
        e: b.endMin,
        start: b.start,
        end: b.end,
        minutes: b.minutes,
        worthCents: worth,
        fill: b.minutes >= 60 && worth > 0,
      });
  }
  // a break is drawn where it falls, between things on both sides, unless something runs through it
  if (input.own)
    for (const br of hours.breaks) {
      const solid = segs.filter(x => x.kind !== "busy" || !x.busy.unheld);
      const before = solid.some(x => x.e <= br.startMin);
      const after = solid.some(x => x.s >= br.endMin);
      const through = solid.some(x => x.s < br.endMin && x.e > br.startMin);
      if (before && after && !through)
        segs.push({ kind: "break", s: br.startMin, e: br.endMin });
    }
  return { ...base, segments: inOrder(segs) };
}

/** A day's pieces in time order: a booking first, then a quote's light marker, above the free time. */
function inOrder(segs: Segment[]): Segment[] {
  const rank = (g: Segment) =>
    g.kind === "sit" ? 0 : g.kind === "busy" && g.busy.unheld ? 1 : 2;
  return segs.sort((a, b) => a.s - b.s || rank(a) - rank(b));
}

/** Midnight at the start of a day on the artist's clock. */
export const dayStart = (key: string, zone: string) =>
  scheduling.instantAt(key, 0, zone);

/**
 * Past this day an empty working day is a thin row: ten weeks from the start of this week, or the
 * week after the last booked sitting when that is later.
 */
export function horizonOf(
  todayKey: string,
  sittings: readonly RiverSitting[],
  zone: string
): string {
  const monday = scheduling.addDays(todayKey, -((weekdayOf(todayKey) + 6) % 7));
  let far = scheduling.addDays(monday, 70);
  for (const s of sittings) {
    const key = scheduling.dayKeyOf(s.start, zone);
    if (key >= far) {
      const m = scheduling.addDays(key, -((weekdayOf(key) + 6) % 7));
      const next = scheduling.addDays(m, 7);
      if (next > far) far = next;
    }
  }
  return far;
}

/**
 * The caption under the month: "2026, A$15,850 across 25 sittings". Only from days that have loaded;
 * while some of the month is still loading it says the year alone. Quotes still waiting for a deposit
 * are counted apart ("3 waiting on a deposit") and never added to the money: nothing is booked yet.
 */
export function monthCaption(
  month: string,
  sittings: readonly RiverSitting[],
  zone: string,
  todayKey: string,
  loaded: boolean,
  /** Busy time of the month: quotes waiting for a deposit among it are counted, never as money. */
  busy: readonly RiverBusy[] = []
): string {
  const year = month.slice(0, 4);
  if (!loaded) return year;
  let cents = 0;
  let n = 0;
  for (const s of sittings) {
    if (monthOf(scheduling.dayKeyOf(s.start, zone)) !== month) continue;
    cents += s.estimateCents;
    n++;
  }
  const waiting = busy.filter(
    b =>
      b.kind === "pending" &&
      monthOf(scheduling.dayKeyOf(b.start, zone)) === month
  ).length;
  const deposits = waiting ? `, ${waiting} waiting on a deposit` : "";
  if (n)
    return `${year}, ${cents ? `${formatAudShort(cents)} across ` : ""}${plural(n, "sitting")}${deposits}`;
  return `${year}, ${month < monthOf(todayKey) ? "nothing booked" : "nothing booked yet"}${deposits}`;
}

/** True when the days from `first` to `last` ("yyyy-MM-dd") cover the whole of `month` ("yyyy-MM"). */
export function monthInRange(month: string, first: string, last: string) {
  const [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return (
    first <= `${month}-01` &&
    last >= `${month}-${String(days).padStart(2, "0")}`
  );
}

/* ---------------------------------------------------------------- pick mode */

export interface PickInput {
  key: string;
  zone: string;
  now: number;
  workSchedule: unknown;
  minutes: number;
  sittings: readonly RiverSitting[];
  busy: readonly RiverBusy[];
  offers: readonly RiverOffer[];
  excludeAppointmentId?: number | null;
  /**
   * The starts the server says it would take (appointments.freeSlots). When given, only these light
   * up; a start the rules here allow but the server does not is left dark.
   */
  allowed?: ReadonlySet<number> | null;
}

export type PickItem =
  | { kind: "sit"; t: number; sitting: RiverSitting; moving: boolean }
  | { kind: "busy"; t: number; busy: RiverBusy }
  | { kind: "slots"; t: number; slots: number[] };

export interface PickDay {
  key: string;
  isToday: boolean;
  isMonday: boolean;
  firstOfMonth: boolean;
  thin: string | null;
  items: PickItem[];
  count: number;
  cents: number;
  /** Said under a drawn day with no start to offer: today's rest, or the moving sitting's own day. */
  note: string | null;
}

/** Starts at least this far ahead of now are offered, as the Move and Quote suggestions do. */
export const PICK_LEAD_MINUTES = 60;

/**
 * A day in pick mode: the times a sitting of `minutes` may start, each one allowed by the scheduling
 * rules (inside one working window, clear of breaks and of everything booked or offered, ahead of
 * now), grouped between the day's sittings, which stay as landmarks. The sitting being moved does
 * not block itself, and the time it already has is not offered.
 */
export function pickDay(given: PickInput): PickDay {
  const input = {
    ...given,
    // a quote that holds nothing never keeps a start dark, so it is no landmark here
    busy: withoutOfferedPlans(given.busy, given.offers).filter(b => !b.unheld),
  };
  const { key, zone, now, minutes } = input;
  const today = scheduling.dayKeyOf(now, zone);
  const hours = scheduling.dayHours(input.workSchedule, zone, key);
  const exclude = input.excludeAppointmentId ?? null;
  const ctx: scheduling.ScheduleContext = {
    workSchedule: input.workSchedule,
    timeZone: zone,
    now,
    busy: busyFor(input.sittings, input.busy, input.offers),
    excludeAppointmentId: exclude,
  };
  const moving = input.sittings.find(s => s.id === exclude) ?? null;
  const slots =
    key < today
      ? []
      : scheduling
          .daySlots(ctx, key, minutes, { leadMinutes: PICK_LEAD_MINUTES })
          .map(s => s.start)
          .filter(
            t =>
              t !== moving?.start &&
              (!input.allowed || input.allowed.has(t)) &&
              scheduling.mayPick(scheduling.checkSlot(ctx, t, minutes))
          );
  const base = {
    key,
    isToday: key === today,
    isMonday: weekdayOf(key) === 1,
    firstOfMonth: key.endsWith("-01"),
    count: slots.length,
    cents: input.sittings.reduce((sum, s) => sum + s.estimateCents, 0),
  };
  // the sitting being moved stays in view on its own day, even with nowhere else to go that day
  const keepDay = base.isToday || (!!moving && key >= today);
  if (!slots.length && !keepDay)
    return {
      ...base,
      note: null,
      items: [],
      thin:
        key < today
          ? "Gone by"
          : !hours.open
            ? closedWords(hours.kind)
            : input.sittings.length || input.busy.length
              ? `No room for ${fmtDuration(minutes)}`
              : "Nothing free",
    };
  const items: PickItem[] = input.sittings.map(s => ({
    kind: "sit" as const,
    t: s.start,
    sitting: s,
    moving: s.id === exclude,
  }));
  // held time is a quiet landmark too, so a gap in the times has a reason on screen
  const midnight = dayStart(key, zone);
  const nextMidnight = dayStart(scheduling.addDays(key, 1), zone);
  for (const b of input.busy)
    if (
      (b.kind === "hold" || b.kind === "pending") &&
      b.start < nextMidnight &&
      b.end > midnight
    )
      items.push({ kind: "busy", t: Math.max(b.start, midnight), busy: b });
  const landmarks = items.filter(it => it.kind === "busy").map(it => it.t);
  let group: { kind: "slots"; t: number; slots: number[] } | null = null;
  for (const t of slots) {
    const cut =
      group &&
      (input.sittings.some(
        s =>
          s.id !== exclude &&
          s.start > group!.slots[group!.slots.length - 1] &&
          s.start <= t
      ) ||
        landmarks.some(
          at => at > group!.slots[group!.slots.length - 1] && at <= t
        ));
    if (!group || cut) {
      group = { kind: "slots", t, slots: [] };
      items.push(group);
    }
    group.slots.push(t);
  }
  items.sort(
    (a, b) =>
      a.t - b.t || (a.kind === "slots" ? 1 : 0) - (b.kind === "slots" ? 1 : 0)
  );
  const note = slots.length
    ? null
    : moving && key >= today
      ? `No other room for ${fmtDuration(minutes)} this day`
      : "Nothing free for the rest of today";
  return { ...base, thin: null, note, items };
}

/** A long run of starts keeps the first and those on the hour, so a group stays a glance. */
export function thinSlots(slots: readonly number[], zone: string): number[] {
  if (slots.length <= 8) return [...slots];
  return slots.filter(
    (t, i) => i === 0 || scheduling.minuteOfDay(t, zone) % 60 === 0
  );
}

/* ---------------------------------------------------------------- loading in chunks */

/** Days of bookings fetched by one query. */
export const CHUNK_DAYS = 28;
const CHUNK_MS = CHUNK_DAYS * DAY;

/**
 * Where chunk 0 starts: midnight UTC of the opening day, less a day. Chunks are contiguous, so every
 * zone's day is covered; a day is drawn only once every chunk it touches has loaded.
 */
export function chunkBase(key: string): number {
  return Date.parse(`${key}T00:00:00Z`) - DAY;
}
export const chunkOf = (base: number, t: number) =>
  Math.floor((t - base) / CHUNK_MS);
export const chunkRange = (base: number, i: number) => ({
  startDate: new Date(base + i * CHUNK_MS),
  endDate: new Date(base + (i + 1) * CHUNK_MS),
});
/** The chunks a day touches. */
export function chunksOfDay(base: number, key: string, zone: string): number[] {
  const a = chunkOf(base, dayStart(key, zone));
  const b = chunkOf(base, dayStart(scheduling.addDays(key, 1), zone) - 1);
  return a === b ? [a] : [a, b];
}
