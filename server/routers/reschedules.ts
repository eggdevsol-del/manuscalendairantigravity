import { protectedProcedure, router } from "../_core/trpc";
import { z } from "zod";
import { eq } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { getDb } from "../services/core";
import { TRPCError } from "@trpc/server";
import { resolveReschedule, utc } from "../services/rescheduleApproval";
import {
  FREE_DAYS_MAX,
  askToMove,
  clientFreeStarts,
  listMoveRequests,
} from "../services/clientMoveRequests";
const database = async () => {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  return db;
};
export const reschedulesRouter = router({
  get: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      const db = await database();
      const r = await db.query.rescheduleRequests.findFirst({
        where: eq(s.rescheduleRequests.id, input.id),
      });
      if (!r || (r.artistId !== ctx.user.id && r.clientId !== ctx.user.id))
        throw new TRPCError({ code: "FORBIDDEN" });
      const initiator: "artist" | "client" =
        r.initiator === "client" ? "client" : "artist";
      const isClient = r.clientId === ctx.user.id;
      // whoever asked may withdraw; the other person agrees or declines
      const asked = isClient === (initiator === "client");
      return {
        id: r.id,
        status:
          r.status === "pending" && +utc(r.expiresAt) <= Date.now()
            ? "expired"
            : r.status,
        expiresAt: utc(r.expiresAt).toISOString(),
        isClient,
        initiator,
        canAnswer: !asked,
        canWithdraw: asked,
        terms: JSON.parse(r.termsJson),
      };
    }),
  resolve: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        action: z.enum(["accept", "decline", "withdraw"]),
      })
    )
    .mutation(({ input, ctx }) =>
      resolveReschedule(input.id, ctx.user.id, input.action)
    ),
  /** The starts the sitting's client may ask to move to. Start times only: nothing about busy time. */
  freeStarts: protectedProcedure
    .input(
      z.object({
        appointmentId: z.number().int().positive(),
        days: z.number().int().min(1).max(FREE_DAYS_MAX).optional(),
      })
    )
    .query(async ({ input, ctx }) =>
      clientFreeStarts(await database(), ctx.user.id, input)
    ),
  /** The client asks to move their confirmed sitting; the artist agrees or declines in the thread. */
  ask: protectedProcedure
    .input(
      z.object({
        appointmentId: z.number().int().positive(),
        // an instant with its offset: a time without one would be read on the server's clock
        startsAt: z.string().datetime({ offset: true }),
      })
    )
    .mutation(({ input, ctx }) => askToMove(ctx.user.id, input)),
  /** The caller's live pending move requests, for Home's Needs you and My booking. */
  list: protectedProcedure.query(async ({ ctx }) =>
    listMoveRequests(await database(), ctx.user.id)
  ),
});
