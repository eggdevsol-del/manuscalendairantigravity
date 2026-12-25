/* The practice record's booked sittings, its quote and its payment links.

   A practice record starts with one booking (state.booking): one price, one deposit and one status for
   everything on it. That is enough until the artist sends a quote while a sitting is already booked.
   From then on the booked sittings are written down one by one (sandbox.sittings) and the quote is kept
   beside them (sandbox.quote), so the quote changes nothing that is booked or paid. Its dates become
   sittings only when its deposit is paid (bookQuote), as on the server.

   Records saved before this have neither, and are read as they always were. */
import { PRACTICE_ARTIST, PRACTICE_CLIENT } from "./practiceFixtures";
import type { PracticeState } from "./practice";

/** Booking states in which the practice dates are a quote, not sittings. */
export const QUOTE_STATES = ["proposal sent", "declined", "draft", "withdrawn"];

/** True when the practice booking's dates are booked sittings rather than a quote. */
export const isBooked = (s: PracticeState) =>
  !QUOTE_STATES.includes(s.booking.status);

/** Booking states with the client in the chair: the server reads these as confirmed and arrived. */
export const ARRIVED_STATES = ["arrived", "in progress", "in_progress"];

/** One booked sitting, written down on its own. Its id is its place in the list, from 1. */
export interface KeptSitting {
  planId: number | null;
  sessionIndex: number;
  sessionTotal: number;
  projectName: string;
  title: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  estimateCents: number;
  /** The price before an offer, when one was used. */
  originalEstimateCents: number | null;
  depositCents: number;
  paidCents: number;
}

/** A payment link sent for one sitting (payment_requests on the server). */
export interface PracticeRequest {
  id: number;
  appointmentId: number;
  amountCents: number;
  status: "pending" | "paid" | "cancelled" | "expired";
  firstSentAt: string | null;
  sentAt: string | null;
  sendCount: number;
  expiresAt: string | null;
  paidAt?: string | null;
}

/** A payment link works for 48 hours, as the server's does. */
export const LINK_LIFE_MS = 48 * 3600000;

const splitCents = (total: number, count: number, index: number) =>
  Math.floor(total / count) + (index < total % count ? 1 : 0);

/* ------------------------------------------------------------------ Payment links */

/** Every link of the record, oldest first. A record saved before links were kept has at most one. */
export function paymentRequests(s: PracticeState): PracticeRequest[] {
  const b = s.sandbox ?? {};
  if (Array.isArray(b.requests)) return b.requests;
  if (s.booking.status !== "awaiting final payment") return [];
  return [
    {
      id: 1,
      appointmentId: b.request?.appointmentId ?? 1,
      amountCents: Math.max(0, s.booking.price - s.booking.paid),
      status: "pending",
      firstSentAt: b.request?.firstSentAt ?? null,
      sentAt: b.request?.sentAt ?? null,
      sendCount: b.request?.sendCount ?? 1,
      expiresAt: null,
    },
  ];
}

const linkLapsed = (r: PracticeRequest, now: number) =>
  !!r.expiresAt && Date.parse(r.expiresAt) <= now;

/** The link still open for a sitting: pending and inside its 48 hours. */
export const openRequest = (
  s: PracticeState,
  appointmentId: number,
  now = Date.now()
) =>
  paymentRequests(s).find(
    r =>
      r.appointmentId === appointmentId &&
      r.status === "pending" &&
      !linkLapsed(r, now)
  ) ?? null;

export function setRequests(s: PracticeState, requests: PracticeRequest[]) {
  const b = (s.sandbox ??= {});
  b.requests = requests;
  delete b.request;
}

/** Closes the pending links of a sitting; returns how many. */
export function closeRequests(s: PracticeState, appointmentId: number) {
  let closed = 0;
  const next = paymentRequests(s).map(r => {
    if (r.appointmentId !== appointmentId || r.status !== "pending") return r;
    closed++;
    return { ...r, status: "cancelled" as const };
  });
  if (closed) setRequests(s, next);
  return closed;
}

/* ------------------------------------------------------------------ Sittings */

/**
 * What the server keeps for an arrival and a finish (appointments.clientArrived and actualStartTime;
 * a finish sets status completed and actualEndTime). Arrival stays recorded after the balance request
 * and the finish, as it does on the server; Undo clears clientArrived but, like the server, leaves the
 * start time. sandbox.arrival is the newest arrival, sandbox.arrivals the ones before it.
 */
function arrivalOf(s: PracticeState, id: number, startsAt: string) {
  const box = s.sandbox ?? {};
  const status = s.booking.status;
  const newest = box.arrival as
    | { id: number; at: string; undone?: boolean }
    | undefined;
  const arrival = (newest?.id === id ? newest : box.arrivals?.[id]) as
    | { id: number; at: string; undone?: boolean }
    | undefined;
  const finished = box.finished as { id: number; at: string } | undefined;
  const finishedAt: string | null =
    box.finishes?.[id] ?? (finished?.id === id ? finished.at : null);
  const inChair =
    ARRIVED_STATES.includes(status) &&
    (newest && !newest.undone ? newest.id : 1) === id;
  const arrived =
    inChair || (!!arrival && !arrival.undone && status !== "cancelled");
  const done =
    !!finishedAt &&
    (box.sittingStatus?.[id] === "completed" ||
      ["awaiting final payment", "completed"].includes(status));
  return {
    done,
    clientArrived: arrived ? 1 : 0,
    actualStartTime: arrival?.at ?? (arrived ? startsAt : null),
    actualEndTime: done ? finishedAt : null,
  };
}

/** The sittings as the first booking keeps them: one price, deposit and payment shared out. */
function sharedSittings(s: PracticeState): KeptSitting[] {
  const box = s.sandbox ?? {};
  const count = s.booking.dates.length;
  const items: any[] = box.plans?.[0]?.items ?? [];
  const adds = (key: "estimateCents" | "depositCents", total: number) =>
    items.length === count &&
    items.reduce((sum, item) => sum + item[key], 0) === total;
  const ownPrices = adds("estimateCents", s.booking.price);
  const ownDeposits = adds("depositCents", s.booking.deposit);
  // what was recorded or refunded on one sitting stays on that sitting; the rest is shared out
  const own = (box.sittingMoney ?? {}) as Record<string, number>;
  const shared =
    s.booking.paid -
    Object.values(own).reduce((sum, cents) => sum + (Number(cents) || 0), 0);
  return s.booking.dates.map((date, i) => ({
    planId: box.plans?.[0]?.id ?? 1,
    sessionIndex: i + 1,
    sessionTotal: count,
    projectName: box.projectName ?? "Botanical forearm",
    title: box.projectName ?? "Full-day tattoo",
    startsAt: items[i]?.startsAt ?? `${date}T09:00:00+10:00`,
    endsAt: items[i]?.endsAt ?? `${date}T17:00:00+10:00`,
    timeZone: box.timeZone ?? "Australia/Brisbane",
    estimateCents: ownPrices
      ? items[i].estimateCents
      : splitCents(s.booking.price, count, i),
    originalEstimateCents: box.originalPrices?.[i] ?? null,
    depositCents: ownDeposits
      ? items[i].depositCents
      : splitCents(s.booking.deposit, count, i),
    paidCents: splitCents(shared, count, i),
  }));
}

/** The practice sittings as the server sends them, whichever way the record keeps them. */
export function practiceSessions(s: PracticeState, now = Date.now()) {
  const box = s.sandbox ?? {};
  const own = (box.sittingMoney ?? {}) as Record<string, number>;
  const kept: KeptSitting[] = box.sittings ?? sharedSittings(s);
  const requests = paymentRequests(s);
  return kept.map((row, i) => {
    const id = i + 1;
    // a sitting whose times changed (a move, Add an hour) keeps them
    const changed = box.sittingTimes?.[id];
    const startsAt: string = changed?.startsAt ?? row.startsAt;
    const endsAt: string = changed?.endsAt ?? row.endsAt;
    const paidCents = Math.max(0, row.paidCents + (Number(own[id]) || 0));
    const arrival = arrivalOf(s, id, startsAt);
    // a sitting finished, cancelled or marked a no-show on its own
    const override = box.sittingStatus?.[id] as string | undefined;
    const mine = requests.filter(r => r.appointmentId === id);
    const open =
      mine.find(r => r.status === "pending" && !linkLapsed(r, now)) ?? null;
    const lapsed =
      mine.filter(r => r.status === "pending" && linkLapsed(r, now)).at(-1) ??
      null;
    const latest = mine.at(-1) ?? null;
    return {
      id,
      artistId: PRACTICE_ARTIST,
      clientId: PRACTICE_CLIENT,
      conversationId: 1,
      sessionPlanId: row.planId,
      sessionIndex: row.sessionIndex,
      sessionTotal: row.sessionTotal,
      projectName: row.projectName,
      title: row.title,
      startsAt,
      endsAt,
      startTime: startsAt,
      endTime: endsAt,
      timeZone: row.timeZone,
      status: override
        ? override
        : arrival.done || s.booking.status === "completed"
          ? "completed"
          : ["cancelled", "declined"].includes(s.booking.status)
            ? "cancelled"
            : "confirmed",
      estimateCents: row.estimateCents,
      expectedCents: row.estimateCents,
      paidCents,
      remainingCents: row.estimateCents - paidCents,
      depositCents: row.depositCents,
      durationMinutes: Math.round(
        (Date.parse(endsAt) - Date.parse(startsAt)) / 60000
      ),
      formsStatus: s.booking.forms,
      // the link is on the sitting it was sent for, for the amount it was sent for
      pendingRequest: open
        ? {
            id: open.id,
            amountCents: open.amountCents,
            expiresAt: open.expiresAt,
            // the artist's tracking, as projects.summary gives it: when it went and how often
            createdAt: open.firstSentAt,
            lastSentAt: open.sentAt,
            sendCount: open.sendCount,
            seenAt: null,
          }
        : null,
      latestRequest: latest
        ? {
            id: latest.id,
            status: latest.status,
            amountCents: latest.amountCents,
            createdAt: latest.firstSentAt,
            lastSentAt: latest.sentAt,
            seenAt: null,
            paidAt: latest.paidAt ?? null,
            expiresAt: latest.expiresAt,
          }
        : null,
      lapsedRequest: lapsed
        ? {
            id: lapsed.id,
            amountCents: lapsed.amountCents,
            expiresAt: lapsed.expiresAt,
          }
        : null,
      clientArrived: arrival.clientArrived,
      actualStartTime: arrival.actualStartTime,
      actualEndTime: arrival.actualEndTime,
    };
  });
}

export type PracticeSession = ReturnType<typeof practiceSessions>[number];

/**
 * Writes the booked sittings down one by one, so a price, a payment, a finish or a quote changes only
 * its own. Money and statuses are the ones the record already shows. Does nothing the second time.
 */
export function keepSittings(s: PracticeState): KeptSitting[] {
  const b = (s.sandbox ??= {});
  if (b.sittings) return b.sittings;
  const rows = practiceSessions(s);
  const base = sharedSittings(s);
  // the seeded sitting was booked without a quote, unless an offer was used on it
  const quoted =
    !!b.plans?.[0] ||
    ((b.issued ?? []) as any[]).some(o => o.planId === base[0]?.planId);
  const requests = paymentRequests(s);
  b.sittings = rows.map((row, i) => ({
    ...base[i],
    planId: quoted ? base[i].planId : null,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    paidCents: row.paidCents,
  }));
  delete b.sittingTimes;
  delete b.sittingMoney;
  b.sittingStatus = Object.fromEntries(
    rows.filter(r => r.status !== "confirmed").map(r => [r.id, r.status])
  );
  if (requests.length) setRequests(s, requests);
  return b.sittings;
}

/** Records money on one sitting (negative for a refund) and on the booking's total. */
export function addSittingMoney(s: PracticeState, id: number, cents: number) {
  const b = (s.sandbox ??= {});
  s.booking.paid = Math.max(0, s.booking.paid + cents);
  b.sittingMoney = {
    ...b.sittingMoney,
    [id]: (b.sittingMoney?.[id] ?? 0) + cents,
  };
}

/** Changes one sitting's price. The other sittings keep theirs. */
export function setSittingPrice(s: PracticeState, id: number, cents: number) {
  const sitting = keepSittings(s)[id - 1];
  s.booking.price += cents - sitting.estimateCents;
  sitting.estimateCents = cents;
}

/** Marks one sitting finished, as the server does: completed, with the time it ended. */
export function finishSitting(
  s: PracticeState,
  id: number,
  at = new Date().toISOString()
) {
  const b = (s.sandbox ??= {});
  b.sittingStatus = { ...b.sittingStatus, [id]: "completed" };
  const finishedAt = b.finishes?.[id] ?? at;
  b.finishes = { ...b.finishes, [id]: finishedAt };
  b.finished = { id, at: finishedAt };
}

/**
 * The booking's one status, read back from its sittings: waiting for a balance while a link is open,
 * completed or cancelled once nothing is left to do, else as it was or confirmed.
 */
export function settleBooking(s: PracticeState) {
  if (!isBooked(s)) return;
  const rows = practiceSessions(s);
  const live = rows.filter(r => !["cancelled", "no-show"].includes(r.status));
  if (rows.some(r => r.pendingRequest))
    s.booking.status = "awaiting final payment";
  else if (!live.length && rows.some(r => r.status === "cancelled"))
    s.booking.status = "cancelled";
  else if (live.length && live.every(r => r.status === "completed"))
    s.booking.status = "completed";
  else if (
    !ARRIVED_STATES.includes(s.booking.status) &&
    s.booking.status !== "change awaiting client approval"
  )
    s.booking.status = "confirmed";
}

/* ------------------------------------------------------------------ The quote */

/** The current quote's own state, whether it stands beside the booked sittings or is the booking. */
export const quoteStatus = (s: PracticeState): string =>
  s.sandbox?.quote?.status ?? s.booking.status;

/** True while there is a quote with no deposit on it yet (waiting, lapsed, declined or withdrawn). */
export const hasQuote = (s: PracticeState) =>
  !!s.sandbox?.quote || !isBooked(s);

export function setQuoteStatus(
  s: PracticeState,
  status: "declined" | "withdrawn"
) {
  if (s.sandbox?.quote) s.sandbox.quote.status = status;
  else s.booking.status = status;
}

/** What the current plan asks for: its own total and deposit, never the booked sittings'. */
export function planMoney(s: PracticeState, plan: any) {
  const b = s.sandbox ?? {};
  if (plan?.id !== b.plans?.[0]?.id || (!b.quote && b.sittings))
    return {
      price: plan?.totalEstimateCents,
      deposit: plan?.depositTotalCents,
    };
  return {
    price: b.quote?.price ?? s.booking.price,
    deposit: b.quote?.deposit ?? s.booking.deposit,
  };
}

export function setQuoteMoney(
  s: PracticeState,
  price: number,
  deposit: number
) {
  const on = s.sandbox?.quote ?? s.booking;
  on.price = price;
  on.deposit = deposit;
}

const dayIn = (at: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(at));

/** Adds sittings whose deposit is paid to the ones already booked; returns their ids. */
export function bookSittings(s: PracticeState, sittings: KeptSitting[]) {
  const kept = keepSittings(s);
  const ids = sittings.map((_, i) => kept.length + i + 1);
  s.sandbox!.sittings = [...kept, ...sittings];
  const sum = (key: "estimateCents" | "depositCents" | "paidCents") =>
    sittings.reduce((n, row) => n + row[key], 0);
  s.booking.dates = [
    ...s.booking.dates,
    ...sittings.map(row => dayIn(row.startsAt, row.timeZone)),
  ];
  s.booking.price += sum("estimateCents");
  s.booking.deposit += sum("depositCents");
  s.booking.paid += sum("paidCents");
  if (["completed", "cancelled"].includes(s.booking.status))
    s.booking.status = "confirmed";
  return ids;
}

/** The deposit is paid: a quote kept beside the booked sittings becomes sittings of its own. */
export function bookQuote(s: PracticeState) {
  const b = s.sandbox!;
  const plan = b.plans[0];
  const { price, deposit } = planMoney(s, plan);
  const items: any[] = plan.items ?? [];
  const ids = bookSittings(
    s,
    items.map((item, i) => ({
      planId: plan.id,
      sessionIndex: i + 1,
      sessionTotal: items.length,
      projectName: plan.projectName,
      title: plan.projectName,
      startsAt: item.startsAt,
      endsAt: item.endsAt,
      timeZone: b.timeZone ?? "Australia/Brisbane",
      estimateCents: item.estimateCents,
      originalEstimateCents: b.originalPrices?.[i] ?? null,
      depositCents: item.depositCents,
      paidCents: item.depositCents,
    }))
  );
  plan.totalEstimateCents = price;
  plan.depositTotalCents = deposit;
  delete b.quote;
  return ids;
}
