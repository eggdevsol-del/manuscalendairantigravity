// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ fetch: vi.fn(), store: {} as Record<string, any> }));
vi.mock("./publicStoreFetch", async original => ({
  ...(await original<any>()),
  publicStoreFetch: f.fetch,
}));
import { readPublicStore, runStoreScraper } from "./scraper";

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const asked = () => f.fetch.mock.calls.map(([url]) => url.replace("https://ink.example.com", ""));
beforeEach(() => {
  f.store = {};
  f.fetch.mockReset().mockImplementation(async (url: string) => {
    const answer = f.store[url.replace("https://ink.example.com", "")];
    return typeof answer === "number"
      ? new Response("", { status: answer })
      : answer
        ? json(answer)
        : new Response("<html></html>", { status: 404 });
  });
});
const shopify = (from: number, count: number) => ({
  products: Array.from({ length: count }, (_, i) => ({
    id: from + i,
    title: `P${from + i}`,
    variants: [{ id: 9000 + from + i, title: "Default Title", price: "20.00", available: true }],
    images: [],
  })),
});
const read = () => readPublicStore("https://ink.example.com", { currency: "AUD" });
const page = (n: number) => `/products.json?limit=50&page=${n}`;

describe("a Shopify store", () => {
  it("is read page by page, honestly named, without inventing a stock count", async () => {
    f.store = { [page(1)]: shopify(1, 50), [page(2)]: shopify(51, 3), "/meta.json": { currency: "AUD" } };
    const { products } = await read();
    expect(products).toHaveLength(53);
    expect(products[0].variants![0]).not.toHaveProperty("inventory_quantity");
    expect(f.fetch.mock.calls[0][1].headers["User-Agent"]).toMatch(/^TattoiCatalogueImport/);
  });
  it("is refused in another currency, or when it does not say", async () => {
    f.store = { [page(1)]: shopify(1, 1), "/meta.json": { currency: "USD" } };
    await expect(read()).rejects.toThrow("import:currency");
    f.store = { [page(1)]: shopify(1, 1) };
    await expect(read()).rejects.toThrow("import:currency_unknown");
  });
  it("gives nothing when a later page fails", async () => {
    f.store = { [page(1)]: shopify(1, 50) };
    await expect(read()).rejects.toThrow("import:unavailable");
  });
  it("says when a store does not let us read it, or has nothing public", async () => {
    f.store = { [page(1)]: 403 };
    await expect(read()).rejects.toThrow("import:blocked");
    f.store = {};
    await expect(read()).rejects.toThrow("import:no_products");
  });
});

describe("a WooCommerce store", () => {
  const woo = "/wp-json/wc/store/v1/products";
  const prices = { price: "1995", currency_code: "AUD", currency_minor_unit: 2 };
  it("is read with its options, and lists what cannot be sold", async () => {
    f.store = {
      [`${woo}?page=1&per_page=100`]: [
        { id: 1, name: "Ink &amp; caps", type: "simple", prices, is_in_stock: true, categories: [{ name: "Ink" }] },
        { id: 2, name: "Gloves", type: "variable", prices, variations: [{ id: 21, attributes: [{ name: "Size", value: "M" }] }, { id: 22, attributes: [] }] },
        { id: 3, name: "Bundle", type: "grouped", prices },
        { id: 4, name: "Lost options", type: "variable", prices, variations: [{ id: 41 }] },
      ],
      [`${woo}?type=variation&parent[]=2&parent[]=4&page=1&per_page=100`]: [
        { id: 21, prices, is_in_stock: true, low_stock_remaining: 2 },
        { id: 22, parent: 2, variation: "Size: L", prices: { ...prices, price: "2100" }, is_in_stock: false },
      ],
    };
    const { products, leftOut } = await read();
    expect(products.map(p => p.id)).toEqual([1, 2]);
    expect(products[0].variants).toEqual([
      { id: 1, title: "Default Title", price: "19.95", sku: "", available: true },
    ]);
    expect(products[1].variants).toMatchObject([
      { id: 21, title: "M", price: "19.95", inventory_quantity: 2 },
      { id: 22, title: "Size: L", price: "21", inventory_quantity: 0 },
    ]);
    expect(leftOut.map(item => item.title)).toEqual(["Bundle", "Lost options"]);
  });
  it("is refused in another currency", async () => {
    f.store = {
      [`${woo}?page=1&per_page=100`]: [{ id: 1, name: "Ink", type: "simple", prices: { ...prices, currency_code: "USD" }, is_in_stock: true }],
    };
    await expect(read()).rejects.toThrow("import:currency");
  });
});

it("still fills the supplier directory, leaving out products it cannot use", async () => {
  const store = shopify(1, 2);
  store.products[1].variants[0].price = "";
  f.store = { [page(1)]: store };
  const result = await runStoreScraper("ink.example.com/collections");
  expect(result).toMatchObject({ baseUrl: "https://ink.example.com", storeName: "Ink" });
  expect(result.allProducts.map(p => p.id)).toEqual([1]);
  expect(asked()).not.toContain("/meta.json");
});
