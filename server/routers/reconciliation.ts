import { z } from "zod";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { adminProcedure, router } from "../_core/trpc";
import { getDb } from "../services/core";
import {
  sessionPlans,
  notificationOutbox,
  consentForms,
} from "../../drizzle/schema";
import { stripe } from "../services/stripe";
import { fulfillSessionPlan } from "../services/sessionPlanFulfillment";
import {
  EMAIL_MAX_AGE_SECONDS,
  isEmailEvent,
  NOT_SENT_PREFIX,
} from "../services/outboxHandlers";
import { TRPCError } from "@trpc/server";
export const reconciliationRouter = router({
  overview: adminProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("Database unavailable");
    const [plans, notifications, forms] = await Promise.all([
      db
        .select({
          id: sessionPlans.id,
          artistId: sessionPlans.artistId,
          clientId: sessionPlans.clientId,
          totalCents: sessionPlans.depositTotalCents,
          createdAt: sessionPlans.createdAt,
        })
        .from(sessionPlans)
        .where(
          and(
            eq(sessionPlans.status, "pending"),
            isNotNull(sessionPlans.stripeSessionId)
          )
        )
        .orderBy(desc(sessionPlans.createdAt))
        .limit(100),
      db
        .select({
          id: notificationOutbox.id,
          eventType: notificationOutbox.eventType,
          attemptCount: notificationOutbox.attemptCount,
          createdAt: notificationOutbox.createdAt,
        })
        .from(notificationOutbox)
        .where(eq(notificationOutbox.status, "failed"))
        .orderBy(desc(notificationOutbox.createdAt))
        .limit(100),
      db
        .select({
          id: consentForms.id,
          appointmentId: consentForms.appointmentId,
          title: consentForms.title,
          createdAt: consentForms.createdAt,
        })
        .from(consentForms)
        .where(eq(consentForms.status, "pending"))
        .orderBy(desc(consentForms.createdAt))
        .limit(100),
    ]);
    return { plans, notifications, forms };
  }),
  reconcilePlan: adminProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database unavailable");
      const plan = await db.query.sessionPlans.findFirst({
        where: eq(sessionPlans.id, input.id),
      });
      if (!plan?.stripeSessionId) throw new TRPCError({ code: "NOT_FOUND" });
      const payment = await stripe.paymentIntents.retrieve(
        plan.stripeSessionId
      );
      if (payment.status !== "succeeded")
        return {
          confirmed: false,
          message: `Stripe status: ${payment.status}. No booking changes made.`,
        };
      const outcome = await fulfillSessionPlan(db, plan.id, payment);
      // the time was taken or the quote closed before the payment landed: refunded, not booked
      if (outcome?.refunded)
        return {
          confirmed: false,
          message:
            "The time could not be booked; the deposit has been refunded in full.",
        };
      return {
        confirmed: true,
        message: "Payment verified and every session confirmed.",
      };
    }),
  retryNotification: adminProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database unavailable");
      const [row] = await db
        .select({
          eventType: notificationOutbox.eventType,
          lastError: notificationOutbox.lastError,
          ageSeconds: sql<
            number | null
          >`TIMESTAMPDIFF(SECOND, ${notificationOutbox.createdAt}, NOW())`,
        })
        .from(notificationOutbox)
        .where(eq(notificationOutbox.id, input.id))
        .limit(1);
      // closed on purpose: email was off, or it was too late. It never goes out afterwards.
      if (row?.lastError?.startsWith(NOT_SENT_PREFIX))
        throw new TRPCError({
          code: "CONFLICT",
          message: "This was closed without being sent, so it cannot be sent now.",
        });
      if (
        row &&
        isEmailEvent(row.eventType) &&
        !(
          row.ageSeconds != null &&
          Number(row.ageSeconds) < EMAIL_MAX_AGE_SECONDS
        )
      )
        throw new TRPCError({
          code: "CONFLICT",
          message: "This email is more than a day old, so it cannot be sent now.",
        });
      const [result] = await db
        .update(notificationOutbox)
        .set({
          status: "pending",
          attemptCount: 0,
          nextAttemptAt: new Date()
            .toISOString()
            .slice(0, 19)
            .replace("T", " "),
        })
        .where(
          and(
            eq(notificationOutbox.id, input.id),
            eq(notificationOutbox.status, "failed")
          )
        );
      if (!result.affectedRows)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This notification is no longer awaiting retry.",
        });
      return { queued: true };
    }),
});
