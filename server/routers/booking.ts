import {
  confirmedOutsideHoursInput,
  requireHoursConfirmed,
} from "../services/businessHoursGuard";
import { requireConversationAccess } from "../services/access";
import { offerRulesSchema } from "../../shared/offerRules";
import { requireOffersEnabled } from "../services/offerAvailability";
import * as schema from "../../drizzle/schema";
import { eq } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  artistProcedure,
  router,
  protectedProcedure,
  publicProcedure,
} from "../_core/trpc";
import * as db from "../db";
import * as BookingService from "../services/booking.service";
import { checkAndApplyNewClient } from "./promotions";
import { busyRanges } from "../services/busyTime";
import { publicOpenings } from "../services/publicOpenings";
import {
  OPENING_DAYS,
  OPENING_STARTS_PER_DAY,
} from "../../shared/publicOpenings";
import { dayKeyOf } from "../../shared/freeTime";
import { getBusinessTimezone } from "../../shared/utils/timezone";

/** The most starts one publicOpenings answer gives when the caller asks for a limit. */
export const OPENINGS_MAX_STARTS = 12;

/**
 * The first starts of `starts` (in time order), at most `perDay` on one day of the artist's clock and
 * `limit` in all. Only ever drops starts.
 */
export function fewerStarts(
  starts: readonly string[],
  timeZone: string,
  shape: { limit?: number; perDay?: number }
): string[] {
  const limit = shape.limit ?? Infinity;
  const perDay = shape.perDay ?? Infinity;
  const perKey = new Map<string, number>();
  const out: string[] = [];
  for (const start of starts) {
    if (out.length >= limit) break;
    const key = dayKeyOf(start, timeZone);
    const taken = perKey.get(key) ?? 0;
    if (taken >= perDay) continue;
    perKey.set(key, taken + 1);
    out.push(start);
  }
  return out;
}

/** How far ahead suggestions look for busy time when no completion date bounds them. */
const SEARCH_HORIZON_MS = 5 * 366 * 24 * 3600000;

/**
 * Whether this signed-in person may read an artist's day-by-day busy indicators as the artist does:
 * the artist themselves, an admin, or an active owner or manager of the artist's active studio (the
 * rule appointments.getArtistCalendar uses).
 */
async function seesArtistDiary(
  user: { id: string; role?: string | null },
  artistId: string
): Promise<boolean> {
  if (user.id === artistId || user.role === "admin") return true;
  const dbRef = await db.getDb();
  if (!dbRef) return false;
  const member = await dbRef.query.studioMembers.findFirst({
    where: (sm, { eq, and }) =>
      and(eq(sm.userId, artistId), eq(sm.status, "active")),
  });
  if (!member?.studioId) return false;
  const requester = await dbRef.query.studioMembers.findFirst({
    where: (sm, { eq, and }) =>
      and(eq(sm.studioId, member.studioId), eq(sm.userId, user.id)),
  });
  return (
    !!requester &&
    requester.status === "active" &&
    (requester.role === "owner" || requester.role === "manager")
  );
}

export const bookingRouter = router({
  checkAvailability: artistProcedure
    .input(
      z.object({
        conversationId: z.number(),
        artistId: z.string().optional(),
        serviceName: z.string(),
        serviceDuration: z.number().int().min(1).max(1440),
        sittings: z.number().int().min(1).max(52),
        price: z.number(),
        frequency: z.enum([
          "single",
          "consecutive",
          "weekly",
          "biweekly",
          "monthly",
        ]),
        startDate: z.date(),
        completedBy: z.date().optional(),
        offerId: z.number().int().positive().optional(),
        timeZone: z.string(),
      })
    )
    .query(async ({ input, ctx }) => {
      const { conversationId, frequency, sittings, serviceDuration } = input;

      try {
        // Determine artistId: use direct artistId if provided, else look up from conversation
        let resolvedArtistId = input.artistId;

        if (!resolvedArtistId) {
          const conversation = await db.getConversationById(conversationId);
          if (!conversation) {
            console.error("[BookingRouter] Conversation not found");
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Conversation not found",
            });
          }
          resolvedArtistId = conversation.artistId;
        }

        if (resolvedArtistId !== ctx.user.id)
          throw new TRPCError({ code: "FORBIDDEN" });
        const artistSettings = await db.getArtistSettings(resolvedArtistId);
        // hours and offer months are read on the artist's saved clock, whatever zone was sent
        const timeZone = getBusinessTimezone(
          artistSettings?.timeZone || undefined
        );
        let rules: z.infer<typeof offerRulesSchema> | undefined;
        if (input.offerId) {
          requireOffersEnabled();
          const database = await db.getDb();
          const conversation = await requireConversationAccess(
            database,
            conversationId,
            ctx.user.id,
            true
          );
          const offer = await database!.query.clientOffers.findFirst({
            where: eq(schema.clientOffers.id, input.offerId),
          });
          if (
            !offer ||
            offer.artistId !== ctx.user.id ||
            offer.clientId !== conversation.clientId ||
            offer.purchaseRequired ||
            offer.transferTo ||
            offer.remainingValue <= 0
          )
            throw new TRPCError({ code: "FORBIDDEN" });
          rules = offerRulesSchema.parse(JSON.parse(offer.rulesJson));
          if (rules.expiresAt && +new Date(rules.expiresAt) <= Date.now())
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "This offer has expired.",
            });
        }
        let startDate = input.startDate;
        if (rules?.sittingFrom && +new Date(rules.sittingFrom) > +startDate)
          startDate = new Date(rules.sittingFrom);
        let completedBy = input.completedBy;
        const limits: Date[] = [];
        if (rules?.sittingUntil) limits.push(new Date(rules.sittingUntil));
        if (rules?.sittingMonths?.length) {
          const month = [...rules.sittingMonths].sort().at(-1)!;
          const next = new Date(month + "-01T12:00:00Z");
          next.setUTCMonth(next.getUTCMonth() + 1);
          limits.push(
            new Date(
              +fromZonedTime(
                next.toISOString().slice(0, 10) + "T00:00:00",
                timeZone
              ) - 1
            )
          );
        }
        for (const limit of limits)
          if (!completedBy || limit < completedBy) completedBy = limit;

        if (!artistSettings) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Artist has not configured settings",
          });
        }

        // 1. Parse Schedule
        const workSchedule = BookingService.parseWorkSchedule(
          artistSettings.workSchedule
        );

        // 2. Validate Duration Constraints
        const maxDailyMinutes = BookingService.getMaxDailyMinutes(workSchedule);
        if (serviceDuration > maxDailyMinutes) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Service duration (${serviceDuration} min) exceeds your longest work day (${maxDailyMinutes} min).`,
          });
        }

        // 3. Busy time, by overlap, from the one source every writer checks: a sitting that began
        // before the search started still blocks the time it covers. Held moves, live waitlist offers
        // and the connected calendar are busy too, so no suggestion lands on them.
        const searchStart = new Date(startDate);
        searchStart.setHours(0, 0, 0, 0);
        const busyDb = await db.getDb();
        if (!busyDb) throw new Error("Database unavailable");
        const busy = await busyRanges(
          busyDb,
          resolvedArtistId,
          new Date(+searchStart - 24 * 3600000),
          completedBy && +completedBy > +searchStart
            ? completedBy
            : new Date(+searchStart + SEARCH_HORIZON_MS),
          { includeExternal: true }
        );
        const existingAppointments = busy.map(range => ({
          startTime: range.start,
          endTime: range.end,
        }));
        // 4. Calculate Dates
        const dates = BookingService.calculateProjectDates({
          serviceDuration,
          sittings,
          frequency,
          startDate,
          completedBy,
          sittingMonths: rules?.sittingMonths,
          workSchedule,
          existingAppointments,
          timeZone,
        });

        const totalCost = input.price * input.sittings;

        return {
          dates,
          totalCost,
        };
      } catch (error) {
        console.error("[BookingRouter] Error in checkAvailability:", error);
        throw error;
      }
    }),

  /**
   * The artist's next openings and, for one service, its start times, for their public page. Null
   * unless the booking page takes requests and the artist shows openings (off by default). Start
   * times only, for the artist's own service lengths, 14 days at most; never what is busy.
   */
  publicOpenings: publicProcedure
    .input(
      z.object({
        slug: z.string().trim().min(1).max(50),
        serviceName: z.string().max(255).optional(),
        days: z.number().int().min(1).max(OPENING_DAYS).optional(),
        /** With a service: at most this many starts in all (the Pick a time sheet asks for 12). */
        limit: z.number().int().min(1).max(OPENINGS_MAX_STARTS).optional(),
        /** With a service: at most this many starts on one day of the artist's clock (1 to 3). */
        perDay: z.number().int().min(1).max(OPENING_STARTS_PER_DAY).optional(),
      })
    )
    .query(async ({ input }) => {
      const database = await db.getDb();
      if (!database) return null;
      const { limit, perDay, ...asked } = input;
      const result = await publicOpenings(database, asked);
      // fewer starts only, never other ones: the same rule, the same kept read, the length from the
      // named service
      if (result?.starts && (limit !== undefined || perDay !== undefined))
        result.starts = fewerStarts(result.starts, result.timeZone, {
          limit,
          perDay,
        });
      return result;
    }),

  /**
   * Busy share per day, keyed by the day on the artist's own clock. The artist, an admin, or their
   * studio's owner or manager see it; anyone else gets {}, whether or not the artist shows openings.
   */
  getCalendarIndicators: protectedProcedure
    .input(
      z.object({
        artistId: z.string(),
        startDate: z.date(),
        endDate: z.date(),
      })
    )
    .query(async ({ input, ctx }) => {
      const { artistId, startDate, endDate } = input;

      // What is booked, day by day, is the artist's own: anyone else gets {}, openings or not. The
      // public page's only view of free time is booking.publicOpenings (start times, 14 days).
      if (!(await seesArtistDiary(ctx.user, artistId))) return {};
      const artistSettings = await db.getArtistSettings(artistId);
      if (!artistSettings || !artistSettings.services) return {};
      const timeZone = getBusinessTimezone(
        artistSettings.timeZone || undefined
      );

      let services: any[] = [];
      try {
        services = JSON.parse(artistSettings.services);
      } catch (e) {
        console.error(
          "[BookingRouter] Failed to parse services json for indicators",
          e
        );
      }

      const serviceColorMap: Record<string, string> = {};
      services.forEach(s => {
        if (s.name && s.color) {
          serviceColorMap[s.name] = s.color;
        }
      });

      const rawAppts = await db.getArtistCalendar(artistId, startDate, endDate);
      // Only show confirmed and completed — pending bookings should NOT block public calendar
      const validAppts = rawAppts.filter(
        a =>
          a.status === "confirmed" ||
          a.status === "completed" ||
          a.status === "no-show"
      );

      // Public response only exposes busy percentage per day — NOT exact durations or times
      const indicators: Record<
        string,
        { color: string; percentage: number }[]
      > = {};

      for (const appt of validAppts) {
        if (!appt.startTime || !appt.endTime || !appt.serviceName) continue;

        const start = new Date(appt.startTime);
        const end = new Date(appt.endTime);
        const durationMinutes = (end.getTime() - start.getTime()) / 60000;

        if (durationMinutes <= 0) continue;

        // The day on the artist's own clock, never the server's
        const dateKey = formatInTimeZone(start, timeZone, "yyyy-MM-dd");

        let percentage = 25; // partial / quarter day
        if (durationMinutes >= 300) {
          percentage = 100; // full day (5+ hours)
        } else if (durationMinutes >= 180) {
          percentage = 50; // half day (3-5 hours)
        }

        const color = serviceColorMap[appt.serviceName] || "#6366f1"; // default to primary

        if (!indicators[dateKey]) {
          indicators[dateKey] = [];
        }

        indicators[dateKey].push({
          color,
          percentage,
        });
      }

      return indicators;
    }),

  // Migration of the bookProject mutation
  bookProject: artistProcedure
    .input(
      z.object({
        conversationId: z.number(),
        timeZone: z.string().default("UTC"), // Add timezone input
        confirmedOutsideHours: confirmedOutsideHoursInput,
        appointments: z.array(
          z.object({
            startTime: z.date(),
            endTime: z.date(), // We can derive duration from this
            title: z.string(),
            description: z.string().optional(),
            serviceName: z.string(),
            price: z.number(),
            depositAmount: z.number().optional(),
          })
        ),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const conversation = await db.getConversationById(input.conversationId);
      if (!conversation)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Conversation not found",
        });

      if (conversation.artistId !== ctx.user.id)
        throw new TRPCError({ code: "FORBIDDEN" });

      if (!conversation.artistId || !conversation.clientId)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message:
            "Conversation is missing required artist or client references",
        });

      // Sittings outside the artist's hours need the artist's confirmation.
      requireHoursConfirmed(
        await db.getArtistSettings(conversation.artistId),
        input.appointments.map(appt => ({
          start: appt.startTime,
          end: appt.endTime,
        })),
        input.confirmedOutsideHours
      );

      // Check for collisions
      const rawAppointments = await db.getArtistCalendar(conversation.artistId);

      const existingAppointments = rawAppointments
        .filter(a => a.status !== "cancelled" && a.status !== "rejected")
        .map(a => ({
          ...a,
          startTime: new Date(a.startTime),
          endTime: new Date(a.endTime),
        }));

      for (const appt of input.appointments) {
        const hasCollision = existingAppointments.some(existing => {
          const existingStart = new Date(existing.startTime);
          const existingEnd = new Date(existing.endTime);
          return appt.startTime < existingEnd && appt.endTime > existingStart;
        });

        if (hasCollision) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "One or more selected dates conflict with existing appointments.",
          });
        }
      }

      // Check if this is a new client (no prior appointments)
      // db.getAppointmentsForUser might not filter by specific client if querying as artist.
      // Let's use getAppointmentsForUser(conversation.clientId, "client")

      const priorAppointments = await db.getClientCalendar(
        conversation.clientId
      );
      const isNewClient = priorAppointments.length === 0;

      let createdCount = 0;
      const appointmentIds: number[] = [];
      for (let i = 0; i < input.appointments.length; i++) {
        const appt = input.appointments[i];
        const isLast = i === input.appointments.length - 1;
        const projectDeposit = appt.depositAmount || 0;
        const safeDeposit = isLast ? projectDeposit : 0;
        const expectedCents = Math.round((appt.price || 0) * 100);

        const created = await db.createAppointment({
          conversationId: input.conversationId,
          artistId: conversation.artistId,
          clientId: conversation.clientId,
          title: appt.title,
          description: appt.description,
          startTime: appt.startTime
            .toISOString()
            .slice(0, 19)
            .replace("T", " "),
          endTime: appt.endTime.toISOString().slice(0, 19).replace("T", " "),
          serviceName: appt.serviceName,
          price: appt.price,
          depositAmount: safeDeposit,
          totalExpectedAmountCents: expectedCents,
          remainingBalanceCents: expectedCents,
          totalPaidAmountCents: 0,
          status: "pending",
        });
        if (created) {
          appointmentIds.push(created.id);
        }
        createdCount++;
      }

      // Trigger Auto-Apply Promotions if new client
      if (isNewClient) {
        // Fire and forget - don't await strictly or catch error to not block booking
        checkAndApplyNewClient(
          conversation.artistId,
          conversation.clientId
        ).catch(err => {
          console.error("[BookingRouter] Auto-apply promotion failed:", err);
        });
      }

      // Create Proposal Message
      const firstAppt = input.appointments[0];
      const datesSummary = input.appointments
        .map(a => a.startTime)
        .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());

      // Fetch policies
      const policies = await db.getPolicies(conversation.artistId);
      const enabledPolicies = policies.filter(p => p.enabled);

      // Construct metadata for the message (JSON string)
      // This structure should match what ProjectProposalMessage expects
      const proposalMetadata = JSON.stringify({
        serviceName: firstAppt.serviceName,
        totalCost: input.appointments.reduce((sum, a) => sum + a.price, 0),
        sittings: input.appointments.length,
        dates: datesSummary,
        status: "pending",
        policies: enabledPolicies,
      });

      await db.createMessage({
        conversationId: input.conversationId,
        senderId: conversation.artistId,
        content: "Quote", // Fallback text
        messageType: "appointment_request",
        metadata: proposalMetadata,
        readBy: null,
      });

      return { success: true, count: createdCount, appointmentIds };
    }),
});
