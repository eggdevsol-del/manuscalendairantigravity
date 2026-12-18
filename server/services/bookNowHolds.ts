/* Book now: a signed-in client picks one of the artist's openings for a service they may book without a
   quote, and pays its deposit at once (sessionPlans.createFromService).

   The plan it makes (sessionPlans.source 'booknow') holds its time for BOOK_NOW_HOLD_MINUTES
   (holdUntil), and for as long after that as its checkout is open: busy time reads it as a held quote
   (busyTime.ts), so nothing else books over a client who is paying. holdUntil is kept apart from a
   quote's expiresAt, so the quote lapse job and its reminders never touch a book-now plan.

   releaseBookNowHolds (the scheduler, every 5 minutes) lets go of a hold that ran out without a
   payment: its checkout is cancelled at Stripe first, then the plan is withdrawn. A payment that is
   going through is left for the webhook, which books it, or refunds it in full when the time was taken
   (sessionPlanFulfillment.ts).

   Lock orders: createFromService takes the artist, then the client's own earlier plans (SKIP LOCKED);
   the sweep and accept take the plan, then the artist. */
import { and, asc, eq, isNotNull, lte, notInArray } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { checkBusinessHours } from "../../shared/businessHours";
import { daySlots, dayKeyOf } from "../../shared/freeTime";
import { OPENING_LEAD_MINUTES } from "../../shared/publicOpenings";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { getDb, withDatabaseTransaction } from "./core";
import { postSystemMessage } from "./notify";
import { stripe } from "./stripe";

/** How long a book-now plan holds its time while the client pays. */
export const BOOK_NOW_HOLD_MINUTES = 15;
/** The least notice a book-now time needs: the public openings' day. */
export const BOOK_NOW_LEAD_MINUTES = OPENING_LEAD_MINUTES;
/** How far ahead a time may be booked now. */
export const BOOK_NOW_HORIZON_DAYS = 60;
/** Minutes between starts, counted from opening: the openings' grid. */
export const BOOK_NOW_STEP_MINUTES = 30;
/** A client still in their bank's card check when the hold ends is given this long to finish it. */
export const BOOK_NOW_CARD_CHECK_GRACE_MS = 30 * 60 * 1000;
/** How many ended holds one run of the sweep reads. The next run picks up the rest. */
export const BOOK_NOW_BATCH = 50;

/** The words for a time someone else took first. */
export const TIME_TAKEN_MESSAGE =
  "That time has just been taken. Pick another.";
/** The words for a service whose price or length changed since the client saw it. */
export const SERVICE_CHANGED_MESSAGE =
  "This service changed. Refresh to see the current price.";
/** The words for paying a book-now plan whose hold has ended. */
export const HOLD_ENDED_MESSAGE =
  "This time is no longer held. Pick another time.";
/** The thread line when a hold ends without a payment. */
export const HOLD_RELEASED_TEXT = "The held time was released.";
/** The client's push when a book-now payment lands on a time that was taken meanwhile. */
export const BOOK_NOW_REFUNDED_TEXT =
  "That time was taken. Your deposit has been refunded in full.";

const MIN = 60000;
const DAY_MS = 24 * 60 * MIN;
/** Stripe states in which the client's payment is going through: left for the webhook. */
const PAYING = new Set(["processing", "succeeded", "requires_capture"]);

/** A Date as the database's UTC "YYYY-MM-DD HH:mm:ss". */
export const stamp = (date: Date) =>
  date.toISOString().slice(0, 19).replace("T", " ");

/** The database's UTC "YYYY-MM-DD HH:mm:ss" (or an ISO string) as a Date, or null. */
export function readStamp(value: unknown): Date | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) return Number.isFinite(+value) ? value : null;
  const text = String(value).trim();
  const date = new Date(
    /[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(" ", "T")}Z`
  );
  return Number.isFinite(+date) ? date : null;
}

/** When a book-now plan made at `now` stops holding its time. */
export const holdUntilFrom = (now: Date) =>
  new Date(+now + BOOK_NOW_HOLD_MINUTES * MIN);

/** True once a book-now hold has ended. A plan without one (a quote) never ends here. */
export function holdEnded(
  holdUntil: string | Date | null | undefined,
  now: Date = new Date()
): boolean {
  const at = readStamp(holdUntil);
  return !!at && +at <= +now;
}

/** Why a start cannot be booked now, ignoring what is booked: none (null), or which rule it breaks. */
export type StartProblem = "notice" | "horizon" | "hours";

/**
 * Whether `start` is a book-now start for a sitting of `minutes`, by the artist's hours alone: at
 * least a day ahead, at most BOOK_NOW_HORIZON_DAYS out, on the 30 minute grid of a working window on
 * the artist's own clock (clear of breaks, ending by closing), and inside their business hours. What
 * is booked is checked separately, under the artist's lock.
 */
export function bookNowStartProblem(
  settings: { workSchedule?: unknown; timeZone?: string | null },
  start: Date,
  minutes: number,
  now: Date = new Date()
): StartProblem | null {
  if (!Number.isFinite(+start)) return "hours";
  if (+start < +now + BOOK_NOW_LEAD_MINUTES * MIN) return "notice";
  if (+start > +now + BOOK_NOW_HORIZON_DAYS * DAY_MS) return "horizon";
  const timeZone = getBusinessTimezone(settings.timeZone || undefined);
  const ctx = {
    workSchedule: settings.workSchedule,
    timeZone,
    now: +now,
    busy: [],
  };
  const fits = daySlots(ctx, dayKeyOf(start, timeZone), Math.round(minutes), {
    step: BOOK_NOW_STEP_MINUTES,
    leadMinutes: BOOK_NOW_LEAD_MINUTES,
  }).some(slot => slot.start === +start);
  if (!fits) return "hours";
  const end = new Date(+start + minutes * MIN);
  if (checkBusinessHours(settings.workSchedule, timeZone, start, end))
    return "hours";
  return null;
}

/** The words a client is given for a start that breaks the artist's hours. */
export function startProblemMessage(problem: StartProblem): string {
  switch (problem) {
    case "notice":
      return "Pick a time at least a day from now.";
    case "horizon":
      return `Pick a time within the next ${BOOK_NOW_HORIZON_DAYS} days.`;
    default:
      return "That time is outside the artist's hours. Pick another.";
  }
}

/** Sets `status` on a plan's proposal message, keeping the rest of its metadata. */
export async function markBookNowMessage(
  tx: any,
  messageId: number | null | undefined,
  status: string
) {
  if (!messageId) return;
  const [message] = await tx
    .select({ metadata: s.messages.metadata })
    .from(s.messages)
    .where(eq(s.messages.id, messageId))
    .limit(1);
  let meta: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(message?.metadata || "{}");
    if (parsed && typeof parsed === "object") meta = parsed;
  } catch {
    /* an unreadable proposal still gets its status */
  }
  await tx
    .update(s.messages)
    .set({ metadata: JSON.stringify({ ...meta, status }) })
    .where(eq(s.messages.id, messageId));
}

export type ReleaseOutcome =
  /** Its checkout was cancelled (or there was none) and the plan withdrawn. */
  | "released"
  /** Another worker holds the row, or it is no longer a pending book-now plan whose hold ended. */
  | "skipped"
  /** Stripe shows the client paying: left for the webhook, tried again later. */
  | "paying";

/**
 * Lets go of one book-now plan whose hold ended, inside the caller's transaction. Takes the plan row
 * with SKIP LOCKED (a plan being paid or changed right now is left alone), then the artist row, and
 * checks again under the locks. A checkout that is going through is left; a client still in their
 * bank's card check gets BOOK_NOW_CARD_CHECK_GRACE_MS; any other open checkout is cancelled at Stripe
 * BEFORE the plan is withdrawn. If Stripe refuses the cancel because the client paid in between, the
 * error rolls everything back and the webhook books the payment.
 */
export async function releaseBookNowHold(
  tx: any,
  planId: number,
  now: Date
): Promise<ReleaseOutcome> {
  const [plan] = await tx
    .select()
    .from(s.sessionPlans)
    .where(eq(s.sessionPlans.id, planId))
    .for("update", { skipLocked: true });
  if (
    !plan ||
    plan.source !== "booknow" ||
    plan.status !== "pending" ||
    !holdEnded(plan.holdUntil, now)
  )
    return "skipped";
  await tx
    .select({ id: s.users.id })
    .from(s.users)
    .where(eq(s.users.id, plan.artistId))
    .for("update");

  if (plan.stripeSessionId) {
    let payment: { id: string; status: string } | null;
    try {
      payment = await stripe.paymentIntents.retrieve(plan.stripeSessionId);
    } catch (error: any) {
      // a checkout Stripe no longer has cannot be paid
      if (error?.code !== "resource_missing") throw error;
      payment = null;
    }
    if (payment && PAYING.has(payment.status)) return "paying";
    const until = readStamp(plan.holdUntil);
    if (
      payment?.status === "requires_action" &&
      until &&
      +now < +until + BOOK_NOW_CARD_CHECK_GRACE_MS
    )
      return "paying";
    if (payment && payment.status !== "canceled") {
      try {
        await stripe.paymentIntents.cancel(payment.id);
      } catch (error) {
        const after = await stripe.paymentIntents
          .retrieve(payment.id)
          .catch(() => null);
        if (after && PAYING.has(after.status)) return "paying";
        if (after?.status !== "canceled") throw error;
      }
    }
  }

  const [result] = await tx
    .update(s.sessionPlans)
    .set({ status: "withdrawn" })
    .where(
      and(eq(s.sessionPlans.id, plan.id), eq(s.sessionPlans.status, "pending"))
    );
  if (Number(result?.affectedRows ?? 1) < 1) return "skipped";
  await markBookNowMessage(tx, plan.messageId, "released");
  if (plan.conversationId)
    await postSystemMessage(tx, {
      conversationId: plan.conversationId,
      senderId: plan.artistId,
      text: HOLD_RELEASED_TEXT,
      metadata: { type: "booknow_released", sessionPlanId: plan.id },
    });
  return "released";
}

/** How long a plan the sweep could not release (still paying, or failed) is passed over. */
export const RELEASE_RETRY_MS = 30 * 60 * 1000;
const SET_ASIDE_MAX = 500;
/** Plans the sweep could not release, by id, with when to try them again. Per process. */
const setAside = new Map<number, number>();

/** Forgets every plan set aside, so each is tried on the next run (tests, and nothing else). */
export function resetReleaseRetries() {
  setAside.clear();
}

function setPlanAside(id: number, now: Date) {
  setAside.delete(id);
  setAside.set(id, +now + RELEASE_RETRY_MS);
  while (setAside.size > SET_ASIDE_MAX) {
    const oldest = setAside.keys().next().value;
    if (oldest === undefined) break;
    setAside.delete(oldest);
  }
}

/**
 * The scheduler step: releases up to BOOK_NOW_BATCH book-now plans whose hold ended, one transaction
 * each, so one failure never holds up the others. A plan whose client is paying (or that failed) is
 * passed over for RELEASE_RETRY_MS; it keeps its time meanwhile, since its checkout is still open.
 */
export async function releaseBookNowHolds(now: Date = new Date()) {
  const result = { released: 0, paying: 0, skipped: 0, failed: 0 };
  const database = await getDb();
  if (!database) return result;
  for (const [id, retryAt] of setAside)
    if (retryAt <= +now) setAside.delete(id);
  const passOver = [...setAside.keys()];
  const due: { id: number }[] = await database
    .select({ id: s.sessionPlans.id })
    .from(s.sessionPlans)
    .where(
      and(
        eq(s.sessionPlans.status, "pending"),
        eq(s.sessionPlans.source, "booknow"),
        isNotNull(s.sessionPlans.holdUntil),
        lte(s.sessionPlans.holdUntil, stamp(now)),
        passOver.length ? notInArray(s.sessionPlans.id, passOver) : undefined
      )
    )
    .orderBy(asc(s.sessionPlans.holdUntil))
    .limit(BOOK_NOW_BATCH);
  for (const { id } of due) {
    try {
      const outcome = await withDatabaseTransaction(tx =>
        releaseBookNowHold(tx, id, now)
      );
      result[outcome]++;
      if (outcome === "paying") setPlanAside(id, now);
      else setAside.delete(id);
    } catch (error) {
      result.failed++;
      setPlanAside(id, now);
      console.error(
        `[bookNow] Could not release the hold of plan ${id}; trying again in ${RELEASE_RETRY_MS / 60000} minutes`,
        error
      );
    }
  }
  return result;
}
