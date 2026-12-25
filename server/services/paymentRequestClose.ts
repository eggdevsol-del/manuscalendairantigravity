import { SUPPORT_EMAIL } from "../../shared/support";
import { randomUUID } from "crypto";
import { TRPCError } from "@trpc/server";
import { and, asc, eq, gt, lte } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { stripe } from "./stripe";
import { getDb, withDatabaseTransaction } from "./core";
import { offersEnabled } from "./offerAvailability";
import { cancelOfferBalance } from "./offerBalance";

const IN_FLIGHT =
  "A card payment for this sitting is going through. Wait a minute, refresh and check before recording cash.";
const UNKNOWN_LINK =
  "A payment link for this sitting needs checking before cash can be recorded.";

/**
 * Closes every way the client could still pay a sitting by card after the artist records the
 * money another way: pending payment links (/pay/) and balance links (/balance/, sent from chat
 * and by the morning reminder). Call inside the transaction that changes the balance, after the
 * appointment row is locked. The Stripe webhook and both checkout endpoints take the same lock,
 * so a card payment either lands first (and this refuses) or finds its link closed.
 *
 * A Checkout Session is expired, a PaymentIntent cancelled. A payment Stripe has already taken
 * or is still processing refuses the whole change, so nothing is recorded twice.
 */
export async function closeOpenPaymentLinks(
  db: any,
  appointmentId: number
): Promise<number> {
  const pending = await db
    .select()
    .from(s.paymentRequests)
    .where(
      and(
        eq(s.paymentRequests.appointmentId, appointmentId),
        eq(s.paymentRequests.status, "pending")
      )
    )
    .for("update");
  for (const request of pending)
    await retirePaymentRequestCheckout(db, request);
  // The balance payment this server last offered is stored on the sitting under this same lock,
  // so it is always found. Older ones, offered before the column existed, are found by their
  // metadata as offerBalance's retireLegacyPayments does (Stripe's search can lag a minute).
  const [sitting] = await db
    .select({ openBalancePaymentId: s.appointments.openBalancePaymentId })
    .from(s.appointments)
    .where(eq(s.appointments.id, appointmentId))
    .for("update");
  if (sitting?.openBalancePaymentId) {
    const stored = await findIntent(sitting.openBalancePaymentId, IN_FLIGHT);
    if (stored) await retireBalanceIntent(db, stored);
    await db
      .update(s.appointments)
      .set({ openBalancePaymentId: null })
      .where(eq(s.appointments.id, appointmentId));
  }
  for await (const intent of stripe.paymentIntents.search({
    query: `metadata['bookingId']:'${appointmentId}'`,
    limit: 100,
  })) {
    if (intent.metadata?.type === "balance")
      await retireBalanceIntent(db, intent);
  }
  if (pending.length)
    await db
      .update(s.paymentRequests)
      .set({ status: "cancelled" })
      .where(
        and(
          eq(s.paymentRequests.appointmentId, appointmentId),
          eq(s.paymentRequests.status, "pending")
        )
      );
  return pending.length;
}

/**
 * Closes the card checkout behind one payment request (/pay/ link) so it can no longer be paid.
 * A Checkout Session is expired, a PaymentIntent cancelled. While Stripe has taken the payment, or
 * is still taking it, this refuses (CONFLICT) so the caller changes nothing and the payment is
 * recorded by its webhook. A reference this server did not make refuses rather than guess. Call
 * with the sitting's row locked; it writes nothing itself.
 */
export async function retirePaymentRequestCheckout(
  _db: any,
  request: { stripeCheckoutSessionId: string | null },
  words: { busy: string; unknown: string } = {
    busy: IN_FLIGHT,
    unknown: UNKNOWN_LINK,
  }
): Promise<void> {
  const id = request.stripeCheckoutSessionId;
  if (!id) return;
  if (id.startsWith("cs_")) {
    const session = await stripe.checkout.sessions.retrieve(id);
    if (session.status === "complete" || session.payment_status === "paid")
      throw new TRPCError({ code: "CONFLICT", message: words.busy });
    if (session.status === "open") {
      try {
        await stripe.checkout.sessions.expire(id);
      } catch {
        // Stripe refuses to expire a session that completed a moment ago.
        throw new TRPCError({ code: "CONFLICT", message: words.busy });
      }
    }
  } else if (id.startsWith("pi_")) {
    const intent = await stripe.paymentIntents.retrieve(id);
    if (["processing", "succeeded", "requires_capture"].includes(intent.status))
      throw new TRPCError({ code: "CONFLICT", message: words.busy });
    if (intent.status !== "canceled") {
      try {
        await stripe.paymentIntents.cancel(id);
      } catch {
        throw new TRPCError({ code: "CONFLICT", message: words.busy });
      }
    }
  } else {
    throw new TRPCError({ code: "CONFLICT", message: words.unknown });
  }
}

const LAPSED_BUSY =
  "A card payment on the last link for this sitting is going through. Wait a minute and refresh before sending a new one.";
const LAPSED_UNKNOWN =
  `The last payment link for this sitting needs checking before a new one can be sent. Email ${SUPPORT_EMAIL}.`;

/** True for an error thrown by the Stripe client (its type names a Stripe error class), as
 *  opposed to a database fault. */
export function isStripeError(error: unknown): boolean {
  const type = (error as { type?: unknown } | null)?.type;
  return typeof type === "string" && type.startsWith("Stripe");
}

/**
 * True when closing a lapsed link refused or Stripe failed, so the caller may go on without a new
 * link: the refusal or Stripe fault left the database as it was. A database fault is false, because
 * the transaction it happened in can no longer be trusted.
 */
export function lapsedCloseRefused(error: unknown): boolean {
  return error instanceof TRPCError || isStripeError(error);
}

/** A moment as the database stores payment_requests.expiresAt (UTC, "YYYY-MM-DD HH:MM:SS"). */
const storedTime = (moment: Date) =>
  moment.toISOString().slice(0, 19).replace("T", " ");

/** True once a payment request is past its expiry, so it can no longer be paid. */
export function paymentRequestLapsed(
  request: { expiresAt?: string | null },
  now: Date = new Date()
): boolean {
  if (!request.expiresAt) return false;
  const at = new Date(request.expiresAt.replace(" ", "T") + "Z").getTime();
  return Number.isFinite(at) && at <= now.getTime();
}

/**
 * Closes the payment requests of one sitting whose 48 hours have passed, so a lapsed link never
 * blocks a new one. Call inside a transaction that already holds the appointment row FOR UPDATE:
 * the lock order is always appointment, then payment_requests, as for creating a checkout.
 *
 * Each lapsed row's checkout is closed first (and an offer checkout opened for it), then the row
 * is marked expired only if it is still pending. A payment going through on the lapsed link
 * refuses with CONFLICT and leaves the row pending, so its webhook records it and nothing is
 * taken twice. Running it again changes nothing more. Returns how many rows were marked expired.
 */
export async function expireLapsedRequests(
  db: any,
  appointmentId: number,
  now: Date
): Promise<number> {
  const lapsed = await db
    .select()
    .from(s.paymentRequests)
    .where(
      and(
        eq(s.paymentRequests.appointmentId, appointmentId),
        eq(s.paymentRequests.status, "pending"),
        lte(s.paymentRequests.expiresAt, storedTime(now))
      )
    )
    .for("update");
  let expired = 0;
  for (const request of lapsed) {
    await retirePaymentRequestCheckout(db, request, {
      busy: LAPSED_BUSY,
      unknown: LAPSED_UNKNOWN,
    });
    if (offersEnabled()) {
      const active = await db.query.offerBalanceCheckouts.findFirst({
        where: eq(s.offerBalanceCheckouts.activeKey, String(appointmentId)),
      });
      if (active && active.requestId === request.id)
        try {
          await cancelOfferBalance(db, appointmentId);
        } catch (error) {
          // A database fault is not a refusal: it goes through as itself so the whole transaction
          // rolls back and nobody carries on inside it.
          if (isStripeError(error))
            throw new TRPCError({ code: "CONFLICT", message: LAPSED_BUSY });
          throw error;
        }
    }
    await db
      .update(s.paymentRequests)
      .set({ status: "expired" })
      .where(
        and(
          eq(s.paymentRequests.id, request.id),
          eq(s.paymentRequests.status, "pending")
        )
      );
    expired++;
  }
  return expired;
}

/** How many sittings one page of expireLapsedPaymentRequests reads. */
export const LAPSED_BATCH = 100;
/** The most sittings one run tries; the walk carries on from there next run. */
export const LAPSED_RUN_LIMIT = 1000;
/** Where the last run stopped when it hit LAPSED_RUN_LIMIT, so the next run carries on from there
 *  and sittings further along are never starved by ones that keep refusing. */
let lapsedCursor = 0;

/** Starts the next run from the first sitting again (for tests). */
export function resetLapsedCursor(): void {
  lapsedCursor = 0;
}

/**
 * Scheduler step: closes lapsed payment requests across all sittings. Each sitting runs in its own
 * transaction that locks the appointment first, so one sitting's Stripe failure is logged, leaves
 * its rows pending for the next run, and never holds up the rest.
 *
 * Sittings are walked in id order, a page at a time, past any that refuse, so sittings whose links
 * keep refusing (a payment still being reconciled, a reference this server did not make) can never
 * fill every page and stop newer lapsed links being closed.
 */
export async function expireLapsedPaymentRequests(
  now: Date = new Date()
): Promise<{ expired: number; failed: number }> {
  const database = await getDb();
  if (!database) return { expired: 0, failed: 0 };
  let expired = 0;
  let failed = 0;
  let tried = 0;
  let after = lapsedCursor;
  for (;;) {
    const rows: { appointmentId: number }[] = await database
      .selectDistinct({ appointmentId: s.paymentRequests.appointmentId })
      .from(s.paymentRequests)
      .where(
        and(
          eq(s.paymentRequests.status, "pending"),
          lte(s.paymentRequests.expiresAt, storedTime(now)),
          gt(s.paymentRequests.appointmentId, after)
        )
      )
      .orderBy(asc(s.paymentRequests.appointmentId))
      .limit(LAPSED_BATCH);
    for (const { appointmentId } of rows) {
      after = appointmentId;
      tried++;
      try {
        expired += await withDatabaseTransaction(async tx => {
          const [sitting] = await tx
            .select({ id: s.appointments.id })
            .from(s.appointments)
            .where(eq(s.appointments.id, appointmentId))
            .for("update");
          // payment_requests rows cascade with their sitting, so a missing one has nothing left
          if (!sitting) return 0;
          return expireLapsedRequests(tx, appointmentId, now);
        });
      } catch (error) {
        failed++;
        console.error(
          `[payments] Could not close the lapsed payment link for sitting ${appointmentId}; trying again next run`,
          error
        );
      }
      if (tried >= LAPSED_RUN_LIMIT) {
        // Out of time for this run: the next one carries on after this sitting.
        lapsedCursor = after;
        return { expired, failed };
      }
    }
    if (rows.length < LAPSED_BATCH) break;
  }
  // Walked to the last sitting; the next run starts from the first again.
  lapsedCursor = 0;
  return { expired, failed };
}

/** Cancels a balance payment the client has not paid; refuses while one is being paid. */
async function retireBalanceIntent(
  db: any,
  intent: { id: string; status: string }
): Promise<void> {
  if (["processing", "requires_capture"].includes(intent.status))
    throw new TRPCError({ code: "CONFLICT", message: IN_FLIGHT });
  if (intent.status === "succeeded") {
    const recorded = await db.query.paymentLedger.findFirst({
      where: eq(s.paymentLedger.stripePaymentId, intent.id),
    });
    if (!recorded)
      throw new TRPCError({ code: "CONFLICT", message: IN_FLIGHT });
  } else if (intent.status !== "canceled") {
    try {
      await stripe.paymentIntents.cancel(intent.id);
    } catch {
      throw new TRPCError({ code: "CONFLICT", message: IN_FLIGHT });
    }
  }
}

/** Stripe's current view of an intent, or null when Stripe no longer has it (for example an id
 *  from test mode after switching to live). Other Stripe errors refuse with `failure`. */
async function findIntent(
  id: string,
  failure: string
): Promise<{
  id: string;
  status: string;
  amount?: number;
  client_secret?: string | null;
} | null> {
  try {
    return await stripe.paymentIntents.retrieve(id);
  } catch (error: any) {
    if (error?.code === "resource_missing") return null;
    throw new TRPCError({ code: "CONFLICT", message: failure });
  }
}

const LIVE = [
  "requires_payment_method",
  "requires_confirmation",
  "requires_action",
];
const CLIENT_BUSY =
  "A payment for this sitting is already going through. Check back in a minute before paying again.";

/**
 * Gives the client one payable balance PaymentIntent for a sitting, decided under the sitting's
 * lock so it cannot cross with cash being recorded. Returns null when the sitting no longer owes
 * `chargedCents` (the caller says the balance changed).
 *
 * The intent stored on the sitting is reused while it is live and charges `clientTotalCents`, so
 * two taps or two tabs share one intent. Otherwise it is retired and a new one is made with a key
 * unique to this attempt, so Stripe can never replay an intent that was cancelled since. The new
 * id is stored before the lock is released, so recording cash always finds it.
 */
export async function openBalanceIntent(
  bookingId: number,
  chargedCents: number,
  clientTotalCents: number,
  create: (
    idempotencyKey: string
  ) => Promise<{ clientSecret: string; paymentIntentId: string }>
): Promise<{ clientSecret: string; paymentIntentId: string } | null> {
  let made: string | null = null;
  try {
    const result = await withDatabaseTransaction(async tx => {
      const [sitting] = await tx
        .select()
        .from(s.appointments)
        .where(eq(s.appointments.id, bookingId))
        .for("update");
      if (
        !sitting ||
        sitting.status === "cancelled" ||
        // a no-show keeps what was paid; nothing more is payable on it
        sitting.status === "no-show" ||
        sitting.paymentStatus === "fully_paid" ||
        (sitting.remainingBalanceCents ?? 0) !== chargedCents
      )
        return null;
      if (sitting.openBalancePaymentId) {
        const stored = await findIntent(
          sitting.openBalancePaymentId,
          CLIENT_BUSY
        );
        if (
          stored &&
          LIVE.includes(stored.status) &&
          stored.amount === clientTotalCents &&
          stored.client_secret
        )
          return {
            clientSecret: stored.client_secret,
            paymentIntentId: stored.id,
          };
        if (stored)
          await retireBalanceIntent(tx, stored).catch(() => {
            throw new TRPCError({ code: "CONFLICT", message: CLIENT_BUSY });
          });
      }
      const fresh = await create(
        `booking-${bookingId}-balance-${randomUUID()}`
      );
      made = fresh.paymentIntentId;
      await tx
        .update(s.appointments)
        .set({ openBalancePaymentId: fresh.paymentIntentId })
        .where(eq(s.appointments.id, bookingId));
      return fresh;
    });
    made = null; // stored and committed
    return result;
  } finally {
    // An intent made but not stored never reaches the client; cancel it so nothing is left payable.
    if (made)
      try {
        await stripe.paymentIntents.cancel(made);
      } catch {}
  }
}

/**
 * After a card payment lands, closes the other ways the client could still pay the sitting: the
 * stored balance intent (unless it is the one just paid; its amount is out of date either way) and
 * any pending payment link asking for more than is now owed. Runs inside the webhook's transaction,
 * which holds the sitting's lock. Stripe failures are logged and skipped, so a Stripe hiccup
 * cannot make the webhook drop a real payment; database errors are not caught, so the transaction
 * rolls back whole and Stripe retries. A payment already being paid is left alone and kept on the
 * sitting, so recording cash still refuses until it is recorded.
 */
export async function closeOtherPaymentWays(
  db: any,
  appointmentId: number,
  paidRef: string | null,
  remainingAfterCents: number
): Promise<void> {
  const fromStripe = async <T>(
    call: () => Promise<T>
  ): Promise<T | undefined> => {
    try {
      return await call();
    } catch (error) {
      console.error(
        `[payments] Could not close another way to pay sitting ${appointmentId}`,
        error
      );
      return undefined;
    }
  };

  const [sitting] = await db
    .select({ openBalancePaymentId: s.appointments.openBalancePaymentId })
    .from(s.appointments)
    .where(eq(s.appointments.id, appointmentId))
    .for("update");
  const stored = sitting?.openBalancePaymentId;
  if (stored && stored !== paidRef) {
    let gone = false;
    try {
      const intent = await stripe.paymentIntents.retrieve(stored);
      if (intent.status === "canceled") gone = true;
      else if (LIVE.includes(intent.status))
        gone = !!(await fromStripe(() => stripe.paymentIntents.cancel(stored)));
    } catch (error: any) {
      if (error?.code === "resource_missing") gone = true;
      else
        console.error(
          `[payments] Could not check the balance payment for sitting ${appointmentId}`,
          error
        );
    }
    if (gone)
      await db
        .update(s.appointments)
        .set({ openBalancePaymentId: null })
        .where(eq(s.appointments.id, appointmentId));
  }

  const pending = await db
    .select()
    .from(s.paymentRequests)
    .where(
      and(
        eq(s.paymentRequests.appointmentId, appointmentId),
        eq(s.paymentRequests.status, "pending")
      )
    )
    .for("update");
  for (const request of pending) {
    // A link still within what is owed stays valid.
    if (request.amountCents <= remainingAfterCents) continue;
    const id: string | null = request.stripeCheckoutSessionId;
    if (id === paidRef) continue;
    if (id?.startsWith("cs_")) {
      const session = await fromStripe(() =>
        stripe.checkout.sessions.retrieve(id)
      );
      if (!session || session.status === "complete") continue;
      if (
        session.status === "open" &&
        !(await fromStripe(() => stripe.checkout.sessions.expire(id)))
      )
        continue;
    } else if (id?.startsWith("pi_")) {
      const intent = await fromStripe(() => stripe.paymentIntents.retrieve(id));
      if (!intent) continue;
      if (intent.status !== "canceled") {
        if (!LIVE.includes(intent.status)) continue;
        if (!(await fromStripe(() => stripe.paymentIntents.cancel(id))))
          continue;
      }
    }
    await db
      .update(s.paymentRequests)
      .set({ status: "cancelled" })
      .where(eq(s.paymentRequests.id, request.id));
  }
}
