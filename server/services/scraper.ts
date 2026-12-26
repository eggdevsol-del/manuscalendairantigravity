/**
 * Reads a store's public product list from its web address: Shopify first, then WooCommerce. It saves
 * nothing. Who may ask for which store is decided before this is called (storeProof.ts, catalogueJobs.ts).
 */
import {
  checkProduct,
  MAX_IMPORT_PRODUCTS,
  type ImportedProduct,
} from "./catalogueImport";
import { ImportProblem } from "./importFailure";
import {
  parseStoreUrl,
  publicStoreFetch,
  STORE_USER_AGENT,
  type StoreReadBudget,
} from "./publicStoreFetch";
import { fetchStorefrontImage } from "./storefrontImage";
import { readWooStore, type StoreReading } from "./wooStore";

/** Small pages: a store with long descriptions stays under the size limit for one answer. */
const SHOPIFY_PAGE = 50;
const READ_TIME_MS = 3 * 60 * 1000;
const READ_BYTES = 60 * 1024 * 1024;

export const storeReadBudget = (): StoreReadBudget => ({
  signal: AbortSignal.timeout(READ_TIME_MS),
  bytesLeft: READ_BYTES,
});

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function jsonReader(origin: string, budget: StoreReadBudget) {
  const seen = { refused: false };
  /** Null when the store has no such page. A busy store is asked twice more before giving up. */
  const read = async (path: string): Promise<unknown | null> => {
    for (let attempt = 1; ; attempt++) {
      const response = await publicStoreFetch(`${origin}${path}`, {
        signal: AbortSignal.timeout(15000),
        budget,
        headers: { "User-Agent": STORE_USER_AGENT, Accept: "application/json" },
      });
      if (response.status === 429 || response.status >= 500) {
        if (attempt === 3) throw new ImportProblem("unavailable");
        await wait(attempt * 1000);
        continue;
      }
      if ([401, 403].includes(response.status)) seen.refused = true;
      if (!response.ok) return null;
      try {
        return JSON.parse(await response.text());
      } catch {
        return null;
      }
    }
  };
  return { read, seen };
}

type Read = (path: string) => Promise<unknown | null>;

async function readShopifyStore(
  read: Read,
  onProgress?: (productsRead: number) => void
): Promise<ImportedProduct[] | null> {
  const products = new Map<string, ImportedProduct>();
  for (let page = 1; ; page++) {
    const data = (await read(
      `/products.json?limit=${SHOPIFY_PAGE}&page=${page}`
    )) as { products?: ImportedProduct[] } | null;
    if (!Array.isArray(data?.products)) {
      if (page === 1) return null;
      // part of a catalogue is never used: products missing from it would be hidden
      throw new ImportProblem("unavailable");
    }
    for (const product of data.products)
      if (product?.id) products.set(String(product.id), product);
    if (products.size > MAX_IMPORT_PRODUCTS)
      throw new ImportProblem("too_many");
    onProgress?.(products.size);
    if (data.products.length < SHOPIFY_PAGE) return [...products.values()];
    if (page > MAX_IMPORT_PRODUCTS / SHOPIFY_PAGE)
      throw new ImportProblem("too_many");
  }
}

/** The currency the store's prices are kept in. The basket's can follow the visitor, so it comes second. */
async function shopifyCurrency(read: Read): Promise<string | null> {
  for (const path of ["/meta.json", "/cart.js"]) {
    const data = (await read(path)) as { currency?: unknown } | null;
    if (typeof data?.currency === "string" && /^[a-z]{3}$/i.test(data.currency))
      return data.currency.toUpperCase();
  }
  return null;
}

export async function readPublicStore(
  origin: string,
  options: {
    /** The supplier's currency. A store in another one, or that does not say, is refused. */
    currency?: string;
    onProgress?: (productsRead: number) => void;
  } = {}
): Promise<StoreReading> {
  const { read, seen } = jsonReader(origin, storeReadBudget());
  let failed: unknown;
  let reading: StoreReading | null = null;
  try {
    const products = await readShopifyStore(read, options.onProgress);
    if (products?.length)
      reading = {
        products,
        leftOut: [],
        currency: options.currency ? await shopifyCurrency(read) : null,
      };
  } catch (error) {
    if (!(error instanceof ImportProblem) || error.code !== "unavailable")
      throw error;
    failed = error;
  }
  // A store that failed part of the way through is not a WooCommerce shop either: this finds nothing.
  reading ??= await readWooStore(read, MAX_IMPORT_PRODUCTS, options.onProgress);
  if (!reading?.products.length) {
    if (reading?.leftOut.length) throw new ImportProblem("none_readable");
    throw failed ?? new ImportProblem(seen.refused ? "blocked" : "no_products");
  }
  if (options.currency) {
    if (!reading.currency) throw new ImportProblem("currency_unknown");
    if (reading.currency !== options.currency)
      throw new ImportProblem("currency");
  }
  return reading;
}

/** For the supplier directory, which staff fill in from a store's address. */
export async function runStoreScraper(storeUrl: string) {
  const { hostname } = parseStoreUrl(storeUrl);
  const baseUrl = `https://${hostname}`;
  const { products } = await readPublicStore(baseUrl);
  // products the directory cannot use are left out; one odd product no longer stops the rest
  const allProducts = products.flatMap(raw => {
    const checked = checkProduct(raw);
    return "product" in checked ? [checked.product] : [];
  });
  if (!allProducts.length) throw new ImportProblem("none_readable");
  const name = hostname.replace("www.", "").split(".")[0];
  return {
    allProducts,
    baseUrl,
    storeName: name.charAt(0).toUpperCase() + name.slice(1),
    logoUrl:
      (await fetchStorefrontImage(baseUrl)) ??
      allProducts.find(product => product.images?.length)?.images?.[0].src ??
      null,
  };
}
