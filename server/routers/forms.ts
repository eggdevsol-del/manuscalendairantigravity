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
import { eq, and, desc, inArray } from "drizzle-orm";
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

/** The signature a form takes: a PNG data URL under 500,000 characters. */
const signatureInput = z
  .string()
  .max(500000)
  .regex(
    /^data:image\/png;base64,[A-Za-z0-9+/=]+$/,
    "Draw or select a valid signature."
  );
const answersInput = z.record(z.string(), z.enum(["yes", "no"]));
type Answers = z.infer<typeof answersInput>;
type SignableForm = Pick<
  typeof consentForms.$inferSelect,
  "formType" | "content" | "title"
>;

/** A medical form's questions are its "N. " lines; every other form has none. */
export function formQuestions(
  form: Pick<SignableForm, "formType" | "content">
) {
  return form.formType === "medical_release"
    ? [...(form.content || "").matchAll(/^(\d+)\.\s/gm)].map(match => match[1])
    : [];
}

const MEDICAL_UNANSWERED = "Please answer every medical question.";

/**
 * What a signed form stores: the legal record of what was read and agreed. Both signForm and signForms
 * write exactly this, so a form signed on its own and one signed with the rest are recorded the same.
 */
export function signedFormRecord(
  form: SignableForm,
  input: {
    signature: string;
    answers: Answers;
    photoPermission: boolean;
    signedBy: string;
    at: Date;
  }
) {
  const at = format(input.at, "yyyy-MM-dd HH:mm:ss");
  return {
    signature: input.signature,
    formData: JSON.stringify({
      answers: input.answers,
      photoPermission: input.photoPermission,
      content: form.content,
      title: form.title,
      version: 1,
      signedBy: input.signedBy,
    }),
    signedAt: at,
    status: "signed" as const,
    updatedAt: at,
  };
}

const ALREADY_SIGNED =
  "These forms are already signed. Contact your artist to record an amendment.";
const FORMS_CHANGED = "Your forms changed. Refresh and sign again.";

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
        signature: signatureInput,
        photoPermission: z.boolean().optional(),
        answers: answersInput.optional(),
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
      if (formQuestions(form).some(id => !input.answers?.[id]))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: MEDICAL_UNANSWERED,
        });
      const [result] = await database
        .update(consentForms)
        .set(
          signedFormRecord(form, {
            signature: input.signature,
            answers: input.answers || {},
            photoPermission: input.photoPermission === true,
            signedBy: ctx.user.id,
            at: new Date(),
          })
        )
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
   * Signs every pending form of one sitting with one signature, all or nothing. The forms are locked
   * while they are checked and written, and the ids sent must cover every kind of form the sitting
   * still needs, so no form (a Queensland Form 9 included) is ever left unsigned or signed without
   * being shown. Forms whose sitting was deleted are signed exactly as sent, one artist at a time.
   * Each medical form keeps its own questions' answers and the consent keeps the photo choice, the
   * record the Forms sheet wrote when it signed them one at a time.
   */
  signForms: protectedProcedure
    .input(
      z.object({
        formIds: z
          .array(z.number().int().positive())
          .min(1)
          .max(5)
          .refine(ids => new Set(ids).size === ids.length, {
            message: "Each form can be signed once.",
          }),
        signature: signatureInput,
        photoPermission: z.boolean().optional(),
        answers: answersInput.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const at = new Date();
      return withDatabaseTransaction(async tx => {
        const rows = await tx
          .select({
            id: consentForms.id,
            appointmentId: consentForms.appointmentId,
            artistId: consentForms.artistId,
            formType: consentForms.formType,
            title: consentForms.title,
            content: consentForms.content,
            status: consentForms.status,
          })
          .from(consentForms)
          .where(
            and(
              inArray(consentForms.id, input.formIds),
              eq(consentForms.clientId, ctx.user.id)
            )
          )
          .for("update");
        if (rows.length !== input.formIds.length)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "These forms are no longer here.",
          });
        if (rows.some(row => row.status !== "pending"))
          throw new TRPCError({ code: "CONFLICT", message: ALREADY_SIGNED });
        const sitting = rows[0].appointmentId ?? null;
        if (
          rows.some(
            row =>
              (row.appointmentId ?? null) !== sitting ||
              row.artistId !== rows[0].artistId
          )
        )
          throw new TRPCError({ code: "CONFLICT", message: FORMS_CHANGED });
        // A form whose sitting was deleted keeps no sitting, so there is no set to complete: exactly
        // the forms sent (already locked and pending) are signed, and the rest wait for their own turn.
        if (sitting !== null) {
          // every form still to sign for this sitting, locked too, so none is added or signed meanwhile
          const pending = await tx
            .select({ id: consentForms.id, formType: consentForms.formType })
            .from(consentForms)
            .where(
              and(
                eq(consentForms.appointmentId, sitting),
                eq(consentForms.clientId, ctx.user.id),
                eq(consentForms.status, "pending")
              )
            )
            .for("update");
          // Every kind of form the sitting still needs (a Form 9 included) must be in this signing.
          // A second pending copy of a kind is left for its own sheet, as one set of answers keyed by
          // question number can only ever be shown against one medical form.
          const kinds = new Set(rows.map(row => row.formType));
          if (
            rows.some(row => !pending.some(p => p.id === row.id)) ||
            pending.some(p => !kinds.has(p.formType))
          )
            throw new TRPCError({ code: "CONFLICT", message: FORMS_CHANGED });
        }

        const answers = input.answers ?? {};
        const records = rows.map(row => {
          const questions = formQuestions(row);
          if (questions.some(id => !answers[id]))
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: MEDICAL_UNANSWERED,
            });
          return {
            id: row.id,
            values: signedFormRecord(row, {
              signature: input.signature,
              answers: Object.fromEntries(
                questions.map(id => [id, answers[id]])
              ),
              photoPermission:
                row.formType === "procedure_consent" &&
                input.photoPermission === true,
              signedBy: ctx.user.id,
              at,
            }),
          };
        });
        for (const record of records) {
          const [result] = await tx
            .update(consentForms)
            .set(record.values)
            .where(
              and(
                eq(consentForms.id, record.id),
                eq(consentForms.clientId, ctx.user.id),
                eq(consentForms.status, "pending")
              )
            );
          if (result.affectedRows !== 1)
            throw new TRPCError({ code: "CONFLICT", message: ALREADY_SIGNED });
        }
        return { signed: records.length };
      });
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
