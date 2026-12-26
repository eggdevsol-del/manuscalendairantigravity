/**
 * Keeps Tattoi's stock from running above Shopify's. It may only lower a count by itself: raising one is
 * the supplier's own choice (takeShopifyCounts).
 *
 * Tattoi's orders are not in Shopify until the supplier enters them there, so the two counts are never
 * added or subtracted. The smaller one wins, which cannot take the same sale off twice.
 */
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  merchants,
  notificationOutbox,
  orderItems,
  orders,
  products,
  productVariants,
  stockAdjustments,
} from "../../drizzle/schema";
import { eventsRunElsewhere, queueCatalogueJob } from "./catalogueJobs";
import { getDb, withDatabaseTransaction } from "./core";
import type { SchedulerStep } from "./scheduler";
import {
  hasShopifyConnection,
  ShopifyConnectionError,
  withShopifyAccess,
  type ShopifyMerchant,
} from "./shopifyAccess";
import { sanitizeShopDomain } from "./shopifyAdminApi";
import { readShopifyCounts } from "./shopifyCatalogue";
import {
  clearShopifyRefusal,
  tellShopifyRefused,
} from "./shopifyConnectionState";

/** The smaller count, never more than Tattoi has now. */
export const loweredStock = (tattoi: number, shopify: number): number =>
  Math.min(tattoi, Math.max(0, shopify));

type LinkedVariant = { id: number; productId: number; externalId: string };

/** This supplier's options that came from the connected store, grouped by product. */
async function linkedVariants(
  merchant: ShopifyMerchant,
  productId?: number
): Promise<Map<number, LinkedVariant[]>> {
  const db = await getDb();
  if (!db) throw new Error("Database connection failed");
  const prefix = `store:${sanitizeShopDomain(merchant.shopifyDomain!).toLowerCase()}:`;
  const rows = await db
    .select({
      id: productVariants.id,
      productId: productVariants.productId,
      externalId: productVariants.externalId,
      source: products.externalId,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        eq(products.artistId, merchant.userId),
        eq(products.ownerType, "merchant"),
        isNotNull(productVariants.externalId),
        productId ? eq(products.id, productId) : undefined
      )
    );
  const byProduct = new Map<number, LinkedVariant[]>();
  for (const row of rows) {
    if (!row.source?.startsWith(prefix) || !/^\d+$/.test(row.externalId || ""))
      continue;
    byProduct.set(row.productId, [
      ...(byProduct.get(row.productId) ?? []),
      { id: row.id, productId: row.productId, externalId: row.externalId! },
    ]);
  }
  return byProduct;
}

/**
 * Sets each option's count with the product and its options locked, in the order a catalogue edit locks
 * them. `decide` gets the count as it is under the lock. Says how many options changed.
 */
async function applyCounts(
  merchant: ShopifyMerchant,
  byProduct: Map<number, LinkedVariant[]>,
  counts: Map<string, number>,
  reason: string,
  decide: (now: number, shopify: number, held: number) => number,
  readHeld?: (db: any, variantIds: number[]) => Promise<Map<number, number>>
): Promise<number> {
  let changed = 0;
  for (const [productId, variants] of byProduct) {
    const known = variants.filter(v => counts.has(v.externalId));
    if (!known.length) continue;
    changed += await withDatabaseTransaction(async db => {
      const [product] = await db
        .select({ id: products.id })
        .from(products)
        .where(
          and(
            eq(products.id, productId),
            eq(products.artistId, merchant.userId)
          )
        )
        .for("update");
      if (!product) return 0;
      const ids = known.map(v => v.id);
      const rows = await db
        .select({
          id: productVariants.id,
          externalId: productVariants.externalId,
          inventoryCount: productVariants.inventoryCount,
        })
        .from(productVariants)
        .where(
          and(
            eq(productVariants.productId, productId),
            inArray(productVariants.id, ids)
          )
        )
        .orderBy(asc(productVariants.id))
        .for("update");
      const held = readHeld ? await readHeld(db, ids) : new Map();
      let here = 0;
      for (const row of rows) {
        const shopify = counts.get(row.externalId || "");
        if (shopify === undefined) continue;
        const next = decide(row.inventoryCount, shopify, held.get(row.id) ?? 0);
        if (next === row.inventoryCount) continue;
        await db
          .update(productVariants)
          .set({ inventoryCount: next })
          .where(eq(productVariants.id, row.id));
        await db.insert(stockAdjustments).values({
          productId,
          variantId: row.id,
          adjustment: next - row.inventoryCount,
          reason,
          referenceType: "correction",
          adjustedBy: merchant.userId,
        });
        here++;
      }
      return here;
    });
  }
  return changed;
}

async function connectedMerchant(merchantId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database connection failed");
  return db.query.merchants.findFirst({ where: eq(merchants.id, merchantId) });
}

/** One read of Shopify's counts for these options. */
const readCounts = (
  merchant: ShopifyMerchant,
  byProduct: Map<number, LinkedVariant[]>
) =>
  withShopifyAccess(merchant, access =>
    readShopifyCounts(
      access,
      [...byProduct.values()].flat().map(v => v.externalId)
    )
  );

/**
 * One supplier's sync, run by the catalogue job runner with no transaction open. When Shopify refuses
 * the connection the supplier is told once and the job is finished; when Shopify does not answer it
 * throws, to be tried again.
 */
export async function syncShopifyStock(
  merchantId: number
): Promise<{ lowered: number }> {
  const merchant = await connectedMerchant(merchantId);
  if (!merchant || !hasShopifyConnection(merchant)) return { lowered: 0 };
  const byProduct = await linkedVariants(merchant);
  if (!byProduct.size) return { lowered: 0 };
  let counts: Map<string, number>;
  try {
    counts = await readCounts(merchant, byProduct);
  } catch (error) {
    if (!(error instanceof ShopifyConnectionError)) throw error;
    if (error.problem === "unavailable") throw error;
    if (error.problem === "rejected") await tellShopifyRefused(merchant.id);
    // "locked" is our own setting to fix, so the supplier is not told
    if (error.problem === "locked")
      console.error(
        `[Shopify] The saved connection for supplier ${merchant.id} cannot be opened. Check STORE_CREDENTIALS_KEY.`
      );
    return { lowered: 0 };
  }
  await clearShopifyRefusal(merchant.id);
  const lowered = await applyCounts(
    merchant,
    byProduct,
    counts,
    "Lowered to match Shopify",
    loweredStock
  );
  return { lowered };
}

/** Units in checkouts still open and, unless they are already in Shopify, in paid orders not yet sent. */
async function heldUnits(
  db: any,
  variantIds: number[],
  includePaid: boolean
): Promise<Map<number, number>> {
  const rows: { variantId: number | null; units: unknown }[] = await db
    .select({
      variantId: orderItems.variantId,
      units: sql`SUM(${orderItems.quantity})`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(
      and(
        inArray(orderItems.variantId, variantIds),
        inArray(orders.status, includePaid ? ["pending", "paid"] : ["pending"])
      )
    )
    .groupBy(orderItems.variantId);
  return new Map(rows.map(row => [Number(row.variantId), Number(row.units)]));
}

/**
 * The supplier's own choice to take Shopify's counts, up as well as down. Units in open checkouts stay
 * held, and so do paid orders not yet sent unless the supplier says they are already in Shopify.
 * Throws ShopifyConnectionError.
 */
export async function takeShopifyCounts(
  merchant: ShopifyMerchant,
  options: { productId?: number; ordersEntered: boolean }
): Promise<{ changed: number; checked: number }> {
  const byProduct = await linkedVariants(merchant, options.productId);
  if (!byProduct.size) return { changed: 0, checked: 0 };
  const counts = await readCounts(merchant, byProduct);
  const changed = await applyCounts(
    merchant,
    byProduct,
    counts,
    "Set to Shopify's count",
    (_now, shopify, held) => Math.max(0, shopify - held),
    (db, ids) => heldUnits(db, ids, !options.ordersEntered)
  );
  return { changed, checked: counts.size };
}

/**
 * Queues a "shopify_stock_sync" job for each connected supplier. It does not call Shopify itself: the
 * steps share one tick. Nothing is queued until the catalogue job runner is on, because the outbox
 * worker does not know this kind of job.
 */
export const shopifyStockSyncStep: SchedulerStep = {
  name: "shopify stock sync",
  everyMinutes: 15,
  run: async () => {
    if (!eventsRunElsewhere().includes("shopify_stock_sync")) return 0;
    const db = await getDb();
    if (!db) return 0;
    // yesterday's finished checks have nothing left to say
    await db
      .delete(notificationOutbox)
      .where(
        and(
          eq(notificationOutbox.eventType, "shopify_stock_sync"),
          inArray(notificationOutbox.status, ["sent", "failed"]),
          sql`${notificationOutbox.createdAt} < NOW() - INTERVAL 1 DAY`
        )
      );
    const connected = await db
      .select({ id: merchants.id, status: merchants.status })
      .from(merchants)
      .where(
        and(
          isNotNull(merchants.shopifyDomain),
          isNotNull(merchants.shopifyToken)
        )
      );
    let queued = 0;
    for (const { id, status } of connected) {
      if (status === "suspended") continue;
      const job = await withDatabaseTransaction(async tx => {
        await tx
          .select({ id: merchants.id })
          .from(merchants)
          .where(eq(merchants.id, id))
          .for("update");
        return queueCatalogueJob(tx, {
          eventType: "shopify_stock_sync",
          merchantId: id,
        });
      });
      if (!job.alreadyQueued) queued++;
    }
    return queued;
  },
};
