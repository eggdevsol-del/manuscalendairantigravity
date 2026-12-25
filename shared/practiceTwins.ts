/* Practice twins for the procedures added in server batches 1 to 5.

   Each answer is worked out from the private practice record only, in the shape the live procedure
   returns, and each refusal carries the live procedure's code and words, so a screen in practice reads
   it exactly as it would a live one. Nothing here reaches Stripe, the notification outbox or any
   database writer: "sent" means a preview line in the practice record.

   Wired in shared/practiceControls.ts (TWIN_QUERIES and TWIN_MUTATIONS) and, for the reads Business
   already lists, shared/practiceBusinessControls.ts. */
import { TRPCError } from "@trpc/server";
import { formatInTimeZone } from "date-fns-tz";
import { z } from "zod";
import { PRACTICE_CLIENT } from "./practiceFixtures";
import { addDays, dayHours, dayKeyOf, daySlots, instantMs } from "./freeTime";
import { getBusinessTimezone } from "./utils/timezone";
import { unconfirmedOutsideHours } from "./businessHours";
import {
  OPENING_DAYS,
  OPENING_LEAD_MINUTES,
  OPENING_STARTS_PER_DAY,
  openingServices,
} from "./publicOpenings";
import { normalisePublicSlug } from "./publicSlug";
import { RESCHEDULE_HOLD_HOURS } from "./reschedule";
import { noShowKept, noShowLine } from "./noShowWords";
import { normalPhone } from "./importData";
import { cardTotalWords } from "./cardTotalWords";
import type { PracticeState } from "./practice";
import {
  LINK_LIFE_MS,
  addSittingMoney,
  closeRequests,
  isBooked,
  planMoney,
  quoteStatus,
  paymentRequests,
  setQuoteStatus,
  setRequests,
  setSittingPrice,
  settleBooking,
  type PracticeSession,
} from "./practiceSittings";
export { QUOTE_STATES, isBooked } from "./practiceSittings";

/* ------------------------------------------------------------------ Refusals */

type Code = TRPCError["code"];

/**
 * A refusal with the live procedure's code and words. It is a TRPCError, so a practice query answered
 * by the server keeps its code, and it carries the JSON-RPC error shape too, so the in-browser practice
 * link (TRPCClientError.from) hands the screen the same data.code a live refusal has.
 */
export class PracticeRefusal extends TRPCError {
  readonly error: { code: number; message: string; data: { code: Code } };
  constructor(code: Code, message: string) {
    super({ code, message });
    this.error = { code: -32603, message, data: { code } };
  }
}

export function refuse(code: Code, message: string): never {
  throw new PracticeRefusal(code, message);
}

/** The live words, kept beside the server's own constants so practice never drifts from them. */
export const WORDS = {
  lapsed: "This quote has lapsed. Ask your artist to send it again.",
  replaced: "That quote has already been paid, declined or replaced.",
  heldForOther:
    "These dates are held for their other quote. Update that quote instead of sending another.",
  notWaiting: "This quote is no longer waiting for a deposit.",
  planNotPending: "This quote is no longer pending.",
  noticeRefusal: (hours: number) =>
    `Your sitting is less than ${hours} hours away, so it can no longer be moved here. Message your artist instead.`,
  notConfirmed:
    "Only a confirmed sitting can be moved here. Message your artist instead.",
  started: "This sitting has already started. Message your artist instead.",
  ownPending: "Withdraw your request first",
  artistPending: "Your artist has proposed a move; answer that first",
  timeTaken: "That time is no longer free. Choose another.",
  noHours:
    "Your artist has not set their working hours yet. Message them to move this sitting.",
  askLimit: "Message your artist about another time.",
  tooFar: "Choose a time in the next 8 weeks.",
  outsideHours: "That time is outside your artist's hours",
  alreadyCancelled: "This sitting is already cancelled.",
  finished: "A finished sitting cannot be cancelled.",
  noShowCancel:
    "This sitting is marked as a no-show, so it cannot be cancelled.",
  underWay:
    "The client has checked in, so this sitting cannot be cancelled. Undo Arrived first if that was a mistake.",
  noCardDeposit: "No card deposit to refund.",
  refundChanged:
    "The refundable amount changed. Review the latest amount before continuing.",
  noShowTooSoon: "You can mark a no-show once the sitting has started.",
  noShowUnderWay:
    "The client has checked in, so this is not a no-show. Undo Arrived first if that was a mistake.",
  noShowCancelled:
    "This sitting is cancelled, so it cannot be marked as a no-show.",
  noShowFinished:
    "This sitting is finished, so it cannot be marked as a no-show.",
  noShowUnbooked:
    "Only a booked sitting can be marked as a no-show. This one is still waiting for its deposit.",
  noShowAlone: "Mark the no-show on its own.",
  checkInBooked: "Only a booked sitting can be checked in.",
  checkInDay: "You can check in on the day of your sitting.",
  useCancel: "Use Cancel sitting.",
  cancelledStays: "This sitting is cancelled. Book a new sitting instead.",
  depositFlag: "Record the deposit with Take payment.",
  sittingCancelled: "This sitting is cancelled.",
  overpaid: "The payment exceeds the remaining balance. Refresh the sitting.",
  formsSigned: "All forms are signed",
  formsConfirmed: "Only a confirmed sitting can have a forms reminder.",
  formsStarted: "That sitting has already started.",
  studioPro: "Your studio plan includes Pro. Manage it from your studio.",
  alreadyFree: "You are already on Free.",
  keepsPeople: "Tattoi keeps people with messages, bookings or payments.",
  cannotRemove: "This person can't be removed from here.",
  notInList: "This person is no longer in your list.",
  offerGone: "This offer is no longer available.",
  offerExpired: "This offer has expired. Ask your artist about another time.",
  moveNotBooked: "Only a booked sitting can be moved to this time.",
  moveNotLater:
    "This time is not earlier than your booking. Take it as a new booking instead.",
  moveLength: "This offer is for a different length; ask your artist",
  moveTaken:
    "This time has since been booked. Ask your artist for another offer.",
  waitlistService:
    "That service is not one this artist offers. Choose another, or leave it out.",
} as const;

/* ------------------------------------------------------------------ Shared pieces */

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** The practice context the controls hand every twin. */
export type TwinContext = {
  artist: any;
  clients: any[];
  sessions: any[];
  messages: any[];
  settings: any;
};

const PATTERNS = {
  day: "EEE d MMM",
  time: "h:mm a",
  dayTime: "EEE d MMM, h:mm a",
} as const;

/** "Tue 22 Dec, 10:00 am" on the zone's clock, as the server's notify.formatWhen writes it. */
export function formatWhen(
  at: number | string | Date,
  timeZone: string | null | undefined,
  style: keyof typeof PATTERNS = "dayTime"
) {
  return formatInTimeZone(
    new Date(instantMs(at as any)),
    getBusinessTimezone(timeZone),
    PATTERNS[style]
  )
    .replace(/\bAM\b/, "am")
    .replace(/\bPM\b/, "pm");
}

const zoneOf = (c: TwinContext) =>
  getBusinessTimezone(c.settings?.timeZone || undefined);

const iso = (at: number) => new Date(at).toISOString();

/** Appends a line to the practice thread, as a system line unless the artist wrote it. */
export function threadLine(
  s: PracticeState,
  text: string,
  metadata: Record<string, unknown> | null = null,
  messageType = "system"
) {
  s.sandbox ??= {};
  s.sandbox.messageDetails ??= {};
  s.sandbox.messageDetails[s.messages.length] = { messageType, metadata };
  s.messages.push({ from: "Artist", text });
}

const preview = (s: PracticeState, text: string) =>
  s.notifications.push(`${text} No notification sent.`);

/* ------------------------------------------------------------------ Quotes */

export type PlanStatus =
  | "pending"
  | "lapsed"
  | "accepted"
  | "declined"
  | "withdrawn"
  | "cancelled";

const expired = (expiresAt: unknown, now: number) =>
  typeof expiresAt === "string" && Date.parse(expiresAt) <= now;

/** The current quote's status as the server keeps it: a hold that ran out reads as lapsed. */
export function planStatus(
  s: PracticeState,
  plan: any = s.sandbox?.plans?.[0],
  now = Date.now()
): PlanStatus | null {
  if (!plan) return null;
  if (["withdrawn", "lapsed", "accepted"].includes(plan.status))
    return plan.status;
  const b = s.sandbox ?? {};
  // booked beside other sittings: cancelled only when every sitting of its own is
  if (b.sittings && !b.quote) {
    const own = (b.sittings as any[]).flatMap((row, i) =>
      row.planId === plan.id ? [b.sittingStatus?.[i + 1]] : []
    );
    return own.length && own.every(status => status === "cancelled")
      ? "cancelled"
      : "accepted";
  }
  switch (quoteStatus(s)) {
    case "proposal sent":
      return expired(plan.expiresAt, now) ? "lapsed" : "pending";
    case "declined":
      return "declined";
    case "withdrawn":
      return "withdrawn";
    case "cancelled":
      return "cancelled";
    default:
      return "accepted";
  }
}

/** When a lapsed quote lapsed: its own stamp, else when its hold ran out. */
const lapsedAtOf = (plan: any) => plan.lapsedAt ?? plan.expiresAt ?? null;

/** Lapsed quotes stay on the artist's board this long. */
const LAPSED_BOARD_MS = 14 * DAY;

/** sessionPlans.artistBoard: the practice quote's sittings while it waits, and lapsed ones if asked. */
export function artistBoard(s: PracticeState, input: any, now = Date.now()) {
  const from = input?.from ? instantMs(input.from) : -Infinity;
  const to = input?.to ? instantMs(input.to) : Infinity;
  if (input?.from && input?.to && !(to > from))
    refuse("BAD_REQUEST", "Choose an end after the start.");
  const b = s.sandbox ?? {};
  const row = (plan: any, item: any, status: "pending" | "lapsed") => ({
    planId: plan.id,
    conversationId: plan.conversationId ?? 1,
    clientId: PRACTICE_CLIENT,
    clientName: s.client.name,
    clientAvatar: null,
    sessionIndex: item.sessionIndex,
    startsAt: new Date(item.startsAt).toISOString(),
    durationMinutes: item.durationMinutes,
    estimateCents: item.estimateCents,
    depositCents: item.depositCents,
    planDepositTotalCents: planMoney(s, plan).deposit ?? s.booking.deposit,
    createdAt: plan.createdAt ?? null,
    expiresAt: plan.expiresAt ?? null,
    nudgedAt: plan.nudgedAt ?? null,
    hasCheckout: false,
    status,
    lapsedAt: status === "lapsed" ? lapsedAtOf(plan) : null,
    requoted: false,
  });
  const items: ReturnType<typeof row>[] = [];
  const current = b.plans?.[0];
  const status = planStatus(s, current, now);
  if (current && status === "pending" && current.requiresDeposit !== false)
    for (const item of current.items ?? []) {
      const start = Date.parse(item.startsAt);
      const end = start + item.durationMinutes * MIN;
      if (Number.isFinite(start) && start < to && end > from)
        items.push(row(current, item, "pending"));
    }
  if (input?.includeLapsed) {
    const lapsed = [
      ...(status === "lapsed" ? [{ plan: current, requoted: false }] : []),
      ...((b.pastPlans ?? []) as any[])
        .filter(p => p.status === "lapsed")
        .map(plan => ({ plan, requoted: true })),
    ].filter(
      ({ plan }) => Date.parse(lapsedAtOf(plan) ?? "") >= now - LAPSED_BOARD_MS
    );
    for (const { plan, requoted } of lapsed)
      for (const item of plan.items ?? [])
        items.push({ ...row(plan, item, "lapsed"), requoted });
  }
  items.sort(
    (a, b) => a.startsAt.localeCompare(b.startsAt) || a.planId - b.planId
  );
  return { items };
}

/** The same sittings, length and money, so a resend is recognised as the quote already sent. */
export const planSignature = (items: any[]) =>
  JSON.stringify(
    [...items]
      .map(i => [
        new Date(i.startsAt).toISOString(),
        i.durationMinutes,
        i.estimateCents,
        i.depositCents,
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  );

/** sessionPlans.remind: once per 12 hours, only while the quote waits for its deposit. */
export function remindQuote(
  s: PracticeState,
  raw: any,
  c: TwinContext,
  now = Date.now()
) {
  const id = Number(raw?.sessionPlanId);
  const b = (s.sandbox ??= {});
  const plan = b.plans?.[0];
  if (!plan || (Number.isFinite(id) && id > 0 && plan.id !== id))
    refuse("NOT_FOUND", "Quote not found");
  if (planStatus(s, plan, now) !== "pending")
    refuse("CONFLICT", WORDS.notWaiting);
  const last = plan.nudgedAt ? Date.parse(plan.nudgedAt) : NaN;
  if (Number.isFinite(last) && now - last < 12 * HOUR)
    refuse(
      "TOO_MANY_REQUESTS",
      `You reminded them at ${formatWhen(last, zoneOf(c))}`
    );
  const nudgedAt = iso(now);
  b.plans[0] = { ...plan, nudgedAt };
  // the line the client reads in the thread, as the server writes it
  const until = plan.expiresAt ? instantMs(plan.expiresAt) : NaN;
  const by = Number.isFinite(until) ? formatWhen(until, zoneOf(c)) : null;
  threadLine(
    s,
    by
      ? `Reminder: this quote holds its dates until ${by}. Pay the deposit to book them.`
      : "Reminder: this quote is waiting for its deposit. Its dates are not held.",
    {
      type: "quote_reminder",
      sessionPlanId: plan.id,
      expiresAt: by ? iso(until) : null,
    }
  );
  preview(
    s,
    by
      ? `Push preview · Your quote is waiting. Pay the deposit by ${by} to keep these dates.`
      : "Push preview · Your quote is waiting for its deposit. Its dates are not held, so someone else can still book them."
  );
  return { nudgedAt };
}

/** sessionPlans.withdraw: only a quote still waiting for its deposit. */
export function withdrawQuote(s: PracticeState, raw: any) {
  const b = (s.sandbox ??= {});
  const plan = b.plans?.[0];
  if (!plan || plan.id !== Number(raw?.sessionPlanId))
    refuse("NOT_FOUND", "Quote not found");
  if (!["pending", "lapsed"].includes(planStatus(s, plan) ?? ""))
    refuse("BAD_REQUEST", WORDS.planNotPending);
  setQuoteStatus(s, "withdrawn");
  threadLine(s, "Quote withdrawn", {
    type: "session_plan_withdrawn",
    sessionPlanId: plan.id,
  });
  return { success: true };
}

/* ------------------------------------------------------------------ Busy time and free starts */

type BusyKind = "sitting" | "hold" | "quote" | "offer";
export interface PracticeBusy {
  kind: BusyKind;
  start: number;
  end: number;
  appointmentId?: number;
  planId?: number;
  entryId?: number;
  offerGroupId?: string;
  clientId?: string;
  clientName?: string | null;
  expiresAt?: string | null;
}

/** The waiting move requests, client asks and the artist's own proposal, that have not run out. */
export function liveMoves(s: PracticeState, c: TwinContext, now = Date.now()) {
  const b = s.sandbox ?? {};
  const asks = ((b.moves ?? []) as any[]).filter(
    m => m.status === "pending" && Date.parse(m.expiresAt) > now
  );
  const own =
    s.booking.status === "change awaiting client approval" &&
    s.booking.proposedDate &&
    b.rescheduleStart
      ? (() => {
          const sitting = c.sessions.find(
            a =>
              a.id ===
              (b.proposal?.appointmentId ?? (b.rescheduleIndex ?? 0) + 1)
          );
          if (!sitting) return [];
          const start = Date.parse(b.rescheduleStart);
          const expiresAt =
            b.proposal?.expiresAt ??
            iso(Math.min(now + RESCHEDULE_HOLD_HOURS * HOUR, start));
          // the server stops holding the new time once the proposal runs out
          if (Date.parse(expiresAt) <= now) return [];
          return [
            {
              id: 1,
              appointmentId: sitting.id,
              initiator: "artist",
              startsAt: iso(start),
              endsAt: iso(start + sitting.durationMinutes * MIN),
              expiresAt,
              oldStart: sitting.startsAt,
              oldEnd: sitting.endsAt,
              sessionIndex: sitting.sessionIndex,
              timeZone: sitting.timeZone,
              status: "pending",
            },
          ];
        })()
      : [];
  return [...own, ...asks];
}

/** Everything that holds practice time, as the server's busyRanges reads it (no connected calendar). */
export function practiceBusy(
  s: PracticeState,
  c: TwinContext,
  o: {
    excludeAppointmentId?: number;
    excludePlanIds?: number[];
    excludeEntryIds?: number[];
    excludeOfferGroupId?: string | null;
    now?: number;
  } = {}
): PracticeBusy[] {
  const now = o.now ?? Date.now();
  const b = s.sandbox ?? {};
  const out: PracticeBusy[] = [];
  if (isBooked(s))
    for (const a of c.sessions) {
      // a no-show is only marked once it has started: the rest of its time is free again
      if (["cancelled", "no-show"].includes(a.status)) continue;
      if (a.id === o.excludeAppointmentId) continue;
      out.push({
        kind: "sitting",
        start: Date.parse(a.startsAt),
        end: Date.parse(a.endsAt),
        appointmentId: a.id,
        clientId: a.clientId,
        clientName: s.client.name,
      });
    }
  for (const p of (b.personalAppointments ?? []) as any[]) {
    const start = instantMs(p.startTime ?? p.startsAt ?? "");
    const end = instantMs(p.endTime ?? p.endsAt ?? "");
    if (Number.isFinite(start) && end > start && p.status !== "cancelled")
      out.push({ kind: "sitting", start, end, appointmentId: p.id });
  }
  const plan = b.plans?.[0];
  if (
    plan &&
    planStatus(s, plan, now) === "pending" &&
    plan.expiresAt &&
    !(o.excludePlanIds ?? []).includes(plan.id)
  )
    for (const item of plan.items ?? [])
      out.push({
        kind: "quote",
        start: Date.parse(item.startsAt),
        end: Date.parse(item.startsAt) + item.durationMinutes * MIN,
        planId: plan.id,
        clientId: PRACTICE_CLIENT,
        clientName: s.client.name,
        expiresAt: plan.expiresAt,
      });
  for (const m of liveMoves(s, c, now))
    if (m.appointmentId !== o.excludeAppointmentId)
      out.push({
        kind: "hold",
        start: Date.parse(m.startsAt),
        end: Date.parse(m.endsAt),
        appointmentId: m.appointmentId,
        clientId: PRACTICE_CLIENT,
        clientName: s.client.name,
        expiresAt: m.expiresAt,
      });
  const groups = new Map<string, any[]>();
  for (const r of (b.waitlist ?? []) as any[]) {
    if (r.status !== "offered" || !r.startsAt || !r.durationMinutes) continue;
    if (!r.expiresAt || Date.parse(r.expiresAt) <= now) continue;
    if ((o.excludeEntryIds ?? []).includes(r.id)) continue;
    if (o.excludeOfferGroupId && r.offerGroupId === o.excludeOfferGroupId)
      continue;
    const key = r.offerGroupId ?? `entry-${r.id}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const rows of Array.from(groups.values())) {
    const lead = rows[0];
    const people = lead.slot?.count ?? rows.length;
    out.push({
      kind: "offer",
      start: Date.parse(lead.startsAt),
      end: Date.parse(lead.startsAt) + lead.durationMinutes * MIN,
      entryId: lead.id,
      offerGroupId: lead.offerGroupId ?? undefined,
      clientId: people > 1 ? undefined : lead.clientId,
      clientName:
        people > 1
          ? `${people} people`
          : (lead.clientName ?? lead.name ?? null),
      expiresAt: lead.expiresAt,
    });
  }
  return out.filter(r => Number.isFinite(r.start) && r.end > r.start);
}

/** Whether any working day is set: with none, nothing is inside the artist's hours. */
export function hasWorkingDays(workSchedule: unknown, timeZone: string) {
  let key = dayKeyOf(Date.now(), timeZone);
  for (let i = 0; i < 7; i++, key = addDays(key, 1))
    if (dayHours(workSchedule, timeZone, key).opensAt !== null) return true;
  return false;
}

/** The starts of one length inside the artist's hours, on the grid, clear of `busy`. */
export function startsBetween(
  c: TwinContext,
  busy: PracticeBusy[],
  from: number,
  to: number,
  minutes: number,
  o: {
    step?: number;
    leadMinutes?: number;
    perDay?: number;
    limit?: number;
    now?: number;
  } = {}
) {
  const timeZone = zoneOf(c);
  const ctx = {
    workSchedule: c.settings?.workSchedule,
    timeZone,
    now: o.now ?? Date.now(),
    busy: busy.map((r, i) => ({ id: i, start: r.start, end: r.end })),
  };
  const out: { start: number; end: number }[] = [];
  const limit = o.limit ?? Infinity;
  const last = dayKeyOf(to - 1, timeZone);
  for (
    let key = dayKeyOf(from, timeZone);
    key <= last && out.length < limit;
    key = addDays(key, 1)
  ) {
    let taken = 0;
    for (const slot of daySlots(ctx, key, Math.round(minutes), {
      step: o.step ?? 30,
      leadMinutes: o.leadMinutes ?? 0,
    })) {
      if (taken >= (o.perDay ?? Infinity) || out.length >= limit) break;
      if (slot.start < from || slot.start >= to) continue;
      out.push({ start: slot.start, end: slot.end });
      taken++;
    }
  }
  return out;
}

const busyOut = (r: PracticeBusy) => ({
  kind: r.kind,
  start: iso(r.start),
  end: iso(r.end),
  appointmentId: r.appointmentId ?? null,
  planId: r.planId ?? null,
  entryId: r.entryId ?? null,
  offerGroupId: r.offerGroupId ?? null,
  clientId: r.clientId ?? null,
  clientName: r.clientName ?? null,
  expiresAt: r.expiresAt ?? null,
});

/** appointments.freeSlots reads at most 56 days; a daylight-saving change can add an hour. */
const FREE_SLOTS_MAX_MS = 56 * DAY + HOUR;

/** appointments.freeSlots for the practice diary, with the artist's own "Taken: <client>" names. */
export function freeSlots(
  s: PracticeState,
  c: TwinContext,
  input: any,
  now = Date.now()
) {
  const from = instantMs(input?.from ?? "");
  const to = instantMs(input?.to ?? "");
  const minutes = Number(input?.minutes);
  if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from))
    refuse("BAD_REQUEST", "Choose an end after the start.");
  if (to - from > FREE_SLOTS_MAX_MS)
    refuse("BAD_REQUEST", "Ask for 56 days or fewer at a time.");
  if (!Number.isInteger(minutes) || minutes < 15 || minutes > 1440)
    refuse("BAD_REQUEST", "Choose a length from 15 minutes to a day.");
  // as busyTime.freeStarts: with no working day there is nothing to offer, and the screens say so
  if (!hasWorkingDays(c.settings?.workSchedule, zoneOf(c)))
    refuse("PRECONDITION_FAILED", "Set your working hours first");
  const step = [15, 30, 60].includes(input?.step) ? input.step : 30;
  const busy = practiceBusy(s, c, {
    excludeAppointmentId: input?.excludeAppointmentId,
    excludePlanIds: input?.excludePlanId ? [input.excludePlanId] : [],
    now,
  });
  const slots = startsBetween(c, busy, from, to, minutes, {
    step,
    leadMinutes: 60,
    now,
  });
  return {
    timeZone: zoneOf(c),
    slots: slots.map(x => ({ start: iso(x.start), end: iso(x.end) })),
    busy: busy
      .filter(r => r.start < to + minutes * MIN && r.end > from)
      .sort((a, b) => a.start - b.start)
      .map(busyOut),
  };
}

/** booking.publicOpenings: null unless the practice page takes requests and shows its openings. */
export function publicOpenings(
  s: PracticeState,
  c: TwinContext,
  input: any,
  now = Date.now()
) {
  const b = s.sandbox ?? {};
  const own = normalisePublicSlug(
    String(b.funnel?.publicSlug ?? "practice-artist")
  );
  if (normalisePublicSlug(String(input?.slug ?? "")) !== own) return null;
  const taking =
    Number(b.funnel?.funnelEnabled ?? c.settings?.funnelEnabled ?? 1) === 1;
  if (!taking || Number(c.settings?.publicOpenings ?? 0) !== 1) return null;
  const timeZone = zoneOf(c);
  if (!hasWorkingDays(c.settings?.workSchedule, timeZone)) return null;
  const days = Math.min(
    OPENING_DAYS,
    Math.max(1, Math.floor(Number(input?.days) || OPENING_DAYS))
  );
  const services = openingServices(c.settings?.services).slice(0, 12);
  const busy = practiceBusy(s, c, { now });
  const startsOf = (minutes: number, perDay: number, limit?: number) =>
    startsBetween(c, busy, now, now + days * DAY, minutes, {
      leadMinutes: OPENING_LEAD_MINUTES,
      perDay,
      limit,
      now,
    }).map(x => iso(x.start));
  const result: {
    timeZone: string;
    services: {
      serviceName: string;
      minutes: number;
      nextOpening: string | null;
    }[];
    starts?: string[];
  } = {
    timeZone,
    services: services.map(service => ({
      serviceName: service.serviceName,
      minutes: service.minutes,
      nextOpening: startsOf(service.minutes, 1, 1)[0] ?? null,
    })),
  };
  if (input?.serviceName !== undefined) {
    const service = services.find(
      x => x.serviceName === String(input.serviceName).trim()
    );
    result.starts = service
      ? startsOf(service.minutes, OPENING_STARTS_PER_DAY)
      : [];
  }
  return result;
}

/* ------------------------------------------------------------------ Client asks to move */

/** The artist's notice in hours: their saved choice, else 72. */
const noticeHours = (c: TwinContext) => {
  const v = c.settings?.rescheduleNoticePeriodHours;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 72;
};

/** Most asks about one sitting in a day, and the wait after a decline. */
const ASKS_PER_DAY = 3;
const DECLINE_COOLDOWN = 60 * MIN;
const ASK_LEAD = 60 * MIN;
const FREE_DAYS_MAX = 56;

const sittingOf = (c: TwinContext, id: unknown) =>
  c.sessions.find(a => a.id === Number(id));

/** Why the sitting cannot be asked about, or null. */
function askRefusal(
  s: PracticeState,
  c: TwinContext,
  sitting: any,
  now: number
): string | null {
  const hours = noticeHours(c);
  if (!isBooked(s) || sitting.status !== "confirmed") return WORDS.notConfirmed;
  const start = Date.parse(sitting.startsAt);
  if (start - now < hours * HOUR) return WORDS.noticeRefusal(hours);
  if (start <= now) return WORDS.started;
  return null;
}

function askLimitRefusal(s: PracticeState, sitting: any, now: number) {
  const asks = ((s.sandbox?.moves ?? []) as any[]).filter(
    m => m.appointmentId === sitting.id && m.initiator === "client"
  );
  if (
    asks.filter(m => Date.parse(m.createdAt) > now - DAY).length >= ASKS_PER_DAY
  )
    return WORDS.askLimit;
  return asks.some(
    m =>
      m.status === "declined" &&
      m.resolvedAt &&
      Date.parse(m.resolvedAt) > now - DECLINE_COOLDOWN
  )
    ? WORDS.askLimit
    : null;
}

const pendingWords = (m: any) =>
  m.initiator === "client" ? WORDS.ownPending : WORDS.artistPending;

/** reschedules.freeStarts for the practice client's sitting: start times only. */
export function freeStarts(
  s: PracticeState,
  c: TwinContext,
  input: any,
  now = Date.now()
) {
  const sitting = sittingOf(c, input?.appointmentId);
  if (!sitting) refuse("FORBIDDEN", "This sitting is not yours.");
  const timeZone = zoneOf(c);
  const hours = noticeHours(c);
  const out = (reason: string | null, starts: string[] = []) => ({
    timeZone,
    canAsk: !reason,
    reason,
    noticeHours: hours,
    starts,
  });
  const refusal = askRefusal(s, c, sitting, now);
  if (refusal) return out(refusal);
  const pending = liveMoves(s, c, now).find(
    m => m.appointmentId === sitting.id
  );
  if (pending) return out(pendingWords(pending));
  const limited = askLimitRefusal(s, sitting, now);
  if (limited) return out(limited);
  if (!hasWorkingDays(c.settings?.workSchedule, timeZone))
    return out(WORDS.noHours);
  const days = Math.min(
    FREE_DAYS_MAX,
    Math.max(1, Math.round(Number(input?.days) || 28))
  );
  const from = now + ASK_LEAD;
  const oldStart = Date.parse(sitting.startsAt);
  const minutes = Math.round((Date.parse(sitting.endsAt) - oldStart) / MIN);
  const busy = practiceBusy(s, c, { excludeAppointmentId: sitting.id, now });
  return out(
    null,
    startsBetween(c, busy, from, from + days * DAY, minutes, {
      leadMinutes: 60,
      limit: 400,
      now,
    })
      .filter(x => x.start !== oldStart)
      .map(x => iso(x.start))
  );
}

/** reschedules.ask: the practice client asks to move their sitting. The artist answers in Move. */
export function askToMove(
  s: PracticeState,
  c: TwinContext,
  raw: any,
  now = Date.now()
) {
  const start = Date.parse(String(raw?.startsAt ?? ""));
  if (
    !Number.isFinite(start) ||
    !/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(String(raw?.startsAt ?? ""))
  )
    refuse("BAD_REQUEST", "Choose a time to move to.");
  const sitting = sittingOf(c, raw?.appointmentId);
  if (!sitting) refuse("FORBIDDEN", "This sitting is not yours.");
  const refusal = askRefusal(s, c, sitting, now);
  if (refusal) refuse("CONFLICT", refusal);
  const oldStart = Date.parse(sitting.startsAt);
  const end = start + (Date.parse(sitting.endsAt) - oldStart);
  const pending = liveMoves(s, c, now).find(
    m => m.appointmentId === sitting.id
  );
  if (pending) {
    // the same ask sent twice is the one already waiting
    if (
      pending.initiator === "client" &&
      Date.parse(pending.startsAt) === start
    )
      return {
        requestId: pending.id,
        status: "pending" as const,
        expiresAt: pending.expiresAt,
      };
    refuse("CONFLICT", pendingWords(pending));
  }
  const limited = askLimitRefusal(s, sitting, now);
  if (limited) refuse("CONFLICT", limited);
  if (start === oldStart)
    refuse("CONFLICT", "Your sitting is already at that time. Choose another.");
  if (start < now + ASK_LEAD)
    refuse("CONFLICT", "Choose a time at least an hour from now.");
  if (start >= now + ASK_LEAD + FREE_DAYS_MAX * DAY)
    refuse("CONFLICT", WORDS.tooFar);
  const timeZone = zoneOf(c);
  if (!hasWorkingDays(c.settings?.workSchedule, timeZone))
    refuse("CONFLICT", WORDS.noHours);
  if (
    unconfirmedOutsideHours(c.settings?.workSchedule, timeZone, [
      { start: new Date(start), end: new Date(end) },
    ]).length
  )
    refuse("PRECONDITION_FAILED", WORDS.outsideHours);
  const busy = practiceBusy(s, c, { excludeAppointmentId: sitting.id, now });
  const offered = startsBetween(
    c,
    busy,
    start,
    start + MIN,
    (end - start) / MIN,
    {
      leadMinutes: 60,
      now,
    }
  );
  if (!offered.some(x => x.start === start))
    refuse("CONFLICT", WORDS.timeTaken);
  const b = (s.sandbox ??= {});
  const moves = (b.moves ?? []) as any[];
  const move = {
    id: 100 + moves.length + 1,
    appointmentId: sitting.id,
    initiator: "client",
    status: "pending",
    startsAt: iso(start),
    endsAt: iso(end),
    oldStart: sitting.startsAt,
    oldEnd: sitting.endsAt,
    sessionIndex: sitting.sessionIndex,
    timeZone: sitting.timeZone ?? timeZone,
    createdAt: iso(now),
    expiresAt: iso(
      Math.min(now + RESCHEDULE_HOLD_HOURS * HOUR, start, oldStart)
    ),
    resolvedAt: null,
  };
  b.moves = [...moves, move];
  s.messages.push({
    from: "Client",
    text: `${s.client.name.split(/\s+/)[0]} asked to move sitting ${move.sessionIndex} from ${formatWhen(oldStart, move.timeZone)} to ${formatWhen(start, move.timeZone)}. The sitting stays as it is unless the artist agrees.`,
  });
  b.messageDetails ??= {};
  b.messageDetails[s.messages.length - 1] = {
    messageType: "system",
    metadata: {
      type: "reschedule_request",
      requestId: move.id,
      initiator: "client",
    },
  };
  preview(s, "Push preview · Move request.");
  return {
    requestId: move.id,
    status: "pending" as const,
    expiresAt: move.expiresAt,
  };
}

/** reschedules.list: the live requests on practice sittings, for Home's Needs you. */
export function listMoves(s: PracticeState, c: TwinContext, now = Date.now()) {
  return liveMoves(s, c, now)
    .map(m => ({
      id: m.id,
      appointmentId: m.appointmentId,
      conversationId: 1,
      initiator: m.initiator as "artist" | "client",
      startsAt: m.startsAt,
      endsAt: m.endsAt,
      expiresAt: m.expiresAt,
      oldStartsAt: m.oldStart ? new Date(m.oldStart).toISOString() : null,
      timeZone: m.timeZone ?? null,
      sessionIndex: m.sessionIndex ?? null,
      isClient: false,
      otherName: s.client.name,
    }))
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
}

/** reschedules.get for a client's ask: the artist agrees or declines. */
export function getMove(s: PracticeState, id: number, now = Date.now()) {
  const m = ((s.sandbox?.moves ?? []) as any[]).find(x => x.id === id);
  if (!m) return null;
  return {
    id: m.id,
    status:
      m.status === "pending" && Date.parse(m.expiresAt) <= now
        ? "expired"
        : m.status,
    expiresAt: m.expiresAt,
    isClient: false,
    initiator: "client" as const,
    canAnswer: true,
    canWithdraw: false,
    terms: {
      kind: "client_ask",
      oldStart: m.oldStart,
      oldEnd: m.oldEnd,
      newStart: m.startsAt,
      newEnd: m.endsAt,
      timeZone: m.timeZone,
      sessionIndex: m.sessionIndex,
      itemId: null,
      oldEstimateCents: 0,
      estimateCents: 0,
      paidCents: 0,
      remainingCents: 0,
      removedDiscountCents: 0,
    },
  };
}

/**
 * reschedules.resolve as the artist: agree to or decline a client's ask, or withdraw the artist's own
 * proposal (request 1). Answering a closed request hands back its status, so a retry changes nothing.
 */
export function resolveMove(
  s: PracticeState,
  c: TwinContext,
  raw: any,
  now = Date.now()
) {
  const id = Number(raw?.id);
  const action = z.enum(["accept", "decline", "withdraw"]).parse(raw?.action);
  const b = (s.sandbox ??= {});
  if (id === 1) {
    // the artist's own proposal: only the artist may withdraw it; the client answers it
    if (action !== "withdraw") refuse("FORBIDDEN", "Not yours to answer.");
    if (s.booking.status !== "change awaiting client approval")
      return { status: "withdrawn" };
    closeProposal(s, "withdrawn");
    threadLine(
      s,
      "Reschedule request closed. The original booking remains unchanged."
    );
    return { status: "withdrawn" };
  }
  const moves = (b.moves ?? []) as any[];
  const m = moves.find(x => x.id === id);
  if (!m || action === "withdraw") refuse("FORBIDDEN", "Not yours to answer.");
  if (m.status !== "pending") return { status: m.status };
  const set = (patch: any) => {
    b.moves = moves.map(x => (x.id === id ? { ...x, ...patch } : x));
  };
  if (Date.parse(m.expiresAt) <= now) {
    set({ status: "expired", resolvedAt: iso(now) });
    return { status: "expired" };
  }
  const sitting = sittingOf(c, m.appointmentId);
  const start = Date.parse(m.startsAt);
  const end = Date.parse(m.endsAt);
  if (action === "accept") {
    if (
      !sitting ||
      !isBooked(s) ||
      sitting.status !== "confirmed" ||
      Date.parse(sitting.startsAt) !== Date.parse(m.oldStart) ||
      Date.parse(sitting.endsAt) !== Date.parse(m.oldEnd)
    )
      refuse(
        "CONFLICT",
        "This sitting changed after the request was sent, so it can no longer be agreed here. Decline it and message your client."
      );
    if (Date.parse(sitting.startsAt) <= now)
      refuse(
        "CONFLICT",
        "This sitting has already started, so it can no longer be moved here. Decline it and message your client."
      );
    if (start <= now) refuse("CONFLICT", "The asked-for time has passed.");
    const clash = practiceBusy(s, c, {
      excludeAppointmentId: sitting.id,
      now,
    }).some(r => r.kind !== "hold" && r.start < end && r.end > start);
    if (clash) refuse("CONFLICT", "This time is no longer available.");
    moveSitting(s, sitting, start, end);
  }
  const status =
    action === "accept"
      ? "accepted"
      : action === "decline"
        ? "declined"
        : action;
  set({ status, resolvedAt: iso(now) });
  const when = formatWhen(start, m.timeZone);
  const text =
    action === "accept"
      ? `Move agreed. Sitting ${m.sessionIndex || 1} is now ${when}. Payments and the price are unchanged.`
      : `Sitting ${m.sessionIndex || 1} stays as it is. The request to move to ${when} was declined.`;
  threadLine(s, text, { type: "reschedule_update", requestId: id, status });
  preview(
    s,
    `Push preview · ${action === "accept" ? "Sitting moved" : "Move request closed"}.`
  );
  return { status };
}

/** Moves one practice sitting to a new time, keeping its plan item and booking day in step. */
export function moveSitting(
  s: PracticeState,
  sitting: any,
  start: number,
  end: number
) {
  const b = (s.sandbox ??= {});
  b.sittingTimes = {
    ...b.sittingTimes,
    [sitting.id]: { startsAt: iso(start), endsAt: iso(end) },
  };
  s.booking.dates[sitting.id - 1] = new Intl.DateTimeFormat("en-CA", {
    timeZone: sitting.timeZone ?? "Australia/Brisbane",
  }).format(new Date(start));
  // the sitting's own quote moves with it; a quote waiting beside it keeps its dates
  const plan = b.plans?.[0];
  const item =
    plan && !b.quote && plan.id === sitting.sessionPlanId
      ? plan.items?.[sitting.sessionIndex - 1]
      : null;
  if (item) {
    item.startsAt = iso(start);
    item.endsAt = iso(end);
  }
}

/** Ends the artist's own proposal; the sitting keeps the time and price it has now. */
export function closeProposal(
  s: PracticeState,
  status: "accepted" | "declined" | "withdrawn"
) {
  const b = (s.sandbox ??= {});
  if (b.proposal) b.proposal = { ...b.proposal, status };
  delete s.booking.proposedDate;
  delete s.booking.proposedPrice;
  s.booking.status = "confirmed";
  settleBooking(s);
}

/** The client accepts the artist's proposal: the new time and the agreed price, on that sitting only. */
export function acceptProposal(
  s: PracticeState,
  c: Pick<TwinContext, "sessions">
) {
  const b = (s.sandbox ??= {});
  const proposal = b.proposal;
  const sitting = c.sessions.find(a => a.id === proposal?.appointmentId);
  if (!sitting || proposal.status !== "pending")
    refuse("CONFLICT", "Request a reschedule first.");
  if (Date.parse(proposal.expiresAt) <= Date.now())
    refuse("CONFLICT", "This reschedule request has expired.");
  if (proposal.terms.estimateCents !== sitting.estimateCents)
    setSittingPrice(s, sitting.id, proposal.terms.estimateCents);
  moveSitting(
    s,
    sitting,
    Date.parse(proposal.terms.newStart),
    Date.parse(proposal.terms.newEnd)
  );
  closeProposal(s, "accepted");
}

/** Closes the waiting client asks on a sitting, quietly; returns how many. */
export function closeMoves(
  s: PracticeState,
  appointmentId: number,
  now = Date.now()
) {
  const b = s.sandbox ?? {};
  let closed = 0;
  b.moves = ((b.moves ?? []) as any[]).map(m => {
    if (m.appointmentId !== appointmentId || m.status !== "pending") return m;
    closed++;
    return { ...m, status: "withdrawn", resolvedAt: iso(now) };
  });
  return closed;
}

/* ------------------------------------------------------------------ Sittings */

/** A sitting's own status, kept apart from the practice booking's status. */
export function setSittingStatus(
  s: PracticeState,
  id: number,
  status: "cancelled" | "no-show"
) {
  const b = (s.sandbox ??= {});
  b.sittingStatus = { ...b.sittingStatus, [id]: status };
}

/** The refusal a cancel gives for a sitting, or null. */
export function cancelRefusal(sitting: any): string | null {
  if (sitting.status === "cancelled") return WORDS.alreadyCancelled;
  if (sitting.status === "completed") return WORDS.finished;
  if (sitting.status === "no-show") return WORDS.noShowCancel;
  if (!["confirmed", "pending"].includes(sitting.status))
    return "This sitting cannot be cancelled.";
  if (Number(sitting.clientArrived ?? 0) === 1) return WORDS.underWay;
  return null;
}

/** "A$150.00", or "150.00 NZD" for another currency. */
export const refundMoney = (cents: number, currency: string) =>
  currency.toLowerCase() === "aud"
    ? `A$${(cents / 100).toFixed(2)}`
    : `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`;

/**
 * Marks sittings cancelled and settles the booking: when nothing is left going ahead, the practice
 * booking itself is cancelled, as it was before sittings were cancelled one by one.
 */
export function cancelSittings(
  s: PracticeState,
  c: TwinContext,
  ids: number[],
  reason: string | null,
  now = Date.now()
) {
  const b = (s.sandbox ??= {});
  let movesClosed = 0;
  for (const id of ids) {
    setSittingStatus(s, id, "cancelled");
    movesClosed += closeMoves(s, id, now);
  }
  if (reason)
    b.cancelReasons = Object.fromEntries([
      ...Object.entries(b.cancelReasons ?? {}),
      ...ids.map(id => [id, reason]),
    ]);
  b.cancelledAt = iso(now);
  // a cancelled sitting's links close with it, and the artist's own proposal for it ends
  for (const id of ids) closeRequests(s, id);
  if (
    b.proposal?.status === "pending" &&
    ids.includes(b.proposal.appointmentId)
  )
    closeProposal(s, "withdrawn");
  settleBooking(s);
  return movesClosed;
}

export const cleanReason = (reason: unknown) => {
  const text = String(reason ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, 120) : null;
};

/** appointments.cancelProjectSessions: the booked sittings from one onwards, told once. */
export function cancelProject(
  s: PracticeState,
  c: TwinContext,
  raw: any,
  now = Date.now()
) {
  const planId = Number(raw?.sessionPlanId);
  const rows = c.sessions.filter(a => a.sessionPlanId === planId);
  if (!rows.length || !isBooked(s))
    refuse(
      "NOT_FOUND",
      "There are no booked sittings left to cancel in this project."
    );
  let from: any = null;
  if (raw?.fromAppointmentId != null) {
    from = rows.find(a => a.id === Number(raw.fromAppointmentId)) ?? null;
    if (!from) refuse("NOT_FOUND", "That sitting is not part of this project.");
  }
  const live = (a: any) =>
    ["confirmed", "pending"].includes(a.status) &&
    Number(a.clientArrived ?? 0) !== 1;
  const at = (a: any) => Date.parse(a.startsAt);
  const floor = from ? Math.max(at(from), now) : now;
  const targets = rows
    .filter(a => live(a) && ((from && a.id === from.id) || at(a) >= floor))
    .sort((x, y) => at(x) - at(y) || x.id - y.id);
  if (!targets.length)
    refuse(
      "NOT_FOUND",
      "There are no booked sittings left to cancel in this project."
    );
  const ids = targets.map(a => a.id);
  const closed = cancelSittings(s, c, ids, cleanReason(raw?.reason), now);
  const first = targets[0];
  const when = formatWhen(first.startsAt, first.timeZone);
  const day = formatWhen(first.startsAt, first.timeZone, "day");
  const line =
    ids.length === 1
      ? `${first.title?.trim() || "Sitting"} on ${when} has been cancelled.`
      : `${ids.length} sittings cancelled, from ${day}.`;
  threadLine(
    s,
    closed
      ? `${line} ${closed === 1 ? "The move request is closed." : "The move requests are closed."}`
      : line,
    {
      type: "appointment_cancelled",
      appointmentIds: ids,
      sessionPlanId: planId,
    }
  );
  preview(
    s,
    `Push preview · ${ids.length === 1 ? "Sitting cancelled" : "Sittings cancelled"}.`
  );
  return {
    success: true,
    cancelledCount: ids.length,
    appointmentIds: ids,
    notified: true,
  };
}

/**
 * appointments.update with status no-show: only on its own, once the sitting has started, never for a
 * client who checked in. Already marked hands it back unchanged. tellClient writes the thread line.
 */
export function markNoShow(
  s: PracticeState,
  c: TwinContext,
  raw: any,
  now = Date.now()
) {
  const { id, tellClient } = raw ?? {};
  const others = Object.entries(raw ?? {}).filter(
    ([key, value]) =>
      !["id", "status", "tellClient", "confirmedOutsideHours"].includes(key) &&
      value !== undefined
  );
  if (others.length) refuse("BAD_REQUEST", WORDS.noShowAlone);
  const sitting = sittingOf(c, id);
  if (!sitting) refuse("NOT_FOUND", "Sitting not found.");
  if (sitting.status === "no-show") return { ...sitting, changed: false };
  if (sitting.status === "cancelled") refuse("CONFLICT", WORDS.noShowCancelled);
  if (sitting.status === "completed") refuse("CONFLICT", WORDS.noShowFinished);
  if (!isBooked(s) || sitting.status !== "confirmed")
    refuse("CONFLICT", WORDS.noShowUnbooked);
  if (Number(sitting.clientArrived ?? 0) === 1)
    refuse("CONFLICT", WORDS.noShowUnderWay);
  if (Date.parse(sitting.startsAt) > now)
    refuse("BAD_REQUEST", WORDS.noShowTooSoon);
  setSittingStatus(s, sitting.id, "no-show");
  const closed = closeMoves(s, sitting.id, now);
  // nothing is left to pay on a sitting that did not happen: its link closes
  closeRequests(s, sitting.id);
  settleBooking(s);
  if (tellClient === true) {
    const line = noShowLine(
      noShowKept(sitting.paidCents, sitting.depositCents)
    );
    threadLine(s, closed ? `${line} The move request is closed.` : line, {
      type: "appointment_no_show",
      appointmentId: sitting.id,
    });
    preview(s, "Push preview · Marked as a no-show.");
  }
  return { ...sitting, status: "no-show", changed: true };
}

/** The arrival rule: a booked sitting, on its own day in its zone. */
export function arrivalRefusal(
  s: PracticeState,
  sitting: any,
  now = Date.now()
) {
  if (Number(sitting.clientArrived ?? 0) === 1) return null;
  if (!isBooked(s) || sitting.status !== "confirmed")
    return WORDS.checkInBooked;
  const zone = getBusinessTimezone(sitting.timeZone || undefined);
  if (dayKeyOf(now, zone) !== dayKeyOf(Date.parse(sitting.startsAt), zone))
    return WORDS.checkInDay;
  return null;
}

/* ------------------------------------------------------------------ Money */

/** A sitting's new price in cents, refused as server/domain/paymentState.revisedBookingPrice does. */
export function revisedPrice(dollars: unknown, paidCents: number) {
  const cents = Math.round(Number(dollars) * 100);
  if (
    typeof dollars !== "number" ||
    !Number.isSafeInteger(cents) ||
    cents < 0 ||
    cents > 2147483647
  )
    refuse("BAD_REQUEST", "Enter a valid session price.");
  if (cents < paidCents)
    refuse(
      "BAD_REQUEST",
      "The price cannot be less than the payment already received. Handle any refund before reducing it."
    );
  return cents;
}
/** The payment card the server posts in the conversation with every link it sends. */
export function paymentCard(
  s: PracticeState,
  sitting: Pick<PracticeSession, "id" | "title" | "startsAt" | "timeZone">,
  requestId: number,
  amountCents: number
) {
  threadLine(
    s,
    `Payment request: ${cardTotalWords(amountCents)}, to pay the balance for ${sitting.title || "your sitting"} by card.`,
    {
      type: "payment_request",
      amountCents,
      bookingId: sitting.id,
      requestId,
      sittingTitle: sitting.title || "Final balance",
      sittingDate: formatWhen(sitting.startsAt, sitting.timeZone, "day"),
      sittingTime: formatWhen(sitting.startsAt, sitting.timeZone, "time"),
    }
  );
}
/** Sends one link for a sitting, for 48 hours, and posts its card. A link that had lapsed is closed. */
export function sendLink(
  s: PracticeState,
  sitting: Parameters<typeof paymentCard>[1],
  amountCents: number,
  now = Date.now()
) {
  const before = paymentRequests(s).map(r =>
    r.appointmentId === sitting.id && r.status === "pending"
      ? { ...r, status: "expired" as const }
      : r
  );
  const id = Math.max(0, ...before.map(r => r.id)) + 1;
  setRequests(s, [
    ...before,
    {
      id,
      appointmentId: sitting.id,
      amountCents,
      status: "pending",
      firstSentAt: iso(now),
      sentAt: iso(now),
      sendCount: 1,
      expiresAt: iso(now + LINK_LIFE_MS),
    },
  ]);
  paymentCard(s, sitting, id, amountCents);
  settleBooking(s);
  return id;
}

/** dashboard.recordManualPayment: cash or a bank transfer against one sitting, never past its balance. */
export function recordManualPayment(
  s: PracticeState,
  c: TwinContext,
  raw: any,
  ledger: any[],
  now = Date.now()
) {
  const v = z
    .object({
      appointmentId: z.number(),
      amountCents: z.number().int().min(1),
      paymentMethod: z.enum(["cash", "bank"]),
    })
    .parse(raw);
  const sitting = sittingOf(c, v.appointmentId);
  if (!sitting) refuse("NOT_FOUND", "Appointment not found");
  if (sitting.status === "cancelled")
    refuse("CONFLICT", WORDS.sittingCancelled);
  const remaining = sitting.estimateCents - sitting.paidCents;
  if (v.amountCents > remaining) refuse("CONFLICT", WORDS.overpaid);
  const b = (s.sandbox ??= {});
  // as the server: cash closes the link sent for this sitting, paid in full or not, and leaves the
  // sitting as it was before the link went (finished only if it was finished)
  const closedPaymentLinks = closeRequests(s, sitting.id);
  addSittingMoney(s, sitting.id, v.amountCents);
  settleBooking(s);
  const id = Math.max(0, ...ledger.map(e => Number(e.id) || 0)) + 1;
  b.ledger = [
    ...ledger,
    {
      id,
      type: "balance",
      amountCents: v.amountCents,
      currency: "aud",
      clientName: s.client.name,
      clientId: PRACTICE_CLIENT,
      appointmentId: sitting.id,
      bookingId: sitting.id,
      bookingIds: [sitting.id],
      sessionIndex: sitting.sessionIndex,
      projectName: sitting.projectName,
      stripePaymentId: `manual_${now}`,
      platformFeeCents: 0,
      artistFeeCents: 0,
      netCents: v.amountCents,
      payoutStatus: "pending",
      paymentMethod: v.paymentMethod,
      tier: c.settings?.subscriptionTier ?? "free",
      createdAt: iso(now),
      refundedCents: 0,
      refundable: false,
      metadata: null,
      originalLedgerId: null,
      stripePayoutId: null,
      payoutArrivalDate: null,
      payoutPaidAt: null,
      isSupplyPurchase: false,
    },
  ];
  const newPaid = sitting.paidCents + v.amountCents;
  const left = Math.max(0, sitting.estimateCents - newPaid);
  return {
    success: true,
    newPaidCents: newPaid,
    remainingCents: left,
    isFullyPaid: left <= 0,
    closedPaymentLinks,
  };
}

/** billing.changeArtistPlan: Free ends Pro at the period's end; Pro keeps it, or asks for checkout. */
export function changeArtistPlan(s: PracticeState, raw: any, now = Date.now()) {
  const to = z.enum(["free", "pro"]).parse(raw?.to);
  const b = (s.sandbox ??= {});
  if (b.studio?.subscriptionStatus === "active")
    refuse("CONFLICT", WORDS.studioPro);
  if (b.subscription !== "pro") {
    if (to === "pro") return { checkout: true as const };
    refuse("CONFLICT", WORDS.alreadyFree);
  }
  b.subscriptionPeriodEnd ??= iso(now + 30 * DAY);
  if (to === "free") {
    b.subscriptionCancelling = true;
    return {
      tier: "pro" as const,
      endsAt: b.subscriptionPeriodEnd as string,
      cancelAtPeriodEnd: true,
    };
  }
  b.subscriptionCancelling = false;
  return {
    tier: "pro" as const,
    endsAt: b.subscriptionPeriodEnd as string,
    cancelAtPeriodEnd: false,
  };
}

/* ------------------------------------------------------------------ People */

const TAG_CAP = 20;

/** clientProfile.setClientTag: the artist's private tags, never shown to the client. */
export function setClientTag(s: PracticeState, c: TwinContext, raw: any) {
  const v = z
    .object({
      clientId: z.string().min(1).max(64),
      tag: z
        .string()
        .trim()
        .transform(tag => tag.replace(/\s+/g, " "))
        .pipe(z.string().min(1, "Add a tag").max(40, "Keep tags short")),
      on: z.boolean(),
    })
    .parse(raw);
  if (!c.clients.some(p => p.id === v.clientId))
    refuse("NOT_FOUND", WORDS.notInList);
  // compared as the table's collation compares them: case and accents aside
  const same = (a: string, b: string) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }) === 0;
  const b = (s.sandbox ??= {});
  const tags: string[] = b.tags?.[v.clientId] ?? [];
  const found = tags.some(t => same(t, v.tag));
  if (v.on && !found && tags.length >= TAG_CAP)
    refuse(
      "BAD_REQUEST",
      `A client can have up to ${TAG_CAP} tags. Remove one first.`
    );
  const next = (
    v.on ? (found ? tags : [...tags, v.tag]) : tags.filter(t => !same(t, v.tag))
  ).sort((x, y) => x.localeCompare(y));
  b.tags = { ...b.tags, [v.clientId]: next };
  return { tags: next };
}

export const tagsOf = (s: PracticeState, clientId: string): string[] =>
  s.sandbox?.tags?.[clientId] ?? [];

const nameKey = (name: string) =>
  name.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * conversations.createClient. Name required; email kept lower-case; with checkDuplicates (the Flow
 * sheet) someone already in the artist's people by name or phone is handed back instead of a twin,
 * unless allowDuplicate. Without it, the old shape is unchanged.
 */
export function createClient(
  s: PracticeState,
  c: TwinContext,
  raw: any,
  now = Date.now()
) {
  const v = z
    .object({
      name: z.string().trim().min(1, "Add a name").max(120),
      email: z
        .string()
        .trim()
        .toLowerCase()
        .max(320)
        .optional()
        .nullable()
        .transform(e => (e ? e : null))
        .pipe(z.string().email().nullable()),
      phone: z
        .string()
        .trim()
        .max(20)
        .optional()
        .nullable()
        .transform(p => (p ? p : null)),
      checkDuplicates: z.boolean().default(false),
      allowDuplicate: z.boolean().default(false),
    })
    .parse(raw ?? {});
  const people = c.clients;
  if (v.checkDuplicates && !v.allowDuplicate) {
    const phone = v.phone ? normalPhone(v.phone) : null;
    const found = people.find(
      p =>
        nameKey(String(p.name ?? "")) === nameKey(v.name) ||
        (!!phone && !!p.phone && normalPhone(String(p.phone)) === phone)
    );
    if (found)
      return {
        duplicateOf: {
          clientId: found.id,
          name: found.name,
          conversationId: conversationIdOf(c, found.id),
        },
      };
  }
  const b = (s.sandbox ??= {});
  // one past every number handed out before, so a removal never frees an id for someone else
  const seq = Math.max(
    people.length,
    Number(b.nextClientSeq) || 0,
    ...people.map(p => addedSeq(p.id) + 1).filter(Number.isFinite)
  );
  b.nextClientSeq = seq + 1;
  const id = `client_practice_${seq}`;
  const conversationId = ADDED_CONVERSATIONS + seq;
  const client = {
    id,
    name: v.name,
    role: "client",
    email: v.email,
    phone: v.phone,
    bookings: 0,
    lifetimePaid: 0,
    inactiveDays: 0,
    addedAt: iso(now),
    conversationId,
  };
  b.clients = [...people, client];
  return {
    id: conversationId,
    artistId: c.artist?.id,
    clientId: id,
  };
}

/** Someone added here: client_practice_<n>, numbered once and never reused. */
const addedSeq = (clientId: unknown) =>
  Number(/^client_practice_(\d+)$/.exec(String(clientId))?.[1] ?? NaN);

/** People added here talk in conversations 1000 and up, clear of the sample people's 100 and up. */
const ADDED_CONVERSATIONS = 1000;

/**
 * Each practice person's conversation: Alex's is 1; someone added here keeps the one stored when they
 * were added (or the one their number gives), so removing someone else never moves it; the sample
 * people, who cannot be removed, are 100 and up by their place in the list.
 */
export function conversationIdOf(
  c: Pick<TwinContext, "clients">,
  clientId: string
) {
  if (clientId === PRACTICE_CLIENT) return 1;
  const index = c.clients.findIndex(p => p.id === clientId);
  const stored = Number(c.clients[index]?.conversationId);
  if (Number.isInteger(stored) && stored > 0) return stored;
  const added = addedSeq(clientId);
  if (Number.isFinite(added)) return ADDED_CONVERSATIONS + added;
  const tour = Number(/^practice-client-(\d+)$/.exec(clientId)?.[1] ?? NaN);
  return 100 + (Number.isFinite(tour) ? tour : index);
}

/** conversations.removeClient: only someone just added here, untouched, within a day. */
export function removeClient(
  s: PracticeState,
  c: TwinContext,
  raw: any,
  now = Date.now()
) {
  const clientId = String(raw?.clientId ?? "");
  const person = c.clients.find(p => p.id === clientId);
  if (
    !person ||
    !clientId.startsWith("client_") ||
    !person.addedAt ||
    now - Date.parse(person.addedAt) > DAY
  )
    refuse("NOT_FOUND", WORDS.cannotRemove);
  const b = (s.sandbox ??= {});
  // as the server: messages, bookings and payments keep someone; the artist's own notes and tags
  // go with them
  if (person.bookings > 0 || person.lifetimePaid > 0)
    refuse("CONFLICT", WORDS.keepsPeople);
  b.clients = c.clients.filter(p => p.id !== clientId);
  if (Array.isArray(b.notes))
    b.notes = b.notes.filter((n: any) => n.clientId !== clientId);
  if (b.tags?.[clientId]) {
    b.tags = { ...b.tags };
    delete b.tags[clientId];
  }
  return { removed: true };
}

/* ------------------------------------------------------------------ Waitlist */

/** A waitlist row as waitlist.list sends it to the artist, with every field filled. */
export function waitlistView(r: any, now = Date.now()) {
  const slot = r.source === "slot_offer";
  const status = slot && r.status === "waiting" ? "cancelled" : r.status;
  return {
    note: "",
    startsAt: null,
    durationMinutes: null,
    estimateCents: null,
    depositCents: null,
    expiresAt: null,
    sessionPlanId: null,
    planStatus: null,
    createdAt: null,
    serviceName: null,
    durationHint: null,
    listEstimateCents: null,
    movedAppointmentId: null,
    clientAvatar: null,
    avatar: null,
    offerGroupId: null,
    offeredAt: null,
    ...r,
    source: slot ? "slot_offer" : "waitlist",
    status,
    expired:
      status === "offered" && (!r.expiresAt || Date.parse(r.expiresAt) <= now),
  };
}

/** waitlist.list for the artist: slot offers whose time has closed drop out, as the server's do. */
export function waitlistList(rows: any[], now = Date.now()) {
  return rows
    .map(r => waitlistView(r, now))
    .filter(
      r =>
        r.source !== "slot_offer" ||
        (r.status === "offered" && !r.expired) ||
        r.status === "accepted"
    );
}

/** waitlist.join as the practice client: one place, with one of the artist's services. */
export function joinWaitlist(
  s: PracticeState,
  c: TwinContext,
  rows: any[],
  raw: any,
  now = Date.now()
) {
  const v = z
    .object({
      conversationId: z.number().int().positive(),
      note: z.string().trim().max(500).optional(),
      serviceName: z.string().trim().min(1).max(255).nullable().optional(),
    })
    .parse(raw);
  const own = rows.filter(
    r => r.clientId === PRACTICE_CLIENT && r.source !== "slot_offer"
  );
  const offered = own.find(
    r => r.status === "offered" && r.expiresAt && Date.parse(r.expiresAt) > now
  );
  if (offered) return { result: { id: offered.id, updated: false }, rows };
  let service: { name: string; durationHint: number | null } | null = null;
  if (v.serviceName) {
    const found = openingServices(c.settings?.services).find(
      x => x.serviceName.toLowerCase() === v.serviceName!.toLowerCase()
    );
    if (!found) refuse("BAD_REQUEST", WORDS.waitlistService);
    service = { name: found!.serviceName, durationHint: found!.minutes };
  }
  const details = {
    ...(v.note !== undefined ? { note: v.note } : {}),
    ...(v.serviceName !== undefined
      ? {
          serviceName: service?.name ?? null,
          durationHint: service?.durationHint ?? null,
        }
      : {}),
  };
  const waiting = own.find(r => r.status === "waiting");
  if (waiting) {
    if (!Object.keys(details).length)
      return { result: { id: waiting.id, updated: false }, rows };
    return {
      result: { id: waiting.id, updated: true },
      rows: rows.map(r => (r.id === waiting.id ? { ...r, ...details } : r)),
    };
  }
  const id = Math.max(0, ...rows.map(r => Number(r.id) || 0)) + 1;
  return {
    result: { id, updated: true },
    rows: [
      ...rows,
      {
        id,
        conversationId: v.conversationId,
        clientId: PRACTICE_CLIENT,
        clientName: s.client.name,
        name: s.client.name,
        status: "waiting",
        source: "waitlist",
        note: v.note ?? "",
        serviceName: service?.name ?? null,
        durationHint: service?.durationHint ?? null,
        createdAt: iso(now),
      },
    ],
  };
}

/** waitlist.takeAsMove as the practice client: an earlier offered time taken in place of the booking. */
export function takeAsMove(
  s: PracticeState,
  c: TwinContext,
  rows: any[],
  raw: any,
  now = Date.now()
) {
  const entry = rows.find(r => r.id === Number(raw?.id));
  if (!entry || entry.clientId !== PRACTICE_CLIENT)
    refuse("FORBIDDEN", "Not yours.");
  const sitting = sittingOf(c, raw?.appointmentId);
  if (!sitting) refuse("FORBIDDEN", "Not yours.");
  if (entry.status === "accepted" && entry.movedAppointmentId === sitting.id)
    return {
      result: {
        moved: true as const,
        appointmentId: sitting.id,
        startsAt: sitting.startsAt,
      },
      rows,
    };
  if (entry.status !== "offered") refuse("CONFLICT", WORDS.offerGone);
  if (
    !entry.expiresAt ||
    !entry.startsAt ||
    !(Date.parse(entry.expiresAt) > now) ||
    !(Date.parse(entry.startsAt) > now)
  )
    refuse("CONFLICT", WORDS.offerExpired);
  if (!isBooked(s) || sitting.status !== "confirmed")
    refuse("CONFLICT", WORDS.moveNotBooked);
  const start = Date.parse(entry.startsAt);
  const end = start + entry.durationMinutes * MIN;
  if (!(Date.parse(sitting.startsAt) > start))
    refuse("BAD_REQUEST", WORDS.moveNotLater);
  if (sitting.durationMinutes !== entry.durationMinutes)
    refuse("BAD_REQUEST", WORDS.moveLength);
  const clash = practiceBusy(s, c, {
    excludeAppointmentId: sitting.id,
    excludeEntryIds: [entry.id],
    excludeOfferGroupId: entry.offerGroupId ?? null,
    now,
  }).some(r => r.start < end && r.end > start);
  if (clash) refuse("CONFLICT", WORDS.moveTaken);
  moveSitting(s, sitting, start, end);
  return {
    result: {
      moved: true as const,
      appointmentId: sitting.id,
      startsAt: iso(start),
    },
    rows: rows.map(r =>
      r.id === entry.id
        ? { ...r, status: "accepted", movedAppointmentId: sitting.id }
        : // the rest of its group go back on the waitlist
          entry.offerGroupId && r.offerGroupId === entry.offerGroupId
          ? {
              ...r,
              status: r.source === "slot_offer" ? "cancelled" : "waiting",
              offerGroupId: null,
              expiresAt: null,
            }
          : r
    ),
  };
}

/* ------------------------------------------------------------------ Safety */

/** safety.conversationStatus for the practice thread. */
export function conversationStatus(s: PracticeState) {
  const blocked = ((s.sandbox?.blocked ?? []) as string[]).includes(
    PRACTICE_CLIENT
  );
  return {
    otherUserId: PRACTICE_CLIENT,
    blockedByMe: blocked,
    messagingBlocked: blocked,
  };
}

export function block(s: PracticeState, raw: any, on: boolean) {
  const userId = z.string().min(1).max(64).parse(raw?.userId);
  const b = (s.sandbox ??= {});
  const blocked = new Set<string>(b.blocked ?? []);
  if (on) blocked.add(userId);
  else blocked.delete(userId);
  b.blocked = Array.from(blocked);
  return { blocked: on };
}
