import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import * as db from "../db";

export const consultationsRouter = router({
  list: protectedProcedure
    .input(
      z
        .object({
          status: z
            .enum([
              "pending",
              "responded",
              "scheduled",
              "completed",
              "cancelled",
            ])
            .optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const consultations = await db.getConsultationsForUser(
        ctx.user.id,
        ctx.user.role,
        input?.status
      );

      // Enrich with user details
      const people = await db.getConsultationPeople(
        consultations.flatMap(c => [c.artistId, c.clientId])
      );
      const quoted = await db.getQuotedSince(ctx.user.id, consultations);
      const enriched = consultations.map(c => {
        const artist = c.artistId ? people.get(c.artistId) : null;
        const client = c.clientId ? people.get(c.clientId) : null;
        return {
          ...c,
          /** The artist has sent this client a quote since they asked. */
          quotedSince: quoted.has(c.id),
          artist: artist
            ? {
                id: artist.id,
                name: artist.name,
                avatar: artist.avatar,
                // they may have chosen to hide it, and no screen reads it here
                city: null,
                bio: artist.bio,
                role: artist.role,
              }
            : null,
          client: client
            ? {
                id: client.id,
                name: client.name,
                avatar: client.avatar,
                city: client.city,
                bio: client.bio,
                role: client.role,
              }
            : null,
        };
      });

      return enriched;
    }),
  create: protectedProcedure
    .input(
      z.object({
        artistId: z.string(),
        requestId: z.string().uuid().optional(),
        subject: z.string().max(255),
        // The client's own words only, as long as the sheet's idea box allows.
        description: z.string().min(1).max(2000),
        // The artist's service the request came from: its line is added here, after the idea.
        service: z.string().trim().max(255).optional(),
        placement: z.string().max(100).optional(),
        style: z.string().max(500).optional(),
        size: z.string().max(100).optional(),
        timeframe: z.string().max(100).optional(),
        // Read only when the account has no birthday yet; then kept on it.
        birthdate: z.string().max(10).optional(),
        // Optional: older screens do not send it. The new request sheet sends true.
        acceptedTerms: z.boolean().optional(),
        referenceUrls: z.array(z.string().max(2048)).max(10).optional(),
        placementUrls: z.array(z.string().max(2048)).max(10).optional(),
        preferredDate: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.acceptedTerms === false)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Please agree to the Terms of Service and Privacy Policy to send your request.",
        });
      // The tattoo details go into the description as plain lines, so the artist sees them all. The
      // photos are not listed here: they go to the thread as their own grids.
      const parts: string[] = [];
      if (input.style) parts.push(`Style: ${input.style}`);
      if (input.placement) parts.push(`Placement: ${input.placement}`);
      if (input.size) parts.push(`Size: ${input.size}`);
      if (input.timeframe) parts.push(`Timeframe: ${input.timeframe}`);
      parts.push(`\nDescription:\n${input.description}`);
      if (input.service) parts.push(`Requested service: ${input.service}`);

      return db.createConsultation({
        requestId: input.requestId,
        clientId: ctx.user.id,
        artistId: input.artistId,
        subject: input.subject,
        description: parts.join("\n"),
        birthdate: input.birthdate,
        referenceUrls: input.referenceUrls,
        placementUrls: input.placementUrls,
        preferredDate: input.preferredDate
          ? new Date(input.preferredDate).toISOString()
          : undefined,
      });
    }),
  update: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        status: z
          .enum(["pending", "responded", "scheduled", "completed", "cancelled"])
          .optional(),
        conversationId: z.number().optional(),
        viewed: z.number().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const consultation = await db.getConsultation(input.id);

      if (!consultation) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Request not found.",
        });
      }

      // Verify user is part of this consultation
      if (
        consultation.artistId !== ctx.user.id &&
        consultation.clientId !== ctx.user.id
      ) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You can’t change this request.",
        });
      }

      if (input.conversationId !== undefined) {
        const conversation = await db.getConversationById(input.conversationId);
        if (
          !conversation ||
          conversation.artistId !== consultation.artistId ||
          conversation.clientId !== consultation.clientId
        )
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "The conversation must belong to this request’s artist and client.",
          });
      }
      const { id, ...updates } = input;
      // The client's side of a request: they may withdraw it, and nothing else. Its status is the
      // artist's to move, and `viewed` is the artist's unread marker, so a client's is dropped.
      if (
        consultation.clientId === ctx.user.id &&
        consultation.artistId !== ctx.user.id
      ) {
        if (updates.status !== undefined && updates.status !== "cancelled")
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Only your artist can change this request’s status.",
          });
        delete updates.viewed;
      }
      return db.updateConsultation(id, updates);
    }),
});
