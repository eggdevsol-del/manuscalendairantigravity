// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  web: vi.fn(),
  app: vi.fn(),
  subs: [] as any[],
  removed: vi.fn(),
}));
vi.mock("web-push", () => ({ default: { sendNotification: m.web } }));
vi.mock("../_core/pushNotification", () => ({ sendAppPush: m.app }));
vi.mock("./core", () => ({
  getDb: async () => ({
    query: { pushSubscriptions: { findMany: async () => m.subs } },
    delete: () => ({ where: m.removed }),
  }),
}));
import { appPath, sendPushNotification, sendTestPush } from "./pushService";

const browser = (id: number) => ({
  id,
  endpoint: `https://push.test/private-${id}`,
  keys: "{}",
});
const alert = { title: "Hi", body: "Hello", url: "/chat/7" };

beforeEach(() => {
  vi.clearAllMocks();
  m.subs = [];
  m.web.mockResolvedValue({});
  m.app.mockResolvedValue({ status: "none", devices: 0 });
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("sendPushNotification", () => {
  it("reaches a person who only has the app", async () => {
    m.app.mockResolvedValue({ status: "sent", devices: 1 });
    expect(
      await sendPushNotification("u", { ...alert, dedupeKey: "outbox-1" })
    ).toEqual({
      success: true,
      results: [{ id: null, channel: "app", status: "sent" }],
    });
    expect(m.app).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u",
        path: "/chat/7",
        dedupeKey: "outbox-1",
      })
    );
  });

  it("sends once through each service, and counts either as delivered", async () => {
    m.subs = [browser(1)];
    m.app.mockResolvedValue({ status: "failed", devices: 0, error: "down" });
    expect((await sendPushNotification("u", alert)).success).toBe(true);
    m.web.mockRejectedValue({ statusCode: 500 });
    m.app.mockResolvedValue({ status: "sent", devices: 1 });
    expect((await sendPushNotification("u", alert)).success).toBe(true);
    expect(m.web).toHaveBeenCalledTimes(2);
    expect(m.app).toHaveBeenCalledTimes(2);
  });

  it("still sends to browsers when OneSignal is not set up", async () => {
    m.subs = [browser(1)];
    m.app.mockResolvedValue({ status: "off", devices: 0 });
    const result = await sendPushNotification("u", alert);
    expect(result.success).toBe(true);
    expect(result.results).toHaveLength(1);
  });

  it("is not a success when every device failed or had expired", async () => {
    m.subs = [browser(1), browser(2)];
    m.web
      .mockRejectedValueOnce({ statusCode: 410 })
      .mockRejectedValueOnce({ statusCode: 500 });
    const result = await sendPushNotification("u", alert);
    expect(result.success).toBe(false);
    expect(result.results.map(r => r.status)).toEqual(["deleted", "failed"]);
    expect(m.removed).toHaveBeenCalledTimes(1);
  });

  it("is not a success when no device has alerts on", async () => {
    expect(await sendPushNotification("u", alert)).toEqual({
      success: false,
      results: [],
    });
  });

  it("never logs a browser's private push address", async () => {
    m.subs = [browser(1)];
    m.web.mockRejectedValue(
      Object.assign(new Error("no"), {
        statusCode: 500,
        endpoint: browser(1).endpoint,
      })
    );
    await sendPushNotification("u", alert);
    const printed = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(printed).toContain("500");
    expect(printed).not.toContain("private-1");
  });
});

describe("sendTestPush", () => {
  it("takes the same way as a real alert, one send a service", async () => {
    m.app.mockResolvedValue({ status: "sent", devices: 2 });
    const result = await sendTestPush("u");
    expect(m.app).toHaveBeenCalledTimes(1);
    expect(result.results.filter(r => r.status === "sent")).toHaveLength(2);
    expect(JSON.stringify(m.app.mock.calls[0])).toContain(
      "Notifications are working on this device."
    );
    expect(JSON.stringify(m.app.mock.calls[0])).not.toMatch(/TOI/);
  });
});

describe("appPath", () => {
  it("cuts a link to our own site to its path and drops any other site", () => {
    vi.stubEnv("APP_URL", "https://tattoi.test");
    expect(appPath("https://tattoi.test/balance/4?token=a")).toBe(
      "/balance/4?token=a"
    );
    expect(appPath("/chat/7")).toBe("/chat/7");
    for (const url of [undefined, "//evil.test", "https://evil.test/x", "x"])
      expect(appPath(url)).toBe("/");
  });
});
