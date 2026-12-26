/** A supplier's products coming in: their store's address or a file; then on sale. */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { products } from "../../drizzle/schema";
import { FILE_BATCH, fileProductSchema } from "../../shared/productImport";
import { merchantProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import { updateProducts } from "../services/catalogueEdits";
import { needsStockCount } from "../services/catalogueImport";
import { importProductFile } from "../services/productCsvImport";
import {
  requestStoreImport,
  storeProofSteps,
} from "../services/storeImportRequest";

const storeUrl = z.string().trim().min(1).max(2048);
const delivery = z.union([
  z
    .object({ priceCents: z.number().int().positive().max(10_000_000) })
    .strict(),
  z.object({ free: z.literal(true) }).strict(),
]);

export const catalogueRouter = router({
  /** The code that shows a store is theirs. It reads nothing from the store. */
  storeProofSteps: merchantProcedure
    .input(z.object({ storeUrl }))
    .mutation(({ ctx, input }) => storeProofSteps(ctx.user.id, input.storeUrl)),

  /** Checks the code, then queues the import. Progress is in merchantAuth.getSyncStatus. */
  importStore: merchantProcedure
    .input(z.object({ storeUrl, confirmsRights: z.literal(true) }))
    .mutation(({ ctx, input }) => requestStoreImport(ctx.user.id, input)),

  /** Products from a file, already read in the browser. A dry run says what would happen. */
  importFile: merchantProcedure
    .input(
      z.object({
        products: z.array(fileProductSchema).min(1).max(FILE_BATCH),
        confirmsRights: z.literal(true),
        dryRun: z.boolean(),
        replaceStock: z.boolean(),
      })
    )
    .mutation(({ ctx, input }) =>
      importProductFile(ctx.user.id, input.products, input)
    ),

  /** Delivery, stock still to be counted, and whether they are on sale, for many products at once. */
  updateProducts: merchantProcedure
    .input(
      z.object({
        ids: z.array(z.number().int().positive()).min(1).max(500),
        delivery: delivery.optional(),
        stockEach: z.number().int().min(1).max(1_000_000).optional(),
        live: z.boolean().optional(),
      })
    )
    .mutation(({ ctx, input }) => updateProducts(ctx.user.id, input)),

  /** Products whose store said "in stock" without saying how many. */
  needsCount: merchantProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database connection failed");
    const mine = await db
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.artistId, ctx.user.id),
          eq(products.ownerType, "merchant")
        )
      );
    const rows = await needsStockCount(
      db,
      mine.map(product => product.id)
    );
    return [...new Set(rows.map(row => row.productId))];
  }),
});
