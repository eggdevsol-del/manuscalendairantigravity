/* A client asks to move a confirmed sitting.

   - clientFreeStarts (reschedules.freeStarts): the starts the client may ask for, on the artist's own
     clock (settings.timeZone), with the sitting's own time excluded from busy time. Only start times
     are returned: nothing about what makes other times busy, or whose they are.
   - askToMove (reschedules.ask): writes a pending reschedule_requests row with initiator 'client'. The
     sitting does not move: its asked-for time is held (busy time reads pending requests as holds) until
     the artist agrees, declines or the request runs out. Agreeing is resolveReschedule's.
   - listMoveRequests (reschedules.list): the caller's live pending requests, either side.

   The notice the artist asks for (artistSettings.rescheduleNoticePeriodHours, 72 when unset) is
   enforced here: a sitting closer than that can only be moved by the artist.

   Lock order, as every booking writer: the artist's users row, then the appointment. Every check that
   decides the write is repeated under those locks. An ask is held to what freeStarts would offer: the
   artist's working days, hours and breaks, the start grid, the next eight weeks, and their connected
   calendar. A blocked pair cannot ask, and asking again is limited so an ask cannot be used to keep
   writing into the artist's thread or keep a time held. */
import { TRPCError } from "@trpc/server";
import { and, eq, gt, inArray, or } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { RESCHEDULE_HOLD_HOURS } from "../../shared/reschedule";
import { offerEligibility, offerRulesSchema } from "../../shared/offerRules";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { requireWithinArtistHours } from "./businessHoursGuard";
import { firstBusyConflict, freeStarts, hasWorkingDays } from "./busyTime";
import { withDatabaseTransaction } from "./core";
import { checkoutOverlaps } from "./moveCheckoutGuard";
import { offerBalanceCheckoutOpen } from "./offerBalanceGuard";
import { formatWhen, postSystemMessage, queuePush } from "./notify";
import { messagingBlocked } from "./safety";
import { sittingFinancials } from "./sittingFinancials";

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** The soonest a client may ask to move to, from now. */
export const ASK_LEAD_MINUTES = 60;
/** The notice an artist asks for when they never chose one. */
export const DEFAULT_NOTICE_HOURS = 72;
/** How far ahead freeStarts looks by default, and at most. */
export const FREE_DAYS_DEFAULT = 28;
export const FREE_DAYS_MAX = 56;
/** Most starts one call returns. */
export const FREE_STARTS_LIMIT = 400;
/** Most asks a client may make about one sitting in a day. */
export const ASKS_PER_DAY = 3;
/** How long after the artist declines before the client may ask about the sitting again. */
export const DECLINE_COOLDOWN_MINUTES = 60;

/** A Date as the database's UTC "YYYY-MM-DD HH:mm:ss". */
const stamp = (date: Date) => date.toISOString().slice(0, 19).replace("T", " ");
/** The database's UTC "YYYY-MM-DD HH:mm:ss" (or an ISO string) as a Date. */
export const readTime = (value: unknown): Date => {
  if (value instanceof Date) return value;
  const text = String(value ?? "").trim();
  return new Date(
    /[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(" ", "T")}Z`
  );
};
const refuse = (message: string): never => {
  throw new TRPCError({ code: "CONFLICT", message });
};
const forbidden = (): never => {
  throw new TRPCError({ code: "FORBIDDEN" });
};

/** The artist's notice in hours: their saved choice, else 72. Zero means none. */
export function noticeHours(
  settings:
    | {
        rescheduleNoticePeriodHours?: number | null;
      }
    | null
    | undefined
): number {
  const value = settings?.rescheduleNoticePeriodHours;
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_NOTICE_HOURS;
}

/** The words a client reads when the sitting is too close to move here. */
export const noticeRefusal = (hours: number) =>
  `Your sitting is less than ${hours} hours away, so it can no longer be moved here. Message your artist instead.`;
export const NOT_CONFIRMED =
  "Only a confirmed sitting can be moved here. Message your artist instead.";
export const SITTING_STARTED =
  "This sitting has already started. Message your artist instead.";
export const OWN_REQUEST_PENDING = "Withdraw your request first";
export const ARTIST_PROPOSAL_PENDING =
  "Your artist has proposed a move; answer that first";
export const OFFER_DATE_REFUSED = "Message your artist about this date";
export const TIME_TAKEN = "That time is no longer free. Choose another.";
export const NO_HOURS =
  "Your artist has not set their working hours yet. Message them to move this sitting.";
/** For a blocked pair: says nothing about who blocked whom. */
export const ASK_BLOCKED = "This sitting can't be moved here.";
export const ASK_LIMIT = "Message your artist about another time.";
export const TOO_FAR = "Choose a time in the next 8 weeks.";
export const BALANCE_CHECKOUT_OPEN =
  "Finish or cancel the balance payment you started before asking to move.";
/** The latest start an ask may name: the end of the window freeStarts looks at. */
export const latestAsk = (now: Date) =>
  new Date(+now + ASK_LEAD_MINUTES * MIN + FREE_DAYS_MAX * DAY);

async function artistSettingsOf(db: any, artistId: string) {
  const [settings] = await db
    .select({
      timeZone: s.artistSettings.timeZone,
      workSchedule: s.artistSettings.workSchedule,
      rescheduleNoticePeriodHours: s.artistSettings.rescheduleNoticePeriodHours,
    })
    .from(s.artistSettings)
    .where(eq(s.artistSettings.userId, artistId))
    .limit(1);
  return settings ?? null;
}

/** Why a sitting cannot be asked about, or null when it can. The pending-request check is separate. */
export function askRefusal(
  sitting: { status: string; startTime: string | Date },
  hours: number,
  now: Date
): string | null {
  if (sitting.status !== "confirmed") return NOT_CONFIRMED;
  const start = readTime(sitting.startTime);
  if (!Number.isFinite(+start) || +start - +now < hours * HOUR)
    return noticeRefusal(hours);
  // with no notice at all, a sitting that has begun is still not one to move here
  if (+start <= +now) return SITTING_STARTED;
  return null;
}

/** The live pending request on a sitting (not run out), if any. */
async function livePending(db: any, appointmentId: number, now: Date) {
  const rows: any[] = await db
    .select()
    .from(s.rescheduleRequests)
    .where(
      and(
        eq(s.rescheduleRequests.appointmentId, appointmentId),
        eq(s.rescheduleRequests.status, "pending")
      )
    );
  return rows.find(r => +readTime(r.expiresAt) > +now) ?? null;
}

const pendingRefusal = (request: { initiator?: string | null }) =>
  request.initiator === "client"
    ? OWN_REQUEST_PENDING
    : ARTIST_PROPOSAL_PENDING;

/**
 * ASK_LIMIT when the client has asked about this sitting ASKS_PER_DAY times in the last day, or the
 * artist declined one of their asks within DECLINE_COOLDOWN_MINUTES; else null.
 */
export async function askLimitRefusal(
  db: any,
  appointmentId: number,
  now: Date
): Promise<string | null> {
  const asks: any[] = await db
    .select({
      initiator: s.rescheduleRequests.initiator,
      status: s.rescheduleRequests.status,
      createdAt: s.rescheduleRequests.createdAt,
      resolvedAt: s.rescheduleRequests.resolvedAt,
    })
    .from(s.rescheduleRequests)
    .where(
      and(
        eq(s.rescheduleRequests.appointmentId, appointmentId),
        eq(s.rescheduleRequests.initiator, "client")
      )
    );
  const recent = asks.filter(r => +readTime(r.createdAt) > +now - DAY);
  if (recent.length >= ASKS_PER_DAY) return ASK_LIMIT;
  const cooling = asks.some(
    r =>
      r.status === "declined" &&
      r.resolvedAt &&
      +readTime(r.resolvedAt) > +now - DECLINE_COOLDOWN_MINUTES * MIN
  );
  return cooling ? ASK_LIMIT : null;
}

/** Null when the offer's dates allow a sitting at `start`; else why not (a broken offer never does). */
async function offerDatesReason(
  db: any,
  offerId: number,
  start: Date,
  now: Date,
  zone: string
): Promise<string | null> {
  const offer = await db.query.clientOffers.findFirst({
    where: eq(s.clientOffers.id, offerId),
  });
  if (!offer) return OFFER_DATE_REFUSED;
  try {
    // as appointments.reschedule: a confirmed discount outlives its campaign; only its dates apply
    const rules = offerRulesSchema.parse(JSON.parse(offer.rulesJson));
    return offerEligibility(
      { ...rules, expiresAt: null, eligibility: "unpaid" },
      start.toISOString(),
      start.toISOString(),
      [start.toISOString()],
      +now,
      zone
    );
  } catch {
    return OFFER_DATE_REFUSED;
  }
}

/**
 * OFFER_DATE_REFUSED when a date-bound offer used on this sitting rules out `start`: one applied to
 * its plan, or one used on its balance (paid, or with its checkout still open); else null.
 */
export async function offerDateRefusal(
  db: any,
  sitting: { id: number; sessionPlanId?: number | null },
  start: Date,
  now: Date,
  zone: string
): Promise<string | null> {
  const offerIds: number[] = [];
  if (sitting.sessionPlanId) {
    const application = await db.query.offerApplications.findFirst({
      where: and(
        eq(s.offerApplications.planId, sitting.sessionPlanId),
        inArray(s.offerApplications.status, ["redeemed", "reserved"])
      ),
    });
    if (application) offerIds.push(application.offerId);
  }
  const balances: { offerId: number | null }[] = await db
    .select({ offerId: s.offerBalanceCheckouts.offerId })
    .from(s.offerBalanceCheckouts)
    .where(
      and(
        eq(s.offerBalanceCheckouts.bookingId, sitting.id),
        inArray(s.offerBalanceCheckouts.status, ["reserved", "paid"])
      )
    );
  for (const row of balances) if (row.offerId) offerIds.push(row.offerId);
  for (const offerId of Array.from(new Set(offerIds)))
    if (await offerDatesReason(db, offerId, start, now, zone))
      return OFFER_DATE_REFUSED;
  return null;
}

/**
 * The starts the sitting's client may ask to move to: free, inside the artist's hours on their clock,
 * an hour or more ahead, the same length as the sitting. FORBIDDEN for anyone but the sitting's client.
 */
export async function clientFreeStarts(
  db: any,
  userId: string,
  input: { appointmentId: number; days?: number },
  now: Date = new Date()
): Promise<{
  timeZone: string;
  canAsk: boolean;
  reason: string | null;
  noticeHours: number;
  starts: string[];
}> {
  const [sitting] = await db
    .select({
      id: s.appointments.id,
      artistId: s.appointments.artistId,
      clientId: s.appointments.clientId,
      status: s.appointments.status,
      startTime: s.appointments.startTime,
      endTime: s.appointments.endTime,
    })
    .from(s.appointments)
    .where(eq(s.appointments.id, input.appointmentId))
    .limit(1);
  if (!sitting || sitting.clientId !== userId) forbidden();
  const settings = await artistSettingsOf(db, sitting.artistId);
  const timeZone = getBusinessTimezone(settings?.timeZone || undefined);
  const hours = noticeHours(settings);
  const out = (reason: string | null, starts: string[] = []) => ({
    timeZone,
    canAsk: !reason,
    reason,
    noticeHours: hours,
    starts,
  });
  const refusal = askRefusal(sitting, hours, now);
  if (refusal) return out(refusal);
  if (await messagingBlocked(db, sitting.clientId, sitting.artistId))
    return out(ASK_BLOCKED);
  const pending = await livePending(db, sitting.id, now);
  if (pending) return out(pendingRefusal(pending));
  const limited = await askLimitRefusal(db, sitting.id, now);
  if (limited) return out(limited);
  if (!hasWorkingDays(settings?.workSchedule)) return out(NO_HOURS);
  const oldStart = readTime(sitting.startTime);
  const minutes = Math.round((+readTime(sitting.endTime) - +oldStart) / MIN);
  if (!(minutes > 0)) return out(NOT_CONFIRMED);
  const days = Math.min(
    FREE_DAYS_MAX,
    Math.max(1, Math.round(input.days ?? FREE_DAYS_DEFAULT))
  );
  const from = new Date(+now + ASK_LEAD_MINUTES * MIN);
  let slots: { start: Date }[];
  try {
    ({ slots } = await freeStarts(db, sitting.artistId, {
      from,
      to: new Date(+from + days * DAY),
      minutes,
      leadMinutes: ASK_LEAD_MINUTES,
      limit: FREE_STARTS_LIMIT,
      exclude: { excludeAppointmentId: sitting.id },
      now,
    }));
  } catch (error) {
    if (error instanceof TRPCError && error.code === "PRECONDITION_FAILED")
      return out(NO_HOURS);
    throw error;
  }
  // only the start times leave the server: never what is busy, or whose it is
  return out(
    null,
    slots
      .filter(slot => +slot.start !== +oldStart)
      .map(slot => slot.start.toISOString())
  );
}

/** The client asks to move their confirmed sitting to `startsAt`. Idempotent for the same time. */
export async function askToMove(
  userId: string,
  input: { appointmentId: number; startsAt: string }
): Promise<{ requestId: number; status: "pending"; expiresAt: string }> {
  const start = new Date(input.startsAt);
  if (!Number.isFinite(+start))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Choose a time to move to.",
    });
  return withDatabaseTransaction(async tx => {
    const [peek] = await tx
      .select({
        id: s.appointments.id,
        artistId: s.appointments.artistId,
        clientId: s.appointments.clientId,
        startTime: s.appointments.startTime,
        endTime: s.appointments.endTime,
      })
      .from(s.appointments)
      .where(eq(s.appointments.id, input.appointmentId))
      .limit(1);
    if (!peek || peek.clientId !== userId) forbidden();
    // the artist's connected calendar is read before any lock is taken: it is a network read, and a
    // time freeStarts would not offer is not one the client may ask for
    const outside = await firstBusyConflict(
      tx,
      peek.artistId,
      start,
      new Date(+start + (+readTime(peek.endTime) - +readTime(peek.startTime))),
      { kinds: ["external"], includeExternal: true }
    );
    // the order every booking writer takes: the artist, then the sitting
    await tx
      .select({ id: s.users.id })
      .from(s.users)
      .where(eq(s.users.id, peek.artistId))
      .for("update");
    const [b] = await tx
      .select()
      .from(s.appointments)
      .where(eq(s.appointments.id, input.appointmentId))
      .for("update");
    if (!b || b.clientId !== userId) forbidden();
    if (b.artistId !== peek.artistId)
      refuse("This sitting just changed. Refresh and try again.");
    const now = new Date();
    const settings = await artistSettingsOf(tx, b.artistId);
    const hours = noticeHours(settings);
    const refusal = askRefusal(b, hours, now);
    if (refusal) refuse(refusal);
    if (await messagingBlocked(tx, b.clientId, b.artistId)) refuse(ASK_BLOCKED);
    const oldStart = readTime(b.startTime);
    const oldEnd = readTime(b.endTime);
    const end = new Date(+start + (+oldEnd - +oldStart));
    if (!(end > start)) refuse(NOT_CONFIRMED);
    const pending = await livePending(tx, b.id, now);
    if (pending) {
      // the same ask sent twice (a double tap, a retry) is the one already waiting
      if (
        pending.initiator === "client" &&
        +readTime(pending.startsAt) === +start
      )
        return {
          requestId: pending.id,
          status: "pending" as const,
          expiresAt: readTime(pending.expiresAt).toISOString(),
        };
      refuse(pendingRefusal(pending));
    }
    const limited = await askLimitRefusal(tx, b.id, now);
    if (limited) refuse(limited);
    if (+start === +oldStart)
      refuse("Your sitting is already at that time. Choose another.");
    if (+start < +now + ASK_LEAD_MINUTES * MIN)
      refuse("Choose a time at least an hour from now.");
    if (+start >= +latestAsk(now)) refuse(TOO_FAR);
    if (!b.conversationId)
      refuse("Message your artist about moving this sitting.");
    // no working day set (or none readable): nothing is inside the artist's hours
    if (!hasWorkingDays(settings?.workSchedule)) refuse(NO_HOURS);
    // always the artist's hours on the artist's clock, whatever zone the client sent the time in
    requireWithinArtistHours(settings, [
      { start, end, sessionIndex: b.sessionIndex || undefined },
    ]);
    if (
      outside ||
      (await firstBusyConflict(tx, b.artistId, start, end, {
        excludeAppointmentId: b.id,
        now,
      })) ||
      (await checkoutOverlaps(tx, b.artistId, start, end))
    )
      // the same words whatever holds it: another client's booking is not the client's to know about
      refuse(TIME_TAKEN);
    // only a start freeStarts would offer: clear of breaks and on the start grid, as the screen shows
    let offered: { start: Date }[] = [];
    try {
      ({ slots: offered } = await freeStarts(tx, b.artistId, {
        from: start,
        to: new Date(+start + MIN),
        minutes: Math.round((+end - +start) / MIN),
        leadMinutes: ASK_LEAD_MINUTES,
        // read before the locks were taken
        includeExternal: false,
        exclude: { excludeAppointmentId: b.id },
        now,
      }));
    } catch (error) {
      if (error instanceof TRPCError && error.code === "PRECONDITION_FAILED")
        refuse(NO_HOURS);
      throw error;
    }
    if (!offered.some(slot => +slot.start === +start)) refuse(TIME_TAKEN);
    const zone = b.timeZone || getBusinessTimezone(settings?.timeZone);
    if (await offerBalanceCheckoutOpen(tx, b.id)) refuse(BALANCE_CHECKOUT_OPEN);
    const offerRefusal = await offerDateRefusal(tx, b, start, now, zone);
    if (offerRefusal) refuse(offerRefusal);
    const item = await tx.query.sessionPlanItems.findFirst({
      where: eq(s.sessionPlanItems.appointmentId, b.id),
    });
    const money = sittingFinancials(b);
    const terms = {
      kind: "client_ask",
      oldStart: b.startTime,
      oldEnd: b.endTime,
      newStart: start.toISOString(),
      newEnd: end.toISOString(),
      timeZone: zone,
      sessionIndex: b.sessionIndex || 1,
      itemId: item?.id ?? null,
      oldEstimateCents: money.estimateCents,
      estimateCents: money.estimateCents,
      paidCents: money.paidCents,
      remainingCents: Math.max(0, money.estimateCents - money.paidCents),
      removedDiscountCents: 0,
    };
    // the hold ends at the latest when the asked-for time or the sitting itself would begin
    const expires = new Date(
      Math.min(+now + RESCHEDULE_HOLD_HOURS * HOUR, +start, +oldStart)
    );
    const [result] = await tx.insert(s.rescheduleRequests).values({
      appointmentId: b.id,
      artistId: b.artistId,
      clientId: b.clientId,
      conversationId: b.conversationId!,
      startsAt: stamp(start),
      endsAt: stamp(end),
      expiresAt: stamp(expires),
      createdAt: stamp(now),
      termsJson: JSON.stringify(terms),
      status: "pending",
      initiator: "client",
    });
    const requestId = Number((result as { insertId?: number }).insertId);
    const [me] = await tx
      .select({ name: s.users.name })
      .from(s.users)
      .where(eq(s.users.id, userId))
      .limit(1);
    const first =
      String(me?.name || "")
        .trim()
        .split(/\s+/)[0] || "Your client";
    await postSystemMessage(tx, {
      conversationId: b.conversationId!,
      senderId: userId,
      text: `${first} asked to move sitting ${terms.sessionIndex} from ${formatWhen(oldStart, zone)} to ${formatWhen(start, zone)}. The sitting stays as it is unless the artist agrees.`,
      metadata: { type: "reschedule_request", requestId, initiator: "client" },
    });
    await queuePush(tx, {
      toUserId: b.artistId,
      fromUserId: userId,
      title: "Move request",
      body: `${first} asked to move their sitting to ${formatWhen(start, zone)}. Agree or decline in your messages.`,
      url: `/chat/${b.conversationId}`,
      data: {
        type: "reschedule_request",
        requestId,
        appointmentId: b.id,
        conversationId: b.conversationId,
      },
    });
    return {
      requestId,
      status: "pending" as const,
      expiresAt: expires.toISOString(),
    };
  });
}

export interface MoveRequestRow {
  id: number;
  appointmentId: number;
  conversationId: number;
  initiator: "artist" | "client";
  /** The asked-for or proposed time. */
  startsAt: string;
  endsAt: string;
  expiresAt: string;
  /** The sitting's time when the request was made. */
  oldStartsAt: string | null;
  timeZone: string | null;
  sessionIndex: number | null;
  /** True when the caller is the sitting's client. */
  isClient: boolean;
  /** The other person's name: the client for the artist, the artist for the client. */
  otherName: string | null;
}

/** The caller's live pending move requests: on their sittings for an artist, their own for a client. */
export async function listMoveRequests(
  db: any,
  userId: string,
  now: Date = new Date()
): Promise<MoveRequestRow[]> {
  const rows: any[] = await db
    .select()
    .from(s.rescheduleRequests)
    .where(
      and(
        eq(s.rescheduleRequests.status, "pending"),
        gt(s.rescheduleRequests.expiresAt, stamp(now)),
        or(
          eq(s.rescheduleRequests.artistId, userId),
          eq(s.rescheduleRequests.clientId, userId)
        )
      )
    );
  const others = Array.from(
    new Set(rows.map(r => (r.clientId === userId ? r.artistId : r.clientId)))
  );
  const names = new Map<string, string | null>();
  if (others.length) {
    const people: { id: string; name: string | null }[] = await db
      .select({ id: s.users.id, name: s.users.name })
      .from(s.users)
      .where(inArray(s.users.id, others));
    for (const p of people) names.set(p.id, p.name ?? null);
  }
  return rows
    .filter(r => +readTime(r.expiresAt) > +now)
    .map(r => {
      let terms: Record<string, any> = {};
      try {
        terms = JSON.parse(r.termsJson) ?? {};
      } catch {
        terms = {};
      }
      const isClient = r.clientId === userId;
      const old = terms.oldStart ? readTime(terms.oldStart) : null;
      return {
        id: r.id,
        appointmentId: r.appointmentId,
        conversationId: r.conversationId,
        initiator: r.initiator === "client" ? "client" : "artist",
        startsAt: readTime(r.startsAt).toISOString(),
        endsAt: readTime(r.endsAt).toISOString(),
        expiresAt: readTime(r.expiresAt).toISOString(),
        oldStartsAt: old && Number.isFinite(+old) ? old.toISOString() : null,
        timeZone: typeof terms.timeZone === "string" ? terms.timeZone : null,
        sessionIndex: Number(terms.sessionIndex) || null,
        isClient,
        otherName: names.get(isClient ? r.artistId : r.clientId) ?? null,
      } satisfies MoveRequestRow;
    })
    .sort((a, b) => +new Date(a.expiresAt) - +new Date(b.expiresAt));
}
