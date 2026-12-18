/* Quotes that hold their dates, lapse and are nudged.

   A pending quote holds its sittings exactly while sessionPlans.expiresAt is set and in the future.
   expiresAt is set only when the artist holds quoted dates (artistSettings.quoteHoldHours 24, 48 or
   72; NULL by default), so with the setting off nothing holds, lapses or is nudged, as before.

   - quoteExpiry: when a new quote lets its dates go: the hold, or the first sitting's start if sooner.
   - lapseQuotes (scheduler, every 5 minutes): every pending quote whose hold has run out is closed as
     'lapsed', one transaction each, claimed with the plan row FOR UPDATE SKIP LOCKED. A quote whose
     payment is going through at Stripe is left for the webhook, which honours it (money first).
   - nudgeQuotes (scheduler, every 5 minutes): for artists who switched on remindQuote, one reminder
     half-way through the hold, claimed with a conditional UPDATE so it is sent once.
   - remindQuote (sessionPlans.remind): the artist's own "Remind now", at most once in 12 hours.

   Lock order everywhere: plan row, then the artist's users row (as accept and fulfilment take them).

   A book-now plan (sessionPlans.source 'booknow') is never a quote here: it holds its time by its own
   holdUntil and is released by bookNowHolds.ts, so none of these steps lapse, nudge or remind it. */
import { TRPCError } from "@trpc/server";
import {
  and,
  asc,
  eq,
  gt,
  isNotNull,
  isNull,
  lte,
  notInArray,
  sql,
} from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { getDb, withDatabaseTransaction } from "./core";
import { formatWhen, postSystemMessage, queuePush } from "./notify";
import { offersEnabled } from "./offerAvailability";
import { releasePlanOffer } from "./offerCheckout";
import { stripe } from "./stripe";
import { closedOfferState } from "./waitlistOffers";

/** The holds an artist may choose. Anything else is refused by artistSettings.upsert. */
export const QUOTE_HOLD_HOURS = [24, 48, 72] as const;
export type QuoteHoldHours = (typeof QUOTE_HOLD_HOURS)[number];

/** How many expired or due quotes one run of a step reads. The next tick picks up the rest. */
export const QUOTE_BATCH = 50;
/** "Remind now" is refused within this long of the last reminder. */
export const REMIND_GAP_MS = 12 * 60 * 60 * 1000;

const HOUR = 60 * 60 * 1000;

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

/** True for a hold the artist may choose. */
export const isQuoteHoldHours = (value: unknown): value is QuoteHoldHours =>
  QUOTE_HOLD_HOURS.includes(value as QuoteHoldHours);

/**
 * When a quote sent now lets its dates go: now plus the artist's hold, or the first sitting's start if
 * that comes sooner. Null (no hold, never lapses) when the artist has not chosen a hold.
 */
export function quoteExpiry(
  now: Date,
  holdHours: number | null | undefined,
  firstStart: Date | null | undefined
): Date | null {
  if (!isQuoteHoldHours(holdHours)) return null;
  const hold = +now + holdHours * HOUR;
  const first = firstStart && Number.isFinite(+firstStart) ? +firstStart : hold;
  return new Date(Math.min(hold, first));
}

/** True while a quote holds its dates: it has an expiry and it is still ahead. */
export const quoteHolds = (
  expiresAt: string | Date | null | undefined,
  now: Date
) => {
  const at = readStamp(expiresAt);
  return !!at && +at > +now;
};

/** True once a quote with a hold has run out. A quote without one never lapses. */
export const quoteExpired = (
  expiresAt: string | Date | null | undefined,
  now: Date
) => {
  const at = readStamp(expiresAt);
  return !!at && +at <= +now;
};

/** The half-way point of a hold, when the automatic nudge is due. */
export function halfWay(createdAt: Date, expiresAt: Date): Date {
  return new Date(+createdAt + (+expiresAt - +createdAt) / 2);
}

/** Payment states that mean the client is paying: the quote is left for the webhook to settle. */
const PAYING = new Set(["processing", "succeeded", "requires_capture"]);

/**
 * How long past the hold a checkout waiting on the client's card check (3D Secure, `requires_action`)
 * is left open. sessionPlans.accept tells a client in that state to finish the check, so it is not
 * cancelled under them; once this has passed it is treated as abandoned and the quote lapses.
 */
export const CARD_CHECK_GRACE_MS = 30 * 60 * 1000;

type Tx = Parameters<Parameters<typeof withDatabaseTransaction>[0]>[0];
type Plan = typeof s.sessionPlans.$inferSelect;

/** Leaves book-now plans out of a scan, with no bound value (every plan before book now is a quote). */
const quotesOnly = () => sql`${s.sessionPlans.source} <> 'booknow'`;
/** True for a book-now plan, which these steps never touch. */
const isBookNow = (plan: { source?: string | null }) =>
  plan.source === "booknow";

/** The plan row, locked. Waits for another holder unless `skipLocked`, when a taken row is null. */
async function lockPlan(
  tx: Tx,
  planId: number,
  skipLocked = false
): Promise<Plan | null> {
  const query = tx
    .select()
    .from(s.sessionPlans)
    .where(eq(s.sessionPlans.id, planId));
  const [row] = skipLocked
    ? await query.for("update", { skipLocked: true })
    : await query.for("update");
  return (row as Plan | undefined) ?? null;
}

async function lockArtist(tx: Tx, artistId: string) {
  await tx
    .select({ id: s.users.id })
    .from(s.users)
    .where(eq(s.users.id, artistId))
    .for("update");
}

async function artistZone(tx: Tx, artistId: string) {
  const [row] = await tx
    .select({ timeZone: s.artistSettings.timeZone })
    .from(s.artistSettings)
    .where(eq(s.artistSettings.userId, artistId))
    .limit(1);
  return (row?.timeZone as string | null | undefined) ?? null;
}

/** Sets `status` on the quote's proposal message, keeping the rest of its metadata. */
async function markProposal(tx: Tx, messageId: number | null, status: string) {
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

/* ---------------------------------------------------------------- lapse */

export type LapseOutcome =
  /** Closed as lapsed. */
  | "lapsed"
  /** Another worker holds the row, or it is no longer a pending quote that has run out. */
  | "skipped"
  /** Stripe shows the client paying: left for the webhook, tried again next tick. */
  | "paying";

/**
 * Closes one quote whose hold has run out, inside the caller's transaction. Takes the plan row with
 * SKIP LOCKED (a quote being paid or changed right now is left alone), then the artist row, and checks
 * again under the locks. A checkout that cannot be paid any more is cancelled at Stripe first; if Stripe
 * refuses (the client paid in between), the error rolls everything back and the webhook fulfils it.
 */
export async function lapseQuote(
  tx: Tx,
  planId: number,
  now: Date
): Promise<LapseOutcome> {
  const plan = await lockPlan(tx, planId, true);
  if (!plan) return "skipped";
  if (
    plan.status !== "pending" ||
    isBookNow(plan) ||
    !quoteExpired(plan.expiresAt, now)
  )
    return "skipped";
  await lockArtist(tx, plan.artistId);

  if (plan.stripeSessionId) {
    const payment = await stripe.paymentIntents.retrieve(plan.stripeSessionId);
    if (PAYING.has(payment.status)) return "paying";
    const expiry = readStamp(plan.expiresAt);
    if (
      payment.status === "requires_action" &&
      expiry &&
      +now < +expiry + CARD_CHECK_GRACE_MS
    )
      return "paying";
    if (payment.status !== "canceled")
      await stripe.paymentIntents.cancel(payment.id);
  }

  await tx
    .update(s.sessionPlans)
    .set({ status: "lapsed", lapsedAt: stamp(now) })
    .where(
      and(eq(s.sessionPlans.id, plan.id), eq(s.sessionPlans.status, "pending"))
    );

  // the client's interest in an offer is let go with the quote, as a decline does
  if (offersEnabled()) {
    const [application] = await tx
      .select({ offerId: s.offerApplications.offerId })
      .from(s.offerApplications)
      .where(
        and(
          eq(s.offerApplications.planId, plan.id),
          eq(s.offerApplications.status, "reserved")
        )
      )
      .limit(1);
    if (application)
      await tx
        .update(s.clientOffers)
        .set({ interestAt: null })
        .where(eq(s.clientOffers.id, application.offerId));
  }
  await releasePlanOffer(tx, plan.id);
  await markProposal(tx, plan.messageId ?? null, "lapsed");

  // a quote made from a waitlist offer puts the client back on the waitlist; one made from a
  // last-minute slot offer is cancelled (they never joined it). Found by a plain read, then changed
  // by primary key, so the update locks that entry alone (sessionPlanId has no index).
  const entries: { id: number; source: string | null }[] = await tx
    .select({ id: s.waitlistEntries.id, source: s.waitlistEntries.source })
    .from(s.waitlistEntries)
    .where(eq(s.waitlistEntries.sessionPlanId, plan.id));
  for (const entry of entries)
    await tx
      .update(s.waitlistEntries)
      .set({ ...closedOfferState(entry.source), sessionPlanId: null })
      .where(
        and(
          eq(s.waitlistEntries.id, entry.id),
          eq(s.waitlistEntries.sessionPlanId, plan.id)
        )
      );

  if (plan.conversationId) {
    await postSystemMessage(tx, {
      conversationId: plan.conversationId,
      senderId: plan.artistId,
      text: "This quote lapsed and its dates are free again",
      metadata: { type: "session_plan_lapsed", sessionPlanId: plan.id },
    });
    await queuePush(tx, {
      toUserId: plan.clientId,
      fromUserId: plan.artistId,
      title: "Your quote has lapsed",
      body: "The deposit was not paid in time, so its dates are free again. Message your artist if you still want them.",
      url: `/chat/${plan.conversationId}`,
      data: { type: "session_plan_lapsed", sessionPlanId: plan.id },
    });
  }
  return "lapsed";
}

/** How long a quote the lapse step could not close (still paying, or failed) is passed over. */
export const LAPSE_RETRY_MS = 30 * 60 * 1000;
/** At most this many quotes are passed over at once; past it the longest-waiting come back first. */
const SET_ASIDE_MAX = 500;
/**
 * Quotes the lapse step could not close, by plan id, with when to try them again. Without it, quotes
 * that stay 'paying' or keep failing would sit at the head of every run's batch for good, and no other
 * quote would ever lapse. Per process: another server, or a restart, simply tries them once more.
 */
const setAside = new Map<number, number>();

/** Forgets every quote set aside, so each is tried on the next run (tests, and nothing else). */
export function resetLapseRetries() {
  setAside.clear();
}

function setQuoteAside(id: number, now: Date) {
  setAside.delete(id);
  setAside.set(id, +now + LAPSE_RETRY_MS);
  while (setAside.size > SET_ASIDE_MAX) {
    const oldest = setAside.keys().next().value;
    if (oldest === undefined) break;
    setAside.delete(oldest);
  }
}

/**
 * The scheduler step: closes up to QUOTE_BATCH quotes whose hold has run out, one transaction each,
 * so one failure (a Stripe refusal, a lost connection) never holds up the others. A quote it could not
 * close is passed over for LAPSE_RETRY_MS, so stuck quotes never keep the rest from their turn.
 */
export async function lapseQuotes(now: Date = new Date()) {
  const result = { lapsed: 0, paying: 0, skipped: 0, failed: 0 };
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
        isNotNull(s.sessionPlans.expiresAt),
        lte(s.sessionPlans.expiresAt, stamp(now)),
        quotesOnly(),
        passOver.length ? notInArray(s.sessionPlans.id, passOver) : undefined
      )
    )
    .orderBy(asc(s.sessionPlans.expiresAt))
    .limit(QUOTE_BATCH);
  for (const { id } of due) {
    try {
      const outcome = await withDatabaseTransaction(tx =>
        lapseQuote(tx, id, now)
      );
      result[outcome]++;
      if (outcome === "paying") setQuoteAside(id, now);
      else setAside.delete(id);
    } catch (error) {
      result.failed++;
      setQuoteAside(id, now);
      console.error(
        `[quotes] Could not lapse quote ${id}; trying again in ${LAPSE_RETRY_MS / 60000} minutes`,
        error
      );
    }
  }
  return result;
}

/* ---------------------------------------------------------------- reminders */

/** Writes the reminder line into the thread and queues the push to the client. */
async function writeReminder(
  tx: Tx,
  plan: Pick<
    Plan,
    "id" | "artistId" | "clientId" | "conversationId" | "expiresAt"
  >,
  timeZone: string | null
) {
  const until = readStamp(plan.expiresAt);
  const by = until ? formatWhen(until, timeZone) : null;
  if (plan.conversationId)
    await postSystemMessage(tx, {
      conversationId: plan.conversationId,
      senderId: plan.artistId,
      text: by
        ? `Reminder: this quote holds its dates until ${by}. Pay the deposit to book them.`
        : "Reminder: this quote is waiting for its deposit.",
      metadata: {
        type: "quote_reminder",
        sessionPlanId: plan.id,
        expiresAt: until ? until.toISOString() : null,
      },
    });
  await queuePush(tx, {
    toUserId: plan.clientId,
    fromUserId: plan.artistId,
    title: "Your quote is waiting",
    body: by
      ? `Pay the deposit by ${by} to keep these dates.`
      : "Your artist is holding a quote for you. Pay the deposit to book the dates.",
    url: plan.conversationId ? `/chat/${plan.conversationId}` : "/bookings",
    data: { type: "quote_reminder", sessionPlanId: plan.id },
  });
}

/**
 * The artist's "Remind now" (sessionPlans.remind). Only the quote's own artist; only a pending quote
 * that has not lapsed; at most once in 12 hours, whether the last reminder was theirs or automatic.
 */
export async function remindQuote(
  tx: Tx,
  planId: number,
  artistId: string,
  now: Date = new Date()
): Promise<{ nudgedAt: string }> {
  const plan = await lockPlan(tx, planId);
  if (!plan)
    throw new TRPCError({ code: "NOT_FOUND", message: "Quote not found" });
  if (plan.artistId !== artistId) throw new TRPCError({ code: "FORBIDDEN" });
  if (
    plan.status !== "pending" ||
    isBookNow(plan) ||
    quoteExpired(plan.expiresAt, now)
  )
    throw new TRPCError({
      code: "CONFLICT",
      message: "This quote is no longer waiting for a deposit.",
    });
  const timeZone = await artistZone(tx, plan.artistId);
  const last = readStamp(plan.nudgedAt);
  if (last && +now - +last < REMIND_GAP_MS)
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: `You reminded them at ${formatWhen(last, timeZone)}`,
    });
  await tx
    .update(s.sessionPlans)
    .set({ nudgedAt: stamp(now) })
    .where(eq(s.sessionPlans.id, plan.id));
  await writeReminder(tx, plan, timeZone);
  return { nudgedAt: now.toISOString() };
}

/**
 * The scheduler step: for artists with remindQuote on, one reminder per held quote once half its hold
 * has passed. Each quote is claimed with UPDATE ... WHERE nudgedAt IS NULL; only the claimer writes the
 * reminder, in the same transaction, so two servers or a restart never send it twice.
 */
export async function nudgeQuotes(now: Date = new Date()) {
  const result = { nudged: 0, failed: 0 };
  const database = await getDb();
  if (!database) return result;
  const nowSeconds = Math.floor(+now / 1000);
  // createdAt is a TIMESTAMP (read as an instant); expiresAt a UTC DATETIME (read as written)
  const due: {
    id: number;
    createdUnix: number | string | null;
    expiresAt: string | null;
  }[] = await database
    .select({
      id: s.sessionPlans.id,
      createdUnix: sql<
        number | string | null
      >`UNIX_TIMESTAMP(${s.sessionPlans.createdAt})`,
      expiresAt: s.sessionPlans.expiresAt,
    })
    .from(s.sessionPlans)
    .innerJoin(
      s.artistSettings,
      eq(s.artistSettings.userId, s.sessionPlans.artistId)
    )
    .where(
      and(
        eq(s.artistSettings.remindQuote, 1),
        eq(s.sessionPlans.status, "pending"),
        quotesOnly(),
        isNull(s.sessionPlans.nudgedAt),
        gt(s.sessionPlans.expiresAt, stamp(now)),
        sql`UNIX_TIMESTAMP(${s.sessionPlans.createdAt}) + TIMESTAMPDIFF(SECOND, '1970-01-01 00:00:00', ${s.sessionPlans.expiresAt}) <= ${2 * nowSeconds}`
      )
    )
    .orderBy(asc(s.sessionPlans.expiresAt))
    .limit(QUOTE_BATCH);
  for (const row of due) {
    const created = Number(row.createdUnix);
    const expires = readStamp(row.expiresAt);
    if (!Number.isFinite(created) || !expires) continue;
    if (+halfWay(new Date(created * 1000), expires) > +now) continue;
    try {
      const sent = await withDatabaseTransaction(async tx => {
        const [claim] = await tx
          .update(s.sessionPlans)
          .set({ nudgedAt: stamp(now) })
          .where(
            and(
              eq(s.sessionPlans.id, row.id),
              eq(s.sessionPlans.status, "pending"),
              quotesOnly(),
              isNull(s.sessionPlans.nudgedAt),
              gt(s.sessionPlans.expiresAt, stamp(now))
            )
          );
        if (Number((claim as { affectedRows?: number })?.affectedRows) !== 1)
          return false;
        const [plan] = await tx
          .select()
          .from(s.sessionPlans)
          .where(eq(s.sessionPlans.id, row.id))
          .limit(1);
        if (!plan) return false;
        await writeReminder(tx, plan, await artistZone(tx, plan.artistId));
        return true;
      });
      if (sent) result.nudged++;
    } catch (error) {
      result.failed++;
      console.error(
        `[quotes] Could not nudge quote ${row.id}; trying again next run`,
        error
      );
    }
  }
  return result;
}
