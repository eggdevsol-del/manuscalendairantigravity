import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  CANCELLATION_POLICY_MAX,
  cleanPolicyText,
} from "../../shared/cancellationPolicy";
import { artistProcedure, publicProcedure, router } from "../_core/trpc";
import * as db from "../db";
import { readCancellationPolicy } from "../services/cancellationPolicy";

const policyType = z.enum(["deposit", "design", "reschedule", "cancellation"]);

export const policiesRouter = router({
  list: artistProcedure.query(async ({ ctx }) => {
    return db.getPolicies(ctx.user.id);
  }),
  /** The cancellation policy a client reads before paying this artist: their own, or the standard one. */
  cancellation: publicProcedure
    .input(z.object({ artistId: z.string().min(1).max(64) }))
    .query(async ({ input }) => readCancellationPolicy(input.artistId)),
  /** One policy the artist shows. A policy they turned off is theirs alone, so it reads as none. */
  getByType: publicProcedure
    .input(z.object({ artistId: z.string().max(64), policyType }))
    .query(async ({ input }) => {
      const policy = await db.getPolicyByType(input.artistId, input.policyType);
      return policy?.enabled ? policy : null;
    }),
  /** Always the caller's own row: the artist is the signed-in user, never something they send. */
  upsert: artistProcedure
    .input(
      z.object({
        policyType,
        title: z.string().trim().min(1).max(255),
        content: z
          .string()
          .transform(cleanPolicyText)
          .pipe(
            z
              .string()
              .min(1, "Write your policy before saving it.")
              .max(
                CANCELLATION_POLICY_MAX,
                `Keep your policy to ${CANCELLATION_POLICY_MAX} characters.`
              )
          ),
        enabled: z.boolean().default(true),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const saved = await db.upsertPolicy({
        ...input,
        enabled: input.enabled ? 1 : 0,
        artistId: ctx.user.id,
      });
      if (!saved)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Your policy could not be saved.",
        });
      return saved;
    }),
  delete: artistProcedure.input(z.number()).mutation(async ({ ctx, input }) => {
    const owned = await db.getPolicies(ctx.user.id);
    const target = owned.find(policy => policy.id === input);
    if (!target) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Policy not found." });
    }
    // Two saves at once can leave two rows of a kind: all go, so an old one never comes back.
    for (const policy of owned)
      if (policy.id !== input && policy.policyType === target.policyType)
        await db.deletePolicy(policy.id);
    return db.deletePolicy(input);
  }),
});
