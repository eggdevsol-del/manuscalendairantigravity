// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./catalogueImport", () => ({ importCatalogue: vi.fn() }));
vi.mock("../db", () => ({ getDb: async () => null }));
vi.mock("./scraper", () => ({ syncStatusMap: new Map() }));
vi.mock("../utils/shopifyTranslator", () => ({
  translateShopifyToTattoi: vi.fn(),
}));

import {
  DRAFT_ORDER_READ_TIMEOUT_MS,
  ShopifyAccessDeniedError,
  ShopifyUnavailableError,
  readDraftOrderFulfilment,
} from "./shopifyAdminApi";

const fetchMock = vi.fn();
const timeouts: number[] = [];

beforeEach(() => {
  fetchMock.mockReset();
  timeouts.length = 0;
  vi.stubGlobal("fetch", fetchMock);
  const real = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
    timeouts.push(ms);
    return real(ms);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const answer = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const readIt = (options?: { timeoutMs?: number }) =>
  readDraftOrderFulfilment("store.myshopify.com", "token", "900", options);

describe("reading a draft order's fulfilment from a store", () => {
  it("waits at most eight seconds, or less when the poll has less time left", async () => {
    fetchMock.mockImplementation(async () =>
      answer(200, { data: { draftOrder: null } })
    );
    await readIt();
    await readIt({ timeoutMs: 2500 });
    await readIt({ timeoutMs: 60000 });
    expect(timeouts).toEqual([DRAFT_ORDER_READ_TIMEOUT_MS, 2500, 8000]);
    expect(DRAFT_ORDER_READ_TIMEOUT_MS).toBe(8000);
  });

  it("says the store is not answering on a timeout, a network failure, a 5xx or a rate limit", async () => {
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    for (const failure of [
      () => Promise.reject(timeout),
      () => Promise.reject(new TypeError("fetch failed")),
      () => Promise.resolve(answer(502)),
      () => Promise.resolve(answer(503)),
      () => Promise.resolve(answer(429)),
    ]) {
      fetchMock.mockImplementationOnce(failure);
      await expect(readIt()).rejects.toBeInstanceOf(ShopifyUnavailableError);
    }
  });

  it("tells a missing scope apart from a store that is down", async () => {
    fetchMock.mockResolvedValueOnce(answer(403));
    await expect(readIt()).rejects.toBeInstanceOf(ShopifyAccessDeniedError);
    fetchMock.mockResolvedValueOnce(
      answer(200, {
        errors: [
          { message: "Access denied", extensions: { code: "ACCESS_DENIED" } },
        ],
      })
    );
    await expect(readIt()).rejects.toBeInstanceOf(ShopifyAccessDeniedError);
  });

  it("treats a problem with one order as that order's, not the store's", async () => {
    fetchMock.mockResolvedValueOnce(
      answer(200, { errors: [{ message: "Something about this draft" }] })
    );
    const error = await readIt().catch(e => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ShopifyUnavailableError);
    expect(error).not.toBeInstanceOf(ShopifyAccessDeniedError);
  });
});
