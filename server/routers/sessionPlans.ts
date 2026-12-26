import { artistCanAcceptPayments } from "../services/artistPaymentReadiness";
import {
  confirmedOutsideHoursInput,
  requireHoursConfirmed,
} from "../services/businessHoursGuard";
import {
  conflictMessage,
  firstBusyConflict,
  itemRange,
  offerGroupOfPlan,
  overlappingCheckouts,
  PAYER_KINDS,
  WRITER_KINDS,
} from "../services/busyTime";
import { returnPlanEntry } from "../services/waitlistOffers";
import { offersEnabled } from "../services/offerAvailability";
import {
  cancelCheckouts,
  fulfillSessionPlan,
} from "../services/sessionPlanFulfillment";
import {
  cancelPlanOfferCheckout,
  planOfferOptions,
  setPlanOffer,
  releasePlanOffer,
  validateReservedPlanOffer,
} from "../services/offerCheckout";
import {
  readPresentedPlans,
  readPresentedPlansFromDatabase,
  sessionPlanSignature,
} from "../services/sessionPlanPresentation";
import { effectivePaymentTier } from "../services/paymentEntitlements";
import {
  calculateTransactionFees,
  requireTierDeposit,
  resolveDepositPercentage,
  roundCents,
} from "../domain/fees";
import { withDatabaseTransaction } from "../services/core";
import { stripe } from "../services/stripe";
import {
  publicArtistColumns,
  publicUserColumns,
  requireConversationAccess,
  requireArtist,
} from "../services/access";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { artistProcedure, protectedProcedure, router } from "../_core/trpc";
import * as db from "../db";
import { eq, and, desc, gt, gte, inArray, isNull, or } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { startPlanDeposit } from "../services/planDeposit";
import { withPlanZone } from "../services/planZone";
import {
  checkPolicyShown,
  readCancellationPolicy,
  recordPolicyShown,
} from "../services/cancellationPolicy";
import { POLICY_SHOWN_MAX } from "../../shared/cancellationPolicy";
import {
  answerNotEmailed,
  emailAnswer,
  ensureGuestClient,
  isGuestClientId,
  NOBODY_TO_ANSWER,
  unclaimedLead,
  type AnswerEmail,
} from "../services/leadClaim";
import { emailQuoteReady } from "../services/clientEmails";
import { emailAvailable } from "../services/email";
import {
  bookNowStartProblem,
  holdEnded,
  holdUntilFrom,
  HOLD_ENDED_MESSAGE,
  markBookNowMessage,
  SERVICE_CHANGED_MESSAGE,
  stamp as holdStamp,
  startProblemMessage,
  TIME_TAKEN_MESSAGE,
} from "../services/bookNowHolds";
import { bookableService } from "../../shared/publicServices";
import { requireAdult } from "../services/clientAge";
import { messagingBlocked } from "../services/safety";
import { MESSAGING_BLOCKED } from "../../shared/safety";
import { assertTakingRequests } from "../services/bookingRequestsOpen";
import { openingsOn } from "../services/publicOpenings";
import { formatWhen, queuePush } from "../services/notify";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { postSystemMessage } from "../services/notify";
import {
  quoteExpired,
  quoteExpiry,
  readStamp as readPlanStamp,
  remindQuote,
  stamp as planStamp,
} from "../services/quoteLapse";

/** The words for a payment refused because another client is paying for the same time. */
export const SOMEONE_PAYING_MESSAGE =
  "Someone else is paying for this time right now. Ask your artist for another time.";
/** Stripe states in which another client's payment is going through (or has gone through). */
const PAYING_STATES = new Set(["processing", "succeeded", "requires_capture"]);

/** The words for a refused payment of a quote whose hold has run out. */
export const LAPSED_MESSAGE =
  "This quote has lapsed. Ask your artist to send it again.";
/** The words for a replace whose old quote has moved on. */
export const REPLACED_MESSAGE =
  "That quote has already been paid, declined or replaced.";
/** The words for a replace refused because the client is paying the old quote. */
export const PAYING_MESSAGE =
  "They are paying that quote right now. Wait for it to confirm before changing it.";
/** Payment states that mean the client is paying: the quote is left alone. */
const PAYING_STATUSES = new Set(["processing", "succeeded", "requires_capture"]);

/**
 * Cancels the replaced quote's checkout. If the client completed it in the moment since it was read,
 * Stripe refuses: that is told calmly (the caller's transaction rolls back and the webhook books the
 * payment) instead of failing with a masked error. Any other failure is passed on.
 */
async function cancelReplacedCheckout(paymentIntentId: string) {
  try {
    await stripe.paymentIntents.cancel(paymentIntentId);
  } catch (error) {
    const now = await stripe.paymentIntents
      .retrieve(paymentIntentId)
      .catch(() => null);
    if (now && PAYING_STATUSES.has(now.status))
      throw new TRPCError({ code: "CONFLICT", message: PAYING_MESSAGE });
    if (now?.status === "canceled") return;
    throw error;
  }
}

/** Lapsed quotes stay on the artist's board this long, for the re-quote postcards. */
const LAPSED_BOARD_MS = 14 * 24 * 60 * 60 * 1000;

/** One proposed sitting of a quote still waiting for its deposit, as the calendar draws it. */
export interface BoardItem {
  planId: number;
  conversationId: number | null;
  clientId: string;
  clientName: string | null;
  clientAvatar: string | null;
  sessionIndex: number;
  startsAt: string;
  durationMinutes: number;
  estimateCents: number;
  depositCents: number;
  planDepositTotalCents: number;
  createdAt: string | null;
  /** When the quote lets its dates go; null when it holds nothing and never lapses. */
  expiresAt: string | null;
  /** When the client was last reminded; null until a reminder is sent. */
  nudgedAt: string | null;
  /** A checkout was started for it. */
  hasCheckout: boolean;
  /** 'lapsed' rows come only with includeLapsed, for the re-quote postcards. */
  status: "pending" | "lapsed";
  /** When a lapsed quote lapsed; null for a pending one. */
  lapsedAt: string | null;
  /** A lapsed quote the artist has since sent a newer quote for in the same conversation. */
  requoted: boolean;
  /** True while the plan keeps its dates from everyone else, by busy time's own rule. */
  holdsTime: boolean;
  /** A client booking the time themselves (source 'booknow'), not a quote the artist sent. */
  bookNow: boolean;
}

/**
 * Whether a pending plan holds its dates now, as busy time reads it (services/busyTime.ts quotes): a
 * quote while its expiresAt is ahead; a book-now plan while its holdUntil is ahead or its checkout is
 * open. Any other unpaid quote holds nothing: another client can book the time.
 */
export function planHoldsTime(
  plan: {
    expiresAt?: string | null;
    source?: string | null;
    holdUntil?: string | null;
    stripeSessionId?: string | null;
  },
  now: number = Date.now()
): boolean {
  const ahead = (at?: string | null) => !!at && +readStamp(at) > now;
  return (
    ahead(plan.expiresAt) ||
    (plan.source === "booknow" &&
      (ahead(plan.holdUntil) || !!plan.stripeSessionId))
  );
}

/** The database's UTC "YYYY-MM-DD HH:mm:ss" (or an ISO string) as a Date. */
const readStamp = (value: string) =>
  new Date(
    /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`
  );

/** A stored time as ISO, or null. */
const isoOrNull = (value: string | null | undefined) => {
  const at = readPlanStamp(value);
  return at ? at.toISOString() : null;
};

/** Stripe states in which the client's own payment of a quote is going through. */
const OWN_PAYMENT_GOING = new Set(["processing", "succeeded", "requires_capture"]);

/**
 * The words for an accept past the hold while the client's own card check (3D Secure) is still open:
 * nothing is charged yet, but it may be if they finish it, so they are never told the quote lapsed.
 */
export const CARD_CHECK_MESSAGE =
  "Your bank is still checking this payment. Finish the card check if it is open, then check Bookings for confirmation; do not pay again.";

/**
 * A quote's deadline as the screens read it: `expiresAt` as ISO (null when the quote holds nothing and
 * never lapses), and `lapsed`: closed as lapsed, or still pending with its hold run out. A pending quote
 * with a `paymentState` (its payment on its way, or a checkout the caller could not check) or a
 * `depositRecorded` is never called lapsed: a payment that went through is always honoured. The caller
 * must pass what it knows of the payment; a raw row with a checkout is passed as possibly paying.
 */
export function withDeadline<
  T extends {
    status: string;
    expiresAt?: string | null;
    holdUntil?: string | null;
    paymentState?: string | null;
    depositRecorded?: boolean;
  },
>(plan: T, now: Date) {
  const paying = !!plan.paymentState || !!plan.depositRecorded;
  return {
    ...plan,
    // a book-now plan's hold, as ISO, when the row carries one
    ...("holdUntil" in plan ? { holdUntil: isoOrNull(plan.holdUntil) } : {}),
    expiresAt: isoOrNull(plan.expiresAt),
    lapsed:
      plan.status === "lapsed" ||
      (plan.status === "pending" &&
        !paying &&
        quoteExpired(plan.expiresAt, now)),
  };
}

/** A JSON snapshot read calmly: anything unreadable is an empty object. */
function readJson(text: string | null | undefined): Record<string, any> {
  try {
    const parsed = JSON.parse(text || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** A whole number of cents from a snapshot, or null when it is missing or not a count of cents. */
const centsOrNull = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;

/**
 * The deposit before an offer, from the plan as it was when the offer was applied
 * (offerApplications.originalJson, written by setPlanOffer): the whole deposit and each sitting's,
 * matched to the plan's items by id. A missing field reads as null (very old applications).
 */
export function originalDeposits(
  originalJson: string | null | undefined,
  items: readonly { id: number; depositCents: number }[]
) {
  const original = readJson(originalJson);
  const before = new Map<number, number | null>();
  if (Array.isArray(original.items))
    for (const row of original.items)
      if (row && typeof row === "object" && Number.isSafeInteger(row.id))
        before.set(row.id, centsOrNull(row.depositCents));
  return {
    originalDepositTotalCents: centsOrNull(original.depositTotalCents),
    items: items.map(item => ({
      id: item.id,
      originalDepositCents: before.get(item.id) ?? null,
      depositCents: item.depositCents,
    })),
  };
}

/** The studio rule getArtistCalendar uses: an active owner or manager of the artist's active studio. */
async function requireStudioManagerOf(
  dbRef: any,
  userId: string,
  artistId: string
) {
  const member = await dbRef.query.studioMembers.findFirst({
    where: (sm: any, { eq, and }: any) =>
      and(eq(sm.userId, artistId), eq(sm.status, "active")),
  });
  const requester = member?.studioId
    ? await dbRef.query.studioMembers.findFirst({
        where: (sm: any, { eq, and }: any) =>
          and(eq(sm.studioId, member.studioId), eq(sm.userId, userId)),
      })
    : null;
  if (
    !requester ||
    requester.status !== "active" ||
    (requester.role !== "owner" && requester.role !== "manager")
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Not authorized to view this calendar",
    });
}

/* ---------------------------------------------------------------- book now */

/** The words for a service the client may no longer book without a quote. */
export const NOT_BOOKABLE_MESSAGE =
  "This service can't be booked online right now. Send a request instead.";
/** The words while the artist's page shows no openings to book. */
export const NO_ONLINE_BOOKING_MESSAGE =
  "This artist isn't taking online bookings right now. Send a request instead.";
/** The words while the artist cannot take card payments. */
export const NO_CARD_PAYMENTS_MESSAGE =
  "This artist can't take card payments yet. Send a request instead.";
/** The words while one of the client's own earlier book-now plans is being changed elsewhere. */
export const EARLIER_BOOKING_BUSY_MESSAGE =
  "Your earlier booking with this artist is being updated. Try again in a moment.";
/** The words while the client's payment for another held time is going through. */
export const EARLIER_PAYMENT_GOING_MESSAGE =
  "Your payment for another time with this artist is still going through. Check Bookings before booking again.";

export const bookNowInput = z.object({
  artistSlug: z.string().trim().min(1).max(50),
  serviceName: z.string().trim().min(1).max(255),
  startsAt: z.string().datetime(),
  /** What the client was shown: only ever compared with the artist's own row. */
  expectedPriceCents: z.number().int().nonnegative(),
  expectedMinutes: z.number().int().positive().max(1440),
  requestId: z.string().uuid(),
  birthdate: z.string().trim().max(20).optional(),
  acceptedTerms: z.literal(true),
  /** The cancellation policy the pay screen showed. */
  policyShown: z.string().max(POLICY_SHOWN_MAX).optional(),
});
export type BookNowInput = z.infer<typeof bookNowInput>;

export interface BookNowResult {
  sessionPlanId: number;
  conversationId: number;
  clientSecret: string;
  depositTotalCents: number;
  platformFeeCents: number;
  totalCents: number;
  /** When the time stops being held, as ISO. */
  holdUntil: string;
}

/** The service a plan's proposal message names, or "" when it names none. */
async function proposalService(tx: any, messageId: number | null | undefined) {
  if (!messageId) return "";
  const [message] = await tx
    .select({ metadata: schema.messages.metadata })
    .from(schema.messages)
    .where(eq(schema.messages.id, messageId))
    .limit(1);
  const name = readJson(message?.metadata ?? null).serviceName;
  return typeof name === "string" ? name : "";
}

/** The words when Stripe cannot say whether the artist takes card payments. */
export const PAYMENTS_CHECK_MESSAGE =
  "We could not check this artist's card payments just now. Try again in a minute.";
/** The words when Stripe cannot say whether another client is paying for the time. */
export const TIME_CHECK_MESSAGE =
  "We could not check this time just now. Try again in a minute.";

/** What createFromService learns before its transaction, and what the transaction hands back. */
export interface BookNowWork {
  /** The checkout this call created, so the caller cancels it if the transaction does not commit. */
  intent: string | null;
  /** Checkouts of the client's own earlier holds, released by this call: cancelled after commit. */
  release: string[];
}

/**
 * The part of book now made before its transaction, with no lock held and nothing written: the artist
 * by slug (a plain read: the mapping needs no lock), whether they take card payments (read once here,
 * so the reads inside the transaction come from the readiness cache and never refresh the artist's
 * settings row under the artist lock), and the artist's connected calendar for the picked time (a
 * network read, as funnel.submitPublicBooking and client move requests make before any lock: a time
 * the openings would not offer is not one a client may book). The calendar is read only when every
 * other check that needs no lock passes; the transaction makes them all again, under the lock.
 */
export async function lookUpBookNow(
  database: any,
  clientId: string,
  input: BookNowInput,
  now: Date = new Date()
): Promise<{ artistId: string }> {
  const settings = await database.query.artistSettings.findFirst({
    where: eq(
      schema.artistSettings.publicSlug,
      input.artistSlug.trim().toLowerCase()
    ),
  });
  if (!settings?.userId)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "We could not find that artist.",
    });
  const artistId: string = settings.userId;
  if (artistId === clientId)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Use a client account to book.",
    });
  if (!openingsOn(settings)) return { artistId };
  if (settings.stripeConnectAccountId) {
    try {
      await artistCanAcceptPayments(settings);
    } catch {
      throw new TRPCError({
        code: "CONFLICT",
        message: PAYMENTS_CHECK_MESSAGE,
      });
    }
  }
  const service = bookableService(settings.services, input.serviceName);
  const start = new Date(input.startsAt);
  if (
    !service ||
    service.priceCents !== input.expectedPriceCents ||
    service.minutes !== input.expectedMinutes ||
    bookNowStartProblem(settings, start, service.minutes, now)
  )
    return { artistId };
  const end = new Date(+start + service.minutes * 60000);
  if (
    await firstBusyConflict(database, artistId, start, end, {
      kinds: ["external"],
      includeExternal: true,
      now,
    })
  )
    throw new TRPCError({ code: "CONFLICT", message: TIME_TAKEN_MESSAGE });
  return { artistId };
}

/**
 * sessionPlans.createFromService inside its transaction, for the artist lookUpBookNow found. Every
 * check comes before any write, and the Stripe call that cannot be undone comes last: the new checkout
 * is created once the plan is stored, and `work.intent` names it as soon as Stripe made it, so the
 * caller cancels it if the transaction does not commit. Checkouts of the client's own earlier holds
 * are only listed in `work.release`: the caller cancels them once this commits, so a rollback never
 * leaves an earlier hold pending with its checkout cancelled.
 *
 * Locks: the artist's users row FOR UPDATE is the first statement, so under REPEATABLE READ every
 * later read sees what other writers committed while this one waited (the same artist lock
 * sessionPlans.create and fulfilment take). No lock is taken on the artist's settings row. The
 * client's own earlier book-now plans are then taken with SKIP LOCKED, never waited for, since the
 * sweep and accept take a plan before the artist.
 */
export async function createBookNowPlan(
  tx: any,
  clientId: string,
  input: BookNowInput,
  work: BookNowWork,
  artistId: string,
  now: Date = new Date()
): Promise<BookNowResult> {
  const start = new Date(input.startsAt);
  await tx
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.id, artistId))
    .for("update");

  const settings = await tx.query.artistSettings.findFirst({
    where: eq(schema.artistSettings.userId, artistId),
  });
  // the page address still names this artist: it was read before the lock
  if (
    !settings ||
    String(settings.publicSlug ?? "").toLowerCase() !==
      input.artistSlug.trim().toLowerCase()
  )
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "We could not find that artist.",
    });
  assertTakingRequests(settings);
  if (!openingsOn(settings))
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: NO_ONLINE_BOOKING_MESSAGE,
    });
  if (
    !settings.stripeConnectAccountId ||
    !(await artistCanAcceptPayments(settings))
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: NO_CARD_PAYMENTS_MESSAGE,
    });
  if (await messagingBlocked(tx, clientId, artistId))
    throw new TRPCError({ code: "FORBIDDEN", message: MESSAGING_BLOCKED });

  // 18 or over on the artist's own date; a typed date is kept only on an account that had none
  const [client] = await tx
    .select({ birthday: schema.users.birthday })
    .from(schema.users)
    .where(eq(schema.users.id, clientId))
    .limit(1);
  const dob = requireAdult({
    storedBirthday: client?.birthday,
    typed: input.birthdate,
    timeZone: settings.timeZone,
    now,
  });

  // price, length and deposit come only from the artist's own rows; the client's figures are a guard
  const service = bookableService(settings.services, input.serviceName);
  if (!service)
    throw new TRPCError({ code: "CONFLICT", message: NOT_BOOKABLE_MESSAGE });
  if (
    service.priceCents !== input.expectedPriceCents ||
    service.minutes !== input.expectedMinutes
  )
    throw new TRPCError({ code: "CONFLICT", message: SERVICE_CHANGED_MESSAGE });
  const tier = await effectivePaymentTier(settings);
  const pct = resolveDepositPercentage(tier, settings.depositPercentage ?? null);
  const depositCents = roundCents((service.priceCents * pct) / 100);
  if (depositCents < 100)
    throw new TRPCError({ code: "CONFLICT", message: NOT_BOOKABLE_MESSAGE });
  const platformFeeCents = calculateTransactionFees(
    depositCents,
    tier
  ).platformFeeCents;

  // the artist's hours alone: notice, horizon, the grid, breaks and business hours
  const problem = bookNowStartProblem(settings, start, service.minutes, now);
  if (problem)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: startProblemMessage(problem),
    });
  const end = new Date(+start + service.minutes * 60000);
  const timeZone = getBusinessTimezone(settings.timeZone || undefined);

  // The client's own pending book-now plans with this artist: the same pick again is answered with
  // the same plan and checkout; any other is released below, so one client holds one time at once.
  const earlier = await tx.query.sessionPlans.findMany({
    where: and(
      eq(schema.sessionPlans.artistId, artistId),
      eq(schema.sessionPlans.clientId, clientId),
      eq(schema.sessionPlans.status, "pending"),
      eq(schema.sessionPlans.source, "booknow")
    ),
    with: { items: true },
  });
  const mine: any[] = [];
  for (const plan of [...earlier].sort((a: any, b: any) => a.id - b.id)) {
    const [locked] = await tx
      .select()
      .from(schema.sessionPlans)
      .where(eq(schema.sessionPlans.id, plan.id))
      .for("update", { skipLocked: true });
    if (!locked)
      throw new TRPCError({
        code: "CONFLICT",
        message: EARLIER_BOOKING_BUSY_MESSAGE,
      });
    if (locked.status !== "pending") continue;
    mine.push({ ...plan, ...locked });
  }
  let same: any = null;
  for (const plan of mine)
    if (
      !same &&
      !holdEnded(plan.holdUntil, now) &&
      plan.items.length === 1 &&
      +itemRange(plan.items[0]).start === +start &&
      plan.items[0].durationMinutes === service.minutes &&
      plan.totalEstimateCents === service.priceCents &&
      plan.depositTotalCents === depositCents &&
      (await proposalService(tx, plan.messageId)) === service.name
    )
      same = plan;
  if (same) {
    const deposit = await startPlanDeposit(tx, same, clientId);
    return {
      sessionPlanId: same.id,
      conversationId: same.conversationId,
      clientSecret: deposit.clientSecret,
      depositTotalCents: deposit.depositTotalCents,
      platformFeeCents: deposit.platformFeeCents,
      totalCents: deposit.totalCents,
      holdUntil: isoOrNull(same.holdUntil) ?? holdUntilFrom(now).toISOString(),
    };
  }

  // what is booked, read under the artist's lock: sittings and held moves with FOR SHARE, held quotes
  // and other clients' held book-now times, live waitlist offers, and any client paying for it now
  const exclude = mine.map(plan => plan.id);
  const clash = await firstBusyConflict(tx, artistId, start, end, {
    kinds: WRITER_KINDS,
    excludePlanIds: exclude,
    now,
    lock: true,
  });
  if (clash)
    throw new TRPCError({ code: "CONFLICT", message: TIME_TAKEN_MESSAGE });
  // First deposit wins, as at accept: refused while another client's payment for an overlapping quote
  // is going through. A checkout someone only opened and left does not block (the openings offer the
  // time too); whoever pays first books it, and fulfilment refunds the other.
  for (const other of await overlappingCheckouts(
    tx,
    artistId,
    [{ start, end }],
    exclude
  )) {
    let status: string;
    try {
      status = (await stripe.paymentIntents.retrieve(other.stripeSessionId!))
        .status;
    } catch (error: any) {
      if (error?.code === "resource_missing") continue;
      throw new TRPCError({ code: "CONFLICT", message: TIME_CHECK_MESSAGE });
    }
    if (PAYING_STATES.has(status) || status === "requires_action")
      throw new TRPCError({ code: "CONFLICT", message: TIME_TAKEN_MESSAGE });
  }

  // the client's earlier holds: refused while one of their payments is going through
  const toCancel: string[] = [];
  for (const old of mine) {
    if (!old.stripeSessionId) continue;
    let intent: { id: string; status: string } | null;
    try {
      intent = await stripe.paymentIntents.retrieve(old.stripeSessionId);
    } catch (error: any) {
      if (error?.code !== "resource_missing")
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "We could not check your earlier booking just now. Try again in a minute.",
        });
      intent = null;
    }
    if (
      intent &&
      (PAYING_STATES.has(intent.status) || intent.status === "requires_action")
    )
      throw new TRPCError({
        code: "CONFLICT",
        message: EARLIER_PAYMENT_GOING_MESSAGE,
      });
    if (intent && intent.status !== "canceled") toCancel.push(intent.id);
  }

  // every check is done: the writes
  if (client && !client.birthday)
    await tx
      .update(schema.users)
      .set({ birthday: `${dob} 00:00:00` })
      .where(and(eq(schema.users.id, clientId), isNull(schema.users.birthday)));
  for (const old of mine) {
    await tx
      .update(schema.sessionPlans)
      .set({ status: "withdrawn" })
      .where(
        and(
          eq(schema.sessionPlans.id, old.id),
          eq(schema.sessionPlans.status, "pending")
        )
      );
    await markBookNowMessage(tx, old.messageId, "released");
  }

  const conversation = await tx.query.conversations.findFirst({
    where: and(
      eq(schema.conversations.artistId, artistId),
      eq(schema.conversations.clientId, clientId)
    ),
  });
  let conversationId: number | null = conversation?.id ?? null;
  if (!conversationId) {
    const [made] = await tx
      .insert(schema.conversations)
      .values({ artistId, clientId });
    conversationId = Number(made.insertId) || null;
  }
  if (!conversationId) throw new Error("Could not save the booking conversation.");

  const holdUntil = holdUntilFrom(now);
  const [planResult] = await tx.insert(schema.sessionPlans).values({
    artistId,
    clientId,
    conversationId,
    totalEstimateCents: service.priceCents,
    depositTotalCents: depositCents,
    platformFeeCents,
    source: "booknow",
    holdUntil: holdStamp(holdUntil),
  });
  const planId = Number(planResult.insertId);
  if (!planId) throw new Error("Could not save the booking.");
  const item = {
    sessionIndex: 1,
    startsAt: holdStamp(start),
    durationMinutes: service.minutes,
    estimateCents: service.priceCents,
    depositCents,
  };
  await tx
    .insert(schema.sessionPlanItems)
    .values({ sessionPlanId: planId, ...item });
  const [msgResult] = await tx.insert(schema.messages).values({
    conversationId,
    senderId: clientId,
    content: `${service.name} · ${formatWhen(start, timeZone)}`,
    messageType: "session_plan",
    metadata: JSON.stringify({
      type: "session_plan",
      source: "booknow",
      sessionPlanId: planId,
      sessionCount: 1,
      serviceName: service.name,
      totalEstimateCents: service.priceCents,
      depositTotalCents: depositCents,
      sessions: [{ ...item, startsAt: start.toISOString() }],
      scheduling: { timeZone },
      holdUntil: holdUntil.toISOString(),
      bookingRequestId: input.requestId,
    }),
  });
  await tx
    .update(schema.sessionPlans)
    .set({ messageId: msgResult.insertId })
    .where(eq(schema.sessionPlans.id, planId));
  await tx
    .update(schema.conversations)
    .set({ lastMessageAt: holdStamp(now) })
    .where(eq(schema.conversations.id, conversationId));

  // Stripe, last: the checkout for the stored plan, named for the caller the moment it exists; the
  // client's earlier checkouts are closed by the caller once this commits
  const deposit = await startPlanDeposit(
    tx,
    {
      id: planId,
      artistId,
      depositTotalCents: depositCents,
      platformFeeCents,
      stripeSessionId: null,
    },
    clientId,
    { onCreated: id => (work.intent = id) }
  );
  work.intent = deposit.paymentIntentId;
  work.release.push(...toCancel);
  return {
    sessionPlanId: planId,
    conversationId,
    clientSecret: deposit.clientSecret,
    depositTotalCents: deposit.depositTotalCents,
    platformFeeCents: deposit.platformFeeCents,
    totalCents: deposit.totalCents,
    holdUntil: holdUntil.toISOString(),
  };
}

export const sessionPlansRouter = router({
  cancelOfferCheckout: protectedProcedure
    .input(z.object({ sessionPlanId: z.number().int().positive() }))
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(db =>
        cancelPlanOfferCheckout(db, input.sessionPlanId, ctx.user.id)
      )
    ),
  offerOptions: protectedProcedure
    .input(z.object({ sessionPlanId: z.number().int().positive() }))
    .query(({ ctx, input }) =>
      withDatabaseTransaction(db =>
        planOfferOptions(db, input.sessionPlanId, ctx.user.id)
      )
    ),
  setOffer: protectedProcedure
    .input(
      z.object({
        sessionPlanId: z.number().int().positive(),
        offerId: z.number().int().positive().nullable(),
      })
    )
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(db =>
        setPlanOffer(db, input.sessionPlanId, ctx.user.id, input.offerId)
      )
    ),
  /**
   * Artist creates a session plan and sends it to the client in their conversation.
   * Creates sessionPlan + sessionPlanItems rows, inserts a session_plan message.
   */
  create: protectedProcedure
    .input(
      z.object({
        clientId: z.string().optional(), // Resolved from conversation if not provided
        conversationId: z.number(),
        offerId: z.number().int().positive().optional(),
        serviceName: z.string().optional(), // For display context
        scheduling: z
          .object({
            autoScheduled: z.boolean().optional(),
            frequency: z.enum(["weekly", "biweekly", "monthly", "consecutive"]),
            completedBy: z.string().datetime().optional(),
            timeZone: z.string().refine(zone => {
              try {
                new Intl.DateTimeFormat("en", { timeZone: zone });
                return true;
              } catch {
                return false;
              }
            }),
          })
          .optional(),
        sessions: z
          .array(
            z.object({
              sessionIndex: z.number().int().positive(),
              startsAt: z.string().datetime(), // ISO datetime
              durationMinutes: z.number().int().positive().max(1440),
              estimateCents: z.number().int().nonnegative(),
              depositCents: z.number().int().nonnegative(),
            })
          )
          .min(1)
          .max(52),
        confirmedOutsideHours: confirmedOutsideHoursInput,
        /**
         * The quote still waiting for its deposit that this one replaces, in one step: it is withdrawn
         * as this one is sent, and its own held dates never block this one.
         */
        replacesPlanId: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (
        input.scheduling?.completedBy &&
        input.sessions.some(
          s =>
            +new Date(s.startsAt) + s.durationMinutes * 60000 >
            +new Date(input.scheduling!.completedBy!)
        )
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Every sitting must finish by the project completion deadline.",
        });
      const database = await db.getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      requireArtist(ctx.user);
      const access = await requireConversationAccess(
        database,
        input.conversationId,
        ctx.user.id,
        true
      );
      // A quote opened from the calendar may name the record an unclaimed request is kept under; the
      // conversation alone says who it is for, before and after the claim.
      const namedClient =
        input.clientId && !isGuestClientId(input.clientId)
          ? input.clientId
          : null;
      if (namedClient && namedClient !== access.clientId)
        throw new TRPCError({ code: "FORBIDDEN" });
      const projectName = null; // Named asynchronously; sending never waits for AI.
      return database.transaction(async dbRef => {
        requireArtist(ctx.user);
        const artistId = ctx.user.id;
        // Every lock first, before any plain read: under REPEATABLE READ the first plain read fixes what
        // this transaction sees, so reading only after the locks means the busy-time check below sees
        // every sitting or held quote another writer committed while this one waited.
        // Lock order plan -> artist -> conversation, as accept and fulfilment take them, so a client
        // paying the old quote at this moment cannot deadlock the replace.
        const replaced = input.replacesPlanId
          ? ((
              await dbRef
                .select()
                .from(schema.sessionPlans)
                .where(eq(schema.sessionPlans.id, input.replacesPlanId))
                .for("update")
            )[0] ?? null)
          : null;
        if (input.replacesPlanId && replaced?.artistId !== artistId)
          throw new TRPCError({ code: "CONFLICT", message: REPLACED_MESSAGE });
        // Match confirmation's artist lock: every proposal is checked against confirmed work.
        await dbRef.select({ id: schema.users.id }).from(schema.users)
          .where(eq(schema.users.id, artistId)).for("update");
        // Serialize retries for this client/artist relationship.
        await dbRef
          .select({ id: schema.conversations.id })
          .from(schema.conversations)
          .where(eq(schema.conversations.id, input.conversationId))
          .for("update");

        const conversation = await requireConversationAccess(
          dbRef,
          input.conversationId,
          ctx.user.id,
          true
        );
        if (namedClient && namedClient !== conversation.clientId)
          throw new TRPCError({ code: "FORBIDDEN" });

        // The conversation's client. A signed-out request has none until its emailed link is opened:
        // the quote is then kept under a record nobody can sign in to, moved to them by the claim, and
        // told by email instead of a push.
        const guestLead = conversation.clientId
          ? null
          : await unclaimedLead(dbRef, input.conversationId, artistId);
        if (!conversation.clientId && !guestLead)
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: NOBODY_TO_ANSWER,
          });
        const clientId: string = guestLead
          ? await ensureGuestClient(dbRef, guestLead)
          : conversation.clientId!;

        // Calculate totals
        const totalEstimateCents = input.sessions.reduce(
          (sum, s) => sum + s.estimateCents,
          0
        );
        const depositTotalCents = input.sessions.reduce(
          (sum, s) => sum + s.depositCents,
          0
        );

        // Calculate platform fee (2% of deposit)
        const settings = await dbRef.query.artistSettings.findFirst({
          where: eq(schema.artistSettings.userId, artistId),
        });
        const tier = await effectivePaymentTier(settings);
        // A plan that fixes the deposit is held to it here, on what was sent, before any offer discount.
        requireTierDeposit(tier, input.sessions);
        const platformFeeCents = calculateTransactionFees(
          depositTotalCents,
          tier
        ).platformFeeCents;
        const sorted = [...input.sessions].sort(
          (a, b) => +new Date(a.startsAt) - +new Date(b.startsAt)
        );
        if (
          new Set(input.sessions.map(s => s.sessionIndex)).size !==
            input.sessions.length ||
          sorted.some(
            (s, i) =>
              s.depositCents > s.estimateCents ||
              (i > 0 &&
                +new Date(s.startsAt) <
                  +new Date(sorted[i - 1].startsAt) +
                    sorted[i - 1].durationMinutes * 60000)
          )
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Sessions must not overlap; deposits cannot exceed the estimate.",
          });

        requireHoursConfirmed(
          settings,
          sorted.map(session => ({
            start: session.startsAt,
            end: new Date(
              +new Date(session.startsAt) + session.durationMinutes * 60000
            ),
            sessionIndex: session.sessionIndex,
          })),
          input.confirmedOutsideHours
        );

        // Reuse an identical proposal (before the time check: an identical quote's own held dates never
        // refuse its resend).
        const previous = await dbRef.query.sessionPlans.findMany({
          where: eq(schema.sessionPlans.conversationId, input.conversationId),
          with: { items: true },
        });
        const signature = sessionPlanSignature({
          id: 0,
          artistId,
          clientId,
          status: "pending",
          depositTotalCents,
          totalEstimateCents,
          items: input.sessions,
        });
        const now = new Date();
        // a pending quote whose hold ran out (not yet closed by the lapse run) cannot be paid, so it is
        // never handed back as the answer to a resend: a fresh quote is made instead
        const same = previous.find(
          p =>
            (p.status === "accepted" ||
              (p.status === "pending" && !quoteExpired(p.expiresAt, now))) &&
            sessionPlanSignature(p) === signature
        );
        if (same && !input.offerId)
          return { sessionPlanId: same.id, messageId: same.messageId };

        // A quote whose hold ran out may still be replaced: it is withdrawn, as it is about to lapse. One
        // the lapse run already closed has nothing left to withdraw: the new quote is simply sent, still
        // linked to it. Paid, declined, withdrawn and refunded quotes are refused.
        if (
          replaced &&
          (!["pending", "lapsed"].includes(replaced.status) ||
            replaced.conversationId !== input.conversationId)
        )
          throw new TRPCError({ code: "CONFLICT", message: REPLACED_MESSAGE });
        const withdrawing = replaced?.status === "pending" ? replaced : null;

        for (const session of sorted) {
          const start = new Date(session.startsAt);
          const end = new Date(+start + session.durationMinutes * 60000);
          const clash = await firstBusyConflict(dbRef, artistId, start, end, {
            kinds: WRITER_KINDS,
            excludePlanIds: replaced ? [replaced.id] : [],
            now,
          });
          if (clash)
            throw new TRPCError({
              code: "CONFLICT",
              message:
                clash.kind === "quote" && clash.clientId === clientId
                  ? "These dates are held for their other quote. Update that quote instead of sending another."
                  : conflictMessage(clash, settings?.timeZone),
            });
        }

        if (input.offerId) {
          const attached = await dbRef.query.offerApplications.findFirst({
            where: and(
              eq(schema.offerApplications.offerId, input.offerId),
              eq(schema.offerApplications.status, "reserved")
            ),
          });
          // the quote being replaced lets its offer go below, so the new one can take it
          if (attached && attached.planId !== withdrawing?.id) {
            const original = JSON.parse(attached.originalJson);
            const existing = previous.find(p => p.id === attached.planId);
            if (
              existing &&
              ["pending", "accepted"].includes(existing.status) &&
              sessionPlanSignature(original) === signature
            )
              return {
                sessionPlanId: existing.id,
                messageId: existing.messageId,
              };
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "This offer already has a quote. Review that quote instead.",
            });
          }
        }

        // A client paying the old quote right now keeps it: refused before anything changes. Its checkout
        // is cancelled at Stripe only at the very end, once every other refusal has had its say.
        const oldPayment = withdrawing?.stripeSessionId
          ? await stripe.paymentIntents.retrieve(withdrawing.stripeSessionId)
          : null;
        if (oldPayment && PAYING_STATUSES.has(oldPayment.status))
          throw new TRPCError({ code: "CONFLICT", message: PAYING_MESSAGE });

        // Held for the artist's chosen hours, or until the first sitting if that is sooner; no hold
        // (and no lapse) when the artist has not chosen one.
        const expiry = quoteExpiry(
          now,
          settings?.quoteHoldHours,
          new Date(sorted[0].startsAt)
        );
        const expiresAt = expiry && +expiry > +now ? planStamp(expiry) : null;

        if (withdrawing) {
          await dbRef
            .update(schema.sessionPlans)
            .set({ status: "withdrawn" })
            .where(eq(schema.sessionPlans.id, withdrawing.id));
          await releasePlanOffer(dbRef, withdrawing.id);
        }

        // Create the session plan
        const [planResult] = await dbRef.insert(schema.sessionPlans).values({
          artistId,
          clientId,
          conversationId: input.conversationId,
          totalEstimateCents,
          depositTotalCents,
          platformFeeCents,
          expiresAt,
        });
        const planId = planResult.insertId;

        // Create plan items
        for (const session of input.sessions) {
          // Convert ISO datetime → MySQL format (YYYY-MM-DD HH:MM:SS)
          const startsAtMySQL = new Date(session.startsAt)
            .toISOString()
            .slice(0, 19)
            .replace("T", " ");
          await dbRef.insert(schema.sessionPlanItems).values({
            sessionPlanId: planId,
            sessionIndex: session.sessionIndex,
            startsAt: startsAtMySQL,
            durationMinutes: session.durationMinutes,
            estimateCents: session.estimateCents,
            depositCents: session.depositCents,
          });
        }

        if (input.offerId)
          await setPlanOffer(
            dbRef,
            planId,
            clientId,
            input.offerId,
            input.scheduling?.timeZone
          );
        const priced = input.offerId
          ? await dbRef.query.sessionPlans.findFirst({
              where: eq(schema.sessionPlans.id, planId),
              with: { items: true },
            })
          : null;

        // Insert session_plan message in the conversation
        const sessionSummary = input.sessions
          .map(
            s =>
              `Session ${s.sessionIndex}: ${s.startsAt} · ${s.durationMinutes / 60}hrs`
          )
          .join("\n");

        const [msgResult] = await dbRef.insert(schema.messages).values({
          conversationId: input.conversationId,
          senderId: artistId,
          content: `${input.sessions.length} sessions · $${((priced?.totalEstimateCents ?? totalEstimateCents) / 100).toFixed(2)}`,
          messageType: "session_plan",
          metadata: JSON.stringify({
            type: "session_plan",
            sessionPlanId: planId,
            sessionCount: input.sessions.length,
            projectName,
            serviceName: input.serviceName,
            totalEstimateCents:
              priced?.totalEstimateCents ?? totalEstimateCents,
            depositTotalCents: priced?.depositTotalCents ?? depositTotalCents,
            offerId: input.offerId,
            originalTotalEstimateCents: input.offerId
              ? totalEstimateCents
              : undefined,
            discountCents: input.offerId
              ? totalEstimateCents -
                (priced?.totalEstimateCents ?? totalEstimateCents)
              : undefined,
            sessions: priced?.items ?? input.sessions,
            scheduling: input.scheduling,
            replacesPlanId: replaced?.id,
            expiresAt: expiresAt ? `${expiresAt.replace(" ", "T")}Z` : undefined,
          }),
        });

        // Link message to the plan
        await dbRef
          .update(schema.sessionPlans)
          .set({ messageId: msgResult.insertId })
          .where(eq(schema.sessionPlans.id, planId));

        if (replaced) {
          await postSystemMessage(dbRef, {
            conversationId: input.conversationId,
            senderId: artistId,
            text: "Quote updated",
            metadata: {
              type: "session_plan_replaced",
              sessionPlanId: replaced.id,
              replacedBy: planId,
            },
          });
        }

        // whether a client with no account yet was emailed about this quote; the artist is told when not
        let clientEmail: AnswerEmail | undefined;
        {
          await dbRef
            .update(schema.conversations)
            .set({
              lastMessageAt: new Date()
                .toISOString()
                .slice(0, 19)
                .replace("T", " "),
            })
            .where(eq(schema.conversations.id, input.conversationId));
          // A quote answers what this client asked for, wherever it was started from, as a reply does.
          await dbRef
            .update(schema.consultations)
            .set({ status: "responded" })
            .where(
              and(
                eq(schema.consultations.artistId, artistId),
                eq(schema.consultations.status, "pending"),
                // one sent signed out has no client yet, only its conversation
                or(
                  eq(schema.consultations.clientId, clientId),
                  eq(schema.consultations.conversationId, input.conversationId)
                )
              )
            );
          if (guestLead)
            clientEmail = await emailAnswer(dbRef, {
              leadId: guestLead.id,
              email: guestLead.clientEmail,
              reason: "quote",
            });
          else await queuePush(dbRef, {
            toUserId: clientId,
            fromUserId: artistId,
            title: "Your quote is ready",
            body: "Your artist has sent you a quote with dates and a price. Review it before you pay the deposit.",
            url: `/chat/${input.conversationId}`,
          });
          if (!guestLead)
            await emailQuoteReady(dbRef, { planId, artistId, clientId });
        }
        // Last of all, the one step that cannot be undone: the old quote's checkout is closed, as
        // withdraw does. If Stripe refuses, everything above rolls back and Stripe is unchanged.
        if (oldPayment && oldPayment.status !== "canceled")
          await cancelReplacedCheckout(oldPayment.id);
        return {
          sessionPlanId: planId,
          messageId: msgResult.insertId,
          ...(clientEmail ? { clientEmail } : {}),
        };
      });
    }),

  /**
   * For the artist: whether their latest message or quote to a request nobody has claimed went out with
   * no email, so the client does not know about it.
   */
  clientNotEmailed: artistProcedure
    .input(z.object({ conversationId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const database = await db.getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      return {
        notEmailed: await answerNotEmailed(
          database,
          input.conversationId,
          ctx.user.id
        ),
        /** This server cannot send email at all, so nobody is emailed about anything. */
        emailOff: !emailAvailable(),
      };
    }),

  /**
   * Client accepts a session plan — creates a Stripe checkout session for the aggregated deposit.
   * Returns the clientSecret for the embedded checkout.
   */
  accept: protectedProcedure
    .input(
      z.object({
        sessionPlanId: z.number(),
        /** The cancellation policy the pay screen showed. */
        policyShown: z.string().max(POLICY_SHOWN_MAX).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const shown = { policy: null as string | null, artistId: "" };
      const result = await withDatabaseTransaction(async dbRef => {
        const [locked] = await dbRef
          .select({
            id: schema.sessionPlans.id,
            artistId: schema.sessionPlans.artistId,
            clientId: schema.sessionPlans.clientId,
          })
          .from(schema.sessionPlans)
          .where(eq(schema.sessionPlans.id, input.sessionPlanId))
          .for("update");
        // The artist lock straight after the plan's, before any plain read: under REPEATABLE READ the
        // first plain read fixes what this transaction sees, so the busy-time check below then sees a
        // sitting or held quote another writer committed while this one waited for the lock.
        if (locked && locked.clientId === ctx.user.id)
          await dbRef
            .select({ id: schema.users.id })
            .from(schema.users)
            .where(eq(schema.users.id, locked.artistId))
            .for("update");

        // Fetch the plan with items
        const plan = await dbRef.query.sessionPlans.findFirst({
          where: eq(schema.sessionPlans.id, input.sessionPlanId),
          with: { items: true },
        });

        if (!plan)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Quote not found",
          });
        if (plan.clientId !== ctx.user.id)
          throw new TRPCError({ code: "FORBIDDEN" });
        // A held quote whose time ran out is not paid: no checkout is made. A payment that already
        // succeeded is still honoured by fulfilment, which never checks expiry. If the client's own
        // checkout is already going through (they paid just before the deadline), that is what they
        // are told: never to pay again, and never that the quote lapsed.
        // A book-now plan holds its time by holdUntil instead (never expiresAt): past it, the time is
        // no longer held and nothing new is charged, with the same care for a payment going through.
        const bookNowEnded =
          plan.status === "pending" &&
          plan.source === "booknow" &&
          holdEnded(plan.holdUntil, new Date());
        if (
          plan.status === "lapsed" ||
          bookNowEnded ||
          (plan.status === "pending" && quoteExpired(plan.expiresAt, new Date()))
        ) {
          if (plan.status === "pending" && plan.stripeSessionId) {
            let own: { status: string } | null;
            try {
              own = await stripe.paymentIntents.retrieve(plan.stripeSessionId);
            } catch (error: any) {
              // a checkout Stripe no longer has cannot be going through
              if (error?.code !== "resource_missing")
                throw new TRPCError({
                  code: "CONFLICT",
                  message:
                    "We could not check this payment just now. Try again in a minute.",
                });
              own = null;
            }
            if (own && OWN_PAYMENT_GOING.has(own.status))
              throw new TRPCError({
                code: "CONFLICT",
                message:
                  "This payment is already processing. Check Bookings for confirmation; do not pay again.",
              });
            if (own?.status === "requires_action")
              throw new TRPCError({
                code: "CONFLICT",
                message: CARD_CHECK_MESSAGE,
              });
          }
          throw new TRPCError({
            code: "CONFLICT",
            message: bookNowEnded ? HOLD_ENDED_MESSAGE : LAPSED_MESSAGE,
          });
        }
        if (plan.status !== "pending")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This quote is no longer pending.",
          });
        // never paid under a policy the client did not read
        shown.policy = await checkPolicyShown(
          plan.artistId,
          input.policyShown,
          dbRef
        );
        shown.artistId = plan.artistId;

        // Get artist settings for Stripe Connect
        const siblings = await dbRef.query.sessionPlans.findMany({
          where: and(
            eq(schema.sessionPlans.artistId, plan.artistId),
            eq(schema.sessionPlans.clientId, plan.clientId)
          ),
          with: { items: true },
        });
        const presented = await readPresentedPlans(dbRef, siblings);
        if (!presented.find(p => p.id === plan.id)?.requiresDeposit)
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "This deposit is already recorded or this quote has been replaced. Refresh your bookings; do not pay again.",
          });
        // a quote accepted from a group offer is not blocked by its siblings' offers or quotes: the
        // first deposit wins
        const offerGroupId = await offerGroupOfPlan(
          dbRef,
          plan.artistId,
          plan.id
        );
        const ranges = plan.items.map(item => itemRange(item));
        for (const { start, end } of ranges) {
          // this proposal's own dates never block it, once quotes hold time; a waitlist offer over
          // them does not either (first deposit wins: fulfilment sends the offer back to waiting)
          const clash = await firstBusyConflict(dbRef, plan.artistId, start, end, {
            kinds: PAYER_KINDS,
            excludePlanIds: [plan.id],
            excludeOfferGroupId: offerGroupId,
          });
          if (clash)
            throw new TRPCError({
              code: "CONFLICT",
              message:
                clash.kind === "hold"
                  ? "This sitting time is temporarily held for a reschedule. Ask your artist for another date."
                  : "This sitting is no longer available. Ask your artist for another date before paying.",
            });
        }
        // First deposit wins: refused while another client's payment for an overlapping time is going
        // through. A checkout someone has only opened does not block; the first to pay books it.
        for (const other of await overlappingCheckouts(
          dbRef,
          plan.artistId,
          ranges,
          [plan.id]
        )) {
          let status: string;
          try {
            status = (
              await stripe.paymentIntents.retrieve(other.stripeSessionId!)
            ).status;
          } catch (error: any) {
            if (error?.code === "resource_missing") continue;
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "We could not check this time just now. Try again in a minute.",
            });
          }
          if (PAYING_STATES.has(status))
            throw new TRPCError({
              code: "CONFLICT",
              message: SOMEONE_PAYING_MESSAGE,
            });
        }
        if (!plan.stripeSessionId)
          await validateReservedPlanOffer(dbRef, plan.id);

        if (plan.depositTotalCents === 0 && offersEnabled()) {
          await fulfillSessionPlan(dbRef, plan.id, null, ctx.user.id);
          return {
            clientSecret: null,
            totalCents: 0,
            depositTotalCents: 0,
            platformFeeCents: 0,
            items: plan.items,
            confirmed: true,
          };
        }

        const deposit = await startPlanDeposit(dbRef, plan, ctx.user.id);

        return {
          clientSecret: deposit.clientSecret,
          depositTotalCents: deposit.depositTotalCents,
          platformFeeCents: deposit.platformFeeCents,
          totalCents: deposit.totalCents,
          items: plan.items.map(item => ({
            sessionIndex: item.sessionIndex,
            durationMinutes: item.durationMinutes,
            depositCents: item.depositCents,
            estimateCents: item.estimateCents,
            startsAt: item.startsAt,
          })),
        };
      });
      await recordPolicyShown({
        policy: shown.policy,
        route: "quote_deposit",
        artistId: shown.artistId,
        clientId: ctx.user.id,
        refs: { sessionPlanId: input.sessionPlanId },
      });
      return result;
    }),

  /**
   * Book now: a signed-in client books one of the artist's services without a quote, at one of their
   * openings, and gets the deposit checkout at once. Off unless the artist shows openings, shows the
   * service's price and turned on bookNow for it (a single sitting). Price, length, deposit and fee
   * come only from the artist's rows; the client's expected figures only guard against a change. The
   * time is held for 15 minutes while they pay (bookNowHolds.ts). A retry of the same pick returns the
   * same plan and checkout.
   */
  createFromService: protectedProcedure
    .input(bookNowInput)
    .mutation(async ({ ctx, input }): Promise<BookNowResult> => {
      if (ctx.user.role !== "client")
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Use a client account to book.",
        });
      const database = await db.getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const { artistId } = await lookUpBookNow(database, ctx.user.id, input);
      const policy = await checkPolicyShown(artistId, input.policyShown);
      const work: BookNowWork = { intent: null, release: [] };
      let result: BookNowResult;
      try {
        result = await withDatabaseTransaction(tx =>
          createBookNowPlan(tx, ctx.user.id, input, work, artistId)
        );
      } catch (error) {
        // a checkout made for a plan that was then not stored can never be paid: it is cancelled
        if (work.intent)
          await stripe.paymentIntents
            .cancel(work.intent)
            .catch(cancelError =>
              console.error(
                `[sessionPlans] Could not cancel the unstored checkout ${work.intent}`,
                cancelError
              )
            );
        throw error;
      }
      // the client's earlier holds are withdrawn now: their checkouts close (a payment that still
      // lands on one is refunded by its own webhook, plan_closed)
      await cancelCheckouts(work.release);
      await recordPolicyShown({
        policy,
        route: "book_now",
        artistId,
        clientId: ctx.user.id,
        refs: { sessionPlanId: result.sessionPlanId },
      });
      return result;
    }),

  /**
   * Client declines a session plan.
   */
  decline: protectedProcedure
    .input(z.object({ sessionPlanId: z.number() }))
    .mutation(async ({ ctx, input }) =>
      withDatabaseTransaction(async dbRef => {
        await dbRef
          .select({ id: schema.sessionPlans.id })
          .from(schema.sessionPlans)
          .where(eq(schema.sessionPlans.id, input.sessionPlanId))
          .for("update");

        const plan = await dbRef.query.sessionPlans.findFirst({
          where: eq(schema.sessionPlans.id, input.sessionPlanId),
        });

        if (!plan) throw new TRPCError({ code: "NOT_FOUND" });
        if (plan.clientId !== ctx.user.id)
          throw new TRPCError({ code: "FORBIDDEN" });
        if (plan.status !== "pending")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This quote is no longer pending.",
          });

        if (plan.stripeSessionId) {
          const payment = await stripe.paymentIntents.retrieve(
            plan.stripeSessionId
          );
          if (payment.status === "processing" || payment.status === "succeeded")
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "Payment is processing. Wait for confirmation before changing this quote.",
            });
          if (payment.status !== "canceled")
            await stripe.paymentIntents.cancel(payment.id);
        }
        await dbRef
          .update(schema.sessionPlans)
          .set({ status: "declined" })
          .where(eq(schema.sessionPlans.id, plan.id));
        // a quote accepted from a waitlist offer puts its client back on the waitlist
        await returnPlanEntry(dbRef, plan.artistId, plan.id);

        if (offersEnabled()) {
          const application = await dbRef.query.offerApplications.findFirst({
            where: and(
              eq(schema.offerApplications.planId, plan.id),
              eq(schema.offerApplications.status, "reserved")
            ),
          });
          if (application)
            await dbRef
              .update(schema.clientOffers)
              .set({ interestAt: null })
              .where(eq(schema.clientOffers.id, application.offerId));
        }
        await releasePlanOffer(dbRef, plan.id);

        // the line in the thread, which moves it up the artist's inbox, and one alert
        const bookNow = plan.source === "booknow";
        if (plan.conversationId)
          await postSystemMessage(dbRef, {
            conversationId: plan.conversationId,
            senderId: ctx.user.id,
            text: bookNow ? "Booking not finished" : "Quote declined",
            metadata: { type: "session_plan_declined", sessionPlanId: plan.id },
          });
        const client = ctx.user.name?.trim() || "Your client";
        await queuePush(dbRef, {
          toUserId: plan.artistId,
          fromUserId: ctx.user.id,
          title: bookNow ? "Booking not finished" : "Quote declined",
          body: bookNow
            ? `${client} let go of the time they were booking. Nothing was charged.`
            : `${client} declined your quote${plan.projectName ? ` for ${plan.projectName}` : ""}. Nothing was charged.`,
          url: plan.conversationId ? `/chat/${plan.conversationId}` : "/",
          data: { type: "session_plan_declined", sessionPlanId: plan.id },
        });

        return { success: true };
      })
    ),

  /**
   * Artist withdraws a session plan (e.g. sent in error, dates changed).
   */
  withdraw: protectedProcedure
    .input(z.object({ sessionPlanId: z.number() }))
    .mutation(async ({ ctx, input }) =>
      withDatabaseTransaction(async dbRef => {
        await dbRef
          .select({ id: schema.sessionPlans.id })
          .from(schema.sessionPlans)
          .where(eq(schema.sessionPlans.id, input.sessionPlanId))
          .for("update");

        const plan = await dbRef.query.sessionPlans.findFirst({
          where: eq(schema.sessionPlans.id, input.sessionPlanId),
        });

        if (!plan) throw new TRPCError({ code: "NOT_FOUND" });
        if (plan.artistId !== ctx.user.id)
          throw new TRPCError({ code: "FORBIDDEN" });
        if (plan.status !== "pending")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This quote is no longer pending.",
          });

        if (plan.stripeSessionId) {
          const payment = await stripe.paymentIntents.retrieve(
            plan.stripeSessionId
          );
          if (payment.status === "processing" || payment.status === "succeeded")
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "Payment is processing. Wait for confirmation before changing this quote.",
            });
          if (payment.status !== "canceled")
            await stripe.paymentIntents.cancel(payment.id);
        }
        await dbRef
          .update(schema.sessionPlans)
          .set({ status: "withdrawn" })
          .where(eq(schema.sessionPlans.id, plan.id));

        await releasePlanOffer(dbRef, plan.id);
        // a quote accepted from a waitlist offer puts its client back on the waitlist
        await returnPlanEntry(dbRef, plan.artistId, plan.id);

        // the line in the thread, which moves it up the client's inbox, and one alert
        if (plan.conversationId)
          await postSystemMessage(dbRef, {
            conversationId: plan.conversationId,
            senderId: ctx.user.id,
            text: "Quote withdrawn",
            metadata: {
              type: "session_plan_withdrawn",
              sessionPlanId: plan.id,
            },
          });
        // nobody signs in to the record an unclaimed request is kept under
        if (!isGuestClientId(plan.clientId))
          await queuePush(dbRef, {
            toUserId: plan.clientId,
            fromUserId: ctx.user.id,
            title: "Quote withdrawn",
            body: `${ctx.user.name?.trim() || "Your artist"} took back their quote${plan.projectName ? ` for ${plan.projectName}` : ""}. Nothing was charged.`,
            url: plan.conversationId
              ? `/chat/${plan.conversationId}`
              : "/bookings",
            data: { type: "session_plan_withdrawn", sessionPlanId: plan.id },
          });

        return { success: true };
      })
    ),

  /**
   * Artist's "Remind now": one reminder line in the thread and a push to the client, or an email while
   * nobody has claimed the request. Only the quote's own artist, only while it waits for its deposit, at
   * most once in 12 hours. Refused in plain words when no email could be sent.
   */
  remind: protectedProcedure
    .input(z.object({ sessionPlanId: z.number().int().positive() }))
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(tx =>
        remindQuote(tx, input.sessionPlanId, ctx.user.id)
      )
    ),

  /**
   * Get session plans for a conversation (used by chat to render plan cards).
   */
  getByConversation: protectedProcedure
    .input(z.object({ conversationId: z.number() }))
    .query(async ({ ctx, input }) => {
      const dbRef = await db.getDb();
      if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      await requireConversationAccess(dbRef, input.conversationId, ctx.user.id);
      const plans = await dbRef.query.sessionPlans.findMany({
        where: eq(schema.sessionPlans.conversationId, input.conversationId),
        with: { items: true },
        orderBy: desc(schema.sessionPlans.createdAt),
      });

      // Read from the database alone, so a quote with a checkout may be paying: it is not called lapsed
      // here. Only the lapse run, which asks Stripe first, closes it as 'lapsed'.
      const now = new Date();
      return plans.map(plan => {
        const { expiresAt, lapsed } = withDeadline(
          {
            status: plan.status,
            expiresAt: plan.expiresAt,
            paymentState: plan.stripeSessionId ? "unverified" : null,
          },
          now
        );
        return { ...plan, expiresAt, lapsed };
      });
    }),

  /**
   * Get all session plans for the current user as a client (for Bookings page).
   */
  getByClient: protectedProcedure.query(async ({ ctx }) => {
    const dbRef = await db.getDb();
    if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

    const plans = await dbRef.query.sessionPlans.findMany({
      where: eq(schema.sessionPlans.clientId, ctx.user.id),
      with: {
        items: true,
        message: true,
        artist: { columns: publicArtistColumns },
      },
      orderBy: desc(schema.sessionPlans.createdAt),
    });

    const now = new Date();
    return (await readPresentedPlans(dbRef, plans)).map(plan =>
      withDeadline(plan, now)
    );
  }),

  /**
   * The artist's quotes still waiting for a deposit, one row per proposed sitting, for the calendar.
   * Replaced or duplicate proposals and plans whose deposit is already recorded are left out
   * (presentSessionPlans), so a replaced quote is never drawn twice. Sittings are kept when they
   * overlap the window. Read-only and cheap: the database only, no payment provider calls.
   * A studio owner or manager may read one of their active artists' board; nobody else's.
   */
  artistBoard: artistProcedure
    .input(
      z
        .object({
          from: z.date().optional(),
          to: z.date().optional(),
          artistId: z.string().max(64).optional(),
          /** Also the quotes that lapsed in the last 14 days (status 'lapsed'), for Home's postcards. */
          includeLapsed: z.boolean().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const dbRef = await db.getDb();
      if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      if (input?.from && input?.to && !(+input.to > +input.from))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose an end after the start.",
        });
      const artistId = input?.artistId ?? ctx.user.id;
      if (artistId !== ctx.user.id)
        await requireStudioManagerOf(dbRef, ctx.user.id, artistId);

      const pending = await dbRef.query.sessionPlans.findMany({
        where: and(
          eq(schema.sessionPlans.artistId, artistId),
          eq(schema.sessionPlans.status, "pending")
        ),
        with: { items: true, client: { columns: publicUserColumns } },
        orderBy: desc(schema.sessionPlans.createdAt),
      });
      const lapsed = input?.includeLapsed
        ? await dbRef.query.sessionPlans.findMany({
            where: and(
              eq(schema.sessionPlans.artistId, artistId),
              eq(schema.sessionPlans.status, "lapsed"),
              gte(
                schema.sessionPlans.lapsedAt,
                planStamp(new Date(Date.now() - LAPSED_BOARD_MS))
              )
            ),
            with: { items: true, client: { columns: publicUserColumns } },
            orderBy: desc(schema.sessionPlans.lapsedAt),
          })
        : [];
      // a lapsed quote is re-quoted once a newer quote went into its conversation
      const later = lapsed.length
        ? await dbRef
            .select({
              id: schema.sessionPlans.id,
              conversationId: schema.sessionPlans.conversationId,
            })
            .from(schema.sessionPlans)
            .where(
              and(
                eq(schema.sessionPlans.artistId, artistId),
                inArray(schema.sessionPlans.status, ["pending", "accepted"]),
                inArray(schema.sessionPlans.conversationId, [
                  ...new Set(
                    lapsed
                      .map(p => p.conversationId)
                      .filter((id): id is number => id != null)
                  ),
                  0,
                ])
              )
            )
        : [];
      const lapsedItems: BoardItem[] = lapsed.flatMap(plan =>
        (plan.items ?? []).flatMap(item => {
          const start = +readStamp(item.startsAt);
          if (!Number.isFinite(start)) return [];
          return [
            {
              planId: plan.id,
              conversationId: plan.conversationId ?? null,
              clientId: plan.clientId,
              clientName: plan.client?.name ?? null,
              clientAvatar: plan.client?.avatar ?? null,
              sessionIndex: item.sessionIndex,
              startsAt: new Date(start).toISOString(),
              durationMinutes: item.durationMinutes,
              estimateCents: item.estimateCents,
              depositCents: item.depositCents,
              planDepositTotalCents: plan.depositTotalCents,
              createdAt: plan.createdAt
                ? readStamp(plan.createdAt).toISOString()
                : null,
              expiresAt: isoOrNull(plan.expiresAt),
              nudgedAt: isoOrNull(plan.nudgedAt),
              hasCheckout: !!plan.stripeSessionId,
              status: "lapsed" as const,
              lapsedAt: isoOrNull(plan.lapsedAt),
              requoted: later.some(
                p =>
                  p.id > plan.id &&
                  plan.conversationId != null &&
                  p.conversationId === plan.conversationId
              ),
              holdsTime: false,
              bookNow: false,
            },
          ];
        })
      );
      if (!pending.length) return { items: lapsedItems };
      // a pending copy of a plan that was paid is a duplicate: the paid ones are needed to see that
      const settled = await dbRef.query.sessionPlans.findMany({
        where: and(
          eq(schema.sessionPlans.artistId, artistId),
          eq(schema.sessionPlans.status, "accepted"),
          inArray(schema.sessionPlans.clientId, [
            ...new Set(pending.map(p => p.clientId)),
          ])
        ),
        with: { items: true },
      });
      const presented = await readPresentedPlansFromDatabase(dbRef, [
        ...pending,
        ...settled,
      ] as (typeof pending)[number][]);
      const from = input?.from ? +input.from : -Infinity;
      const to = input?.to ? +input.to : Infinity;
      const items: BoardItem[] = [];
      for (const plan of presented) {
        if (plan.status !== "pending" || !plan.requiresDeposit) continue;
        for (const item of plan.items ?? []) {
          const start = +readStamp(item.startsAt);
          if (!Number.isFinite(start)) continue;
          const end = start + item.durationMinutes * 60000;
          if (!(start < to && end > from)) continue;
          items.push({
            planId: plan.id,
            conversationId: plan.conversationId ?? null,
            clientId: plan.clientId,
            clientName: plan.client?.name ?? null,
            clientAvatar: plan.client?.avatar ?? null,
            sessionIndex: item.sessionIndex,
            startsAt: new Date(start).toISOString(),
            durationMinutes: item.durationMinutes,
            estimateCents: item.estimateCents,
            depositCents: item.depositCents,
            planDepositTotalCents: plan.depositTotalCents,
            createdAt: plan.createdAt
              ? readStamp(plan.createdAt).toISOString()
              : null,
            expiresAt: isoOrNull(plan.expiresAt),
            nudgedAt: isoOrNull(plan.nudgedAt),
            hasCheckout: !!plan.stripeSessionId,
            status: "pending",
            lapsedAt: null,
            requoted: false,
            holdsTime: planHoldsTime(plan),
            bookNow: plan.source === "booknow",
          });
        }
      }
      items.push(...lapsedItems);
      items.sort(
        (a, b) =>
          a.startsAt.localeCompare(b.startsAt) || a.planId - b.planId
      );
      return { items };
    }),

  /**
   * Get a single session plan by ID with full details.
   */
  getById: protectedProcedure
    .input(z.object({ sessionPlanId: z.number() }))
    .query(async ({ ctx, input }) => {
      const dbRef = await db.getDb();
      if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const plan = await dbRef.query.sessionPlans.findFirst({
        where: eq(schema.sessionPlans.id, input.sessionPlanId),
        with: {
          items: true,
          message: true,
          artist: { columns: publicArtistColumns },
          client: { columns: publicUserColumns },
        },
      });

      if (!plan) throw new TRPCError({ code: "NOT_FOUND" });
      if (plan.artistId !== ctx.user.id && plan.clientId !== ctx.user.id) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }

      const siblings = await dbRef.query.sessionPlans.findMany({
        where: and(
          eq(schema.sessionPlans.artistId, plan.artistId),
          eq(schema.sessionPlans.clientId, plan.clientId)
        ),
        with: { items: true, message: true },
      });
      const presented = await readPresentedPlans(dbRef, siblings);
      const application = offersEnabled()
        ? await dbRef.query.offerApplications.findFirst({
            where: and(
              eq(schema.offerApplications.planId, plan.id),
              inArray(schema.offerApplications.status, ["reserved", "redeemed"])
            ),
          })
        : undefined;
      const offerSummary = application
        ? (() => {
            const q = JSON.parse(application.quoteJson);
            return {
              offerId: application.offerId,
              originalTotalEstimateCents: q.original,
              discountCents: q.discountCents,
              creditCents: q.creditCents || 0,
              // the deposit before the offer, whole and per sitting (null when not recorded)
              ...originalDeposits(application.originalJson, plan.items ?? []),
            };
          })()
        : null;
      // This client's forms still to sign for this quote's sittings. Forms are made when the deposit
      // books the sittings (fulfilment), so a quote not yet paid has none.
      const sittingIds = (plan.items ?? [])
        .map(item => item.appointmentId)
        .filter((id): id is number => id != null);
      // Only sittings still to come count: a sitting that was cancelled, is over or has started keeps
      // its item's appointmentId and its unsigned forms, but nobody signs for it now.
      const unsigned = sittingIds.length
        ? await dbRef
            .select({
              appointmentId: schema.consentForms.appointmentId,
              startTime: schema.appointments.startTime,
            })
            .from(schema.consentForms)
            .innerJoin(
              schema.appointments,
              eq(schema.appointments.id, schema.consentForms.appointmentId)
            )
            .where(
              and(
                eq(schema.consentForms.clientId, plan.clientId),
                eq(schema.consentForms.status, "pending"),
                inArray(schema.consentForms.appointmentId, sittingIds),
                inArray(schema.appointments.status, ["pending", "confirmed"]),
                gt(schema.appointments.startTime, planStamp(new Date()))
              )
            )
        : [];
      // the sitting with a form to sign that starts first, for the Forms sheet
      const unsignedFormAppointmentId =
        [...unsigned].sort(
          (a, b) =>
            +readStamp(a.startTime) - +readStamp(b.startTime) ||
            (a.appointmentId ?? 0) - (b.appointmentId ?? 0)
        )[0]?.appointmentId ?? null;
      // the quote that replaced this one in a single step (sessionPlans.create replacesPlanId)
      const replacedBy =
        plan.status === "withdrawn"
          ? (siblings.find(p => {
              try {
                return (
                  JSON.parse(p.message?.metadata || "{}").replacesPlanId ===
                  plan.id
                );
              } catch {
                return false;
              }
            })?.id ?? null)
          : null;
      // an older accepted offer saved no zone: its dates read on the artist's clock
      const artistZone = plan.message
        ? (
            await dbRef.query.artistSettings.findFirst({
              where: eq(schema.artistSettings.userId, plan.artistId),
              columns: { timeZone: true },
            })
          )?.timeZone
        : null;
      return withDeadline(
        {
          ...plan,
          ...presented.find(p => p.id === plan.id),
          message: plan.message ? withPlanZone(plan.message, artistZone) : null,
          offerSummary,
          cancellationPolicy: await readCancellationPolicy(plan.artistId),
          replacedBy,
          unsignedFormCount: unsigned.length,
          unsignedFormAppointmentId,
        },
        new Date()
      );
    }),
});
