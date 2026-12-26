/**
 * Puts a store's products into a supplier's Tattoi catalogue. It makes no network calls and saves in short
 * transactions, so a big catalogue never holds the database for long.
 *
 * What a repeat import may change: name, description, category and photo. Prices, stock, delivery and
 * whether a product is published are the supplier's own and stay as they are. New products start hidden.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  merchants,
  products,
  productVariants,
  stockAdjustments,
} from "../../drizzle/schema";
import { plainLine } from "../../shared/plainText";
import { withDatabaseTransaction } from "./core";
import { ImportProblem } from "./importFailure";
import type { NotifyDb } from "./notify";
import { storeHost } from "./publicStoreFetch";
import { productSource } from "./storeProof";
import {
  translateShopifyToTattoi,
  type ScrapedProduct,
} from "../utils/shopifyTranslator";

export const MAX_IMPORT_PRODUCTS = 2500;
export const MAX_PRODUCT_OPTIONS = 250;
const SAVE_AT_ONCE = 50;

export type ImportedProduct = ScrapedProduct & {
  id: string | number;
  variants?: (NonNullable<ScrapedProduct["variants"]>[number] & {
    id: string | number;
  })[];
};
export type SkippedProduct = { title: string; reason: string };
export type ImportSummary = {
  created: number;
  updated: number;
  hidden: number;
  /** New options the store says are in stock without saying how many. */
  needCount: number;
  skipped: SkippedProduct[];
};

/** Marks an option whose store only said "in stock". See needsStockCount. */
export const UNKNOWN_STOCK_REASON = "In stock at the store, count not given";
export const NOT_SOLD_REASON = "No longer sold in the store";

const SKIP = {
  identity: "The store gave no product number for it.",
  repeat: "The store listed it twice.",
  options: `It has more than ${MAX_PRODUCT_OPTIONS} options.`,
  noOptions: "The store gave no price or options for it.",
  price: "It has no price Tattoi can use.",
  optionPrice: "This option has no price Tattoi can use.",
};

/**
 * One product made safe to save, or why it is left out. A bad product never stops the others.
 * `unpriced` are options the store still lists but gives no usable price for.
 */
export function checkProduct(
  raw: ImportedProduct
):
  | { product: ImportedProduct; unpriced: { id: string; title: string }[] }
  | { reason: string } {
  if (!raw?.id || String(raw.id).length > 100) return { reason: SKIP.identity };
  if (!Array.isArray(raw.variants) || !raw.variants.length)
    return { reason: SKIP.noOptions };
  if (raw.variants.length > MAX_PRODUCT_OPTIONS)
    return { reason: SKIP.options };
  const seen = new Set<string>();
  const options = [];
  const unpriced = new Map<string, string>();
  for (const option of raw.variants) {
    const id = option?.id ? String(option.id) : "";
    const price = Number(option?.price);
    if (!id || id.length > 255 || seen.has(id)) continue;
    // "0.00" is how a store says an option has no price; Tattoi cannot sell it
    if (!Number.isFinite(price) || Math.round(price * 100) <= 0 || price > 1_000_000) {
      unpriced.set(id, plainLine(option.title) || "Option");
      continue;
    }
    seen.add(id);
    const count = option.inventory_quantity;
    options.push({
      ...option,
      price: String(option.price),
      inventory_quantity:
        typeof count === "number" && Number.isFinite(count) ? count : undefined,
    });
  }
  return options.length
    ? {
        product: { ...raw, variants: options },
        unpriced: [...unpriced]
          .filter(([id]) => !seen.has(id))
          .map(([id, title]) => ({ id, title })),
      }
    : { reason: SKIP.price };
}

const stockUnknown = (option: {
  inventory_quantity?: number;
  available?: boolean;
}) => option.inventory_quantity === undefined && option.available === true;

type Existing = typeof products.$inferSelect & {
  variants: (typeof productVariants.$inferSelect)[];
};

/**
 * The same product, imported before. A Shopify store has two names, its own address and its myshopify.com
 * one, and both give the same long product and option numbers, so a product read through one is found again
 * through the other. Short numbers (WooCommerce) are only compared within one store.
 */
function findExisting(
  existing: Existing[],
  host: string,
  product: ImportedProduct
): Existing | undefined {
  const id = String(product.id);
  const same = existing.filter(item => productSource(item.externalId)?.id === id);
  const optionIds = new Set(product.variants!.map(option => String(option.id)));
  return (
    same.find(item => item.externalId === `store:${host}:${id}`) ??
    same.find(item => productSource(item.externalId)!.host === host) ??
    (/^\d{8,}$/.test(id)
      ? same.find(item =>
          item.variants.some(
            option =>
              option.externalId !== id && optionIds.has(option.externalId || "")
          )
        )
      : undefined)
  );
}

export async function importCatalogue(
  merchantId: number,
  userId: string,
  sourceHost: string,
  incoming: ImportedProduct[],
  options: {
    /** Products the reader already left out. Their ids are kept from being hidden as missing. */
    leftOut?: (SkippedProduct & { id?: string | number })[];
    /** Other names of this same store, found by an earlier import that may have been cut off. */
    linkedHosts?: string[];
    /**
     * Called inside a save that renames products from another name of this store, with that name. Keep it:
     * once they are renamed, nothing else says the two are one store.
     */
    onLinked?: (db: NotifyDb, hosts: string[]) => Promise<void>;
    /** Called inside each save, with the merchant's row locked and nothing written yet. Throw to stop. */
    onSave?: (db: NotifyDb, done: number, total: number) => Promise<void>;
  } = {}
): Promise<ImportSummary> {
  if (incoming.length > MAX_IMPORT_PRODUCTS)
    throw new ImportProblem("too_many");
  const host = storeHost(sourceHost);
  if (host.length > 200) throw new ImportProblem("address");
  const prefix = `store:${host}:`;
  const summary: ImportSummary = {
    created: 0,
    updated: 0,
    hidden: 0,
    needCount: 0,
    skipped: (options.leftOut || []).map(({ title, reason }) => ({
      title,
      reason,
    })),
  };
  // Everything the store still lists, readable or not. Only products missing from it are hidden.
  const listed = new Set((options.leftOut || []).map(item => String(item.id)));
  const ready = new Map<string, ImportedProduct>();
  const unpriced = new Map<string, string[]>();
  for (const raw of incoming) {
    const checked = checkProduct(raw);
    const id = String(raw?.id);
    if (raw?.id) listed.add(id);
    const reason =
      "reason" in checked
        ? checked.reason
        : ready.has(id)
          ? SKIP.repeat
          : undefined;
    if (reason)
      summary.skipped.push({
        title: plainLine(raw?.title) || "Untitled product",
        reason,
      });
    else if ("product" in checked) {
      ready.set(id, checked.product);
      unpriced.set(
        id,
        checked.unpriced.map(option => option.id)
      );
      for (const option of checked.unpriced)
        summary.skipped.push({
          title: `${plainLine(raw.title) || "Untitled product"}, ${option.title}`,
          reason: SKIP.optionPrice,
        });
    }
  }
  if (!ready.size) throw new ImportProblem("none_readable");

  const all = [...ready.values()];
  const kept = new Set<number>();
  const sameStore = new Set([host, ...(options.linkedHosts || [])]);
  for (let at = 0; at < all.length; at += SAVE_AT_ONCE) {
    const batch = all.slice(at, at + SAVE_AT_ONCE);
    const saved = await withDatabaseTransaction(async db => {
      const { merchant, existing } = await openCatalogue(
        db,
        merchantId,
        userId,
        batch.map(raw => String(raw.id))
      );
      await options.onSave?.(db, at, all.length);
      const connected = merchant.shopifyDomain
        ? storeHost(merchant.shopifyDomain)
        : null;
      const counts = { created: 0, updated: 0, needCount: 0 };
      const ids: number[] = [];
      const hosts: string[] = [];
      for (const raw of batch) {
        const old = findExisting(existing, host, raw);
        const oldHost = productSource(old?.externalId ?? null)?.host;
        // Connecting Shopify reads the whole store, so it also speaks for products read by address. Not the
        // other way round: a public address may leave some out.
        if (oldHost && host === connected) hosts.push(oldHost);
        // A connected store keeps its own name on products, so its stock sync still finds them.
        const externalId =
          oldHost && oldHost === connected && oldHost !== host
            ? `store:${oldHost}:${raw.id}`
            : prefix + String(raw.id);
        const result = await saveProduct(
          db,
          userId,
          externalId,
          raw,
          old,
          unpriced.get(String(raw.id))
        );
        ids.push(result.id);
        counts.needCount += result.needCount;
        if (old) counts.updated++;
        else counts.created++;
      }
      const linked = [...new Set(hosts)].filter(name => !sameStore.has(name));
      if (linked.length) await options.onLinked?.(db, linked);
      return { ...counts, ids, hosts };
    });
    summary.created += saved.created;
    summary.updated += saved.updated;
    summary.needCount += saved.needCount;
    saved.ids.forEach(id => kept.add(id));
    saved.hosts.forEach(name => sameStore.add(name));
  }

  // Last, once every product is saved: hide what the store no longer lists. Nothing is deleted, because
  // past orders point at it.
  summary.hidden = await withDatabaseTransaction(async db => {
    const { existing } = await openCatalogue(db, merchantId, userId);
    await options.onSave?.(db, all.length, all.length);
    const gone = existing.filter(item => {
      const source = productSource(item.externalId);
      return (
        !!item.isActive &&
        !!source &&
        sameStore.has(source.host) &&
        !listed.has(source.id) &&
        !kept.has(item.id)
      );
    });
    if (gone.length)
      await db
        .update(products)
        .set({ isActive: 0, updatedAt: new Date() })
        .where(
          inArray(
            products.id,
            gone.map(item => item.id)
          )
        );
    return gone.length;
  });
  return summary;
}

async function openCatalogue(
  db: NotifyDb,
  merchantId: number,
  userId: string,
  /** Only products with these store numbers, with their options. Otherwise all of them, without. */
  storeIds?: string[]
) {
  const [merchant] = await db
    .select()
    .from(merchants)
    .where(and(eq(merchants.id, merchantId), eq(merchants.userId, userId)))
    .for("update");
  if (!merchant) throw new ImportProblem("stopped");
  const rows = await db
    .select()
    .from(products)
    .where(
      and(
        eq(products.artistId, userId),
        eq(products.ownerType, "merchant"),
        storeIds &&
          inArray(
            sql`SUBSTRING_INDEX(${products.externalId}, ':', -1)`,
            storeIds
          )
      )
    );
  const options =
    storeIds && rows.length
      ? await db
          .select()
          .from(productVariants)
          .where(
            inArray(
              productVariants.productId,
              rows.map(row => row.id)
            )
          )
      : [];
  const existing: Existing[] = rows.map(row => ({
    ...row,
    variants: options.filter(option => option.productId === row.id),
  }));
  return { merchant, existing };
}

async function saveProduct(
  db: NotifyDb,
  userId: string,
  externalId: string,
  raw: ImportedProduct,
  old: Existing | undefined,
  /** Options the store lists without a price. Saved ones stay as they are. */
  unpriced: string[] = []
): Promise<{ id: number; needCount: number }> {
  const { masterProduct, variantsToInsert } = translateShopifyToTattoi(
    raw,
    userId
  );
  let productId: number;
  if (old) {
    productId = old.id;
    await db
      .update(products)
      .set({
        externalId,
        title: masterProduct.title,
        description: masterProduct.description,
        category: masterProduct.category,
        imageUrl: masterProduct.imageUrl ?? old.imageUrl,
        updatedAt: new Date(),
      })
      .where(eq(products.id, productId));
  } else {
    const [row] = await db.insert(products).values({
      ...masterProduct,
      externalId,
      fulfillmentType: "delivery",
      inventoryCount: variantsToInsert.reduce(
        (sum, option) => sum + option.inventoryCount,
        0
      ),
    });
    productId = row.insertId;
  }
  let needCount = 0;
  const optionIds = new Set<string>(unpriced);
  for (const [index, option] of raw.variants!.entries()) {
    const optionId = String(option.id);
    optionIds.add(optionId);
    const values = variantsToInsert[index];
    const before = old?.variants.find(item => item.externalId === optionId);
    if (before) {
      await db
        .update(productVariants)
        .set({ name: values.name, sku: values.sku })
        .where(eq(productVariants.id, before.id));
      continue;
    }
    const [row] = await db
      .insert(productVariants)
      .values({ ...values, externalId: optionId, productId });
    if (stockUnknown(option)) {
      needCount++;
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
  // An option the store no longer has cannot be sold. It stays for past orders.
  for (const item of old?.variants || []) {
    if (!item.externalId || optionIds.has(item.externalId)) continue;
    const [now] = await db
      .select({ count: productVariants.inventoryCount })
      .from(productVariants)
      .where(eq(productVariants.id, item.id))
      .for("update");
    if (!now?.count) continue;
    await db
      .update(productVariants)
      .set({ inventoryCount: 0 })
      .where(eq(productVariants.id, item.id));
    await db.insert(stockAdjustments).values({
      productId,
      variantId: item.id,
      adjustment: -now.count,
      reason: NOT_SOLD_REASON,
      referenceType: "correction",
      adjustedBy: "store-import",
    });
  }
  return { id: productId, needCount };
}

/**
 * Of these products' options, the ones the store called "in stock" without a number and nobody has counted
 * since. They hold 0 and cannot go on sale until the supplier says how many.
 */
export async function needsStockCount(
  db: NotifyDb,
  productIds: number[]
): Promise<{ productId: number; variantId: number }[]> {
  if (!productIds.length) return [];
  const rows = await db
    .select({
      productId: productVariants.productId,
      variantId: productVariants.id,
    })
    .from(productVariants)
    .innerJoin(
      stockAdjustments,
      eq(stockAdjustments.variantId, productVariants.id)
    )
    .where(
      and(
        inArray(productVariants.productId, productIds),
        eq(productVariants.inventoryCount, 0)
      )
    )
    .groupBy(productVariants.id, productVariants.productId)
    .having(
      sql`SUM(${stockAdjustments.reason} = ${UNKNOWN_STOCK_REASON}) > 0 AND SUM(${stockAdjustments.reason} <> ${UNKNOWN_STOCK_REASON} OR ${stockAdjustments.reason} IS NULL) = 0`
    );
  return rows;
}
