import { artistCanAcceptPayments } from "../services/artistPaymentReadiness";
import {
  confirmedOutsideHoursInput,
  requireHoursConfirmed,
} from "../services/businessHoursGuard";
import {
  conflictMessage,
  firstBusyConflict,
  WRITER_KINDS,
} from "../services/busyTime";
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
import { eq, and, desc, inArray } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { createDepositPaymentIntent } from "../services/paymentIntents";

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
  /** When the quote lets its dates go; null until quotes can expire. */
  expiresAt: string | null;
  /** When the client was last reminded; null until reminders are sent. */
  nudgedAt: string | null;
  /** A checkout was started for it. */
  hasCheckout: boolean;
  status: "pending";
}

/** The database's UTC "YYYY-MM-DD HH:mm:ss" (or an ISO string) as a Date. */
const readStamp = (value: string) =>
  new Date(
    /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`
  );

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
      await requireConversationAccess(
        database,
        input.conversationId,
        ctx.user.id,
        true
      );
      const projectName = null; // Named asynchronously; sending never waits for AI.
      return database.transaction(async dbRef => {
        requireArtist(ctx.user);
        const conversation = await requireConversationAccess(
          dbRef,
          input.conversationId,
          ctx.user.id,
          true
        );
        if (input.clientId && input.clientId !== conversation.clientId)
          throw new TRPCError({ code: "FORBIDDEN" });
        const artistId = ctx.user.id;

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

        // Match confirmation's artist lock: every proposal is checked against confirmed work.
        await dbRef.select({ id: schema.users.id }).from(schema.users)
          .where(eq(schema.users.id, artistId)).for("update");
        for (const session of sorted) {
          const start = new Date(session.startsAt);
          const end = new Date(+start + session.durationMinutes * 60000);
          const clash = await firstBusyConflict(dbRef, artistId, start, end, {
            kinds: WRITER_KINDS,
          });
          if (clash)
            throw new TRPCError({
              code: "CONFLICT",
              message: conflictMessage(clash, settings?.timeZone),
            });
        }

        // Serialize retries for this client/artist relationship and reuse an identical proposal.
        await dbRef
          .select({ id: schema.conversations.id })
          .from(schema.conversations)
          .where(eq(schema.conversations.id, input.conversationId))
          .for("update");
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
        const same = previous.find(
          p =>
            ["pending", "accepted"].includes(p.status) &&
            sessionPlanSignature(p) === signature
        );
        if (same && !input.offerId)
          return { sessionPlanId: same.id, messageId: same.messageId };
        if (input.offerId) {
          const attached = await dbRef.query.offerApplications.findFirst({
            where: and(
              eq(schema.offerApplications.offerId, input.offerId),
              eq(schema.offerApplications.status, "reserved")
            ),
          });
          if (attached) {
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
        // Create the session plan
        const [planResult] = await dbRef.insert(schema.sessionPlans).values({
          artistId,
          clientId,
          conversationId: input.conversationId,
          totalEstimateCents,
          depositTotalCents,
          platformFeeCents,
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
          }),
        });

        // Link message to the plan
        await dbRef
          .update(schema.sessionPlans)
          .set({ messageId: msgResult.insertId })
          .where(eq(schema.sessionPlans.id, planId));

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
        await dbRef
          .select({ id: schema.sessionPlans.id })
          .from(schema.sessionPlans)
          .where(eq(schema.sessionPlans.id, input.sessionPlanId))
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
        await dbRef
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.id, plan.artistId))
          .for("update");
        for (const item of plan.items) {
          const start = new Date(
            item.startsAt.includes("T")
              ? item.startsAt
              : item.startsAt.replace(" ", "T") + "Z"
          );
          const end = new Date(+start + item.durationMinutes * 60000);
          // this proposal's own dates never block it, once quotes hold time
          const clash = await firstBusyConflict(dbRef, plan.artistId, start, end, {
            kinds: WRITER_KINDS,
            excludePlanIds: [plan.id],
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

      return plans;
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

    return readPresentedPlans(dbRef, plans);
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
      if (!pending.length) return { items: [] as BoardItem[] };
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
            expiresAt: null,
            nudgedAt: null,
            hasCheckout: !!plan.stripeSessionId,
            status: "pending",
          });
        }
      }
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
            };
          })()
        : null;
      return {
        ...plan,
        ...presented.find(p => p.id === plan.id),
        offerSummary,
      };
    }),
});
