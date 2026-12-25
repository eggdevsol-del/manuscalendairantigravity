// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
vi.mock("../services/instagramImportWorker", () => ({
  processInstagramImport: vi.fn(),
}));
import { instagramRouter } from "./instagram";
const verify = () =>
  instagramRouter
    .createCaller({
      user: { id: "mika", role: "artist" },
      req: {},
      res: {},
    } as any)
    .verifyUsername({ username: "mika" });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
it("logs the provider's reply and says it plainly", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("quota exceeded for key", { status: 429 }))
  );
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await verify()).toEqual({
    success: false,
    error: "We could not check that account just now. Try again.",
    userInfo: null,
  });
  expect(log).toHaveBeenCalled();
});
