import {
  DEFAULT_CONSENT_TEMPLATE,
  DEFAULT_MEDICAL_TEMPLATE,
} from "../../shared/formTemplates";
import { router, protectedProcedure, artistProcedure } from "../_core/trpc";
import { TRPCError } from "@trpc/server";
import * as db from "../db";
import {
  appointments,
  consentForms,
  artistSettings,
  procedureLogs,
} from "../../drizzle/schema";
import { eq, and, desc } from "drizzle-orm";
import { z } from "zod";
import { format } from "date-fns";
import { withDatabaseTransaction } from "../services/core";
import {
  formatWhen,
  postSystemMessage,
  queuePush,
  toInstant,
} from "../services/notify";

/** A sitting's forms are reminded at most once in this long, by the artist or the day-before job. */
export const FORMS_REMIND_GAP_MS = 20 * 3600000;

const mysqlNow = (at: Date) => at.toISOString().slice(0, 19).replace("T", " ");
const forms = (n: number) => (n === 1 ? "1 form" : `${n} forms`);

export const formsRouter = router({
  getTemplates: artistProcedure.query(async ({ ctx }) => {
    const database = await db.getDb();
    if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

    const settings = await database.query.artistSettings.findFirst({
      where: eq(artistSettings.userId, ctx.user.id),
    });

    return {
      consentTemplate: settings?.consentTemplate || DEFAULT_CONSENT_TEMPLATE,
      medicalTemplate: settings?.medicalTemplate || DEFAULT_MEDICAL_TEMPLATE,
      form9Template: settings?.form9Template || "",
    };
  }),

  updateTemplates: artistProcedure
    .input(
      z.object({
        consentTemplate: z.string().optional(),
        medicalTemplate: z.string().optional(),
        form9Template: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const database = await db.getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      await database
        .insert(artistSettings)
        .values({
          userId: ctx.user.id,
          workSchedule: "{}",
          services: "[]",
          ...input,
        })
        .onDuplicateKeyUpdate({
          set: {
            ...input,
            updatedAt: format(new Date(), "yyyy-MM-dd HH:mm:ss"),
          },
        });

      return { success: true };
    }),

  getPendingForms: protectedProcedure
    .input(z.object({ appointmentId: z.number().optional() }))
    .query(async ({ ctx, input }) => {
      const database = await db.getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const conditions = [eq(consentForms.clientId, ctx.user.id)];
      if (input.appointmentId) {
        conditions.push(eq(consentForms.appointmentId, input.appointmentId));
      }
      conditions.push(eq(consentForms.status, "pending"));

      return database
        .select()
        .from(consentForms)
        .where(and(...conditions))
        .orderBy(desc(consentForms.createdAt));
    }),

  signForm: protectedProcedure
    .input(
      z.object({
        formId: z.number(),
        signature: z
          .string()
          .max(500000)
          .regex(
            /^data:image\/png;base64,[A-Za-z0-9+/=]+$/,
            "Draw or select a valid signature."
          ),
        photoPermission: z.boolean().optional(),
        answers: z.record(z.string(), z.enum(["yes", "no"])).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const database = await db.getDb();
      if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

      const form = await database.query.consentForms.findFirst({
        where: and(
          eq(consentForms.id, input.formId),
          eq(consentForms.clientId, ctx.user.id)
        ),
      });

      if (!form) throw new TRPCError({ code: "NOT_FOUND" });

      if (form.status === "signed")
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "This form is already signed. Contact your artist to record an amendment.",
        });
      const questions =
        form.formType === "medical_release"
          ? [...(form.content || "").matchAll(/^(\d+)\.\s/gm)].map(
              match => match[1]
            )
          : [];
      if (questions.some(id => !input.answers?.[id]))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Please answer every medical question.",
        });
      const [result] = await database
        .update(consentForms)
        .set({
          signature: input.signature,
          formData: JSON.stringify({
            answers: input.answers || {},
            photoPermission: input.photoPermission === true,
            content: form.content,
            title: form.title,
            version: 1,
            signedBy: ctx.user.id,
          }),
          signedAt: format(new Date(), "yyyy-MM-dd HH:mm:ss"),
          status: "signed",
          updatedAt: format(new Date(), "yyyy-MM-dd HH:mm:ss"),
        })
        .where(
          and(
            eq(consentForms.id, input.formId),
            eq(consentForms.status, "pending")
          )
        );
      if (result.affectedRows !== 1)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This form has already been signed.",
        });

      return { success: true };
    }),

  /**
   * Remind them: tells the client a confirmed sitting still has forms to sign, with a line in the
   * conversation and a push that opens the forms. The sitting's row is locked while it is checked and
   * stamped, so two taps (or the day-before job at the same moment) send one reminder.
   */
  remind: artistProcedure
    .input(z.object({ appointmentId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const at = new Date();
      return withDatabaseTransaction(async tx => {
        const [sitting] = await tx
          .select({
            id: appointments.id,
            artistId: appointments.artistId,
            clientId: appointments.clientId,
            conversationId: appointments.conversationId,
            status: appointments.status,
            startTime: appointments.startTime,
            timeZone: appointments.timeZone,
            formsRemindedAt: appointments.formsRemindedAt,
          })
          .from(appointments)
          .where(eq(appointments.id, input.appointmentId))
          .for("update");
        if (!sitting)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "That sitting is no longer here.",
          });
        if (sitting.artistId !== ctx.user.id)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only the sitting's artist can remind the client.",
          });
        if (sitting.status !== "confirmed")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Only a confirmed sitting can have a forms reminder.",
          });
        const start = toInstant(sitting.startTime);
        if (!(start.getTime() > at.getTime()))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "That sitting has already started.",
          });
        const pending = await tx
          .select({ id: consentForms.id })
          .from(consentForms)
          .where(
            and(
              eq(consentForms.appointmentId, sitting.id),
              eq(consentForms.clientId, sitting.clientId),
              eq(consentForms.status, "pending")
            )
          );
        if (!pending.length)
          throw new TRPCError({
            code: "CONFLICT",
            message: "All forms are signed",
          });
        const [settings] = await tx
          .select({ timeZone: artistSettings.timeZone })
          .from(artistSettings)
          .where(eq(artistSettings.userId, sitting.artistId))
          .limit(1);
        const artistZone = settings?.timeZone || sitting.timeZone;
        if (sitting.formsRemindedAt) {
          const last = toInstant(sitting.formsRemindedAt);
          if (at.getTime() - last.getTime() < FORMS_REMIND_GAP_MS)
            throw new TRPCError({
              code: "TOO_MANY_REQUESTS",
              message: `You reminded them at ${formatWhen(last, artistZone, "time")} on ${formatWhen(last, artistZone, "day")}.`,
            });
        }
        await tx
          .update(appointments)
          .set({ formsRemindedAt: mysqlNow(at) })
          .where(eq(appointments.id, sitting.id));
        // the sitting's own clock, which is the one the client books by
        const when = formatWhen(start, sitting.timeZone, "dayTime");
        const count = forms(pending.length);
        if (sitting.conversationId)
          await postSystemMessage(tx, {
            conversationId: sitting.conversationId,
            senderId: ctx.user.id,
            text: `Reminder sent: ${count} to sign before the sitting on ${when}.`,
            metadata: {
              type: "forms_reminder",
              appointmentId: sitting.id,
              pendingForms: pending.length,
            },
          });
        await queuePush(tx, {
          toUserId: sitting.clientId,
          fromUserId: ctx.user.id,
          title: "Forms to sign",
          body: `You have ${count} to sign before your sitting on ${when}.`,
          url: sitting.conversationId
            ? `/projects/${sitting.conversationId}?session=${sitting.id}&action=forms`
            : "/home?action=forms",
          data: {
            type: "forms_reminder",
            appointmentId: sitting.id,
            ...(sitting.conversationId
              ? { conversationId: sitting.conversationId }
              : {}),
          },
        });
        return { remindedAt: at.toISOString() };
      });
    }),

  getProcedureLogs: artistProcedure.query(async ({ ctx }) => {
    const database = await db.getDb();
    if (!database) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

    return database
      .select()
      .from(procedureLogs)
      .where(eq(procedureLogs.artistId, ctx.user.id))
      .orderBy(desc(procedureLogs.date));
  }),
});
