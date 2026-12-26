// @vitest-environment node
import { getTableName } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  db: null as any,
  fetch: vi.fn(),
  tell: vi.fn(async () => true),
  told: false,
}));
vi.mock("./core", () => ({
  getDb: async () => m.db,
  withDatabaseTransaction: async (work: any) => work(m.db),
}));
vi.mock("./catalogueImport", () => ({ importCatalogue: vi.fn() }));
vi.mock("./catalogueAlerts", () => ({ tellCatalogueProblem: m.tell }));
vi.mock("./queueEmail", () => ({ alreadyQueued: async () => m.told }));
vi.mock("./outboxHandlers", () => ({ OUTBOX_MAX_ATTEMPTS: 5 }));
import {
  checkShopifyConnection,
  clearShopifyRefusal,
  connectShopify,
  disconnectShopify,
  shopDomainFrom,
  shopifyConnectionStatus,
  tellShopifyRefused,
} from "./shopifyConnectionState";
import { forgetShopifyTokens, readSavedConnection } from "./shopifyAccess";

let mine: any;
let others: any[];
let updates: [string, any][];
const app = {
  shopUrl: "ink.myshopify.com",
  clientId: "client-1",
  clientSecret: "test-client-secret",
};
const good = {
  data: {
    shop: { id: "gid://shopify/Shop/77", name: "Ink Co", currencyCode: "AUD" },
    products: { nodes: [] },
    currentAppInstallation: { accessScopes: [{ handle: "read_products" }] },
  },
};
let reply: any;
let tokenReply: () => Response;
beforeEach(() => {
  vi.stubEnv("STORE_CREDENTIALS_KEY", "k".repeat(32));
  vi.stubGlobal("fetch", m.fetch);
  vi.clearAllMocks();
  forgetShopifyTokens(1);
  m.told = false;
  mine = {
    id: 1,
    userId: "m1",
    country: "AU",
    shopifyDomain: null,
    shopifyToken: null,
    shopifyShopId: null,
  };
  others = [];
  updates = [];
  reply = good;
  tokenReply = () =>
    new Response(JSON.stringify({ access_token: "day", expires_in: 86399 }));
  m.fetch.mockImplementation(async (url: string) =>
    url.endsWith("/access_token")
      ? tokenReply()
      : new Response(JSON.stringify(reply))
  );
  const rows = () => {
    const chain: any = {
      where: () => ((chain.one = true), chain),
      orderBy: () => chain,
      for: () => chain,
      then: (ok: any, no: any) =>
        Promise.resolve(
          (chain.one ? [mine] : [mine, ...others]).map(row => ({
            ...row,
            connected: row.shopifyToken ? 1 : 0,
          }))
        ).then(ok, no),
    };
    return chain;
  };
  m.db = {
    query: { merchants: { findFirst: async () => mine } },
    select: () => ({ from: rows }),
    update: (table: any) => ({
      set: (values: any) => {
        updates.push([getTableName(table), values]);
        if (getTableName(table) === "merchants") mine = { ...mine, ...values };
        return { where: async () => {} };
      },
    }),
  };
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("connecting a store", () => {
  it("checks it with Shopify and saves the secret only encrypted", async () => {
    const result = await connectShopify("m1", app);
    expect(result).toEqual({
      success: true,
      domain: "ink.myshopify.com",
      shopName: "Ink Co",
    });
    expect(JSON.stringify(mine)).not.toMatch(/test-client-secret|client-1/);
    expect(readSavedConnection(mine)).toMatchObject({
      kind: "client",
      clientSecret: "test-client-secret",
    });
    const status = await shopifyConnectionStatus("m1");
    expect(status).toMatchObject({
      available: true,
      connected: true,
      kind: "client",
      needsReconnect: false,
    });
    expect(JSON.stringify(status)).not.toMatch(/client-1|secret|enc:/);
  });
  it("still takes an older token, without asking for another", async () => {
    await connectShopify("m1", {
      shopUrl: "ink.myshopify.com",
      accessToken: "shpat_example",
    });
    expect(m.fetch).toHaveBeenCalledTimes(1);
    expect(mine.shopifyToken).not.toContain("shpat_example");
  });
  it("is refused, sending nothing, while there is no key", async () => {
    vi.stubEnv("STORE_CREDENTIALS_KEY", "");
    await expect(connectShopify("m1", app)).rejects.toThrow(
      "not available yet"
    );
    expect(m.fetch).not.toHaveBeenCalled();
    expect(await shopifyConnectionStatus("m1")).toMatchObject({
      available: false,
    });
  });
  it("is refused when another supplier has the store", async () => {
    others = [
      {
        id: 2,
        shopifyDomain: "renamed.myshopify.com",
        shopifyShopId: "gid://shopify/Shop/77",
        shopifyToken: "x",
      },
    ];
    await expect(connectShopify("m1", app)).rejects.toThrow(
      "already connected"
    );
    expect(updates).toEqual([]);
    others[0].shopifyToken = null;
    await connectShopify("m1", app);
  });
  it("says what to fix", async () => {
    tokenReply = () =>
      new Response("Oauth error shop_not_permitted: no", { status: 400 });
    await expect(connectShopify("m1", app)).rejects.toThrow(
      "different Shopify organisations"
    );
    tokenReply = () =>
      new Response(JSON.stringify({ access_token: "day", expires_in: 86399 }));
    reply = { errors: [{ extensions: { code: "ACCESS_DENIED" } }] };
    await expect(connectShopify("m1", app)).rejects.toThrow("read_products");
    reply = {
      data: { ...good.data, shop: { ...good.data.shop, currencyCode: "USD" } },
    };
    await expect(connectShopify("m1", app)).rejects.toThrow("USD");
    await expect(
      connectShopify("m1", { ...app, clientSecret: "shpat_example" })
    ).rejects.toThrow("access token, not a Client secret");
    expect(updates).toEqual([]);
  });
  it("takes the address people copy from Shopify", () => {
    for (const typed of [
      "https://admin.shopify.com/store/ink/settings",
      "https://ink.myshopify.com/admin",
      "INK.myshopify.com",
      "ink",
    ])
      expect(shopDomainFrom(typed)).toBe("ink.myshopify.com");
    for (const typed of [
      "https://inkshop.com",
      "ink.myshopify.com.evil.example",
    ])
      expect(() => shopDomainFrom(typed)).toThrow("myshopify.com");
  });
});

describe("a saved connection", () => {
  it("is forgotten on disconnect, with its waiting jobs", async () => {
    await connectShopify("m1", app);
    updates = [];
    await disconnectShopify("m1");
    expect(mine).toMatchObject({
      shopifyDomain: null,
      shopifyToken: null,
      shopifyShopId: null,
    });
    expect(updates).toContainEqual([
      "notification_outbox",
      expect.objectContaining({ status: "failed", attemptCount: 5 }),
    ]);
  });
  it("is told refused under one name until it works again", async () => {
    await connectShopify("m1", app);
    await tellShopifyRefused(1);
    await tellShopifyRefused(1);
    const keys = m.tell.mock.calls.map((c: any) => c[1].dedupeKey);
    expect(keys[0]).toBe(keys[1]);
    await clearShopifyRefusal(1);
    m.told = true;
    expect(await shopifyConnectionStatus("m1")).toMatchObject({
      needsReconnect: true,
    });
    await clearShopifyRefusal(1);
    await tellShopifyRefused(1);
    const last = (m.tell.mock.calls.at(-1) as any)[1].dedupeKey;
    expect(last).not.toBe(keys[0]);
    expect(readSavedConnection(mine)).toMatchObject({ clientId: "client-1" });
  });
  it("asks nobody to reconnect while there is no key to do it with", async () => {
    vi.stubEnv("STORE_CREDENTIALS_KEY", "");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mine.shopifyDomain = "ink.myshopify.com";
    mine.shopifyToken = "test-old-token";
    expect(await tellShopifyRefused(1)).toBe(false);
    expect(m.tell).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join()).toContain("STORE_CREDENTIALS_KEY");
    expect(log.mock.calls.flat().join()).not.toContain("test-old-token");
    log.mockRestore();
    expect(await checkShopifyConnection("m1")).toMatchObject({ working: true });
    expect(await shopifyConnectionStatus("m1")).toMatchObject({
      needsReconnect: false,
    });
    // once there is a key, the supplier can act on it and is told
    vi.stubEnv("STORE_CREDENTIALS_KEY", "k".repeat(32));
    await tellShopifyRefused(1);
    expect(m.tell).toHaveBeenCalledTimes(1);
  });
  it("can be checked, and says so when it cannot be opened", async () => {
    await connectShopify("m1", app);
    expect(await checkShopifyConnection("m1")).toMatchObject({ working: true });
    vi.stubEnv("STORE_CREDENTIALS_KEY", "z".repeat(32));
    expect(await checkShopifyConnection("m1")).toMatchObject({
      working: false,
      message: expect.stringContaining("Connect your store again"),
    });
    expect(await shopifyConnectionStatus("m1")).toMatchObject({
      needsReconnect: true,
    });
  });
});
