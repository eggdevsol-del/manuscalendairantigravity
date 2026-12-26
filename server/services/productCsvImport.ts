/** Saves products from a supplier's file. The browser reads the file (shared/productImport.ts). */
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import {
  merchants,
  products,
  productVariants,
  stockAdjustments,
} from "../../drizzle/schema";
import { nameKey, type FileProduct } from "../../shared/productImport";
import { UNKNOWN_STOCK_REASON } from "./catalogueImport";
import { withDatabaseTransaction } from "./core";
import type { NotifyDb } from "./notify";

export type FileResult = {
  key: string;
  title: string;
  /** "exists": the supplier already has one with this name from somewhere else, so it is left alone. */
  status: "new" | "update" | "exists";
};
const sourceId = (key: string) => `csv:${key}`;

/**
 * New products start hidden. A product from an earlier file is changed to match this one: name, words,
 * photo and prices always; stock only when asked, because some may have sold on Tattoi since the file was
 * made. Options that are not in the file are left as they are. A dry run changes nothing.
 */
export async function importProductFile(
  userId: string,
  incoming: FileProduct[],
  options: { dryRun: boolean; replaceStock: boolean }
): Promise<FileResult[]> {
  const keys = incoming.map(product => product.key);
  if (new Set(keys).size !== keys.length)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A product is in the file twice.",
    });
  return withDatabaseTransaction(async db => {
    const [merchant] = await db
      .select({ id: merchants.id, status: merchants.status })
      .from(merchants)
      .where(eq(merchants.userId, userId))
      .for("update");
    if (!merchant)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Supplier account not found.",
      });
    if (merchant.status === "suspended")
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "This store is suspended.",
      });
    const existing = await db
      .select({
        id: products.id,
        title: products.title,
        externalId: products.externalId,
      })
      .from(products)
      .where(
        and(eq(products.artistId, userId), eq(products.ownerType, "merchant"))
      );
    const bySource = new Map(existing.map(item => [item.externalId, item]));
    const names = new Set(existing.map(item => nameKey(item.title)));
    const results: FileResult[] = [];
    for (const product of incoming) {
      const old = bySource.get(sourceId(product.key));
      const status = old
        ? "update"
        : names.has(nameKey(product.title))
          ? "exists"
          : "new";
      results.push({ key: product.key, title: product.title, status });
      if (options.dryRun || status === "exists") continue;
      await saveFileProduct(db, userId, product, old?.id, options.replaceStock);
    }
    return results;
  });
}

async function saveFileProduct(
  db: NotifyDb,
  userId: string,
  product: FileProduct,
  oldId: number | undefined,
  replaceStock: boolean
) {
  const lowest = Math.min(...product.options.map(option => option.priceCents));
  const words = {
    title: product.title,
    description: product.description,
    category: product.category,
  };
  let productId = oldId;
  let before: (typeof productVariants.$inferSelect)[] = [];
  if (productId) {
    await db
      .update(products)
      .set({
        ...words,
        priceCents: lowest,
        ...(product.imageUrl ? { imageUrl: product.imageUrl } : {}),
        // none in the file, or 0, says nothing about delivery: keep what the supplier chose here
        ...(product.shippingCents
          ? { shippingCents: product.shippingCents }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(products.id, productId));
    before = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, productId))
      .for("update");
  } else {
    const [row] = await db.insert(products).values({
      ...words,
      artistId: userId,
      ownerType: "merchant",
      externalId: sourceId(product.key),
      imageUrl: product.imageUrl,
      priceCents: lowest,
      shippingCents: product.shippingCents ?? 0,
      hasVariants: 1,
      isActive: 0,
      fulfillmentType: "delivery",
      inventoryCount: product.options.reduce(
        (sum, option) => sum + (option.stock ?? 0),
        0
      ),
    });
    productId = row.insertId;
  }
  for (const option of product.options) {
    const old = before.find(item => item.externalId === option.key);
    if (old) {
      const stock =
        replaceStock && option.stock !== null
          ? option.stock
          : old.inventoryCount;
      await db
        .update(productVariants)
        .set({
          name: option.name,
          priceCents: option.priceCents,
          sku: option.sku || null,
          inventoryCount: stock,
        })
        .where(eq(productVariants.id, old.id));
      if (stock !== old.inventoryCount)
        await db.insert(stockAdjustments).values({
          productId,
          variantId: old.id,
          adjustment: stock - old.inventoryCount,
          reason: "Set from a product file",
          referenceType: "manual",
          adjustedBy: userId,
        });
      continue;
    }
    const [row] = await db.insert(productVariants).values({
      productId,
      externalId: option.key,
      name: option.name,
      priceCents: option.priceCents,
      sku: option.sku || null,
      inventoryCount: option.stock ?? 0,
    });
    if (option.stock === null)
      await db.insert(stockAdjustments).values({
        productId,
        variantId: row.insertId,
        adjustment: 0,
        reason: UNKNOWN_STOCK_REASON,
        referenceType: "correction",
        adjustedBy: "store-import",
      });
  }
}
