/** Changing many of a supplier's products at once: delivery, stock still to be counted, on sale. */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  merchants,
  products,
  productVariants,
  stockAdjustments,
} from "../../drizzle/schema";
import { needsStockCount } from "./catalogueImport";
import { withDatabaseTransaction } from "./core";
import type { NotifyDb } from "./notify";
import { productSource, provenHosts } from "./storeProof";

/** Per item. Free delivery is always a choice, never what a blank means. */
export type DeliveryChoice = { priceCents: number } | { free: true };
const centsOf = (delivery: DeliveryChoice) =>
  "free" in delivery ? 0 : delivery.priceCents;
const delivers = (type: string) => type === "delivery" || type === "both";

export const NEEDS_DELIVERY = "Choose a delivery price or free delivery.";
export const NEEDS_COUNT = "Say how many you have.";
export const NEEDS_PRICE = "Set a price.";
const needsProof = (host: string) =>
  `Show that ${host} is your store first: open Add your products and import it again.`;

async function lockMerchant(db: NotifyDb, userId: string) {
  const [merchant] = await db
    .select()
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
  return merchant;
}

/**
 * For anything that puts one product on sale: refuses a product copied from a store the supplier has not
 * shown to be theirs. Products already on sale are not asked.
 */
export async function assertStoreProven(
  db: NotifyDb,
  userId: string,
  externalId: string | null
): Promise<void> {
  const host = productSource(externalId)?.host;
  if (!host) return;
  const merchant = await db.query.merchants.findFirst({
    where: eq(merchants.userId, userId),
  });
  if (!merchant || !(await provenHosts(db, merchant)).has(host))
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: needsProof(host),
    });
}

/**
 * Before a supplier's hidden products go on sale from an edit (storefront.ts): each copied one must come
 * from a store shown to be theirs, and stock the store never gave a number for must have been counted.
 * `counted` says whether this same edit gives a product stock.
 */
export async function assertImportsReady(
  db: NotifyDb,
  userId: string,
  going: readonly { id: number; externalId: string | null }[],
  counted: (productId: number) => boolean
): Promise<void> {
  const imported = going.filter(product => product.externalId);
  if (!imported.length) return;
  const byStore = new Map(
    imported.map(product => [
      productSource(product.externalId)?.host,
      product.externalId,
    ])
  );
  for (const externalId of byStore.values())
    await assertStoreProven(db, userId, externalId);
  const waiting = await needsStockCount(
    db,
    imported.map(product => product.id)
  );
  if (waiting.some(option => !counted(option.productId)))
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: NEEDS_COUNT });
}

export type ProductProblem = { id: number; title: string; reason: string };

/**
 * All the products must be the supplier's own, or nothing changes. A product that is not ready to go on
 * sale is left exactly as it was and comes back with the reason; the others are changed.
 */
export async function updateProducts(
  userId: string,
  input: {
    ids: number[];
    delivery?: DeliveryChoice;
    /** For options whose store said "in stock" without a number. Counts already known are not touched. */
    stockEach?: number;
    live?: boolean;
  }
): Promise<{ changed: number; problems: ProductProblem[] }> {
  const ids = [...new Set(input.ids)];
  return withDatabaseTransaction(async db => {
    const merchant = await lockMerchant(db, userId);
    const rows = await db
      .select()
      .from(products)
      .where(
        and(
          inArray(products.id, ids),
          eq(products.artistId, userId),
          eq(products.ownerType, "merchant")
        )
      )
      .orderBy(asc(products.id))
      .for("update");
    if (rows.length !== ids.length)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Some of those products are gone. Reload and choose again.",
      });
    const uncounted = await needsStockCount(db, ids);
    const proven = input.live ? await provenHosts(db, merchant) : new Set();
    const problems: ProductProblem[] = [];
    let changed = 0;
    for (const product of rows) {
      const waiting = uncounted.filter(item => item.productId === product.id);
      const host = productSource(product.externalId)?.host;
      // products already on sale stay on sale
      const reason =
        input.live && !product.isActive
          ? host && !proven.has(host)
            ? needsProof(host)
            : product.priceCents <= 0
              ? NEEDS_PRICE
              : waiting.length && !input.stockEach
                ? NEEDS_COUNT
                : delivers(product.fulfillmentType) &&
                    !input.delivery &&
                    product.shippingCents <= 0
                  ? NEEDS_DELIVERY
                  : undefined
          : undefined;
      if (reason) {
        problems.push({ id: product.id, title: product.title, reason });
        continue;
      }
      await db
        .update(products)
        .set({
          ...(input.delivery && delivers(product.fulfillmentType)
            ? { shippingCents: centsOf(input.delivery) }
            : {}),
          ...(input.live === undefined ? {} : { isActive: input.live ? 1 : 0 }),
          updatedAt: new Date(),
        })
        .where(eq(products.id, product.id));
      changed++;
      if (!input.stockEach) continue;
      for (const { variantId } of waiting) {
        await db
          .update(productVariants)
          .set({ inventoryCount: input.stockEach })
          .where(eq(productVariants.id, variantId));
        await db.insert(stockAdjustments).values({
          productId: product.id,
          variantId,
          adjustment: input.stockEach,
          reason: "Counted by the supplier",
          referenceType: "manual",
          adjustedBy: userId,
        });
      }
    }
    return { changed, problems };
  });
}
