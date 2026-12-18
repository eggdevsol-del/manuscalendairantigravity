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
import { fulfillSessionPlan } from "../services/sessionPlanFulfillment";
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
  resolvePaymentTier,
} from "../domain/fees";
import { withDatabaseTransaction } from "../services/core";
import { stripe } from "../services/stripe";
import {
  publicUserColumns,
  requireConversationAccess,
  requireArtist,
} from "../services/access";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { artistProcedure, protectedProcedure, router } from "../_core/trpc";
import * as db from "../db";
import { eq, and, desc, gt, gte, inArray } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { createDepositPaymentIntent } from "../services/paymentIntents";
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
    paymentState?: string | null;
    depositRecorded?: boolean;
  },
>(plan: T, now: Date) {
  const paying = !!plan.paymentState || !!plan.depositRecorded;
  return {
    ...plan,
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
      if (input.clientId && input.clientId !== access.clientId)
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
        if (input.clientId && input.clientId !== conversation.clientId)
          throw new TRPCError({ code: "FORBIDDEN" });

        // Resolve clientId from conversation if not explicitly provided
        let clientId = input.clientId;
        if (!clientId) {
          const convo = await dbRef.query.conversations.findFirst({
            where: eq(schema.conversations.id, input.conversationId),
          });
          if (!convo?.clientId)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Could not determine client from conversation",
            });
          clientId = convo.clientId;
        }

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
          input.confirmedOutsideHours,
          input.scheduling?.timeZone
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
                "This offer already has a proposal. Review that proposal instead.",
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
          await dbRef.insert(schema.notificationOutbox).values({
            eventType: "push_message",
            status: "pending",
            payloadJson: JSON.stringify({
              targetUserId: clientId,
              title: "Review your booking proposal",
              body: "Your artist has proposed dates and pricing. Review it before confirming your booking.",
              url: `/chat/${input.conversationId}`,
            }),
          });
        }
        // Last of all, the one step that cannot be undone: the old quote's checkout is closed, as
        // withdraw does. If Stripe refuses, everything above rolls back and Stripe is unchanged.
        if (oldPayment && oldPayment.status !== "canceled")
          await cancelReplacedCheckout(oldPayment.id);
        return { sessionPlanId: planId, messageId: msgResult.insertId };
      });
    }),

  /**
   * Client accepts a session plan — creates a Stripe checkout session for the aggregated deposit.
   * Returns the clientSecret for the embedded checkout.
   */
  accept: protectedProcedure
    .input(
      z.object({
        sessionPlanId: z.number(),
      })
    )
    .mutation(async ({ ctx, input }) =>
      withDatabaseTransaction(async dbRef => {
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
            message: "Session plan not found",
          });
        if (plan.clientId !== ctx.user.id)
          throw new TRPCError({ code: "FORBIDDEN" });
        // A held quote whose time ran out is not paid: no checkout is made. A payment that already
        // succeeded is still honoured by fulfilment, which never checks expiry. If the client's own
        // checkout is already going through (they paid just before the deadline), that is what they
        // are told: never to pay again, and never that the quote lapsed.
        if (
          plan.status === "lapsed" ||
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
          throw new TRPCError({ code: "CONFLICT", message: LAPSED_MESSAGE });
        }
        if (plan.status !== "pending")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Plan is no longer pending",
          });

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
              "This deposit is already recorded or this proposal has been replaced. Refresh your bookings; do not pay again.",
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

        const artistSettings = await dbRef.query.artistSettings.findFirst({
          where: eq(schema.artistSettings.userId, plan.artistId),
        });

        // Get artist user for name
        const artist = await dbRef.query.users.findFirst({
          where: eq(schema.users.id, plan.artistId),
        });

        // Get client email
        const client = await dbRef.query.users.findFirst({
          where: eq(schema.users.id, ctx.user.id),
        });

        const artistName =
          artistSettings?.displayName || artist?.name || "Artist";
        const clientEmail = client?.email || "";
        const tier = await effectivePaymentTier(artistSettings);

        // Platform fee (already calculated at plan creation)
        const platformFeeCents = plan.platformFeeCents ?? 0;
        const artistFeeCents = calculateTransactionFees(
          plan.depositTotalCents,
          resolvePaymentTier(tier)
        ).artistFeeCents;
        const clientTotalCents = plan.depositTotalCents + platformFeeCents;

        if (
          !artistSettings?.stripeConnectAccountId ||
          !(await artistCanAcceptPayments(artistSettings))
        )
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Your artist needs to finish payment setup before you can pay.",
          });

        // Generate a unique deposit token
        const depositToken = `sp_${plan.id}`;

        // Create Stripe PaymentIntent (custom checkout)
        if (plan.depositTotalCents < 100)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "A card deposit must be at least AUD $1. Ask your artist to revise the plan.",
          });
        const existingPayment = plan.stripeSessionId
          ? await stripe.paymentIntents.retrieve(plan.stripeSessionId)
          : null;
        if (
          existingPayment?.status === "succeeded" ||
          existingPayment?.status === "processing"
        )
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "This payment is already processing. Check Bookings for confirmation; do not pay again.",
          });
        if (existingPayment?.status === "canceled")
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "This checkout was cancelled. Ask your artist for a new plan.",
          });
        const checkoutVersion = offersEnabled()
          ? await dbRef.query.offerPlanCheckoutVersions.findFirst({
              where: eq(schema.offerPlanCheckoutVersions.planId, plan.id),
            })
          : null;
        const paymentResult = existingPayment?.client_secret
          ? {
              clientSecret: existingPayment.client_secret,
              paymentIntentId: existingPayment.id,
            }
          : await createDepositPaymentIntent({
              leadId: plan.id,
              sessionPlanId: plan.id,
              idempotencyKey: `session-plan-${plan.id}-deposit${checkoutVersion?.version ? "-v" + checkoutVersion.version : ""}`,
              depositAmountCents: plan.depositTotalCents,
              platformFeeCents,
              artistFeeCents,
              clientTotalCents,
              clientEmail,
              artistName,
              depositToken,
              stripeConnectAccountId: artistSettings?.stripeConnectAccountId,
              tier,
            });

        if (offersEnabled()) {
          const application = await dbRef.query.offerApplications.findFirst({
            where: and(
              eq(schema.offerApplications.planId, plan.id),
              eq(schema.offerApplications.status, "reserved")
            ),
          });
          if (application)
            await stripe.paymentIntents.update(paymentResult.paymentIntentId, {
              metadata: { ivoryOffers: "1" },
            });
        }

        // Store the Stripe PaymentIntent ID on the plan
        await dbRef
          .update(schema.sessionPlans)
          .set({ stripeSessionId: paymentResult.paymentIntentId })
          .where(eq(schema.sessionPlans.id, plan.id));

        return {
          clientSecret: paymentResult.clientSecret,
          depositTotalCents: plan.depositTotalCents,
          platformFeeCents,
          totalCents: clientTotalCents,
          items: plan.items.map(item => ({
            sessionIndex: item.sessionIndex,
            durationMinutes: item.durationMinutes,
            depositCents: item.depositCents,
            estimateCents: item.estimateCents,
            startsAt: item.startsAt,
          })),
        };
      })
    ),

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
            message: "Plan is no longer pending",
          });

        if (plan.stripeSessionId) {
          const payment = await stripe.paymentIntents.retrieve(
            plan.stripeSessionId
          );
          if (payment.status === "processing" || payment.status === "succeeded")
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "Payment is processing. Wait for confirmation before changing this plan.",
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

        // Insert system message
        if (plan.conversationId) {
          await dbRef.insert(schema.messages).values({
            conversationId: plan.conversationId,
            senderId: ctx.user.id,
            content: "Session plan declined",
            messageType: "system",
            metadata: JSON.stringify({
              type: "session_plan_declined",
              sessionPlanId: plan.id,
            }),
          });
        }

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
            message: "Plan is no longer pending",
          });

        if (plan.stripeSessionId) {
          const payment = await stripe.paymentIntents.retrieve(
            plan.stripeSessionId
          );
          if (payment.status === "processing" || payment.status === "succeeded")
            throw new TRPCError({
              code: "CONFLICT",
              message:
                "Payment is processing. Wait for confirmation before changing this plan.",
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

        // Insert system message
        if (plan.conversationId) {
          await dbRef.insert(schema.messages).values({
            conversationId: plan.conversationId,
            senderId: ctx.user.id,
            content: "Session plan withdrawn",
            messageType: "system",
            metadata: JSON.stringify({
              type: "session_plan_withdrawn",
              sessionPlanId: plan.id,
            }),
          });
        }

        return { success: true };
      })
    ),

  /**
   * Artist's "Remind now": one reminder line in the thread and a push to the client. Only the quote's
   * own artist, only while it waits for its deposit, at most once in 12 hours.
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
        artist: { columns: publicUserColumns },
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
          artist: { columns: publicUserColumns },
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
      return withDeadline(
        {
          ...plan,
          ...presented.find(p => p.id === plan.id),
          offerSummary,
          replacedBy,
          unsignedFormCount: unsigned.length,
          unsignedFormAppointmentId,
        },
        new Date()
      );
    }),
});
