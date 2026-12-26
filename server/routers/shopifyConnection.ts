/** A supplier's Shopify connection: connect, check, use Shopify's count, disconnect. */
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { merchants } from "../../drizzle/schema";
import { merchantProcedure, router } from "../_core/trpc";
import { getDb } from "../services/core";
import { ShopifyConnectionError } from "../services/shopifyAccess";
import {
  checkShopifyConnection,
  connectShopify,
  disconnectShopify,
  shopifyConnectionStatus,
  shopifyProblemText,
} from "../services/shopifyConnectionState";
import { takeShopifyCounts } from "../services/shopifyStockSync";

const typed = (max: number) => z.string().trim().min(1).max(max);

export const shopifyConnectionRouter = router({
  /** Never includes a token, secret or Client ID. */
  status: merchantProcedure.query(({ ctx }) =>
    shopifyConnectionStatus(ctx.user.id)
  ),

  connect: merchantProcedure
    .input(
      z.object({
        shopUrl: typed(255),
        clientId: typed(255).optional(),
        clientSecret: typed(255).optional(),
        accessToken: typed(255).optional(),
      })
    )
    .mutation(({ ctx, input }) => connectShopify(ctx.user.id, input)),

  check: merchantProcedure.mutation(({ ctx }) =>
    checkShopifyConnection(ctx.user.id)
  ),

  disconnect: merchantProcedure.mutation(({ ctx }) =>
    disconnectShopify(ctx.user.id)
  ),

  /** Takes Shopify's counts, up as well as down. Only ever on the supplier's tap. */
  useShopifyCount: merchantProcedure
    .input(
      z.object({
        /** One product. Left out: everything from the connected store. */
        productId: z.number().int().positive().optional(),
        /** The supplier's unsent Tattoi orders are already in Shopify. */
        ordersEntered: z.boolean().default(false),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");
      const merchant = await db.query.merchants.findFirst({
        where: eq(merchants.userId, ctx.user.id),
      });
      if (!merchant) throw new TRPCError({ code: "NOT_FOUND" });
      try {
        return await takeShopifyCounts(merchant, input);
      } catch (error) {
        if (error instanceof ShopifyConnectionError)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: shopifyProblemText(error),
          });
        throw error;
      }
    }),
});
