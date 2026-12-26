import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import * as pushService from "../services/pushService";
import {
  isPushEndpoint,
  webPushPublicKey,
  webPushReady,
} from "../services/webPushSetup";

// Read at start-up, so a missing or mistyped key is in the log straight away. It never stops the server.
webPushReady();

/**
 * Push Router - Translation layer between TRPC and Push Service
 *
 * This router is intentionally thin, delegating all business logic
 * to the pushService SSOT.
 */
export const pushRouter = router({
  subscribe: protectedProcedure
    .input(
      z.object({
        endpoint: z.string(),
        keys: z.object({
          p256dh: z.string().max(200),
          auth: z.string().max(100),
        }),
        userAgent: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!isPushEndpoint(input.endpoint))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This browser's notifications are not supported.",
        });
      try {
        return await pushService.subscribeToPush(ctx.user.id, {
          endpoint: input.endpoint,
          keys: input.keys,
          userAgent: input.userAgent,
        });
      } catch {
        // never the reason: it can hold the browser's private push address
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Notifications could not be turned on. Try again.",
        });
      }
    }),

  unsubscribe: protectedProcedure
    .input(
      z.object({
        endpoint: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await pushService.unsubscribeFromPush(
          ctx.user.id,
          input.endpoint
        );
      } catch {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Notifications could not be turned off. Try again.",
        });
      }
    }),

  test: protectedProcedure
    .input(
      z.object({
        targetUserId: z.string().optional(),
        title: z.string().optional(),
        body: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // A test push only ever goes to the caller's own devices.
      if (input.targetUserId && input.targetUserId !== ctx.user.id) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Test notifications can only be sent to your own devices.",
        });
      }
      try {
        const result = await pushService.sendTestPush(
          ctx.user.id,
          input.title,
          input.body
        );

        if (!result.success)
          return {
            success: false,
            message: result.results.some(r =>
              ["failed", "refused"].includes(r.status)
            )
              ? "The test could not be delivered. Try again in a few minutes."
              : "No device on this account has notifications turned on. Turn them on here, then try again.",
          };

        return { success: true, results: result.results };
      } catch (error: any) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: error.message || "Failed to send test push",
        });
      }
    }),

  // Public key exposure for client
  getPublicKey: protectedProcedure.query(() => {
    return { publicKey: webPushPublicKey() };
  }),
});
