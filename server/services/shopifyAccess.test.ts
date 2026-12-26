// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ set: vi.fn(), fetch: vi.fn() }));
vi.mock("./core", () => ({
  getDb: async () => ({
    update: () => ({
      set: (values: unknown) => {
        m.set(values);
        return { where: async () => {} };
      },
    }),
  }),
}));
vi.mock("./catalogueImport", () => ({ importCatalogue: vi.fn() }));
import {
  forgetShopifyTokens,
  getShopifyAccess,
  hasShopifyConnection,
  readSavedConnection,
  sealShopifyCredentials,
  ShopifyConnectionError,
  shopifyOrderHandoffEnabled,
  withShopifyAccess,
} from "./shopifyAccess";

const merchant = {
  id: 1,
  userId: "m1",
  shopifyDomain: "https://ink.myshopify.com",
  shopifyToken: "test-token",
};
const app = {
  kind: "client" as const,
  clientId: "client-1",
  clientSecret: "test-client-secret",
};
const withApp = () => ({
  ...merchant,
  shopifyToken: sealShopifyCredentials(1, app),
});
const token = (value: string) =>
  new Response(
    JSON.stringify({
      access_token: value,
      scope: "read_products",
      expires_in: 86399,
    })
  );
beforeEach(() => {
  vi.stubEnv("STORE_CREDENTIALS_KEY", "k".repeat(32));
  vi.stubGlobal("fetch", m.fetch);
  m.fetch.mockReset();
  m.set.mockReset();
  forgetShopifyTokens(1);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a token from an older app", () => {
  it("gives the checked domain and token, and refuses when nothing is saved", async () => {
    expect(await getShopifyAccess(merchant)).toEqual({
      domain: "ink.myshopify.com",
      token: "test-token",
    });
    expect(m.fetch).not.toHaveBeenCalled();
    await expect(
      getShopifyAccess({ ...merchant, shopifyToken: null })
    ).rejects.toMatchObject({ problem: "missing" });
    expect(hasShopifyConnection(merchant)).toBe(true);
    expect(hasShopifyConnection({ ...merchant, shopifyDomain: null })).toBe(
      false
    );
  });
  it("is saved again encrypted when used, as the same connection", async () => {
    await getShopifyAccess(merchant);
    const { shopifyToken } = m.set.mock.calls[0][0];
    expect(shopifyToken).not.toContain("test-token");
    expect(await getShopifyAccess({ ...merchant, shopifyToken })).toMatchObject(
      { token: "test-token" }
    );
    expect(readSavedConnection({ ...merchant, shopifyToken })).toEqual(
      readSavedConnection(merchant)
    );
    expect(m.set).toHaveBeenCalledTimes(1);
  });
  it("still works, unchanged, before the key is set", async () => {
    vi.stubEnv("STORE_CREDENTIALS_KEY", "");
    expect(await getShopifyAccess(merchant)).toMatchObject({
      token: "test-token",
    });
    expect(m.set).not.toHaveBeenCalled();
  });
  it("does not repeat the work with the token Shopify just refused", async () => {
    const work = vi.fn(async () => {
      throw new ShopifyConnectionError("rejected");
    });
    const error = await withShopifyAccess(merchant, work).catch(e => e);
    expect(error).toMatchObject({ problem: "rejected" });
    expect(error.message).not.toContain("test-token");
    expect(work).toHaveBeenCalledTimes(1);
  });
});

describe("a client ID and secret", () => {
  it("are swapped for a token as Shopify documents, and never follow a redirect", async () => {
    m.fetch.mockResolvedValue(token("day-token"));
    expect(await getShopifyAccess(withApp())).toEqual({
      domain: "ink.myshopify.com",
      token: "day-token",
    });
    const [url, request] = m.fetch.mock.calls[0];
    expect(url).toBe("https://ink.myshopify.com/admin/oauth/access_token");
    expect(request).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials&client_id=client-1&client_secret=test-client-secret",
    });
  });
  it("remember the token until shortly before it ends", async () => {
    vi.useFakeTimers({ now: new Date("2027-01-01T00:00:00Z") });
    m.fetch.mockImplementation(async () => token("day-token"));
    const connected = withApp();
    await getShopifyAccess(connected);
    vi.setSystemTime(new Date("2027-01-01T23:50:00Z"));
    await getShopifyAccess(connected);
    expect(m.fetch).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2027-01-01T23:56:00Z"));
    await getShopifyAccess(connected);
    expect(m.fetch).toHaveBeenCalledTimes(2);
  });
  it("renew the token once when Shopify refuses it", async () => {
    m.fetch
      .mockResolvedValueOnce(token("old"))
      .mockResolvedValueOnce(token("new"));
    const work = vi.fn(async (access: { token: string }) => {
      if (access.token === "old") throw new ShopifyConnectionError("rejected");
      return access.token;
    });
    expect(await withShopifyAccess(withApp(), work)).toBe("new");
    m.fetch.mockImplementation(async () =>
      token(`t${m.fetch.mock.calls.length}`)
    );
    const never = vi.fn(async () => {
      throw new ShopifyConnectionError("rejected");
    });
    await expect(withShopifyAccess(withApp(), never)).rejects.toMatchObject({
      problem: "rejected",
    });
    expect(never).toHaveBeenCalledTimes(2);
  });
  it("say why Shopify refused without repeating its answer or the secret", async () => {
    m.fetch.mockResolvedValue(
      new Response("Oauth error app_not_installed: client-1", { status: 400 })
    );
    const error = await getShopifyAccess(withApp()).catch(e => e);
    expect(error).toMatchObject({
      problem: "rejected",
      refusal: "app_not_installed",
    });
    expect(JSON.stringify([error.message, error])).not.toMatch(
      /client-1|test-client-secret/
    );
    for (const failure of [
      async () => new Response("", { status: 503 }),
      async () => new Response("", { status: 429 }),
      async () => new Response("<html>"),
      async () => Promise.reject(new TypeError("test-client-secret")),
    ]) {
      m.fetch.mockImplementation(failure);
      const later = await getShopifyAccess(withApp()).catch(e => e);
      expect(later).toMatchObject({ problem: "unavailable" });
      expect(later.message).not.toContain("test-client-secret");
    }
  });
  it("never go to an address that is not a Shopify store", async () => {
    for (const shopifyDomain of [
      "evil.example",
      "a.myshopify.com.evil.example",
    ])
      await expect(
        getShopifyAccess({ ...withApp(), shopifyDomain })
      ).rejects.toThrow("domain");
    expect(m.fetch).not.toHaveBeenCalled();
  });
  it("cannot be opened by another supplier's row or another key", async () => {
    await expect(
      getShopifyAccess({ ...withApp(), id: 2 })
    ).rejects.toMatchObject({ problem: "locked" });
    const saved = withApp();
    vi.stubEnv("STORE_CREDENTIALS_KEY", "z".repeat(32));
    await expect(getShopifyAccess(saved)).rejects.toMatchObject({
      problem: "locked",
    });
    expect(m.fetch).not.toHaveBeenCalled();
  });
});

it("hands orders to Shopify only when the setting is exactly true", () => {
  for (const [value, on] of [
    ["", false],
    ["1", false],
    ["true", true],
  ] as const) {
    vi.stubEnv("SHOPIFY_ORDER_HANDOFF", value);
    expect(shopifyOrderHandoffEnabled()).toBe(on);
  }
});
