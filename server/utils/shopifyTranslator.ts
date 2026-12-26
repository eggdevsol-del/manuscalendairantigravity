import { plainLine, plainText } from "../../shared/plainText";

export interface ScrapedProduct {
  title?: string;
  body_html?: string;
  images?: { src: string }[];
  variants?: {
    id?: string | number;
    title: string;
    price: string;
    sku: string;
    inventory_quantity?: number;
    available?: boolean;
  }[];
  product_type?: string;
}

/** A photo address the shop pages can show: https only. Null when it is not one. */
export function photoAddress(src: unknown): string | null {
  if (typeof src !== "string" || !src.trim()) return null;
  try {
    const url = new URL(src.trim().replace(/^\/\//, "https://"));
    if (url.protocol === "http:") url.protocol = "https:";
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** A stock count is known only when the store gave one. "In stock" alone is no number, so it counts as 0
 *  until the supplier says how many (see the import's needs-a-count note). Oversold counts as 0. */
export const knownStock = (option: { inventory_quantity?: number | null }) =>
  Math.min(1_000_000, Math.max(0, Math.trunc(option.inventory_quantity ?? 0)));

export function translateShopifyToTattoi(
  product: ScrapedProduct,
  userId: string
) {
  const title = plainLine(product.title) || "Untitled product";
  const options = product.variants || [];
  const names = options
    .map(option => plainLine(option.title))
    .filter(name => name && name !== "Default Title");
  const description =
    plainText(product.body_html) ||
    (names.length ? plainText(`Options: ${names.join(", ")}`, 2000) : "");
  const cents = (price: string) => Math.round((parseFloat(price) || 0) * 100);

  const masterProduct = {
    artistId: userId,
    ownerType: "merchant" as const,
    title,
    category: plainLine(product.product_type),
    description,
    imageUrl:
      (product.images || []).map(image => photoAddress(image?.src)).find(Boolean) ??
      null,
    priceCents: options.length
      ? Math.min(...options.map(option => cents(option.price)))
      : 0,
    hasVariants: options.length ? 1 : 0,
    isActive: 0,
    inventoryCount: 0,
  };
  const variantsToInsert = options.map(option => ({
    name: plainLine(option.title) || "Default",
    priceCents: cents(option.price),
    sku: plainLine(option.sku, 100) || null,
    inventoryCount: knownStock(option),
  }));
  return { masterProduct, variantsToInsert };
}
