import { SUPPORT_EMAIL } from "../../shared/support";
import { withDatabaseTransaction } from "../services/core";
import { cancelOfferBalance } from "../services/offerBalance";
import { closeOpenPaymentLinks, expireLapsedRequests, lapsedCloseRefused, paymentRequestLapsed, retirePaymentRequestCheckout, isStripeError } from "../services/paymentRequestClose";
import { offersEnabled } from "../services/offerAvailability";
import { effectivePaymentTier } from "../services/paymentEntitlements";
import { formatWhen, toInstant } from "../services/notify";
import { tellPaymentLink } from "../services/paymentLinkSend";
import { router, protectedProcedure } from "../_core/trpc";
import { z } from "zod";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { addDays, format } from "date-fns";
import * as schema from "../../drizzle/schema";
import {
  eq,
  and,
  desc,
  sql,
  count,
  asc,
  gte,
  lt,
  inArray,
  ne,
} from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { getDb } from "../db";
import { sittingFinancials } from "../services/sittingFinancials";
import { upcomingWeekWindow, upcomingSittings } from "../services/upcomingWeek";
import { currencyForCountry } from "../services/exchangeRate";
import { withProjectImages } from "../services/projectImages";
import { requestType } from "../../shared/requestDetails";

export const dashboardRouter = router({
  getUpcomingWeek: protectedProcedure
    .input(
      z.object({
        timeZone: z.string().refine(value => {
          try {
            new Intl.DateTimeFormat("en", { timeZone: value });
            return true;
          } catch {
            return false;
          }
        }),
      })
    )
    .query(async ({ ctx, input }) => {
      if (!["artist", "admin"].includes(ctx.user.role))
        throw new TRPCError({ code: "FORBIDDEN" });
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const now = new Date();
      const window = upcomingWeekWindow(now, input.timeZone);
      const appointments = await db.query.appointments.findMany({
        where: and(
          eq(schema.appointments.artistId, ctx.user.id),
          ne(schema.appointments.clientId, ctx.user.id),
          gte(schema.appointments.startTime, window.start),
          lt(schema.appointments.startTime, window.end),
          eq(schema.appointments.status, "confirmed")
        ),
        with: { client: true },
        orderBy: asc(schema.appointments.startTime),
      });
      const sittings = upcomingSittings(appointments, now, input.timeZone).map(
        a => ({
          id: a.id,
          conversationId: a.conversationId,
          title: a.projectName || a.title,
          clientName: a.client?.name || "Client",
          startTime: a.startTime,
          endTime: a.endTime,
          date: a.date,
          status: a.status,
          estimateCents: a.estimateCents,
          remainingCents: a.remainingCents,
        })
      );
      return {
        dates: window.dates,
        sittings: await withProjectImages(sittings),
        currency: currencyForCountry(ctx.user.country || "AU"),
        estimateCents: sittings.reduce((sum, s) => sum + s.estimateCents, 0),
        remainingCents: sittings.reduce((sum, s) => sum + s.remainingCents, 0),
      };
    }),

  getArtistOverview: protectedProcedure
    .input(
      z
        .object({
          timeZone: z
            .string()
            .refine(value => {
              try {
                new Intl.DateTimeFormat("en", { timeZone: value });
                return true;
              } catch {
                return false;
              }
            })
            .optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const { user } = ctx;
      if (user.role !== "artist" && user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN" });
      }

      const db = await getDb();
      if (!db) {
        console.error("[Dashboard] Database connection failed");
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database connection failed",
        });
      }

      // 1. Stats Counters
      const timezone = input?.timeZone || "Australia/Brisbane";
      const localDay = formatInTimeZone(new Date(), timezone, "yyyy-MM-dd");
      const followingDay = format(
        addDays(new Date(localDay + "T12:00:00"), 1),
        "yyyy-MM-dd"
      );
      const startOfDayIso = fromZonedTime(localDay + "T00:00:00", timezone)
        .toISOString()
        .slice(0, 19)
        .replace("T", " ");
      const endOfDayIso = fromZonedTime(followingDay + "T00:00:00", timezone)
        .toISOString()
        .slice(0, 19)
        .replace("T", " ");

      const [appointmentsToday] = await db
        .select({ count: count() })
        .from(schema.appointments)
        .where(
          and(
            eq(schema.appointments.artistId, user.id),
            gte(schema.appointments.startTime, startOfDayIso),
            lt(schema.appointments.startTime, endOfDayIso)
          )
        );

      const [pendingRequests] = await db
        .select({ count: count() })
        .from(schema.consultations)
        .where(
          and(
            eq(schema.consultations.artistId, user.id),
            eq(schema.consultations.status, "pending"),
            eq(schema.consultations.viewed, 0)
          )
        );

      // Revenue (completed appointments)
      const [totalRevenue] = await db
        .select({ value: sql<number>`SUM(${schema.appointments.price})` })
        .from(schema.appointments)
        .where(
          and(
            eq(schema.appointments.artistId, user.id),
            eq(schema.appointments.status, "completed")
          )
        );

      // 2. Next Appointment (The very next one from now)
      const nextAppointment = await db.query.appointments.findFirst({
        where: and(
          eq(schema.appointments.artistId, user.id),
          gte(schema.appointments.startTime, new Date().toISOString()),
          eq(schema.appointments.status, "confirmed")
        ),
        orderBy: asc(schema.appointments.startTime),
        with: {
          client: true,
        },
      });

      // 3. Today's Timeline — exclude self-appointments (account holder as own client)
      const todayTimeline = await db.query.appointments.findMany({
        where: and(
          eq(schema.appointments.artistId, user.id),
          ne(schema.appointments.clientId, user.id),
          gte(schema.appointments.startTime, startOfDayIso),
          lt(schema.appointments.startTime, endOfDayIso)
        ),
        orderBy: asc(schema.appointments.startTime),
        with: {
          client: true,
        },
      });

      const visibleIds = [
        ...new Set([
          ...todayTimeline.map(a => a.id),
          ...(nextAppointment ? [nextAppointment.id] : []),
        ]),
      ];
      const readinessForms = visibleIds.length
        ? await db
            .select({
              appointmentId: schema.consentForms.appointmentId,
              status: schema.consentForms.status,
            })
            .from(schema.consentForms)
            .where(inArray(schema.consentForms.appointmentId, visibleIds))
        : [];
      return {
        stats: {
          appointmentsToday: appointmentsToday.count,
          pendingRequests: pendingRequests.count,
          totalRevenue: totalRevenue.value || 0,
        },
        nextAppointment,
        todayTimeline,
        readinessForms,
      };
    }),

  getClientOverview: protectedProcedure.query(async ({ ctx }) => {
    const { user } = ctx;
    const db = await getDb();
    if (!db)
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Database connection failed",
      });

    // 1. Upcoming Appointment
    const nextAppointment = await db.query.appointments.findFirst({
      where: and(
        eq(schema.appointments.clientId, user.id),
        gte(schema.appointments.startTime, new Date().toISOString()),
        eq(schema.appointments.status, "confirmed")
      ),
      orderBy: asc(schema.appointments.startTime),
      with: {
        artist: true,
      },
    });

    // 2. Active Vouchers
    const activeVouchers = await db.query.issuedVouchers.findMany({
      where: and(
        eq(schema.issuedVouchers.clientId, user.id),
        eq(schema.issuedVouchers.status, "active")
      ),
      with: {
        template: true,
        artist: true,
      },
      limit: 5,
    });

    // 3. Recent Likes (for inspiration feed)
    const recentLikes = await db.query.portfolioLikes.findMany({
      where: eq(schema.portfolioLikes.userId, user.id),
      with: {
        portfolio: {
          with: {
            artist: true,
          },
        },
      },
      limit: 3,
      orderBy: desc(schema.portfolioLikes.createdAt),
    });

    return {
      nextAppointment,
      activeVouchers,
      recentLikes,
    };
  }),

  /**
   * getClientSessions — Returns ALL sessions (upcoming + completed) for a client,
   * enriched with payment cents fields and lead project details.
   * Used by the redesigned Clients tab project cards.
   */
  getClientSessions: protectedProcedure.query(async ({ ctx }) => {
    const { user } = ctx;
    if (user.role !== "artist" && user.role !== "admin") {
      throw new TRPCError({ code: "FORBIDDEN" });
    }

    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

    // Fetch ALL appointments (upcoming + completed) — not just future ones
    const allAppts = await db.query.appointments.findMany({
      where: eq(schema.appointments.artistId, user.id),
      orderBy: asc(schema.appointments.startTime),
      with: {
        client: true,
      },
    });

    // Only include appointments that have a client and are active
    // Exclude self-appointments (account holder as own client)
    const activeAppts = allAppts.filter(a =>
      a.clientId && a.clientId !== user.id && !["cancelled"].includes(a.status)
    );

    // Get clientIds to find linked leads
    const clientIds = [...new Set(activeAppts.map(a => a.clientId))];

    // Fetch leads linked to these clients
    let linkedLeads: any[] = [];
    if (clientIds.length > 0) {
      linkedLeads = await db.query.leads.findMany({
        where: and(
          eq(schema.leads.artistId, user.id),
          inArray(schema.leads.clientId, clientIds)
        ),
        orderBy: desc(schema.leads.createdAt),
      });
    }

    // Build a map: clientId -> most relevant lead
    const leadByClient = new Map<string, any>();
    for (const lead of linkedLeads) {
      if (lead.clientId && !leadByClient.has(lead.clientId)) {
        leadByClient.set(lead.clientId, lead);
      }
    }

    // Also check leads linked by appointmentId
    const apptIds = activeAppts.map(a => a.id);
    if (apptIds.length > 0) {
      const apptLinkedLeads = await db.query.leads.findMany({
        where: and(
          eq(schema.leads.artistId, user.id),
          inArray(schema.leads.appointmentId, apptIds)
        ),
      });
      for (const lead of apptLinkedLeads) {
        const appt = activeAppts.find(a => a.id === lead.appointmentId);
        if (appt) {
          leadByClient.set(appt.clientId, lead);
        }
      }
    }

    // Merge appointments with lead data + payment fields
    return activeAppts.map(appt => {
      const lead = leadByClient.get(appt.clientId);

      // Derive cents fields — self-heal from legacy dollar amounts if needed
      const { estimateCents: priceCents, paidCents, remainingCents } = sittingFinancials(appt);

      return {
        id: appt.id,
        title: appt.title,
        description: appt.description,
        serviceName: appt.serviceName,
        startTime: appt.startTime,
        endTime: appt.endTime,
        timeZone: appt.timeZone,
        status: appt.status,
        price: appt.price,
        priceCents,
        paidCents,
        remainingCents,
        depositAmount: appt.depositAmount,
        depositPaid: appt.depositPaid,
        paymentStatus: appt.paymentStatus,
        client: appt.client ? {
          id: appt.client.id,
          name: appt.client.name,
          email: appt.client.email,
          phone: appt.client.phone,
          avatar: appt.client.avatar,
          city: appt.client.city,
        } : null,
        // Lead/project details (if linked)
        project: lead ? {
          projectType: requestType(lead.projectType),
          projectDescription: lead.projectDescription,
          stylePreferences: lead.stylePreferences,
          referenceImages: lead.referenceImages,
          placement: lead.placement,
          estimatedSize: lead.estimatedSize,
          budgetLabel: lead.budgetLabel,
          status: lead.status,
        } : null,
      };
    });
  }),

  /**
   * recordManualPayment — Records a cash/bank/manual payment against a session.
   * Updates appointment balance fields + writes to payment ledger.
   */
  recordManualPayment: protectedProcedure
    .input(z.object({
      appointmentId: z.number(),
      amountCents: z.number().int().min(1),
      paymentMethod: z.enum(["cash", "bank"]),
    }))
    .mutation(async ({ input, ctx }) => withDatabaseTransaction(async db => {
      const { user } = ctx;
      if (user.role !== "artist" && user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN" });
      }

      const [appointment] = await db.select().from(schema.appointments).where(eq(schema.appointments.id,input.appointmentId)).for("update");
      if (!appointment) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment not found" });
      if (appointment.artistId !== user.id) throw new TRPCError({ code: "FORBIDDEN" });

      await cancelOfferBalance(db,appointment.id);
      if(appointment.status==="cancelled")throw new TRPCError({code:"CONFLICT",message:"This sitting is cancelled."});
      // Derive current balance
      const expected = appointment.totalExpectedAmountCents || (appointment.price ? appointment.price * 100 : 0);
      const currentPaid = appointment.totalPaidAmountCents || 0;
      if(input.amountCents>expected-currentPaid)throw new TRPCError({code:"CONFLICT",message:"The payment exceeds the remaining balance. Refresh the sitting."});
      // The ledger row records the plan the artist was on when the money came in, as card rows do.
      const tier = await effectivePaymentTier(await db.query.artistSettings.findFirst({ where: eq(schema.artistSettings.userId, user.id) }));
      // Cash settles what a sent link asked for, so every way to pay it by card must close first.
      const closedPaymentLinks = await closeOpenPaymentLinks(db, appointment.id);
      const newPaid = currentPaid + input.amountCents;
      const remaining = Math.max(0, expected - newPaid);
      const isFullyPaid = remaining <= 0;

      const now = new Date().toISOString().slice(0, 19).replace("T", " ");

      // Update appointment
      await db.update(schema.appointments).set({
        totalPaidAmountCents: newPaid,
        remainingBalanceCents: remaining,
        totalExpectedAmountCents: expected || undefined,
        paymentStatus: isFullyPaid ? "fully_paid" as any : "deposit_paid" as any,
        clientPaid: isFullyPaid ? 1 : 0,
        amountPaid: Math.round(newPaid / 100),
        paymentMethod: input.paymentMethod as any,
        updatedAt: now,
      }).where(eq(schema.appointments.id, input.appointmentId));

      // Write to payment ledger
      await db.insert(schema.paymentLedger).values({
        bookingId: input.appointmentId,
        artistId: user.id,
        clientId: appointment.clientId,
        transactionType: "balance",
        amountCents: input.amountCents,
        platformFeeCents: 0,
        artistFeeCents: 0,
        stripePaymentId: `manual_${Date.now()}`,
        stripeConnectAccountId: null,
        tier,
        paymentMethod: input.paymentMethod,
      });

      return {
        success: true,
        newPaidCents: newPaid,
        remainingCents: remaining,
        isFullyPaid,
        closedPaymentLinks,
      };
    })),

  /**
   * requestPayment — Artist sends a Stripe payment request to the client.
   * Creates a payment_requests row, generates an HMAC token, and tells the
   * client (paymentLinkSend.ts); `reached` says how. The client pays via /pay/{token}.
   */
  requestPayment: protectedProcedure
    .input(z.object({
      appointmentId: z.number(),
      amountCents: z.number().int().min(1),
      completeSession: z.boolean().default(false),
    }))
    .mutation(async ({ input, ctx }) => {
      const { user } = ctx;
      if (user.role !== "artist" && user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN" });
      }

      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      return withDatabaseTransaction(async (db) => {
      // Validate appointment
      const [appointment] = await db.select().from(schema.appointments)
        .where(eq(schema.appointments.id, input.appointmentId)).for("update");
      if (!appointment) throw new TRPCError({ code: "NOT_FOUND", message: "Appointment not found" });
      if (appointment.artistId !== user.id) throw new TRPCError({ code: "FORBIDDEN" });
      if (!appointment.clientId) throw new TRPCError({ code: "BAD_REQUEST", message: "No client linked" });
      // refused before a link is made: the payment page would tell the client there is nothing to pay
      if (appointment.status === "cancelled") throw new TRPCError({ code: "CONFLICT", message: "This sitting is cancelled." });
      if (appointment.status === "no-show") throw new TRPCError({ code: "CONFLICT", message: "This sitting was marked as a no-show, so there is nothing to pay." });

      if (input.completeSession) {
        const startsAt = new Date(appointment.startTime.includes("T") ? appointment.startTime : appointment.startTime.replace(" ", "T") + "Z").getTime();
        if (!["confirmed", "completed"].includes(appointment.status) || !Number.isFinite(startsAt) || startsAt > Date.now())
          throw new TRPCError({ code: "BAD_REQUEST", message: "Only a started, confirmed sitting can be finished." });
        const now = new Date().toISOString().slice(0,19).replace("T", " ");
        const template = await db.query.aftercareTemplates.findFirst({ where: and(eq(schema.aftercareTemplates.artistId, user.id), eq(schema.aftercareTemplates.isDefault, 1)) });
        await db.update(schema.appointments).set({ aftercareTemplateId: appointment.aftercareTemplateId || template?.id, status: "completed", completedAt: appointment.completedAt || now, actualEndTime: appointment.actualEndTime || now, updatedAt: now }).where(eq(schema.appointments.id, appointment.id));
      }
      // Check there isn't already a pending request for this appointment
      const findPending = () => db.query.paymentRequests.findFirst({
        where: and(
          eq(schema.paymentRequests.appointmentId, input.appointmentId),
          eq(schema.paymentRequests.status, "pending"),
        ),
      });
      let existingRequest = await findPending();
      // A link past its 48 hours is closed under the sitting's lock, so it never blocks a new one
      // and is never handed back below. A payment going through on it refuses (CONFLICT).
      const now = new Date();
      // Finishing a sitting never waits on Stripe: if the lapsed link cannot be closed yet, the
      // sitting is still finished, no new link is sent and the old one is never handed back.
      let linkRefusal: string | null = null;
      if (existingRequest && paymentRequestLapsed(existingRequest, now)) {
        try {
          await expireLapsedRequests(db, appointment.id, now);
        } catch (error) {
          if (!input.completeSession || !lapsedCloseRefused(error)) throw error;
          linkRefusal = error instanceof TRPCError ? error.message : "The last payment link for this sitting could not be closed yet. Try sending a new one in a minute.";
        }
        existingRequest = await findPending();
      }
      if (input.completeSession) {
        const { createProcedureLog } = await import("../services/appointmentService");
        await createProcedureLog(input.appointmentId);
      }
      if (linkRefusal) return { success: true, requestId: null, token: null, paymentUrl: null, linkRefusal };
      if (existingRequest && input.completeSession) return { success: true, requestId: existingRequest.id, token: existingRequest.token, paymentUrl: `${process.env.APP_URL || "https://www.tattoi.app"}/pay/${existingRequest.token}` };
      if (existingRequest) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "A payment request is already pending for this session",
        });
      }

      const remaining = sittingFinancials(appointment).remainingCents;
      if (input.completeSession && remaining === 0) return { success: true, requestId: null, token: null, paymentUrl: null };
      const amountCents = input.completeSession ? remaining : input.amountCents;
      if (amountCents <= 0 || amountCents > remaining)
        throw new TRPCError({ code: "CONFLICT", message: "The sitting balance has changed. Refresh before requesting payment." });

      // Generate token and expiry
      const { createPaymentRequestToken } = await import("../services/paymentRequestToken");
      const sentAt = new Date();

      // Insert payment request (we need the ID first for the token)
      const [insertResult] = await db.insert(schema.paymentRequests).values({
        appointmentId: input.appointmentId,
        artistId: user.id,
        clientId: appointment.clientId,
        amountCents,
        status: "pending",
        token: "placeholder", // will update after we have the ID
        expiresAt: storedTime(new Date(sentAt.getTime() + LINK_LIFE_MS)),
        lastSentAt: storedTime(sentAt),
        sendCount: 1,
      });

      const requestId = insertResult.insertId;
      const token = createPaymentRequestToken(requestId);

      // Update with the real token and the expiry signed into it, so the two always agree
      await db.update(schema.paymentRequests)
        .set({ token, expiresAt: storedTime(tokenExpiry(token, sentAt)) })
        .where(eq(schema.paymentRequests.id, requestId));

      // Build payment URL
      const appUrl = process.env.VITE_APP_URL || process.env.APP_URL || "https://www.tattoi.app";
      const paymentUrl = `${appUrl}/pay/${token}`;

      // A card in the conversation, an email and an alert, whichever can be used; the answer says which.
      const reached = await tellPaymentLink(db, { artistId: user.id, artistName: user.name, sitting: appointment, amountCents, url: paymentUrl, requestId, expiresAt: tokenExpiry(token, sentAt) });

      return {
        success: true,
        requestId,
        token,
        paymentUrl,
        reached,
      };
      });
    }),

  /**
   * resendPaymentRequest — "Send again" on a payment link. The link is replaced, not repeated: a
   * new token is signed (the old link reads as expired from then on), any Checkout or offer
   * checkout opened on the old link is closed first, and the client is told once about the
   * new link, as for a first send (paymentLinkSend.ts). Limited to once an hour and five sends in all, so a client is never spammed.
   *
   * `sendCount` is how many times the screen saw the link sent when the artist tapped. A retry of a
   * send that went through but whose answer was lost (the row is one send further on, sent in the
   * last few minutes) gets that send's result back instead of a refusal; nothing is sent twice.
   */
  resendPaymentRequest: protectedProcedure
    .input(z.object({
      requestId: z.number().int().positive(),
      sendCount: z.number().int().min(1).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const { user } = ctx;
      if (user.role !== "artist" && user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      return withDatabaseTransaction(async (db: any) => {
        const notFound = () => new TRPCError({ code: "NOT_FOUND", message: "That payment link was not found." });
        // Lock order is always the sitting, then its payment requests, as everywhere money moves.
        const found = await db.query.paymentRequests.findFirst({ where: eq(schema.paymentRequests.id, input.requestId) });
        if (!found || found.artistId !== user.id) throw notFound();
        const [appointment] = await db.select().from(schema.appointments)
          .where(eq(schema.appointments.id, found.appointmentId)).for("update");
        if (!appointment || appointment.artistId !== user.id) throw notFound();
        const [request] = await db.select().from(schema.paymentRequests)
          .where(eq(schema.paymentRequests.id, input.requestId)).for("update");
        if (!request || request.artistId !== user.id || request.appointmentId !== appointment.id) throw notFound();

        if (request.status === "paid") throw new TRPCError({ code: "CONFLICT", message: "Already paid." });
        if (request.status === "cancelled") throw new TRPCError({ code: "CONFLICT", message: "This link was closed. Send a new one." });
        if (appointment.status === "cancelled") throw new TRPCError({ code: "CONFLICT", message: "This sitting is cancelled." });
        if (appointment.status === "no-show") throw new TRPCError({ code: "CONFLICT", message: "This sitting was marked as a no-show, so there is nothing to pay." });
        if (request.amountCents > sittingFinancials(appointment).remainingCents)
          throw new TRPCError({ code: "CONFLICT", message: "The balance changed. Send a new link." });

        const now = new Date();
        const lastSent = request.lastSentAt || request.createdAt;
        // The same tap again after its answer was lost: hand back what that send did.
        if (
          input.sendCount !== undefined &&
          request.status === "pending" &&
          request.lastSentAt &&
          request.token &&
          (request.sendCount ?? 1) === input.sendCount + 1
        ) {
          const sentAt = toInstant(request.lastSentAt);
          const age = now.getTime() - sentAt.getTime();
          if (Number.isFinite(age) && age >= 0 && age < RESEND_RETRY_MS) {
            const appUrl = process.env.VITE_APP_URL || process.env.APP_URL || "https://www.tattoi.app";
            return {
              paymentUrl: `${appUrl}/pay/${request.token}`,
              expiresAt: request.expiresAt ? toInstant(request.expiresAt).toISOString() : tokenExpiry(request.token, sentAt).toISOString(),
              lastSentAt: sentAt.toISOString(),
              sendCount: request.sendCount ?? 1,
            };
          }
        }
        if (lastSent) {
          const last = toInstant(lastSent);
          const next = new Date(last.getTime() + RESEND_GAP_MS);
          if (Number.isFinite(last.getTime()) && now < next) {
            const settings = await db.query.artistSettings.findFirst({ where: eq(schema.artistSettings.userId, user.id) });
            const zone = settings?.timeZone || appointment.timeZone;
            throw new TRPCError({
              code: "TOO_MANY_REQUESTS",
              // no "at <time>": the client shows words that look like a stack line as a general error
              message: `This link was sent less than an hour ago. You can send it again from ${formatWhen(next, zone, "time")}.`,
            });
          }
        }
        if ((request.sendCount ?? 1) >= RESEND_LIMIT)
          throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: `This link has been sent ${RESEND_LIMIT} times. Message them in the thread instead.` });

        // Other links on this sitting past their 48 hours are closed first (this one too, if it has
        // lapsed: it is brought back below with a new token). A payment going through refuses.
        await expireLapsedRequests(db, appointment.id, now);
        const others = await db.select({ id: schema.paymentRequests.id }).from(schema.paymentRequests)
          .where(and(
            eq(schema.paymentRequests.appointmentId, appointment.id),
            eq(schema.paymentRequests.status, "pending"),
            ne(schema.paymentRequests.id, request.id),
          )).for("update");
        if (others.length)
          throw new TRPCError({ code: "CONFLICT", message: "A newer link is waiting for this sitting. Send that one again instead." });

        // Close every way the old link could still be paid before it is replaced. The step that can
        // refuse (a card payment completing) goes first, so an offer checkout is never cancelled in
        // Stripe by a send that then rolls back, as expireLapsedRequests does.
        await retirePaymentRequestCheckout(db, request, { busy: RESEND_BUSY, unknown: RESEND_UNKNOWN });
        if (offersEnabled()) {
          const active = await db.query.offerBalanceCheckouts.findFirst({
            where: eq(schema.offerBalanceCheckouts.activeKey, String(appointment.id)),
          });
          if (active && active.requestId === request.id)
            try {
              await cancelOfferBalance(db, appointment.id);
            } catch (error) {
              if (error instanceof TRPCError || isStripeError(error))
                throw new TRPCError({ code: "CONFLICT", message: RESEND_BUSY });
              throw error;
            }
        }

        const { createPaymentRequestToken } = await import("../services/paymentRequestToken");
        const token = createPaymentRequestToken(request.id);
        const expiresAt = tokenExpiry(token, now);
        const sendCount = (request.sendCount ?? 1) + 1;
        await db.update(schema.paymentRequests).set({
          token,
          expiresAt: storedTime(expiresAt),
          status: "pending",
          stripeCheckoutSessionId: null,
          lastSentAt: storedTime(now),
          sendCount,
          seenAt: null,
        }).where(eq(schema.paymentRequests.id, request.id));

        const appUrl = process.env.VITE_APP_URL || process.env.APP_URL || "https://www.tattoi.app";
        const paymentUrl = `${appUrl}/pay/${token}`;
        const reached = await tellPaymentLink(db, {
          artistId: user.id,
          artistName: user.name,
          sitting: { ...appointment, clientId: request.clientId },
          amountCents: request.amountCents,
          url: paymentUrl,
          requestId: request.id,
          expiresAt,
        });
        return {
          paymentUrl,
          expiresAt: expiresAt.toISOString(),
          lastSentAt: now.toISOString(),
          sendCount,
          reached,
        };
      });
    }),
});

/** How long a payment link lasts once sent (the token carries its own expiry; this is a fallback). */
const LINK_LIFE_MS = 48 * 60 * 60 * 1000;
/** Send again waits this long after the last send. */
const RESEND_GAP_MS = 60 * 60 * 1000;
/** A retry of a send whose answer was lost gets that send back for this long after it. */
const RESEND_RETRY_MS = 10 * 60 * 1000;
/** The most times one link is ever sent, the first send included. */
const RESEND_LIMIT = 5;
const RESEND_BUSY =
  "A card payment on this link is going through. Wait a minute and refresh before sending it again.";
const RESEND_UNKNOWN =
  `This payment link needs checking before it can be sent again. Email ${SUPPORT_EMAIL}.`;

/** A moment as the database stores payment_requests times (UTC, "YYYY-MM-DD HH:MM:SS"). */
function storedTime(moment: Date): string {
  return moment.toISOString().slice(0, 19).replace("T", " ");
}

/**
 * The expiry signed into a payment request token ("{id}.{expiryMs}.{hmac}"), so the stored
 * expiresAt always matches the moment the link stops working. Falls back to 48 hours from `sentAt`
 * only when the token cannot be read.
 */
function tokenExpiry(token: string, sentAt: Date): Date {
  const expiry = Number(token.split(".")[1]);
  return Number.isFinite(expiry) && expiry > 0
    ? new Date(expiry)
    : new Date(sentAt.getTime() + LINK_LIFE_MS);
}
