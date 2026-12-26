/** Reads a WooCommerce shop's public product list (its Store API), options included. */
import { decodeEntities, plainLine } from "../../shared/plainText";
import type { ImportedProduct, SkippedProduct } from "./catalogueImport";
import { ImportProblem } from "./importFailure";

/** Fetches JSON from the store. Null when the store has no such page. */
export type ReadJson = (path: string) => Promise<unknown | null>;
export type StoreReading = {
  products: ImportedProduct[];
  leftOut: (SkippedProduct & { id?: string | number })[];
  /** Null when the store does not say. */
  currency: string | null;
};

const PAGE = 100;
const PATHS = ["/wp-json/wc/store/v1/products", "/wp-json/wc/store/products"];

type WooProduct = {
  id: number;
  name?: string;
  type?: string;
  sku?: string;
  description?: string;
  short_description?: string;
  is_password_protected?: boolean;
  is_in_stock?: boolean;
  low_stock_remaining?: number | null;
  prices?: {
    price?: string;
    currency_code?: string;
    currency_minor_unit?: number;
  };
  images?: { src?: string }[];
  categories?: { name?: string }[];
  variation?: string;
  variations?: {
    id: number;
    attributes?: { name?: string; value?: string | null }[];
  }[];
};

function price(item: WooProduct): string {
  const minor = item.prices?.currency_minor_unit ?? 2;
  const amount = Number(item.prices?.price);
  // "" or a missing price means it cannot be bought there; NaN makes the import leave it out
  return item.prices?.price &&
    Number.isInteger(minor) &&
    minor >= 0 &&
    minor <= 4 &&
    Number.isFinite(amount)
    ? String(amount / 10 ** minor)
    : "";
}

/** The shop gives an exact number only when little is left. Otherwise just "in stock". */
const stock = (item: WooProduct) =>
  item.is_in_stock === false
    ? { inventory_quantity: 0 }
    : typeof item.low_stock_remaining === "number"
      ? { inventory_quantity: item.low_stock_remaining }
      : { available: item.is_in_stock === true };

const option = (item: WooProduct, title: string) => ({
  id: item.id,
  title,
  price: price(item),
  sku: item.sku || "",
  ...stock(item),
});

/** Null when the address is not a WooCommerce shop. */
export async function readWooStore(
  read: ReadJson,
  limit: number,
  onProgress?: (productsRead: number) => void
): Promise<StoreReading | null> {
  let path = "";
  let first: unknown = null;
  for (path of PATHS) {
    first = await read(`${path}?page=1&per_page=${PAGE}`);
    if (Array.isArray(first)) break;
  }
  if (!Array.isArray(first)) return null;

  const items: WooProduct[] = [];
  for (let page = 1, rows = first as WooProduct[]; ; page++) {
    if (page > 1) {
      const next = await read(`${path}?page=${page}&per_page=${PAGE}`);
      // part of a catalogue is never used: products missing from it would be hidden
      if (!Array.isArray(next)) throw new ImportProblem("unavailable");
      rows = next;
    }
    items.push(...rows.filter(row => row?.id));
    if (items.length > limit) throw new ImportProblem("too_many");
    onProgress?.(items.length);
    if (rows.length < PAGE) break;
  }

  const leftOut: StoreReading["leftOut"] = [];
  const leave = (item: WooProduct, reason: string) =>
    leftOut.push({ id: item.id, title: plainLine(item.name), reason });
  const usable = items.filter(item => {
    if (item.is_password_protected)
      leave(item, "It is password protected in the store.");
    else if (item.type && !["simple", "variable"].includes(item.type))
      leave(item, "Tattoi cannot sell this kind of product.");
    else return true;
    return false;
  });

  const optionsOf = await readOptions(
    read,
    path,
    usable.filter(item => item.type === "variable")
  );
  const products = usable.flatMap(item => {
    const options =
      item.type === "variable"
        ? optionsOf.get(item.id) || []
        : [option(item, "Default Title")];
    if (!options.length) {
      leave(item, "Its options could not be read.");
      return [];
    }
    return [
      {
        id: item.id,
        title: item.name,
        body_html: item.short_description || item.description || "",
        product_type: item.categories?.[0]?.name || "",
        images: (item.images || []).flatMap(image =>
          image?.src ? [{ src: image.src }] : []
        ),
        variants: options,
      },
    ];
  });
  const currencies = new Set(
    usable.map(item => item.prices?.currency_code?.toUpperCase() || "")
  );
  return {
    products,
    leftOut,
    currency: currencies.size === 1 ? [...currencies][0] || null : null,
  };
}

async function readOptions(
  read: ReadJson,
  path: string,
  parents: WooProduct[]
) {
  const options = new Map<number, ReturnType<typeof option>[]>();
  for (let at = 0; at < parents.length; at += 10) {
    const batch = parents.slice(at, at + 10);
    // each option's product and name, as the product itself lists them
    const known = new Map(
      batch.flatMap(parent =>
        (parent.variations || []).map(item => [
          item.id,
          {
            parent: parent.id,
            name: (item.attributes || [])
              .map(attribute => attribute.value)
              .filter(Boolean)
              .join(" / "),
          },
        ])
      )
    );
    for (let page = 1; ; page++) {
      const rows = await read(
        `${path}?type=variation&${batch.map(item => `parent[]=${item.id}`).join("&")}&page=${page}&per_page=${PAGE}`
      );
      if (!Array.isArray(rows)) {
        if (page === 1) break; // this shop does not list options: those products are left out
        throw new ImportProblem("unavailable");
      }
      for (const row of rows as (WooProduct & { parent?: number })[]) {
        const from = known.get(row?.id);
        const parent = from?.parent ?? row?.parent;
        if (!parent || !batch.some(item => item.id === parent)) continue;
        const name =
          plainLine(row.variation) ||
          decodeEntities(from?.name || "") ||
          "Option";
        options.set(parent, [
          ...(options.get(parent) || []),
          option(row, name),
        ]);
      }
      if (rows.length < PAGE) break;
    }
  }
  return options;
}
