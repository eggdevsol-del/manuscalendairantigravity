/** Reads a connected supplier's active products and their stock from Shopify. */
import type { ImportedProduct } from "./catalogueImport";
import { ImportProblem } from "./importFailure";
import {
  withShopifyAccess,
  type ShopifyAccess,
  type ShopifyMerchant,
} from "./shopifyAccess";
import { ShopifyQueryTooLargeError, shopifyGraphql } from "./shopifyGraphql";

const MAX_PRODUCTS = 2500;
/** Kept small: Shopify limits what one query may ask for, options included. Halved if it still refuses. */
const PRODUCTS_PER_PAGE = 20;
const VARIANTS_WITH_PRODUCT = 20;
const VARIANTS_PER_PAGE = 100;
const COUNTS_PER_READ = 200;

const VARIANT_FIELDS =
  "id title price sku availableForSale inventoryQuantity inventoryPolicy inventoryItem { tracked }";
const PRODUCTS_QUERY = `query TattoiProducts($first: Int!, $after: String) { products(first: $first, after: $after, query: "status:active") { nodes { id title descriptionHtml productType featuredMedia { preview { image { url } } } variants(first: ${VARIANTS_WITH_PRODUCT}) { nodes { ${VARIANT_FIELDS} } pageInfo { hasNextPage endCursor } } } pageInfo { hasNextPage endCursor } } }`;
const VARIANTS_QUERY = `query TattoiVariants($id: ID!, $after: String) { product(id: $id) { variants(first: ${VARIANTS_PER_PAGE}, after: $after) { nodes { ${VARIANT_FIELDS} } pageInfo { hasNextPage endCursor } } } }`;
const COUNTS_QUERY =
  "query TattoiStock($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id inventoryQuantity inventoryPolicy inventoryItem { tracked } } } }";

const plainId = (gid: unknown): string => {
  const id = /^gid:\/\/shopify\/\w+\/(\d+)$/.exec(String(gid))?.[1];
  if (!id) throw new Error("Shopify returned an invalid catalogue response.");
  return id;
};

/**
 * How many can be sold, when Shopify really limits it: stock is tracked and the option stops selling at
 * zero. Null when there is no such limit. Shopify counts go below zero after overselling.
 */
export function exactCount(variant: any): number | null {
  if (
    variant?.inventoryItem?.tracked !== true ||
    variant.inventoryPolicy !== "DENY" ||
    !Number.isSafeInteger(variant.inventoryQuantity)
  )
    return null;
  return Math.max(0, variant.inventoryQuantity);
}

/** The cursor for the next page, or null at the end. A page that cannot be followed is an error. */
function nextCursor(connection: any, previous: string | null): string | null {
  if (!Array.isArray(connection?.nodes) || !connection.pageInfo)
    throw new Error("Shopify returned an invalid catalogue response.");
  if (!connection.pageInfo.hasNextPage) return null;
  const cursor = connection.pageInfo.endCursor;
  if (!cursor || cursor === previous)
    throw new Error("Shopify returned invalid pagination.");
  return cursor;
}

/** A page of products, asking for fewer when Shopify says that is too much. */
async function readPage(
  access: ShopifyAccess,
  size: { first: number },
  after: string | null
): Promise<any> {
  for (;;) {
    try {
      const data = await shopifyGraphql(access, PRODUCTS_QUERY, {
        first: size.first,
        after,
      });
      return data.products;
    } catch (error) {
      if (!(error instanceof ShopifyQueryTooLargeError) || size.first === 1)
        throw error;
      size.first = Math.floor(size.first / 2);
    }
  }
}

/** Every option of a product, reading on when there are more than came with it. */
async function readVariants(access: ShopifyAccess, node: any): Promise<any[]> {
  let after = nextCursor(node.variants, null);
  const variants: any[] = [...node.variants.nodes];
  while (after) {
    const data = await shopifyGraphql(access, VARIANTS_QUERY, {
      id: node.id,
      after,
    });
    const connection = data.product?.variants;
    after = nextCursor(connection, after);
    variants.push(...connection.nodes);
  }
  return variants;
}

function toImported(node: any, variants: any[]): ImportedProduct {
  const image = node.featuredMedia?.preview?.image?.url;
  return {
    id: plainId(node.id),
    title: node.title,
    body_html: node.descriptionHtml || "",
    product_type: node.productType || "",
    images: image ? [{ src: image }] : [],
    variants: variants.map(variant => {
      const count = exactCount(variant);
      return {
        id: plainId(variant.id),
        title: variant.title,
        price: String(variant.price),
        sku: variant.sku || "",
        // no count means no limit in Shopify, so only "available or not" is passed on
        ...(count === null ? {} : { inventory_quantity: count }),
        available: variant.availableForSale === true,
      };
    }),
  };
}

/** The same read with access already in hand. Prefer readShopifyCatalogue, which renews a token. */
export async function readShopifyCatalogueWith(
  access: ShopifyAccess,
  onProgress?: (productsRead: number) => void
): Promise<ImportedProduct[]> {
  const products: ImportedProduct[] = [];
  const size = { first: PRODUCTS_PER_PAGE };
  let after: string | null = null;
  do {
    const page = await readPage(access, size, after);
    after = nextCursor(page, after);
    if (products.length + page.nodes.length > MAX_PRODUCTS)
      throw new ImportProblem("too_many");
    for (const node of page.nodes)
      products.push(toImported(node, await readVariants(access, node)));
    onProgress?.(products.length);
  } while (after);
  return products;
}

/**
 * Every active product with all its options, or an error: never part of a catalogue, because products
 * missing from a full read are hidden. Ids are Shopify's plain numbers as text, not gid:// addresses, so
 * products imported before keep matching. It makes network calls, so call it with no transaction open.
 */
export const readShopifyCatalogue = (
  merchant: ShopifyMerchant,
  options: { onProgress?: (productsRead: number) => void } = {}
): Promise<ImportedProduct[]> =>
  withShopifyAccess(merchant, access =>
    readShopifyCatalogueWith(access, options.onProgress)
  );

/**
 * Shopify's count for each option that has an exact one, by plain id. Options that are untracked, keep
 * selling at zero or no longer exist are left out.
 */
export async function readShopifyCounts(
  access: ShopifyAccess,
  variantIds: string[]
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (let i = 0; i < variantIds.length; i += COUNTS_PER_READ) {
    const ids = variantIds
      .slice(i, i + COUNTS_PER_READ)
      .map(id => `gid://shopify/ProductVariant/${id}`);
    const data = await shopifyGraphql(access, COUNTS_QUERY, { ids });
    if (!Array.isArray(data.nodes))
      throw new Error("Shopify returned an invalid stock response.");
    for (const node of data.nodes) {
      const count = node?.id ? exactCount(node) : null;
      if (count !== null) counts.set(plainId(node.id), count);
    }
  }
  return counts;
}
