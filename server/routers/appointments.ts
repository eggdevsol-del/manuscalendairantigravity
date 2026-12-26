import {
  confirmedOutsideHoursInput,
  requireHoursConfirmed,
} from "../services/businessHoursGuard";
import { artistCanAcceptPayments } from "../services/artistPaymentReadiness";
import {
  closePendingMoveRequests,
  MOVE_CLOSED_CLAUSE,
  proposeReschedule,
} from "../services/rescheduleApproval";
import { markNoShow } from "../services/noShow";
import { isGuestClientId } from "../services/leadClaim";
import { offerEligibility, offerRulesSchema } from "../../shared/offerRules";
import { offersEnabled } from "../services/offerAvailability";
import {
  startOfferBalance,
  cancelOfferBalance,
} from "../services/offerBalance";
import { designProjectName } from "../../shared/projectNames";
import { rescheduledSittingIds } from "../services/rescheduledSittings";
import { sittingFinancials } from "../services/sittingFinancials";
import { revisedBookingPrice } from "../domain/paymentState";
import { withDatabaseTransaction as priceTransaction } from "../services/core";
import { confirmArtistDeposit } from "../services/proposalConfirmation";
import { emailMoved } from "../services/clientEmails";
import { tellClientBooked } from "../services/paymentAlerts";
import { selectBookingProjects } from "../../shared/clientBookingGroups";
import { effectivePaymentTier } from "../services/paymentEntitlements";
import { requireArtist, requireConversationAccess } from "../services/access";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { artistProcedure, protectedProcedure, router } from "../_core/trpc";
import * as db from "../db";
import { localToUTC, getBusinessTimezone } from "../../shared/utils/timezone";
import { artistTimezone } from "../services/artistTimezone";
import { getBankDetailLabels } from "../../shared/utils/bankDetails";
import { eq, sql, and, or, gte, lte, inArray, isNull, not } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { canAccessFeature, getFeatureLimit } from "../_core/tierPermissions";
import { withProjectImages } from "../services/projectImages";
import { studioCalendarFor } from "../services/studioCalendarView";
import {
  CANCEL_REASON_MAX,
  cancelProjectSittings,
  cancelSitting,
  cancelSittingWithRefund,
} from "../services/sittingCancellation";
import { dayKeyOf } from "../../shared/freeTime";
import { cardTotalWords } from "../../shared/cardTotalWords";
import { POLICY_SHOWN_MAX } from "../../shared/cancellationPolicy";
import {
  checkPolicyShown,
  recordPolicyShown,
} from "../services/cancellationPolicy";
import { audText } from "../services/paymentAlerts";
import {
  formatWhen,
  postSystemMessage,
  queuePush,
  toInstant,
} from "../services/notify";
import {
  busyRanges,
  conflictMessage,
  freeStarts,
  type BusyRange,
} from "../services/busyTime";

const DAY_MS = 24 * 3600000;
/** appointments.freeSlots reads at most 56 calendar days; a daylight-saving change can add an hour. */
const FREE_SLOTS_MAX_MS = 56 * DAY_MS + 3600000;

/** The calm words for a refused write: what holds the time, until when, on the artist's clock. */
async function clashMessage(
  artistId: string,
  start: Date,
  end: Date,
  excludeAppointmentId?: number
) {
  const [range, settings] = await Promise.all([
    db.findAppointmentConflict(artistId, start, end, excludeAppointmentId),
    db.getArtistSettings(artistId),
  ]);
  return conflictMessage(range, settings?.timeZone);
}

/**
 * Quote states that answer a client's request: waiting for its deposit, or paid. A lapsed quote does
 * not: the request stays on every list, and My booking shows the lapsed quote in its place for as long
 * as it shows that quote (client/src/app-v3/flow/client/bookingView.ts gatherBookings).
 */
export const ANSWERING_PLAN_STATUSES = ["pending", "accepted"] as const;

/**
 * The client's requests that the artist has already answered in the same conversation, so My booking
 * shows the quote or the sitting and not the request beside it. One conversation is kept per artist and
 * client, so only an answer made at or after the request counts: a returning client's new request is
 * not hidden by an earlier, finished booking. Timestamps are compared as the database writes them
 * ("YYYY-MM-DD HH:MM:SS", one clock for every table), which orders them.
 */
export function answeredRequestIds(
  leads: readonly {
    id: number;
    conversationId: number | null;
    createdAt?: string | null;
  }[],
  plans: readonly {
    conversationId: number | null;
    status: string;
    createdAt?: string | null;
  }[],
  sittings: readonly {
    conversationId: number | null;
    status: string | null;
    createdAt?: string | null;
  }[]
): Set<number> {
  const answered = new Set<number>();
  const after = (at: string | null | undefined, since: string) =>
    !since || (!!at && at >= since);
  for (const lead of leads) {
    const c = lead.conversationId;
    if (!c) continue;
    const since = lead.createdAt || "";
    const byPlan = plans.some(
      p =>
        p.conversationId === c &&
        (ANSWERING_PLAN_STATUSES as readonly string[]).includes(p.status) &&
        after(p.createdAt, since)
    );
    const bySitting = sittings.some(
      s =>
        s.conversationId === c &&
        s.status !== "cancelled" &&
        after(s.createdAt, since)
    );
    if (byPlan || bySitting) answered.add(lead.id);
  }
  return answered;
}

/** A busy range as the artist's own screens receive it. */
const busyOut = (range: BusyRange) => ({
  kind: range.kind,
  start: range.start.toISOString(),
  end: range.end.toISOString(),
  appointmentId: range.appointmentId ?? null,
  planId: range.planId ?? null,
  entryId: range.entryId ?? null,
  offerGroupId: range.offerGroupId ?? null,
  clientId: range.clientId ?? null,
  clientName: range.clientName ?? null,
  expiresAt: range.expiresAt ? range.expiresAt.toISOString() : null,
});

/** An artist's Undo of Arrived also clears the arrival time while it is this fresh. */
export const ARRIVAL_UNDO_MS = 10 * 60000;

interface GuardedRow {
  status: string | null;
  clientArrived?: number | boolean | null;
  actualStartTime?: string | null;
  startTime: string;
  timeZone?: string | null;
  depositAmount?: number | null;
  depositPaid?: number | boolean | null;
  totalPaidAmountCents?: number | null;
}

/** Deposits are recorded with their money (Take payment, or confirming a bank transfer), never by
 *  flipping the flag here, which would leave no ledger row and the client's deposit payment open. */
export const DEPOSIT_FLAG_REFUSAL = "Record the deposit with Take payment.";

/** A sitting waiting for its deposit is confirmed only once that deposit is recorded. Recording a payment
 *  (Take payment) does not confirm it by itself, so the words ask for both. */
export const DEPOSIT_FIRST_REFUSAL =
  "This sitting is waiting for its deposit. Record the deposit, then confirm the sitting.";

/** True while a sitting asks for a deposit that has not been recorded. */
const depositOwed = (row: GuardedRow) =>
  Number(row.depositAmount || 0) > 0 &&
  Number(row.depositPaid ?? 0) !== 1 &&
  Number(row.totalPaidAmountCents || 0) < Number(row.depositAmount) * 100;

/**
 * True when the client uploaded a bank-transfer receipt on the quote this sitting belongs to. The
 * Confirm Deposit button in older apps marks that quote confirmed, then sends status "confirmed" for
 * each of its sittings through update: that is the artist confirming the money, so it is recorded.
 */
async function receiptUploaded(
  tx: any,
  row: { id: number; conversationId: number | null; artistId: string }
): Promise<boolean> {
  if (!row.conversationId) return false;
  const quotes: { metadata: string | null }[] = await tx
    .select({ metadata: schema.messages.metadata })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.conversationId, row.conversationId),
        eq(schema.messages.senderId, row.artistId),
        eq(schema.messages.messageType, "appointment_request")
      )
    );
  return quotes.some(quote => {
    try {
      const meta = JSON.parse(quote.metadata || "{}");
      return (
        !!meta?.receiptUrl &&
        ["remittance_uploaded", "confirmed"].includes(meta.status) &&
        Array.isArray(meta.appointmentIds) &&
        meta.appointmentIds.some((id: unknown) => Number(id) === row.id)
      );
    } catch {
      return false;
    }
  });
}

/**
 * The refusal for a status the artist sends through update, or null when it may go ahead. Cancelling
 * has its own guarded path (cancelSession); a cancelled sitting is not brought back here, and one
 * still owing its deposit is confirmed only by recording the deposit.
 */
function statusChangeRefusal(
  row: GuardedRow,
  next: string | undefined
): string | null {
  if (!next || next === row.status) return null;
  if (next === "cancelled") return "Use Cancel sitting.";
  if (row.status === "cancelled")
    return "This sitting is cancelled. Book a new sitting instead.";
  if (next === "confirmed" && row.status === "pending" && depositOwed(row))
    return DEPOSIT_FIRST_REFUSAL;
  return null;
}

/**
 * Arrived only on the sitting's own day (in its zone) and only for a booked sitting; the arrival time
 * is the server's clock, set once. Undo clears it only while it is fresh from this arrival.
 * Changes `updates` in place; throws the refusal.
 */
function applyArrival(
  row: GuardedRow,
  updates: Record<string, unknown>,
  arriving: boolean,
  now: Date
) {
  const zone = getBusinessTimezone(row.timeZone || undefined);
  const arrivedAt = row.actualStartTime ? toInstant(row.actualStartTime) : null;
  if (arriving) {
    if (Number(row.clientArrived ?? 0) !== 1) {
      const status = (updates.status as string | undefined) ?? row.status;
      if (status !== "confirmed")
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only a booked sitting can be checked in.",
        });
      if (dayKeyOf(now, zone) !== dayKeyOf(toInstant(row.startTime), zone))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "You can check in on the day of your sitting.",
        });
    }
    if (arrivedAt) delete updates.actualStartTime;
    else updates.actualStartTime = now.toISOString();
    return;
  }
  if (
    Number(row.clientArrived ?? 0) === 1 &&
    arrivedAt &&
    updates.actualStartTime === undefined &&
    +now - +arrivedAt >= -60000 &&
    +now - +arrivedAt <= ARRIVAL_UNDO_MS
  )
    updates.actualStartTime = null;
}

/**
 * Marks paid the deposits a client reported by bank or in cash in this conversation, once the artist has
 * confirmed them, so the payment page and the request stop saying they are waiting. A card deposit held
 * for review is not touched. Returns how many requests changed.
 */
async function settleReportedDeposits(
  tx: any,
  conversationId: number,
  artistId: string
): Promise<number> {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const [result] = await tx
    .update(schema.leads)
    .set({ status: "deposit_verified", depositVerifiedAt: now, updatedAt: now })
    .where(
      and(
        eq(schema.leads.conversationId, conversationId),
        eq(schema.leads.artistId, artistId),
        eq(schema.leads.status, "deposit_pending"),
        inArray(schema.leads.depositMethod, ["bank_transfer", "cash"]),
        isNull(schema.leads.depositVerifiedAt)
      )
    );
  return Number(result?.affectedRows ?? 0);
}

export const appointmentsRouter = router({
  getArtistCalendar: protectedProcedure
    .input(
      z.object({
        artistId: z.string(),
        startDate: z.date().optional(),
        endDate: z.date().optional(),
        /** Also return legacy 'pending' appointment rows. Off: every screen sees what it saw before. */
        includePending: z.boolean().optional(),
        /** Also return sittings cancelled at or after this time (status 'cancelled'), for "Cancelled,
         *  the time is open again". Off: cancelled sittings stay hidden. */
        includeCancelledSince: z.date().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const hidden = input.includePending
        ? ["cancelled"]
        : ["cancelled", "pending"];
      // only passed when asked, so every other caller reads the calendar exactly as before
      const extras: [] | [{ includeCancelledSince: Date }] =
        input.includeCancelledSince
          ? [{ includeCancelledSince: input.includeCancelledSince }]
          : [];
      // Validate permission: You must be the artist requesting your own calendar, OR an admin.
      if (ctx.user.id !== input.artistId && ctx.user.role !== "admin") {
        const dbRef = await db.getDb();
        if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

        // Permit studio managers/owners to view their artist's standalone calendar scopes directly if queried
        const member = await dbRef.query.studioMembers.findFirst({
          where: (sm, { eq, and }) =>
            and(eq(sm.userId, input.artistId), eq(sm.status, "active")),
        });

        const requesterMember = member?.studioId
          ? await dbRef.query.studioMembers.findFirst({
              where: (sm, { eq, and }) =>
                and(
                  eq(sm.studioId, member.studioId),
                  eq(sm.userId, ctx.user.id)
                ),
            })
          : null;

        if (
          !requesterMember ||
          requesterMember.status !== "active" ||
          (requesterMember.role !== "owner" &&
            requesterMember.role !== "manager")
        ) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Not authorized to view this calendar",
          });
        }
        const scoped = await db.getStudioCalendar(
          member!.studioId,
          input.startDate,
          input.endDate,
          hidden,
          ...extras
        );
        return scoped.filter(
          appointment => appointment.artistId === input.artistId
        );
      }
      const results = await db.getArtistCalendar(
        input.artistId,
        input.startDate,
        input.endDate,
        hidden,
        ...extras
      );
      return withProjectImages(results);
    }),

  getClientCalendar: protectedProcedure
    .input(
      z.object({
        clientId: z.string(),
        startDate: z.date().optional(),
        endDate: z.date().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      // Validate permission: Clients request their own history
      if (ctx.user.id !== input.clientId && ctx.user.role !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not authorized to view this calendar",
        });
      }
      return db.getClientCalendar(
        input.clientId,
        input.startDate,
        input.endDate,
        ["cancelled", "pending"]
      );
    }),

  getStudioCalendar: protectedProcedure
    .input(
      z.object({
        studioId: z.string(),
        startDate: z.date().optional(),
        endDate: z.date().optional(),
        /** Also return legacy 'pending' appointment rows. Off: every screen sees what it saw before. */
        includePending: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      // Validate permission: Only active members of the studio can fetch its consolidated schedule
      const dbRef = await db.getDb();
      if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const member = await dbRef.query.studioMembers.findFirst({
        where: (sm, { eq, and }) =>
          and(eq(sm.studioId, input.studioId), eq(sm.userId, ctx.user.id)),
      });

      if (!member || member.status !== "active") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not an active member of this studio",
        });
      }

      const rows = await db.getStudioCalendar(
        input.studioId,
        input.startDate,
        input.endDate,
        input.includePending ? ["cancelled"] : ["cancelled", "pending"]
      );
      // a plain member sees only their own payment links' tracking and move requests, not the other
      // artists'
      return studioCalendarFor(rows, ctx.user.id, member.role);
    }),

  /**
   * Free starts for a sitting of `minutes` in the signed-in artist's own diary, judged on their saved
   * hours in their own zone, and the busy time behind them (with client names, for the artist's labels).
   * Read-only: no locks. Every write checks the same busy time again.
   */
  freeSlots: artistProcedure
    .input(
      z.object({
        from: z.date(),
        to: z.date(),
        minutes: z.number().int().min(15).max(1440),
        excludeAppointmentId: z.number().int().positive().optional(),
        excludePlanId: z.number().int().positive().optional(),
        step: z.union([z.literal(15), z.literal(30), z.literal(60)]).optional(),
        /** Read the connected calendar too. Off only for callers that already draw it themselves. */
        includeExternal: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      if (!(+input.to > +input.from))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose an end after the start.",
        });
      if (+input.to - +input.from > FREE_SLOTS_MAX_MS)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Ask for 56 days or fewer at a time.",
        });
      const database = await db.getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const result = await freeStarts(database, ctx.user.id, {
        from: input.from,
        to: input.to,
        minutes: input.minutes,
        step: input.step,
        includeExternal: input.includeExternal ?? true,
        exclude: {
          excludeAppointmentId: input.excludeAppointmentId,
          excludePlanIds: input.excludePlanId ? [input.excludePlanId] : [],
        },
      });
      return {
        timeZone: result.timeZone,
        slots: result.slots.map(slot => ({
          start: slot.start.toISOString(),
          end: slot.end.toISOString(),
        })),
        busy: result.busy.map(busyOut),
      };
    }),
  getByConversation: protectedProcedure
    .input(z.number())
    .query(async ({ input, ctx }) => {
      // Verify user is part of this conversation
      const conversation = await db.getConversationById(input);

      if (!conversation) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Conversation not found",
        });
      }

      if (
        conversation.artistId !== ctx.user.id &&
        conversation.clientId !== ctx.user.id
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not authorized to view these appointments",
        });
      }

      return db.getAppointmentsByConversation(input);
    }),

  /**
   * Create a personal reminder/appointment (client use).
   * No conversationId, artistId, or clientId required — uses authenticated user.
   */
  createPersonal: protectedProcedure
    .input(
      z.object({
        title: z.string().min(1),
        startTime: z.string(),
        endTime: z.string(),
        description: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const timezone = await artistTimezone(ctx.user.id);
      const startTimeUTC = localToUTC(input.startTime, timezone);
      const endTimeUTC = localToUTC(input.endTime, timezone);

      const newAppt = await db.createAppointment({
        studioId: null,
        conversationId: null, // Personal reminders don't belong to a conversation
        artistId: ctx.user.id,
        clientId: ctx.user.id, // Self-referencing
        title: input.title,
        description: input.description || null,
        startTime: new Date(startTimeUTC)
          .toISOString()
          .slice(0, 19)
          .replace("T", " "),
        endTime: new Date(endTimeUTC)
          .toISOString()
          .slice(0, 19)
          .replace("T", " "),
        timeZone: timezone,
        status: "confirmed",
        serviceName: "personal",
      });

      return newAppt;
    }),
  create: protectedProcedure
    .input(
      z.object({
        conversationId: z.number(),
        artistId: z.string(),
        clientId: z.string(),
        title: z.string(),
        description: z.string().optional(),
        startTime: z.string(), // Now accepts local format "YYYY-MM-DDTHH:mm"
        endTime: z.string(), // Now accepts local format
        timeZone: z.string().optional(), // Optional, defaults to business timezone
        serviceName: z.string().optional(),
        price: z.number().optional(),
        depositAmount: z.number().optional(),
        confirmedOutsideHours: confirmedOutsideHoursInput,
      })
    )
    .mutation(async ({ input, ctx }) => {
      requireArtist(ctx.user);
      if (input.artistId !== ctx.user.id)
        throw new TRPCError({ code: "FORBIDDEN" });
      const accessDb = await db.getDb();
      const conversation = await requireConversationAccess(
        accessDb,
        input.conversationId,
        ctx.user.id,
        true
      );
      if (conversation.clientId !== input.clientId)
        throw new TRPCError({ code: "FORBIDDEN" });
      const timezone =
        input.timeZone || (await artistTimezone(conversation.artistId));

      // Convert local times to UTC
      const startTimeUTC = localToUTC(input.startTime, timezone);
      const endTimeUTC = localToUTC(input.endTime, timezone);

      // --- TIER ENFORCEMENT ---
      const artistSettings = await db.getArtistSettings(input.artistId);
      const tier = artistSettings?.subscriptionTier as any;

      // 1. Check max appointments limit for this month
      const maxAppts = getFeatureLimit(tier, "maxAppointments");
      if (maxAppts !== Infinity) {
        const dbRef = await db.getDb();
        if (dbRef) {
          const startOfMonth = new Date(
            new Date(startTimeUTC).getFullYear(),
            new Date(startTimeUTC).getMonth(),
            1
          )
            .toISOString()
            .slice(0, 19)
            .replace("T", " ");
          const endOfMonth = new Date(
            new Date(startTimeUTC).getFullYear(),
            new Date(startTimeUTC).getMonth() + 1,
            0,
            23,
            59,
            59
          )
            .toISOString()
            .slice(0, 19)
            .replace("T", " ");

          const currentMonthAppts = await dbRef.query.appointments.findMany({
            where: and(
              eq(schema.appointments.artistId, input.artistId),
              gte(schema.appointments.startTime, startOfMonth),
              lte(schema.appointments.startTime, endOfMonth)
            ),
          });

          if (currentMonthAppts.length >= maxAppts) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: `You have reached your free tier limit of ${maxAppts} appointments per month. Please upgrade your subscription.`,
            });
          }
        }
      }

      // 2. Check deposit engine access
      if (input.depositAmount && input.depositAmount > 0) {
        if (!canAccessFeature(tier, "canUseDepositEngine")) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Your current subscription tier does not support automated deposit collection.",
          });
        }
      }
      // -------------------------

      requireHoursConfirmed(
        artistSettings,
        [{ start: startTimeUTC, end: endTimeUTC }],
        input.confirmedOutsideHours
      );

      // Check for overlap using UTC times
      const isOverlapping = await db.checkAppointmentOverlap(
        input.artistId,
        new Date(startTimeUTC),
        new Date(endTimeUTC)
      );

      if (isOverlapping) {
        throw new TRPCError({
          code: "CONFLICT",
          message: await clashMessage(
            input.artistId,
            new Date(startTimeUTC),
            new Date(endTimeUTC)
          ),
        });
      }

      // Retrieve artist's studio context to link this appointment to the overarching studio calendar
      const dbRef2 = await db.getDb();
      let studioId: string | undefined = undefined;
      if (dbRef2) {
        const member = await dbRef2.query.studioMembers.findFirst({
          where: (sm, { eq, and }) =>
            and(eq(sm.userId, input.artistId), eq(sm.status, "active")),
        });
        if (member) studioId = member.studioId;
      }

      const newAppt = await db.createAppointment({
        studioId: studioId || null,
        conversationId: input.conversationId,
        artistId: input.artistId,
        clientId: input.clientId,
        title: input.title,
        description: input.description,
        startTime: new Date(startTimeUTC)
          .toISOString()
          .slice(0, 19)
          .replace("T", " "),
        endTime: new Date(endTimeUTC)
          .toISOString()
          .slice(0, 19)
          .replace("T", " "),
        timeZone: timezone,
        serviceName: input.serviceName,
        price: input.price,
        depositAmount: input.depositAmount,
        status: "pending",
      });

      if (newAppt?.id) {
        await db.generateRequiredForms(newAppt.id);
      }

      return newAppt;
    }),
  update: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        title: z.string().optional(),
        description: z.string().optional(),
        startTime: z.string().optional(), // Now accepts local format
        endTime: z.string().optional(), // Now accepts local format
        timeZone: z.string().optional(),
        status: z
          .enum(["pending", "confirmed", "cancelled", "completed", "no-show"])
          .optional(),
        serviceName: z.string().optional(),
        price: z.number().optional(),
        depositAmount: z.number().optional(),
        depositPaid: z.union([z.boolean(), z.number()]).optional(),
        actualStartTime: z.string().optional(),
        actualEndTime: z.string().optional(),
        clientArrived: z.union([z.boolean(), z.number()]).optional(),
        clientPaid: z.union([z.boolean(), z.number()]).optional(),
        amountPaid: z.number().optional(),
        paymentMethod: z.enum(["stripe", "paypal", "bank", "cash"]).optional(),
        confirmedOutsideHours: confirmedOutsideHoursInput,
        /** With status 'no-show': also send the client a line in the thread and a push. Off: the
         *  client is not told, as before. */
        tellClient: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const appointment = await db.getAppointment(input.id);

      if (!appointment) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Appointment not found",
        });
      }

      // Verify user is part of this appointment
      if (
        appointment.artistId !== ctx.user.id &&
        appointment.clientId !== ctx.user.id
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not authorized to update this appointment",
        });
      }

      if (
        appointment.clientId === ctx.user.id &&
        appointment.artistId !== ctx.user.id
      ) {
        const forbidden = Object.keys(input).some(
          key => !["id", "clientArrived"].includes(key)
        );
        if (forbidden)
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "Contact your artist to change booking or payment details.",
          });
      }
      const { id, confirmedOutsideHours, tellClient, ...updates } = input;
      if (updates.depositPaid !== undefined)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: DEPOSIT_FLAG_REFUSAL,
        });
      const isArtist = appointment.artistId === ctx.user.id;

      // A no-show has its own guarded path: only once the sitting has started, its payment links
      // closed, and the client told only when the artist asks.
      if (isArtist && updates.status === "no-show") {
        const others = Object.entries(updates).filter(
          ([key, value]) => key !== "status" && value !== undefined
        );
        if (others.length)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Mark the no-show on its own.",
          });
        return priceTransaction(async tx => {
          const marked = await markNoShow(tx, {
            appointmentId: id,
            artistId: ctx.user.id,
            tellClient: tellClient === true,
          });
          return marked.appointment as Awaited<
            ReturnType<typeof db.updateAppointment>
          >;
        });
      }

      // Convert times if provided
      const processedUpdates: any = { ...updates };
      if (updates.startTime || updates.endTime) {
        const timezone =
          updates.timeZone ||
          appointment.timeZone ||
          getBusinessTimezone(
            (await db.getArtistSettings(appointment.artistId))?.timeZone
          );

        // A string that names its own offset is already an instant; reading it as wall-clock time
        // in the appointment's zone would move it by the server's own offset.
        const toUTC = (value: string) =>
          /(?:[zZ]|[+-]\d\d:?\d\d)$/.test(value.trim())
            ? new Date(value).toISOString()
            : localToUTC(value, timezone);
        try {
          if (updates.startTime)
            processedUpdates.startTime = toUTC(updates.startTime);
          if (updates.endTime)
            processedUpdates.endTime = toUTC(updates.endTime);
        } catch {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Choose a valid appointment interval.",
          });
        }
        if (updates.timeZone) {
          processedUpdates.timeZone = timezone;
        }
      }

      if (updates.startTime || updates.endTime) {
        const start = new Date(
          processedUpdates.startTime || appointment.startTime
        );
        const end = new Date(processedUpdates.endTime || appointment.endTime);
        if (!Number.isFinite(+start) || !(end > start))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Choose a valid appointment interval.",
          });
        // Personal reminders are not sittings; only a real move needs hours confirmed.
        if (
          appointment.clientId !== appointment.artistId &&
          (+start !== +new Date(appointment.startTime) ||
            +end !== +new Date(appointment.endTime))
        )
          requireHoursConfirmed(
            await db.getArtistSettings(appointment.artistId),
            [{ start, end }],
            confirmedOutsideHours
          );
        if (
          await db.checkAppointmentOverlap(appointment.artistId, start, end, id)
        )
          throw new TRPCError({
            code: "CONFLICT",
            message: await clashMessage(appointment.artistId, start, end, id),
          });
      }
      const arriving =
        updates.clientArrived === undefined
          ? undefined
          : Number(updates.clientArrived) === 1;
      if (arriving !== undefined)
        processedUpdates.clientArrived = arriving ? 1 : 0;
      const retimed = !!(updates.startTime || updates.endTime);
      if (arriving === undefined && !(isArtist && updates.status) && !retimed)
        return db.updateAppointment(id, processedUpdates, ctx.user.id);

      // A status, arrival or time change is judged on the locked row, in the order other booking
      // writers lock. updateAppointment checks the new time again under the same locks.
      return priceTransaction(async tx => {
        await tx
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.id, appointment.artistId))
          .for("update");
        const [locked] = await tx
          .select()
          .from(schema.appointments)
          .where(eq(schema.appointments.id, id))
          .for("update");
        if (!locked)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Appointment not found",
          });
        if (isArtist) {
          const refusal = statusChangeRefusal(locked, updates.status);
          if (
            refusal === DEPOSIT_FIRST_REFUSAL &&
            locked.conversationId &&
            (await receiptUploaded(tx, locked))
          ) {
            await confirmArtistDeposit(tx, {
              conversationId: locked.conversationId,
              artistId: ctx.user.id,
              appointmentId: id,
            });
            await settleReportedDeposits(
              tx,
              locked.conversationId,
              ctx.user.id
            );
          } else if (refusal)
            throw new TRPCError({ code: "BAD_REQUEST", message: refusal });
        }
        if (arriving !== undefined)
          applyArrival(locked, processedUpdates, arriving, new Date());
        const was = {
          start: toInstant(locked.startTime),
          end: toInstant(locked.endTime),
        };
        const next = {
          start: processedUpdates.startTime
            ? new Date(processedUpdates.startTime)
            : was.start,
          end: processedUpdates.endTime
            ? new Date(processedUpdates.endTime)
            : was.end,
        };
        const startMoved = +next.start !== +was.start;
        const endMoved = +next.end !== +was.end;
        const saved = await db.updateAppointment(
          id,
          processedUpdates,
          ctx.user.id
        );
        // Personal reminders have nobody on the other side.
        if (
          isArtist &&
          (startMoved || endMoved) &&
          locked.clientId !== locked.artistId
        ) {
          // 'Add an hour' and other end-only changes: the client learns the new end, on the sitting's
          // clock. A retry with the same end changes nothing and sends nothing.
          const endOnly = !startMoved && locked.status === "confirmed";
          // a new start is told the way the move sheet's reschedule tells it, whichever window sent it.
          // The status is judged as saved: a sitting closed in the same change is not a move.
          const moved =
            startMoved &&
            ["pending", "confirmed"].includes(updates.status ?? locked.status);
          // the artist's own change answers any move request still waiting, and frees its held time.
          // Told once: in the end-time push when there is one, else in the request's own line.
          const movesClosed = await closePendingMoveRequests(
            tx,
            id,
            ctx.user.id,
            undefined,
            { quiet: endOnly || moved }
          );
          // the clock the client is told the time on, always named as reschedule names it
          const zone =
            moved || endOnly
              ? getBusinessTimezone(
                  processedUpdates.timeZone ||
                    locked.timeZone ||
                    (await db.getArtistSettings(locked.artistId))?.timeZone
                )
              : "";
          if (moved) {
            const body = `Sitting ${locked.sessionIndex || 1} moved from ${formatWhen(was.start, zone)} to ${formatWhen(next.start, zone)} (${zone}).${movesClosed ? ` ${MOVE_CLOSED_CLAUSE}` : ""}`;
            const data = {
              type: "appointment_rescheduled",
              appointmentId: id,
              conversationId: locked.conversationId ?? null,
            };
            if (locked.conversationId)
              await postSystemMessage(tx, {
                conversationId: locked.conversationId,
                senderId: ctx.user.id,
                text: body,
                metadata: data,
              });
            await queuePush(tx, {
              toUserId: locked.clientId,
              fromUserId: locked.artistId,
              title: "Sitting rescheduled",
              body,
              url: locked.conversationId
                ? `/projects/${locked.conversationId}?session=${id}`
                : "/bookings",
              data,
            });
          }
          if (moved || endOnly)
            await emailMoved(tx, {
              appointmentId: id,
              artistId: locked.artistId,
              clientId: locked.clientId,
              from: was.start,
              to: next.start,
              end: next.end,
            });
          if (endOnly) {
            const sameDay =
              formatWhen(next.end, zone, "day") ===
              formatWhen(new Date(), zone, "day");
            const ends = formatWhen(next.end, zone, "time");
            await queuePush(tx, {
              toUserId: locked.clientId,
              fromUserId: locked.artistId,
              title: "Sitting time changed",
              body: `${
                sameDay
                  ? `Your sitting now ends at ${ends} (${zone}).`
                  : `Your sitting on ${formatWhen(next.start, zone, "day")} now ends at ${ends} (${zone}).`
              }${movesClosed ? ` ${MOVE_CLOSED_CLAUSE}` : ""}`,
              url: locked.conversationId
                ? `/projects/${locked.conversationId}?session=${id}`
                : "/bookings",
              data: {
                type: "appointment_retimed",
                appointmentId: id,
                conversationId: locked.conversationId ?? null,
              },
            });
          }
        }
        if (
          isArtist &&
          locked.status === "pending" &&
          updates.status === "confirmed"
        )
          await tellClientBooked(tx, {
            artistId: locked.artistId,
            clientId: locked.clientId,
            appointmentIds: [id],
          });
        return saved;
      });
    }),

  /**
   * Reschedule an appointment to a new date.
   * Artist-initiated moves preserve the existing payment and confirmation state.
   */
  reschedule: artistProcedure
    .input(
      z.object({
        appointmentId: z.number(),
        newStartTime: z.string(), // ISO string
        newEndTime: z.string(), // ISO string
        allowOutsideOfferDates: z.boolean().default(false),
        requestApproval: z.boolean().default(false),
        confirmedOutsideHours: confirmedOutsideHoursInput,
      })
    )
    .mutation(async ({ input, ctx }) => {
      const appointment = await db.getAppointment(input.appointmentId);
      if (!appointment) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Appointment not found",
        });
      }
      if (appointment.artistId !== ctx.user.id) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not your appointment",
        });
      }

      const start = new Date(input.newStartTime);
      const end = new Date(input.newEndTime);
      if (!Number.isFinite(+start) || !(end > start))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose a valid appointment interval.",
        });
      if (
        await db.checkAppointmentOverlap(
          appointment.artistId,
          start,
          end,
          appointment.id
        )
      )
        throw new TRPCError({
          code: "CONFLICT",
          message: await clashMessage(
            appointment.artistId,
            start,
            end,
            appointment.id
          ),
        });

      return priceTransaction(async tx => {
        // Serialize against other booking writers before validating and saving.
        await tx
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.id, appointment.artistId))
          .for("update");
        const current = await db.getAppointment(appointment.id);
        if (!current || current.status !== "confirmed")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Only confirmed sittings can be rescheduled.",
          });
        if (+start === +new Date(current.startTime))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Choose a different date or time to reschedule.",
          });
        if (
          start <= new Date() ||
          +end - +start !==
            +new Date(current.endTime) - +new Date(current.startTime)
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Choose a future time and keep the sitting duration unchanged.",
          });
        const settings = await db.getArtistSettings(current.artistId);
        const timeZone =
          current.timeZone ||
          getBusinessTimezone(
            (await db.getArtistSettings(current.artistId))?.timeZone
          );
        // The artist confirms here, before any client approval request is sent for this time.
        requireHoursConfirmed(
          settings,
          [{ start, end, sessionIndex: current.sessionIndex || undefined }],
          input.confirmedOutsideHours
        );
        let overridden = false;
        if (current.sessionPlanId) {
          const application = await tx.query.offerApplications.findFirst({
            where: and(
              eq(schema.offerApplications.planId, current.sessionPlanId),
              inArray(schema.offerApplications.status, ["redeemed", "reserved"])
            ),
          });
          if (application) {
            const offer = await tx.query.clientOffers.findFirst({
              where: eq(schema.clientOffers.id, application.offerId),
            });
            if (!offer)
              throw new TRPCError({
                code: "PRECONDITION_FAILED",
                message: "The booking offer could not be verified.",
              });
            // A confirmed discount survives campaign expiry; only its sitting-date restrictions apply.
            const rules = offerRulesSchema.parse(JSON.parse(offer.rulesJson));
            const reason = offerEligibility(
              { ...rules, expiresAt: null, eligibility: "unpaid" },
              start.toISOString(),
              start.toISOString(),
              [start.toISOString()],
              Date.now(),
              timeZone
            );
            if (reason && !input.allowOutsideOfferDates)
              return proposeReschedule(
                tx,
                current,
                application,
                rules,
                start,
                end,
                input.requestApproval
              );
            overridden = !!reason;
          }
        }
        if (
          await db.checkAppointmentOverlap(
            current.artistId,
            start,
            end,
            current.id
          )
        )
          throw new TRPCError({
            code: "CONFLICT",
            message: await clashMessage(
              current.artistId,
              start,
              end,
              current.id
            ),
          });
        await db.updateAppointment(
          current.id,
          { startTime: input.newStartTime, endTime: input.newEndTime },
          ctx.user.id
        );
        // the artist's own move answers any move request still waiting, so its held time is free. The
        // client hears of it once, in the move's own line below.
        const movesClosed = await closePendingMoveRequests(
          tx,
          current.id,
          ctx.user.id,
          undefined,
          { quiet: true }
        );
        const format = (date: Date) =>
          date.toLocaleString("en-AU", {
            timeZone,
            weekday: "short",
            day: "numeric",
            month: "short",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit",
          });
        const body = `Sitting ${current.sessionIndex || 1} rescheduled from ${format(new Date(current.startTime))} to ${format(start)} (${timeZone}). Existing payments and pricing are unchanged.${overridden ? " Your artist approved keeping the promotion outside its original sitting dates." : ""}${movesClosed ? ` ${MOVE_CLOSED_CLAUSE}` : ""}`;
        if (current.conversationId)
          await db.createMessage({
            conversationId: current.conversationId,
            senderId: ctx.user.id,
            content: body,
            messageType: "system" as any,
          });
        await queuePush(tx, {
          toUserId: current.clientId,
          fromUserId: ctx.user.id,
          title: "Sitting rescheduled",
          body,
          url: `/projects/${current.conversationId}?session=${current.id}`,
          data: {
            type: "appointment_rescheduled",
            appointmentId: current.id,
            conversationId: current.conversationId,
          },
        });
        const moved = {
          from: toInstant(current.startTime),
          to: start,
          end,
        };
        // the same time sent again is not a move
        if (
          +moved.from !== +moved.to ||
          +toInstant(current.endTime) !== +moved.end
        )
          await emailMoved(tx, {
            appointmentId: current.id,
            artistId: current.artistId,
            clientId: current.clientId,
            ...moved,
          });
        return {
          success: true,
          requiresApproval: false,
          depositForfeited: false,
        };
      });
    }),
  delete: protectedProcedure
    .input(z.number())
    .mutation(async ({ input, ctx }) => {
      const appointment = await db.getAppointment(input);

      if (!appointment) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Appointment not found",
        });
      }

      // Verify user is part of this appointment
      if (
        appointment.artistId !== ctx.user.id &&
        appointment.clientId !== ctx.user.id
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not authorized to delete this appointment",
        });
      }

      return db.deleteAppointment(input, ctx.user.id);
    }),

  deleteAllForClient: protectedProcedure
    .input(
      z.object({
        clientId: z.string(),
        deleteProfile: z.boolean().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (ctx.user.role !== "artist" && ctx.user.role !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only artists can delete all bookings for a client",
        });
      }

      const database = await db.getDb();
      if (!database)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database not available",
        });
      // One row of the caller's own with this client is all that is asked.
      const mine = { columns: { artistId: true }, limit: 1 } as const;
      const [clientConversations, clientAppointments] = await Promise.all([
        database.query.conversations.findMany({
          ...mine,
          where: and(
            eq(schema.conversations.clientId, input.clientId),
            eq(schema.conversations.artistId, ctx.user.id)
          ),
        }),
        database.query.appointments.findMany({
          ...mine,
          where: and(
            eq(schema.appointments.clientId, input.clientId),
            eq(schema.appointments.artistId, ctx.user.id)
          ),
        }),
      ]);
      const isMine = (row: { artistId: string }) =>
        row.artistId === ctx.user.id;
      if (!clientConversations.some(isMine) && !clientAppointments.some(isMine))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This is not your client.",
        });

      // Only the caller's own link to the client is removed. The client's
      // account, paid bookings and signed forms are never the artist's to
      // delete (see deleteAppointmentsForClient).
      return db.deleteAppointmentsForClient(
        ctx.user.id,
        input.clientId,
        !!input.deleteProfile
      );
    }),

  deleteAllForArtist: protectedProcedure.mutation(async ({ ctx }) => {
    if (ctx.user.role !== "artist" && ctx.user.role !== "admin") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Only artists can delete all their bookings",
      });
    }

    return db.deleteAllAppointmentsForArtist(ctx.user.id);
  }),

  resolveMysteryAppointments: protectedProcedure
    .input(
      z.object({
        clientId: z.string(),
        mysteryServiceName: z.string(),
        mappedServiceName: z.string(),
        mappedPrice: z.number(),
        mappedDuration: z.number(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (ctx.user.role !== "artist" && ctx.user.role !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only artists can resolve imported appointments",
        });
      }

      return db.resolveMysteryAppointments(
        ctx.user.id,
        input.clientId,
        input.mysteryServiceName,
        input.mappedServiceName,
        input.mappedPrice,
        input.mappedDuration
      );
    }),

  confirmDeposit: artistProcedure
    .input(
      z.object({
        conversationId: z.number(),
        paymentProof: z.string().optional(),
        /** The quote whose deposit this is: only its sittings are confirmed, and it is marked confirmed. */
        messageId: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await requireConversationAccess(
        await db.getDb(),
        input.conversationId,
        ctx.user.id,
        true
      );
      // Get all pending appointments for this conversation
      const pendingAppointments =
        (await db.getPendingAppointmentsByConversation(input.conversationId)) ??
        [];

      // The whole conversation is confirmed, so every pending row must be the caller's (asked here at
      // once, and again under the lock).
      if (pendingAppointments.some(a => a.artistId !== ctx.user.id))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not your appointments",
        });

      // Confirm all pending appointments, decided again on the locked rows. The money columns are a card
      // deposit's (depositConfirmationSet): the deposit comes off the balance once and the payment
      // state follows it.
      const { confirmed, reports } = await priceTransaction(async tx => {
        const confirmed = await confirmArtistDeposit(tx, {
          conversationId: input.conversationId,
          artistId: ctx.user.id,
          paymentProof: input.paymentProof,
          ...(input.messageId ? { messageId: input.messageId } : {}),
        });
        if (confirmed.outcome === "confirmed")
          await tellClientBooked(tx, {
            artistId: ctx.user.id,
            clientId: pendingAppointments.find(a =>
              confirmed.appointmentIds.includes(a.id)
            )?.clientId,
            appointmentIds: confirmed.appointmentIds,
          });
        return {
          confirmed,
          reports:
            confirmed.outcome === "not_yours" ||
            (input.messageId && confirmed.outcome === "nothing_pending")
              ? 0
              : await settleReportedDeposits(
                  tx,
                  input.conversationId,
                  ctx.user.id
                ),
        };
      });
      if (confirmed.outcome === "not_yours")
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not your appointments",
        });
      if (confirmed.outcome === "already_confirmed")
        return { success: true, count: 0 };
      if (confirmed.outcome === "nothing_pending") {
        // a deposit reported on a request that has no dates yet is still marked paid
        if (reports) return { success: true, count: 0 };
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "No pending appointments found",
        });
      }

      return { success: true, count: confirmed.appointmentIds.length };
    }),

  findProjectAvailability: artistProcedure
    .input(
      z.object({
        conversationId: z.number(),
        serviceName: z.string(),
        serviceDuration: z.number(),
        sittings: z.number(),
        price: z.number(),
        frequency: z.enum(["consecutive", "weekly", "biweekly", "monthly"]),
        startDate: z.date(),
      })
    )
    .query(async ({ ctx, input }) => {
      const conversation = await requireConversationAccess(
        await db.getDb(),
        input.conversationId,
        ctx.user.id,
        true
      );

      const artistSettings = await db.getArtistSettings(conversation.artistId);
      if (!artistSettings)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Artist settings not found",
        });

      let workSchedule: any[] = [];
      try {
        const parsedSchedule = JSON.parse(artistSettings.workSchedule);
        if (
          parsedSchedule &&
          typeof parsedSchedule === "object" &&
          !Array.isArray(parsedSchedule)
        ) {
          workSchedule = Object.entries(parsedSchedule).map(
            ([key, value]: [string, any]) => ({
              day: key.charAt(0).toUpperCase() + key.slice(1),
              ...value,
            })
          );
        } else if (Array.isArray(parsedSchedule)) {
          workSchedule = parsedSchedule;
        }
      } catch (e) {
        console.error("Failed to parse work schedule");
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Invalid work schedule format",
        });
      }

      if (!workSchedule || workSchedule.length === 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Work hours not set up",
        });
      }

      // Validation: Check if service fits in ANY work day
      const maxDailyMinutes = workSchedule.reduce((max, day) => {
        if (!day.enabled) return max;
        const startStr = day.start || day.startTime;
        const endStr = day.end || day.endTime;

        const s = parseTime(startStr);
        const e = parseTime(endStr);

        if (!s || !e) return max;

        let startMins = s.hour * 60 + s.minute;
        let endMins = e.hour * 60 + e.minute;

        if (endMins < startMins) endMins += 24 * 60; // Handle overnight

        const minutes = endMins - startMins;
        return Math.max(max, minutes);
      }, 0);

      if (input.serviceDuration > maxDailyMinutes) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `Service duration (${input.serviceDuration} min) exceeds your longest work day (${maxDailyMinutes} min).`,
        });
      }

      // Fetch existing appointments for the artist relative to now to catch all future info
      let searchStart = new Date();
      searchStart.setHours(0, 0, 0, 0);

      // Busy time by overlap from the one source every writer checks, so a sitting already under
      // way is not missed; held moves, live offers and the connected calendar are busy too.
      const busyDb = await db.getDb();
      if (!busyDb) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const busy = await busyRanges(
        busyDb,
        conversation.artistId,
        new Date(+searchStart - DAY_MS),
        new Date(+searchStart + 5 * 366 * DAY_MS),
        { includeExternal: true }
      );

      const busySlots = busy.map(range => ({
        startTime: range.start,
        endTime: range.end,
      }));

      const suggestedDates: Date[] = [];
      let currentDateSearch = new Date(input.startDate);
      // Ensure we start searching from the start date, or now if start date is past
      if (currentDateSearch < new Date()) {
        currentDateSearch = new Date();
        currentDateSearch.setMinutes(
          Math.ceil(currentDateSearch.getMinutes() / 30) * 30
        );
        currentDateSearch.setSeconds(0);
        currentDateSearch.setMilliseconds(0);
      }

      // Calculate total cost
      const totalCost = input.price * input.sittings;

      for (let i = 0; i < input.sittings; i++) {
        // Find next available slot
        const slot = findNextAvailableSlot(
          currentDateSearch,
          input.serviceDuration,
          workSchedule,
          busySlots
        );

        if (!slot) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `Could not find available slot for sitting ${i + 1} within the next year. Check your calendar availability.`,
          });
        }

        suggestedDates.push(slot);

        // Add to existing appointments to prevent overlap with consecutive sittings
        busySlots.push({
          startTime: new Date(slot),
          endTime: new Date(slot.getTime() + input.serviceDuration * 60000),
        });

        // Calculate next search date based on frequency
        const nextDate = new Date(slot);
        switch (input.frequency) {
          case "consecutive":
            nextDate.setDate(nextDate.getDate() + 1);
            break;
          case "weekly":
            nextDate.setDate(nextDate.getDate() + 7);
            break;
          case "biweekly":
            nextDate.setDate(nextDate.getDate() + 14);
            break;
          case "monthly":
            nextDate.setMonth(nextDate.getMonth() + 1);
            break;
        }

        nextDate.setHours(0, 0, 0, 0);
        currentDateSearch = nextDate;
      }

      return { dates: suggestedDates, totalCost };
    }),

  bookProject: protectedProcedure
    .input(
      z.object({
        conversationId: z.number(),
        timeZone: z.string().optional(), // Optional timezone for all appointments
        confirmedOutsideHours: confirmedOutsideHoursInput,
        appointments: z.array(
          z.object({
            startTime: z.date(), // Keep as Date for now (findProjectAvailability returns Dates)
            endTime: z.date(),
            title: z.string(),
            description: z.string().optional(),
            serviceName: z.string(),
            price: z.number().min(0),
            depositAmount: z.number().min(0).optional(),
          })
        ),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const conversation = await db.getConversationById(input.conversationId);
      if (!conversation)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Conversation not found",
        });

      // Only the artist books sittings here: the price and deposit are theirs
      // to set. A client accepts a proposal instead, whose sittings the artist
      // already created when sending it.
      if (ctx.user.id !== conversation.artistId) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the artist can book sittings in this conversation. Accept your artist's quote or ask them to confirm the dates.",
        });
      }
      if (!conversation.clientId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This conversation has no client to book sittings for.",
        });

      const timezone =
        input.timeZone || (await artistTimezone(conversation.artistId));

      requireHoursConfirmed(
        await db.getArtistSettings(conversation.artistId),
        input.appointments.map(appt => ({
          start: appt.startTime,
          end: appt.endTime,
        })),
        input.confirmedOutsideHours
      );

      let createdCount = 0;
      const appointmentIds: number[] = [];
      for (const appt of input.appointments) {
        // Check for overlap
        const isOverlapping = await db.checkAppointmentOverlap(
          conversation.artistId,
          appt.startTime,
          appt.endTime
        );

        if (isOverlapping) {
          throw new TRPCError({
            code: "CONFLICT",
            message: await clashMessage(
              conversation.artistId,
              appt.startTime,
              appt.endTime
            ),
          });
        }

        const sittingPriceCents = Math.round(appt.price * 100);
        const sittingDepositCents = appt.depositAmount
          ? Math.round(appt.depositAmount * 100)
          : 0;

        const created = await db.createAppointment({
          conversationId: input.conversationId,
          artistId: conversation.artistId,
          clientId: conversation.clientId as string,
          title: appt.title,
          description: appt.description,
          startTime: appt.startTime
            .toISOString()
            .slice(0, 19)
            .replace("T", " "),
          endTime: appt.endTime.toISOString().slice(0, 19).replace("T", " "),
          timeZone: timezone, // Add timezone
          serviceName: appt.serviceName,
          price: appt.price,
          depositAmount: appt.depositAmount,
          // Per-sitting balance fields
          totalExpectedAmountCents: sittingPriceCents,
          totalPaidAmountCents: 0,
          remainingBalanceCents: sittingPriceCents - sittingDepositCents,
          paymentStatus: "pending_deposit",
          status: "pending",
        });

        if (created) {
          appointmentIds.push(created.id);
          createdCount++;
          await db.generateRequiredForms(created.id);
        }
      }

      if (createdCount > 0) {
        // tell the client, unless one of the two has blocked the other; the booking shows either way
        const dbInst = await db.getDb();
        if (dbInst) {
          try {
            await queuePush(dbInst, {
              toUserId: conversation.clientId,
              fromUserId: conversation.artistId,
              // its deposit is still to pay, so it is not confirmed yet
              title: "Your booking is ready to review",
              body: "Review your booking and required forms in Tattoi.",
              url: `/chat/${input.conversationId}`,
              data: {
                conversationId: input.conversationId,
                appointmentId: appointmentIds[0],
              },
            });
          } catch (err) {
            console.error(
              "[Outbox] Failed to queue the booking alert:",
              err
            );
          }
        }
      }

      // Auto-send deposit info if enabled
      const artistSettings = await db.getArtistSettings(conversation.artistId);
      if (artistSettings) {
        await sendDepositMessage(
          input.conversationId,
          conversation.artistId,
          artistSettings
        );
      }

      return { success: true, count: createdCount, appointmentIds };
    }),

  deleteProposal: artistProcedure
    .input(
      z.object({
        messageId: z.number(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const found = await db.getMessageById(input.messageId);
      if (!found) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Message not found",
        });
      }

      const conversation = await requireConversationAccess(
        await db.getDb(),
        found.conversationId,
        ctx.user.id,
        true
      );

      // One withdrawal at a time, judged on the locked quote and saved whole, so the client is told once.
      return priceTransaction(async tx => {
        await tx
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.id, ctx.user.id))
          .for("update");
        const [message] = await tx
          .select()
          .from(schema.messages)
          .where(eq(schema.messages.id, input.messageId))
          .for("update");
        if (!message)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Message not found",
          });

        // Parse metadata
        let metadata: any = {};
        try {
          metadata = message.metadata ? JSON.parse(message.metadata) : {};
        } catch (e) {}
        if (!metadata || typeof metadata !== "object") metadata = {};

        // Only the artist's own proposal can be revoked, never a client's message.
        if (
          message.senderId !== ctx.user.id ||
          (message.messageType !== "appointment_request" &&
            metadata.type !== "project_proposal")
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This message is not a quote you sent.",
          });
        }

        // withdrawn already: nothing to do again, and nobody to tell again
        if (metadata.status === "revoked")
          return { success: true, cancelledCount: 0 };
        const statusBefore = metadata.status;

        const singleApptId = metadata.appointmentId || metadata.id;
        const appointmentIds: unknown[] = Array.isArray(metadata.appointmentIds)
          ? metadata.appointmentIds
          : singleApptId
            ? [singleApptId]
            : [];

        let cancelledCount = 0;
        let paid = false;
        if (appointmentIds.length > 0) {
          for (const rawId of appointmentIds) {
            // Older messages may hold ids as strings.
            const appId = Number(rawId);
            // Message metadata is not trusted: only the caller's own sittings in this conversation are cancelled.
            const appointment =
              Number.isInteger(appId) && appId > 0
                ? await db.getAppointment(appId)
                : null;
            if (
              !appointment ||
              appointment.artistId !== ctx.user.id ||
              appointment.conversationId !== message.conversationId
            )
              continue;

            paid ||=
              !!appointment.depositPaid ||
              (appointment.totalPaidAmountCents || 0) > 0;

            // Cancel the appointment
            await db.updateAppointment(
              appId,
              { status: "cancelled" },
              ctx.user.id
            );

            // Log special action
            await db.logAppointmentAction({
              appointmentId: appId,
              action: "proposal_revoked",
              performedBy: ctx.user.id,
              newValue: JSON.stringify({ messageId: input.messageId }),
            });
            cancelledCount++;
          }
        } else {
          console.warn(
            `[deleteProposal] No appointmentId found for message ${input.messageId}, revoking without appointment update.`
          );
        }

        // Mark message as deleted/hidden
        metadata.status = "revoked";
        metadata.isDeleted = true;
        metadata.deletedAt = new Date().toISOString();
        await db.updateMessageMetadata(
          input.messageId,
          JSON.stringify(metadata)
        );

        await db.createMessage({
          conversationId: message.conversationId,
          senderId: ctx.user.id,
          content: "Quote withdrawn",
          messageType: "system",
        });

        // One alert to the client, unless they had declined it themselves. Nobody signs in to the
        // record an unclaimed request is kept under.
        if (
          statusBefore !== "declined" &&
          conversation.clientId &&
          !isGuestClientId(conversation.clientId)
        ) {
          const service =
            typeof metadata.serviceName === "string"
              ? metadata.serviceName.trim()
              : "";
          const unpaid = !paid && (!statusBefore || statusBefore === "pending");
          await queuePush(tx, {
            toUserId: conversation.clientId,
            fromUserId: ctx.user.id,
            title: "Quote withdrawn",
            body: `${ctx.user.name?.trim() || "Your artist"} took back their quote${service ? ` for ${service}` : ""}.${unpaid ? " Nothing was charged." : ""}`,
            url: `/chat/${message.conversationId}`,
            data: {
              type: "quote_withdrawn",
              messageId: input.messageId,
              conversationId: message.conversationId,
              tag: `quote_withdrawn:messageId-${input.messageId}`,
            },
          });
        }

        return { success: true, cancelledCount };
      });
    }),

  getProposalForAppointment: protectedProcedure
    .input(z.number())
    .query(async ({ input, ctx }) => {
      const appointment = await db.getAppointment(input);
      if (!appointment)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Appointment not found",
        });

      if (
        appointment.artistId !== ctx.user.id &&
        appointment.clientId !== ctx.user.id
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not authorized to view this booking",
        });
      }
      if (!appointment.conversationId) return null;

      // Find the proposal message in this conversation
      // We search for messages of type 'appointment_request' in the same conversation
      const messages = await db.getMessages(appointment.conversationId);

      // Find the most recent proposal message that matches this appointment
      // Usually there's one proposal per project, but we'll try to find the one containing this appointment's dates or related metadata
      const proposal = messages
        .filter((m: any) => m.messageType === "appointment_request")
        .find((m: any) => {
          try {
            const meta = m.metadata ? JSON.parse(m.metadata) : {};
            // Check if metadata contains this appointment date or ID
            // The structure varies, but we often store proposedDates as string array
            const apptStart = new Date(appointment.startTime).toISOString();
            const dates = meta.dates || meta.proposedDates || [];
            return dates.some(
              (d: string) => new Date(d).toISOString() === apptStart
            );
          } catch (e) {
            return false;
          }
        });

      if (!proposal) {
        // Fallback for standalone/imported appointments: Group by conversation and service name
        const database = await db.getDb();
        if (!database) return null;

        const allInConvo = await database.query.appointments.findMany({
          where: (a, { and, eq, ne, isNotNull }) =>
            and(
              eq(a.conversationId, appointment.conversationId),
              isNotNull(a.serviceName),
              eq(a.serviceName, appointment.serviceName || ""),
              ne(a.status, "cancelled")
            ),
          orderBy: (a, { asc }) => [asc(a.startTime)],
        });

        // Only group if there are matching appointments
        if (allInConvo.length > 0) {
          const totalCost = allInConvo.reduce(
            (sum: number, a: any) => sum + (a.price || 0),
            0
          );

          return {
            message: { id: -1, messageType: "appointment_request" },
            metadata: {
              status: "accepted", // Auto-accept to show timeline
              serviceName: appointment.serviceName || "Imported Project",
              sittings: allInConvo.length,
              totalCost: totalCost,
              dates: allInConvo.map((a: any) =>
                new Date(a.startTime).toISOString()
              ),
              serviceDuration: appointment.endTime
                ? Math.round(
                    (new Date(appointment.endTime).getTime() -
                      new Date(appointment.startTime).getTime()) /
                      60000
                  )
                : 60,
              isImported: true,
            },
          };
        }
        return null;
      }

      try {
        return {
          message: proposal,
          metadata: proposal.metadata ? JSON.parse(proposal.metadata) : null,
        };
      } catch (e) {
        return null;
      }
    }),

  batchUpdateClientPrices: protectedProcedure
    .input(
      z.object({
        clientId: z.string(),
        artistId: z.string(),
        price: z.number().min(0),
        appointmentId: z.number().int().positive().optional(),
        serviceName: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.user.id !== input.artistId && ctx.user.role !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not authorized to batch update this context.",
        });
      }

      return priceTransaction(async database => {
        const nowString = new Date()
          .toISOString()
          .slice(0, 19)
          .replace("T", " ");
        const rows = await database
          .select()
          .from(schema.appointments)
          .where(
            and(
              eq(schema.appointments.clientId, input.clientId),
              eq(schema.appointments.artistId, input.artistId),
              inArray(schema.appointments.status, ["pending", "confirmed"]),
              input.appointmentId
                ? or(
                    gte(schema.appointments.startTime, nowString),
                    eq(schema.appointments.id, input.appointmentId)
                  )
                : gte(schema.appointments.startTime, nowString)
            )
          )
          .for("update");
        if (
          input.appointmentId &&
          !rows.some(row => row.id === input.appointmentId)
        )
          throw new TRPCError({
            code: "CONFLICT",
            message: "This session is no longer editable.",
          });
        const changes = rows.map(row => ({
          id: row.id,
          values: {
            ...revisedBookingPrice(row, input.price),
            ...(input.serviceName ? { serviceName: input.serviceName } : {}),
          },
        }));
        for (const change of changes) {
          await cancelOfferBalance(database, change.id);
          await database
            .update(schema.appointments)
            .set(change.values)
            .where(eq(schema.appointments.id, change.id));
        }
        return { success: true };
      });
    }),

  /**
   * Create a PaymentIntent for paying the remaining balance on an appointment.
   * Used by "Pay Early" and "Pay Now" buttons on the client Bookings page.
   */
  createBalancePaymentIntent: protectedProcedure
    .input(
      z.object({
        appointmentId: z.number(),
        /** The cancellation policy on the client's screen. A page opened before this sends nothing. */
        policyShown: z.string().max(POLICY_SHOWN_MAX).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const dbRef = await db.getDb();
      if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const appointment = await dbRef.query.appointments.findFirst({
        where: eq(schema.appointments.id, input.appointmentId),
      });

      if (!appointment) throw new TRPCError({ code: "NOT_FOUND" });

      // Must be the client on this appointment
      if (appointment.clientId !== ctx.user.id) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }
      // Nothing is left to pay on a sitting that is cancelled or did not happen.
      if (
        appointment.status === "cancelled" ||
        appointment.status === "no-show"
      )
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            appointment.status === "no-show"
              ? "This sitting was marked as a no-show, so there is nothing to pay."
              : "This booking cannot accept a card payment yet.",
        });

      const policy = await checkPolicyShown(
        appointment.artistId,
        input.policyShown
      );
      const notePolicy = () =>
        recordPolicyShown({
          policy,
          route: "balance",
          artistId: appointment.artistId,
          clientId: ctx.user.id,
          refs: { bookingId: appointment.id },
        });

      if (offersEnabled()) {
        const result = await priceTransaction(tx =>
          startOfferBalance(tx, appointment.id, ctx.user.id, null)
        );
        await notePolicy();
        return {
          clientSecret: result.clientSecret as string,
          balanceAmountCents: result.cashCents,
          platformFeeCents: result.platformFeeCents,
          totalCents: result.totalCents,
          artistName: "Your artist",
          projectName:
            appointment.projectName || appointment.title || "Session",
          depositPaidCents: appointment.totalPaidAmountCents || 0,
        };
      }
      // Must have a balance remaining
      const remaining = appointment.remainingBalanceCents || 0;
      if (remaining <= 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "No balance remaining on this appointment",
        });
      }

      // Already fully paid
      if (appointment.paymentStatus === "fully_paid") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This appointment is already fully paid",
        });
      }

      // Get artist info for Connect + fees
      const artistSettings = await dbRef.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, appointment.artistId),
      });
      const artist = await dbRef.query.users.findFirst({
        where: eq(schema.users.id, appointment.artistId),
      });
      const client = await dbRef.query.users.findFirst({
        where: eq(schema.users.id, ctx.user.id),
      });

      // Fee calculation
      const { calculateTransactionFees, resolvePaymentTier } =
        await import("../domain/fees");

      const tier = await effectivePaymentTier(artistSettings);
      const fees = calculateTransactionFees(remaining, tier);

      // Create PaymentIntent
      const { createBalancePaymentIntent } =
        await import("../services/paymentIntents");

      if (
        !artistSettings?.stripeConnectAccountId ||
        !(await artistCanAcceptPayments(artistSettings))
      )
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This booking cannot accept a card payment yet.",
        });
      const balanceToken = `bal_${appointment.id}`;
      // Made under the sitting's lock so it cannot cross with cash being recorded.
      const { openBalanceIntent } =
        await import("../services/paymentRequestClose");
      const paymentResult = await openBalanceIntent(
        appointment.id,
        remaining,
        fees.clientTotalCents,
        idempotencyKey =>
          createBalancePaymentIntent({
            bookingId: appointment.id,
            balanceAmountCents: remaining,
            platformFeeCents: fees.platformFeeCents,
            artistFeeCents: fees.artistFeeCents,
            clientTotalCents: fees.clientTotalCents,
            clientEmail: client?.email || "",
            artistName:
              artistSettings?.businessName ||
              artistSettings?.displayName ||
              artist?.name ||
              "Artist",
            stripeConnectAccountId: artistSettings?.stripeConnectAccountId,
            tier,
            balanceToken,
            idempotencyKey,
          })
      );
      if (!paymentResult)
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "This balance has just changed. Refresh to see what is still owed.",
        });
      await notePolicy();

      return {
        clientSecret: paymentResult.clientSecret,
        balanceAmountCents: remaining,
        platformFeeCents: fees.platformFeeCents,
        totalCents: fees.clientTotalCents,
        artistName: artistSettings?.displayName || artist?.name || "Artist",
        projectName: appointment.projectName || appointment.title || "Session",
        depositPaidCents: appointment.totalPaidAmountCents || 0,
      };
    }),

  /**
   * Get client bookings for the Bookings page.
   * Returns upcoming and past appointments with artist info, payment status, and aftercare data.
   */
  getClientBookings: protectedProcedure
    .input(
      z.object({
        tab: z.enum(["upcoming", "past"]),
      })
    )
    .query(async ({ ctx, input }) => {
      const dbRef = await db.getDb();
      if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const rows = await dbRef.query.appointments.findMany({
        where: eq(schema.appointments.clientId, ctx.user.id),
        orderBy: (a, { asc }) => [asc(a.startTime)],
      });
      const selected = selectBookingProjects(
        rows.map(a => ({
          ...a,
          remainingBalanceCents: sittingFinancials(a).remainingCents,
        })),
        input.tab
      );
      const planIds = [
        ...new Set(
          selected.map(a => a.sessionPlanId).filter((id): id is number => !!id)
        ),
      ];
      const savedPlans = planIds.length
        ? await dbRef.query.sessionPlans.findMany({
            where: inArray(schema.sessionPlans.id, planIds),
            with: { message: true },
          })
        : [];
      const savedNames = new Map(
        savedPlans.map(p => {
          let name: string | null = p.projectName || null;
          try {
            const meta = JSON.parse(p.message?.metadata || "{}");
            if (!name) name = designProjectName(meta.projectName);
          } catch {}
          return [p.id, name];
        })
      );
      const artistIds = [...new Set(rows.map(a => a.artistId))];
      const ids = selected.map(a => a.id);
      const rescheduled = await rescheduledSittingIds(dbRef, ids);
      const [artists, settings, requests, forms, leads, consults, livePlans] =
        await Promise.all([
          artistIds.length
            ? dbRef.query.users.findMany({
                where: inArray(schema.users.id, artistIds),
              })
            : [],
          artistIds.length
            ? dbRef.query.artistSettings.findMany({
                where: inArray(schema.artistSettings.userId, artistIds),
              })
            : [],
          ids.length
            ? dbRef.query.paymentRequests.findMany({
                where: and(
                  inArray(schema.paymentRequests.appointmentId, ids),
                  eq(schema.paymentRequests.clientId, ctx.user.id),
                  eq(schema.paymentRequests.status, "pending")
                ),
              })
            : [],
          ids.length
            ? dbRef.query.consentForms.findMany({
                where: and(
                  inArray(schema.consentForms.appointmentId, ids),
                  eq(schema.consentForms.status, "pending")
                ),
              })
            : [],
          input.tab === "upcoming"
            ? dbRef.query.leads.findMany({
                where: and(
                  eq(schema.leads.clientId, ctx.user.id),
                  inArray(schema.leads.status, [
                    "new",
                    "viewed",
                    "contacted",
                    "qualifying",
                    "proposal_sent",
                    "proposal_accepted",
                    "deposit_requested",
                    "deposit_pending",
                  ])
                ),
              })
            : [],
          input.tab === "upcoming"
            ? dbRef.query.consultations.findMany({
                where: and(
                  eq(schema.consultations.clientId, ctx.user.id),
                  eq(schema.consultations.status, "pending")
                ),
              })
            : [],
          // the client's quotes that answer a request (and say which artists quoted): one query
          input.tab === "upcoming"
            ? dbRef
                .select({
                  artistId: schema.sessionPlans.artistId,
                  conversationId: schema.sessionPlans.conversationId,
                  status: schema.sessionPlans.status,
                  createdAt: schema.sessionPlans.createdAt,
                })
                .from(schema.sessionPlans)
                .where(
                  and(
                    eq(schema.sessionPlans.clientId, ctx.user.id),
                    inArray(schema.sessionPlans.status, [
                      ...ANSWERING_PLAN_STATUSES,
                    ])
                  )
                )
            : [],
        ]);
      const answered = answeredRequestIds(leads, livePlans, rows);
      const openLeads = leads.filter(l => !answered.has(l.id));
      const requestArtistIds = [
        ...new Set(
          [...openLeads, ...consults, ...livePlans]
            .map(l => l.artistId)
            .filter(id => !artistIds.includes(id))
        ),
      ];
      const [requestArtists, requestSettings] = requestArtistIds.length
        ? await Promise.all([
            dbRef.query.users.findMany({
              where: inArray(schema.users.id, requestArtistIds),
            }),
            dbRef.query.artistSettings.findMany({
              where: inArray(schema.artistSettings.userId, requestArtistIds),
            }),
          ])
        : [[], []];
      const everyArtist = [...artists, ...requestArtists];
      const everySetting = [...settings, ...requestSettings];
      /** The name a client knows the artist by: their display name, else their account name. */
      const artistName = (id: string) =>
        everySetting.find(s => s.userId === id)?.displayName ||
        everyArtist.find(u => u.id === id)?.name ||
        "Your artist";
      const timestamp = (value: string) => value.replace(" ", "T") + "Z";
      return {
        appointments: await withProjectImages(
          selected.map(a => {
            const financials = sittingFinancials(a);
            const artist = artists.find(u => u.id === a.artistId);
            const setting = settings.find(s => s.userId === a.artistId);
            const request = requests.find(
              r =>
                r.appointmentId === a.id &&
                (!r.expiresAt || new Date(timestamp(r.expiresAt)) > new Date())
            );
            return {
              id: a.id,
              sessionPlanId: a.sessionPlanId,
              rescheduled: rescheduled.has(a.id),
              startsAt: timestamp(a.startTime),
              endsAt: timestamp(a.endTime),
              timeZone: a.timeZone || getBusinessTimezone(setting?.timeZone),
              durationMinutes: Math.round(
                (+new Date(timestamp(a.endTime)) -
                  +new Date(timestamp(a.startTime))) /
                  60000
              ),
              status: a.status,
              title: a.title,
              projectName:
                (a.sessionPlanId ? savedNames.get(a.sessionPlanId) : null) ||
                designProjectName(a.projectName),
              sessionIndex: a.sessionIndex,
              sessionTotal: a.sessionTotal,
              serviceName: a.serviceName,
              studioName: setting?.businessName || null,
              artist: {
                id: a.artistId,
                name: setting?.displayName || artist?.name || "Artist",
              },
              amountPaidCents: financials.paidCents,
              depositPaidCents: a.depositPaid
                ? (a.depositAmount || 0) * 100
                : 0,
              estimateCents: financials.estimateCents,
              balanceDueCents: financials.remainingCents,
              paymentStatus: a.paymentStatus,
              paymentRequest: request
                ? {
                    id: request.id,
                    amountCents: request.amountCents,
                    status: request.status,
                    token: request.token,
                  }
                : null,
              pendingFormCount: forms.filter(f => f.appointmentId === a.id)
                .length,
              completedAt: a.completedAt,
              /** When the client was checked in (Arrived), on the server's clock; null before. */
              arrivedAt: a.actualStartTime
                ? timestamp(a.actualStartTime)
                : null,
              /** Checked in now (the artist's Undo clears it). */
              arrived: Number(a.clientArrived ?? 0) === 1,
              /** When the sitting started (the arrival time), as an instant; null before. */
              startedAt: a.actualStartTime
                ? timestamp(a.actualStartTime)
                : null,
              aftercareTemplateId: a.aftercareTemplateId,
              conversationId: a.conversationId,
            };
          })
        ),
        pendingRequests: openLeads.map(l => ({
          id: l.id,
          artistId: l.artistId,
          artistName: artistName(l.artistId),
          description: l.projectDescription,
          status: l.status,
          conversationId: l.conversationId,
          /** When the client sent it, as an instant: a quote made before it does not answer it. */
          createdAt: l.createdAt ? timestamp(l.createdAt) : null,
        })),
        pendingConsults: consults.map(c => ({
          id: c.id,
          artistId: c.artistId,
          artistName: artistName(c.artistId),
          subject: c.subject,
          createdAt: c.createdAt,
          conversationId: c.conversationId,
        })),
        /** Each artist's working time zone, for times shown before a sitting exists (a quote's Pay by). */
        artistTimeZones: Object.fromEntries(
          [...new Set([...artistIds, ...requestArtistIds])].map(id => [
            id,
            getBusinessTimezone(
              everySetting.find(s => s.userId === id)?.timeZone
            ),
          ])
        ) as Record<string, string>,
      };
    }),

  /**
   * Artist cancels one sitting: the one guarded path (sittingCancellation.cancelSitting). Closes every
   * way to pay it, withdraws pending moves, logs the reason and tells the client in the thread and by push.
   * With `refund`, the sitting's card deposit is refunded in the same step (cancelSittingWithRefund): only
   * this sitting's share when the deposit paid for several sittings (its deposit and its part of the
   * booking fee, payouts.refundPreview with appointmentId). The refund is sent last, and if Stripe does
   * not take it nothing is cancelled.
   */
  cancelSession: artistProcedure
    .input(
      z.object({
        appointmentId: z.number().int().positive(),
        /** Why, for the artist's own records; never shown to the client. */
        reason: z.string().trim().max(CANCEL_REASON_MAX).optional(),
        /** Cancel and refund: the sitting's share the artist was shown (payouts.refundPreview shareCents). */
        refund: z
          .object({ expectedRefundCents: z.number().int().positive() })
          .optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (input.refund) {
        const expectedRefundCents = input.refund.expectedRefundCents;
        const done = await priceTransaction(tx =>
          cancelSittingWithRefund(tx, {
            appointmentId: input.appointmentId,
            artistId: ctx.user.id,
            reason: input.reason,
            expectedRefundCents,
          })
        );
        return {
          success: true,
          cancelledCount: 1,
          appointmentId: done.appointmentId,
          linksClosed: done.linksClosed,
          notified: done.pushed,
          refund: {
            status: done.refund.status,
            amountCents: done.refund.amountCents,
            currency: done.refund.currency,
          },
        };
      }
      const result = await priceTransaction(tx =>
        cancelSitting(tx, {
          appointmentId: input.appointmentId,
          artistId: ctx.user.id,
          reason: input.reason,
        })
      );
      return {
        success: true,
        cancelledCount: 1,
        appointmentId: result.appointmentId,
        linksClosed: result.linksClosed,
        notified: result.pushed,
        refund: null,
      };
    }),

  /**
   * Artist cancels the rest of a project: the booked sittings from `fromAppointmentId` onwards (or from
   * now), in one transaction, with one message and one push. Finished and past sittings stay as they are.
   */
  cancelProjectSessions: artistProcedure
    .input(
      z.object({
        sessionPlanId: z.number().int().positive(),
        fromAppointmentId: z.number().int().positive().optional(),
        reason: z.string().trim().max(CANCEL_REASON_MAX).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const result = await priceTransaction(tx =>
        cancelProjectSittings(tx, {
          sessionPlanId: input.sessionPlanId,
          artistId: ctx.user.id,
          fromAppointmentId: input.fromAppointmentId,
          reason: input.reason,
        })
      );
      return {
        success: true,
        cancelledCount: result.cancelled.length,
        appointmentIds: result.cancelled.map(c => c.appointmentId),
        notified: result.pushed,
      };
    }),
});

// Helper function to send deposit info with secure payment link
async function sendDepositMessage(
  conversationId: number,
  artistId: string,
  artistSettings: any
) {
  if (!artistSettings?.autoSendDepositInfo) return;
  if (!artistSettings?.depositAmount) return;

  const database = await db.getDb();
  if (!database) return;

  // Find the lead linked to this conversation via conversation.leadId
  const conversation = await database.query.conversations.findFirst({
    where: eq(schema.conversations.id, conversationId),
  });

  const lead = conversation?.leadId
    ? await database.query.leads.findFirst({
        where: eq(schema.leads.id, conversation.leadId),
      })
    : null;

  if (lead) {
    // Set deposit amount on the lead and generate secure link
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    await database
      .update(schema.leads)
      .set({
        depositAmount: artistSettings.depositAmount * 100, // Convert dollars to cents
        depositRequestedAt: now,
        status: "deposit_requested" as any,
        updatedAt: now,
      })
      .where(eq(schema.leads.id, lead.id));

    const { createDepositToken } = await import("../services/depositToken");
    const token = createDepositToken(lead.id);
    const baseUrl =
      process.env.APP_URL ||
      process.env.VITE_APP_URL ||
      "https://www.tattoi.app";
    const depositUrl = `${baseUrl}/deposit/${token}`;

    // Only the ways to pay this artist has turned on, as the link's own page shows them. A card
    // payment adds the booking fee, so its total is named beside the deposit.
    const [ways] = await database
      .select()
      .from(schema.paymentMethodSettings)
      .where(eq(schema.paymentMethodSettings.artistId, artistId))
      .limit(1);
    const byCard = ways?.stripeEnabled === 1;
    const others = [
      ways?.bankEnabled === 1 ? "bank transfer" : "",
      ways?.cashEnabled === 1 ? "cash" : "",
    ].filter(Boolean);
    const depositCents = artistSettings.depositAmount * 100;

    const content =
      `To secure your booking, please pay the deposit of **${audText(depositCents)}** using the link below.\n\n` +
      (byCard
        ? `By card you pay ${cardTotalWords(depositCents)}.${others.length ? ` There is no booking fee by ${others.join(" or ")}.` : ""}\n\n`
        : others.length
          ? `You can pay by ${others.join(" or ")}.\n\n`
          : "") +
      `💳 **Pay Deposit:** ${depositUrl}\n\n` +
      `This link expires in 48 hours.`;

    await db.createMessage({
      conversationId,
      senderId: artistId,
      content,
      messageType: "system",
    });
  } else {
    // Fallback: no lead found, send old-style bank details message
    let content =
      "To secure your booking, please pay the deposit using the details below:\n\n";

    if (artistSettings.businessName)
      content += `Business: ${artistSettings.businessName}\n`;

    const bankLabels = getBankDetailLabels(
      artistSettings.businessCountry || "AU"
    );

    if (artistSettings.bsb && bankLabels.bankCodeLabel) {
      content += `${bankLabels.bankCodeLabel}: ${artistSettings.bsb}\n`;
    }

    if (artistSettings.accountNumber)
      content += `${bankLabels.accountLabel}: ${artistSettings.accountNumber}\n`;
    if (artistSettings.depositAmount)
      content += `Amount: $${artistSettings.depositAmount}\n`;

    content +=
      "\nPlease send a screenshot of the payment receipt once transferred.";

    await db.createMessage({
      conversationId,
      senderId: artistId,
      content,
      messageType: "text",
    });
  }
}

// Helper to parse time strings like "14:30" or "02:30 PM"
function parseTime(timeStr: string): { hour: number; minute: number } | null {
  if (!timeStr) return null;
  try {
    const normalized = timeStr.trim().toUpperCase();
    let hour = 0;
    let minute = 0;

    const isPM = normalized.includes("PM");
    const isAM = normalized.includes("AM");

    const cleanTime = normalized.replace("PM", "").replace("AM", "").trim();
    const parts = cleanTime.split(":");

    if (parts.length < 2) return null;

    hour = parseInt(parts[0], 10);
    minute = parseInt(parts[1], 10);

    if (isNaN(hour) || isNaN(minute)) return null;

    if (isPM && hour < 12) hour += 12;
    if (isAM && hour === 12) hour = 0;

    return { hour, minute };
  } catch (e) {
    return null; // Fail safe
  }
}

// Helper function to find next available slot
function findNextAvailableSlot(
  startDate: Date,
  durationMinutes: number,
  workSchedule: any[],
  existingAppointments: any[]
): Date | null {
  const MAX_SEARCH_DAYS = 365;
  let current = new Date(startDate);
  const now = new Date();

  if (current < now) {
    current = new Date(now);
    const remainder = current.getMinutes() % 30;
    if (remainder !== 0) {
      current.setMinutes(current.getMinutes() + (30 - remainder));
    }
    current.setSeconds(0);
    current.setMilliseconds(0);
  }

  for (let dayOffset = 0; dayOffset < MAX_SEARCH_DAYS; dayOffset++) {
    const dayName = current.toLocaleDateString("en-US", { weekday: "long" });
    // Case-insensitive match for day name
    const schedule = workSchedule.find(
      (d: any) => d.day && d.day.toLowerCase() === dayName.toLowerCase()
    );

    if (schedule && schedule.enabled) {
      const startStr = schedule.start || schedule.startTime;
      const endStr = schedule.end || schedule.endTime;

      const startParsed = parseTime(startStr);
      const endParsed = parseTime(endStr);

      if (startParsed && endParsed) {
        const dayStart = new Date(current);
        dayStart.setHours(startParsed.hour, startParsed.minute, 0, 0);

        const dayEnd = new Date(current);
        dayEnd.setHours(endParsed.hour, endParsed.minute, 0, 0);

        if (current < dayStart) {
          current.setTime(dayStart.getTime());
        }

        while (
          current.getTime() + durationMinutes * 60000 <=
          dayEnd.getTime()
        ) {
          const potentialEnd = new Date(
            current.getTime() + durationMinutes * 60000
          );

          const hasCollision = existingAppointments.some((appt: any) => {
            const apptStart = new Date(appt.startTime);
            const apptEnd = new Date(appt.endTime);
            return current < apptEnd && potentialEnd > apptStart;
          });

          if (!hasCollision) {
            return new Date(current);
          }

          // Increment by 30 mins
          current.setTime(current.getTime() + 30 * 60000);
        }
      }
    }

    current.setDate(current.getDate() + 1);
    current.setHours(0, 0, 0, 0);
  }

  return null;
}
