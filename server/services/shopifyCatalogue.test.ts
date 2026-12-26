// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("./core", () => ({ getDb: async () => null }));
vi.mock("./catalogueImport", () => ({ importCatalogue: vi.fn() }));
import {
  exactCount,
  readShopifyCatalogue,
  readShopifyCounts,
} from "./shopifyCatalogue";

const merchant = {
  id: 1,
  userId: "m1",
  shopifyDomain: "ink.myshopify.com",
  shopifyToken: "test-token",
};
const access = { domain: "ink.myshopify.com", token: "test-token" };
const variant = (id: number, more: object = {}) => ({
  id: `gid://shopify/ProductVariant/${id}`,
  title: "Black",
  price: "12.50",
  sku: null,
  availableForSale: true,
  inventoryQuantity: 4,
  inventoryPolicy: "DENY",
  inventoryItem: { tracked: true },
  ...more,
});
const page = (nodes: unknown[], endCursor?: string) => ({
  nodes,
  pageInfo: { hasNextPage: !!endCursor, endCursor: endCursor ?? null },
});
const product = (id: number, variants: unknown) => ({
  id: `gid://shopify/Product/${id}`,
  title: `Ink ${id}`,
  descriptionHtml: "<p>Good</p>",
  productType: "Ink",
  featuredMedia: { preview: { image: { url: "https://cdn/x.jpg" } } },
  variants,
});
const answer = (body: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const sent = (call: number) => JSON.parse(m.fetch.mock.calls[call][1].body);
beforeEach(() => {
  m.fetch.mockReset();
  vi.stubGlobal("fetch", m.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("reading the catalogue", () => {
  it("reads every page and every option, active products only, with plain ids", async () => {
    m.fetch
      .mockResolvedValueOnce(
        answer({
          data: {
            products: page([product(1, page([variant(11)], "v1"))], "p1"),
          },
        })
      )
      .mockResolvedValueOnce(
        answer({ data: { product: { variants: page([variant(12)]) } } })
      )
      .mockResolvedValueOnce(
        answer({ data: { products: page([product(2, page([variant(21)]))]) } })
      );
    const seen: number[] = [];
    const products = await readShopifyCatalogue(merchant, {
      onProgress: n => seen.push(n),
    });
    expect(products.map(p => [p.id, p.variants!.map(v => v.id)])).toEqual([
      ["1", ["11", "12"]],
      ["2", ["21"]],
    ]);
    expect(products[0]).toMatchObject({
      product_type: "Ink",
      images: [{ src: "https://cdn/x.jpg" }],
      variants: [{ price: "12.50", sku: "", inventory_quantity: 4 }, {}],
    });
    expect(seen).toEqual([1, 2]);
    expect(sent(0).query).toContain('query: "status:active"');
    expect(sent(1).variables).toEqual({
      id: "gid://shopify/Product/1",
      after: "v1",
    });
    expect(sent(2).variables.after).toBe("p1");
    expect(m.fetch.mock.calls[0][1].redirect).toBe("error");
  });
  it("gives an error, never part of a catalogue", async () => {
    m.fetch
      .mockResolvedValueOnce(
        answer({
          data: { products: page([product(1, page([variant(1)]))], "p1") },
        })
      )
      .mockResolvedValueOnce(answer({}, 502));
    await expect(readShopifyCatalogue(merchant)).rejects.toMatchObject({
      problem: "unavailable",
    });
  });
  it("says a store is too big in a way that is not tried again", async () => {
    let from = 0;
    m.fetch.mockImplementation(async () => {
      const nodes = Array.from({ length: 1000 }, () =>
        product(++from, page([variant(from)]))
      );
      return answer({ data: { products: page(nodes, `p${from}`) } });
    });
    await expect(readShopifyCatalogue(merchant)).rejects.toMatchObject({
      code: "too_many",
    });
  });
  it("waits for Shopify to make room, then carries on", async () => {
    vi.useFakeTimers();
    m.fetch
      .mockResolvedValueOnce(
        answer({
          errors: [{ extensions: { code: "THROTTLED" } }],
          extensions: {
            cost: {
              requestedQueryCost: 900,
              throttleStatus: { currentlyAvailable: 400, restoreRate: 100 },
            },
          },
        })
      )
      .mockResolvedValueOnce(answer({ data: { products: page([]) } }));
    const read = readShopifyCatalogue(merchant);
    await vi.advanceTimersByTimeAsync(4900);
    expect(m.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(await read).toEqual([]);
  });
  it("asks for fewer products when Shopify says the query is too large", async () => {
    m.fetch
      .mockResolvedValueOnce(
        answer({ errors: [{ extensions: { code: "MAX_COST_EXCEEDED" } }] })
      )
      .mockResolvedValueOnce(answer({ data: { products: page([]) } }));
    await readShopifyCatalogue(merchant);
    expect(sent(1).variables.first).toBe(sent(0).variables.first / 2);
  });
  it("calls a refused token or permission a rejected connection", async () => {
    for (const refusal of [
      answer({}, 401),
      answer({
        errors: [{ message: "x", extensions: { code: "ACCESS_DENIED" } }],
      }),
    ]) {
      m.fetch.mockResolvedValueOnce(refusal);
      await expect(readShopifyCatalogue(merchant)).rejects.toMatchObject({
        problem: "rejected",
      });
    }
  });
});

describe("exact counts", () => {
  it("exist only for tracked options that stop selling at zero", () => {
    expect(exactCount(variant(1))).toBe(4);
    expect(exactCount(variant(1, { inventoryQuantity: -3 }))).toBe(0);
    expect(exactCount(variant(1, { inventoryPolicy: "CONTINUE" }))).toBeNull();
    expect(
      exactCount(variant(1, { inventoryItem: { tracked: false } }))
    ).toBeNull();
    expect(exactCount(variant(1, { inventoryQuantity: null }))).toBeNull();
  });
  it("leave out options that are gone", async () => {
    m.fetch.mockResolvedValueOnce(
      answer({ data: { nodes: [variant(1), null] } })
    );
    expect([...(await readShopifyCounts(access, ["1", "2"]))]).toEqual([
      ["1", 4],
    ]);
    expect(sent(0).variables.ids[0]).toBe("gid://shopify/ProductVariant/1");
  });
});
