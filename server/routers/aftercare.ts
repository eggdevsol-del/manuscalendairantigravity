import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, artistProcedure, router } from "../_core/trpc";
import * as db from "../db";
import { eq, and, asc, sql } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import {
  STANDARD_PLAN_DAYS,
  STANDARD_PLAN_PHASES,
  healingDay,
  utcInstant,
} from "../../shared/healingDay";

/** The answers a check-in can give, as stored. */
export const CHECK_IN_STATES = ["good", "red", "worried"] as const;

export const aftercareRouter = router({
  /**
   * Get the artist's aftercare template (with phases).
   * If no template exists, returns null (the migration seeds defaults on deploy).
   */
  getTemplate: protectedProcedure
    .input(z.object({ artistId: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      const dbRef = await db.getDb();
      if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const targetArtistId = input.artistId || ctx.user.id;

      const template = await dbRef.query.aftercareTemplates.findFirst({
        where: and(
          eq(schema.aftercareTemplates.artistId, targetArtistId),
          eq(schema.aftercareTemplates.isDefault, 1)
        ),
        with: {
          phases: {
            orderBy: (phases, { asc }) => [asc(phases.sortOrder)],
          },
        },
      });

      return template || null;
    }),

  /**
   * Artist updates their aftercare template phases.
   */
  updateTemplate: artistProcedure
    .input(
      z.object({
        templateId: z.number(),
        name: z.string().optional(),
        totalDays: z.number().int().positive().max(365).optional(),
        phases: z
          .array(
            z.object({
              id: z.number().optional(), // existing phase ID (omit for new)
              fromDay: z.number().int().nonnegative(),
              toDay: z.number().int().nonnegative(),
              label: z.string(),
              instruction: z.string(),
              sortOrder: z.number(),
            })
          )
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const dbRef = await db.getDb();
      if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      // Verify ownership
      const template = await dbRef.query.aftercareTemplates.findFirst({
        where: eq(schema.aftercareTemplates.id, input.templateId),
      });

      if (!template) throw new TRPCError({ code: "NOT_FOUND" });
      if (template.artistId !== ctx.user.id)
        throw new TRPCError({ code: "FORBIDDEN" });

      if (input.phases?.some(p => p.toDay < p.fromDay))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Each aftercare phase must end on or after its first day.",
        });
      const previousPhases = await dbRef.query.aftercarePhases.findMany({
        where: eq(schema.aftercarePhases.templateId, template.id),
      });
      // Create a version instead of rewriting guidance attached to completed procedures.
      await dbRef.transaction(async tx => {
        await tx
          .select({ id: schema.aftercareTemplates.id })
          .from(schema.aftercareTemplates)
          .where(eq(schema.aftercareTemplates.id, template.id))
          .for("update");
        await tx
          .update(schema.aftercareTemplates)
          .set({ isDefault: 0 })
          .where(eq(schema.aftercareTemplates.artistId, ctx.user.id));
        const [created] = await tx
          .insert(schema.aftercareTemplates)
          .values({
            artistId: ctx.user.id,
            name: input.name || template.name,
            totalDays: input.totalDays || template.totalDays,
            isDefault: 1,
          });
        for (const phase of input.phases || previousPhases)
          await tx
            .insert(schema.aftercarePhases)
            .values({
              templateId: created.insertId,
              fromDay: phase.fromDay,
              toDay: phase.toDay,
              label: phase.label,
              instruction: phase.instruction,
              sortOrder: phase.sortOrder,
            });
      });

      return { success: true };
    }),

  /**
   * The aftercare plan for one sitting, for its client or artist. A completed sitting gets the plan
   * and the healing day it is on (shared/healingDay.ts: by the calendar on the sitting's clock). A
   * confirmed sitting still to come gets the plan with upcoming: true, so the client can read it
   * before the day. Any other sitting gets null. Nothing is written: an artist with no template gets
   * the default plan, made up in memory.
   */
  getForBooking: protectedProcedure
    .input(z.object({ appointmentId: z.number() }))
    .query(async ({ ctx, input }) => {
      const dbRef = await db.getDb();
      if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const appointment = await dbRef.query.appointments.findFirst({
        where: eq(schema.appointments.id, input.appointmentId),
      });

      if (!appointment) throw new TRPCError({ code: "NOT_FOUND" });

      // Must be the client or artist
      if (
        appointment.clientId !== ctx.user.id &&
        appointment.artistId !== ctx.user.id
      ) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }

      const now = new Date();
      const upcoming =
        appointment.status === "confirmed" &&
        (utcInstant(appointment.endTime)?.getTime() ?? 0) > now.getTime();
      if (appointment.status !== "completed" && !upcoming) return null;

      const template = await planFor(dbRef, appointment);

      if (upcoming)
        return {
          template,
          upcoming: true,
          daysSince: 0,
          totalDays: template.totalDays,
          isHealed: false,
          completedAt: null,
          artistId: appointment.artistId,
        };

      const healing = healingDay(appointment, template.totalDays, now);
      const daysSince = healing?.day ?? 1;
      return {
        template,
        upcoming: false,
        daysSince,
        totalDays: template.totalDays,
        isHealed: daysSince > template.totalDays,
        completedAt: appointment.completedAt,
        artistId: appointment.artistId,
      };
    }),

  /**
   * The client's check-in for today on a finished sitting: All good, A bit red or Worried. The day
   * is worked out here from when the sitting was finished, never taken from the client, so nobody
   * can fill in a past day. Checking in again the same day replaces that day's answer. Nobody is
   * notified; Worried offers the client a message they send themselves.
   */
  checkIn: protectedProcedure
    .input(
      z.object({
        appointmentId: z.number().int().positive(),
        state: z.enum(CHECK_IN_STATES),
        note: z.string().trim().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const dbRef = await db.getDb();
      if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const appointment = await dbRef.query.appointments.findFirst({
        where: eq(schema.appointments.id, input.appointmentId),
      });
      if (!appointment) throw new TRPCError({ code: "NOT_FOUND" });
      // only the person who was tattooed checks in; the artist reads them (checkIns)
      if (appointment.clientId !== ctx.user.id)
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the client of this sitting can check in.",
        });
      if (appointment.status !== "completed")
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "Check-ins open once your artist marks the sitting as finished.",
        });

      const template = await planFor(dbRef, appointment);
      const healing = healingDay(appointment, template.totalDays, new Date());
      if (!healing || healing.day < 1 || healing.day > template.totalDays)
        throw new TRPCError({
          code: "CONFLICT",
          message: `Your ${template.totalDays}-day aftercare plan is finished, so there is nothing to check in. Message your artist if something does not look right.`,
        });

      const note = input.note ? input.note : null;
      await dbRef
        .insert(schema.aftercareCheckins)
        .values({
          appointmentId: appointment.id,
          clientId: appointment.clientId,
          artistId: appointment.artistId,
          day: healing.day,
          state: input.state,
          note,
        })
        .onDuplicateKeyUpdate({
          set: {
            state: input.state,
            note,
            updatedAt: sql`CURRENT_TIMESTAMP`,
          },
        });
      return { day: healing.day, state: input.state };
    }),

  /** The client's check-ins on one sitting, day by day, for that sitting's client or artist only. */
  checkIns: protectedProcedure
    .input(z.object({ appointmentId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const dbRef = await db.getDb();
      if (!dbRef) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const appointment = await dbRef.query.appointments.findFirst({
        where: eq(schema.appointments.id, input.appointmentId),
      });
      if (!appointment) throw new TRPCError({ code: "NOT_FOUND" });
      if (
        appointment.clientId !== ctx.user.id &&
        appointment.artistId !== ctx.user.id
      )
        throw new TRPCError({ code: "FORBIDDEN" });

      const rows = await dbRef
        .select({
          day: schema.aftercareCheckins.day,
          state: schema.aftercareCheckins.state,
          note: schema.aftercareCheckins.note,
          createdAt: schema.aftercareCheckins.createdAt,
        })
        .from(schema.aftercareCheckins)
        .where(eq(schema.aftercareCheckins.appointmentId, appointment.id))
        .orderBy(asc(schema.aftercareCheckins.day));
      return rows.map(row => ({
        day: row.day,
        state: row.state,
        note: row.note ?? null,
        createdAt: (utcInstant(row.createdAt) ?? new Date(0)).toISOString(),
      }));
    }),
});

type PlanPhase = {
  id: number;
  templateId: number;
  fromDay: number;
  toDay: number;
  label: string;
  instruction: string;
  sortOrder: number;
};
type Plan = {
  id: number;
  artistId: string;
  name: string;
  totalDays: number;
  isDefault: number | null;
  createdAt: string | null;
  phases: PlanPhase[];
};

/**
 * The plan a sitting follows: the template saved on it, else the artist's default, else the standard
 * plan made up in memory (id 0; nothing is written, so a client's read never creates rows).
 */
async function planFor(
  dbRef: NonNullable<Awaited<ReturnType<typeof db.getDb>>>,
  appointment: { aftercareTemplateId?: number | null; artistId: string }
): Promise<Plan> {
  const withPhases = {
    phases: {
      orderBy: (phases: any, { asc }: any) => [asc(phases.sortOrder)],
    },
  } as const;
  let template: Plan | undefined;
  if (appointment.aftercareTemplateId)
    template = (await dbRef.query.aftercareTemplates.findFirst({
      where: eq(schema.aftercareTemplates.id, appointment.aftercareTemplateId),
      with: withPhases,
    })) as Plan | undefined;
  if (!template)
    template = (await dbRef.query.aftercareTemplates.findFirst({
      where: and(
        eq(schema.aftercareTemplates.artistId, appointment.artistId),
        eq(schema.aftercareTemplates.isDefault, 1)
      ),
      with: withPhases,
    })) as Plan | undefined;
  if (!template) return defaultPlan(appointment.artistId);
  return {
    ...template,
    phases: (template.phases ?? []).map(phase => ({
      ...phase,
      sortOrder: phase.sortOrder ?? 0,
    })),
  };
}

/** The standard plan (shared/healingDay.ts), in memory, for an artist who has none saved. */
export function defaultPlan(artistId: string): Plan {
  return {
    id: 0,
    artistId,
    name: "Default",
    totalDays: STANDARD_PLAN_DAYS,
    isDefault: 1,
    createdAt: null,
    phases: STANDARD_PLAN_PHASES.map(phase => ({ ...phase })),
  };
}
