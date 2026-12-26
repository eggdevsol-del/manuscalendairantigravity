// @vitest-environment node
import { getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";

const m = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  fail: null as unknown,
  told: vi.fn(async () => true),
  cleared: vi.fn(async () => {}),
  queue: vi.fn(async () => ({ jobId: 1, alreadyQueued: false })),
  runner: true,
  db: null as any,
}));
vi.mock("./core", () => ({
  getDb: async () => m.db,
  withDatabaseTransaction: async (work: any) => work(m.db),
}));
vi.mock("./catalogueJobs", () => ({
  eventsRunElsewhere: () => (m.runner ? ["shopify_stock_sync"] : []),
  queueCatalogueJob: m.queue,
}));
vi.mock("./shopifyAdminApi", () => ({ sanitizeShopDomain: (d: string) => d }));
vi.mock("./shopifyConnectionState", () => ({
  tellShopifyRefused: m.told,
  clearShopifyRefusal: m.cleared,
}));
vi.mock("./shopifyCatalogue", () => ({
  readShopifyCounts: async () => {
    if (m.fail) throw m.fail;
    return m.counts;
  },
}));
import { ShopifyConnectionError } from "./shopifyAccess";
import {
  loweredStock,
  shopifyStockSyncStep,
  syncShopifyStock,
  takeShopifyCounts,
} from "./shopifyStockSync";

const merchant = {
  id: 1,
  userId: "m1",
  shopifyDomain: "ink.myshopify.com",
  shopifyToken: "test-token",
  status: "active",
};
/** One option in Tattoi. `held` is what open checkouts hold. */
function shop(stock: number, held = 0, source = "store:ink.myshopify.com:9") {
  const variant = {
    id: 5,
    productId: 3,
    externalId: "11",
    inventoryCount: stock,
  };
  const locks: string[] = [];
  const log: any[] = [];
  const rowsOf = (table: any, joined: boolean): any[] => {
    const name = getTableName(table);
    if (name === "productVariants")
      return joined ? [{ ...variant, source }] : [{ ...variant }];
    if (name === "products") return [{ id: 3 }];
    if (name === "orderItems")
      return held ? [{ variantId: 5, units: held }] : [];
    return [merchant, { ...merchant, id: 2, status: "suspended" }];
  };
  m.db = {
    query: { merchants: { findFirst: async () => merchant } },
    select: () => ({
      from: (table: any) => {
        let joined = false;
        const chain: any = {
          innerJoin: () => ((joined = true), chain),
          where: () => chain,
          orderBy: () => chain,
          groupBy: () => chain,
          for: (kind: string) => {
            locks.push(`${getTableName(table)}:${kind}`);
            return chain;
          },
          then: (ok: any, no: any) =>
            Promise.resolve(rowsOf(table, joined)).then(ok, no),
        };
        return chain;
      },
    }),
    update: () => ({
      set: (values: any) => {
        Object.assign(variant, values);
        return { where: async () => {} };
      },
    }),
    insert: () => ({ values: async (v: any) => void log.push(v) }),
    delete: () => ({ where: async () => {} }),
  };
  return { variant, locks, log };
}
beforeEach(() => {
  vi.clearAllMocks();
  m.counts = new Map();
  m.fail = null;
  m.runner = true;
});

describe("the 15-minute check", () => {
  it("lowers a count under the row lock and records it", async () => {
    const { variant, locks, log } = shop(10);
    m.counts.set("11", 4);
    expect(await syncShopifyStock(1)).toEqual({ lowered: 1 });
    expect(variant.inventoryCount).toBe(4);
    expect(locks).toEqual(["products:update", "productVariants:update"]);
    expect(log).toEqual([
      expect.objectContaining({ variantId: 5, adjustment: -6 }),
    ]);
  });
  it("never raises one, even when a checkout holds stock", async () => {
    const { variant, log } = shop(9, 1);
    m.counts.set("11", 10);
    expect(await syncShopifyStock(1)).toEqual({ lowered: 0 });
    expect(variant.inventoryCount).toBe(9);
    expect(log).toEqual([]);
  });
  it("does not take a sale off twice once the supplier enters it in Shopify", async () => {
    // 10 in both; one sold on Tattoi, then entered by hand in Shopify
    const { variant } = shop(9);
    m.counts.set("11", 10);
    await syncShopifyStock(1);
    m.counts.set("11", 9);
    await syncShopifyStock(1);
    expect(variant.inventoryCount).toBe(9);
    expect(loweredStock(3, -2)).toBe(0);
  });
  it("leaves options with no exact count, and products from elsewhere, alone", async () => {
    const { variant } = shop(10);
    expect(await syncShopifyStock(1)).toEqual({ lowered: 0 });
    expect(variant.inventoryCount).toBe(10);
    const other = shop(10, 0, "store:other.example:9");
    m.counts.set("11", 1);
    await syncShopifyStock(1);
    expect(other.variant.inventoryCount).toBe(10);
  });
  it("tells the supplier when Shopify refuses, and tries again when it is down", async () => {
    const { variant } = shop(10);
    m.fail = new ShopifyConnectionError("rejected");
    expect(await syncShopifyStock(1)).toEqual({ lowered: 0 });
    expect(m.told).toHaveBeenCalledWith(1);
    m.told.mockClear();
    m.fail = new ShopifyConnectionError("unavailable");
    await expect(syncShopifyStock(1)).rejects.toMatchObject({
      problem: "unavailable",
    });
    expect(m.told).not.toHaveBeenCalled();
    expect(variant.inventoryCount).toBe(10);
  });
  it("queues one job for each connected store that is not suspended", async () => {
    shop(1);
    expect(await shopifyStockSyncStep.run(new Date())).toBe(1);
    expect(m.queue).toHaveBeenCalledTimes(1);
    expect(m.queue).toHaveBeenCalledWith(m.db, {
      eventType: "shopify_stock_sync",
      merchantId: 1,
    });
  });
  it("queues nothing until the job runner is on", async () => {
    shop(1);
    m.runner = false;
    expect(await shopifyStockSyncStep.run(new Date())).toBe(0);
    expect(m.queue).not.toHaveBeenCalled();
  });
});

describe("using Shopify's count", () => {
  it("can raise a count, keeping back what checkouts hold", async () => {
    const { variant } = shop(2, 3);
    m.counts.set("11", 20);
    expect(await takeShopifyCounts(merchant, { ordersEntered: true })).toEqual({
      changed: 1,
      checked: 1,
    });
    expect(variant.inventoryCount).toBe(17);
  });
  it("never goes below zero", async () => {
    const { variant } = shop(2, 3);
    m.counts.set("11", 1);
    await takeShopifyCounts(merchant, { ordersEntered: false });
    expect(variant.inventoryCount).toBe(0);
  });
});
