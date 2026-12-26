// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  web: vi.fn(),
  app: vi.fn(),
  subs: [] as any[],
  readFails: false,
  removed: vi.fn(),
  ready: true,
  tx: null as any,
}));
vi.mock("web-push", () => ({ default: { sendNotification: m.web } }));
vi.mock("../_core/pushNotification", () => ({ sendAppPush: m.app }));
vi.mock("./webPushSetup", async original => ({
  ...(await original<typeof import("./webPushSetup")>()),
  webPushReady: () => m.ready,
}));
vi.mock("./core", () => ({
  withDatabaseTransaction: (work: any) => work(m.tx),
  getDb: async () => ({
    query: { pushSubscriptions: { findMany: async () => {
          if (m.readFails)
            throw Object.assign(new Error("private-address"), {
              code: "ECONNRESET",
            });
          return m.subs;
        },
      } },
    delete: () => ({ where: m.removed }),
  }),
}));
import {
  WEB_PUSH_TIMEOUT_MS,
  appPath,
  sendPushNotification,
  sendTestPush,
  subscribeToPush,
} from "./pushService";

const browser = (id: number) => ({
  id,
  endpoint: `https://fcm.googleapis.com/fcm/send/private-${id}`,
  keys: "{}",
});
const alert = { title: "Hi", body: "Hello", url: "/chat/7" };

beforeEach(() => {
  vi.clearAllMocks();
  m.subs = [];
  m.readFails = false;
  m.ready = true;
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
      outcome: "sent",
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

  it("says nobody could be reached, not that it failed, when no device has alerts on", async () => {
    const none = {
      success: false,
      outcome: "no_device",
      notSentReason: "no device has alerts on",
    };
    expect(await sendPushNotification("u", alert)).toEqual({
      ...none,
      results: [],
    });
    m.app.mockResolvedValue({ status: "off", devices: 0 });
    expect(await sendPushNotification("u", alert)).toMatchObject(none);
    // the only browser turned out to be gone
    m.subs = [browser(1)];
    m.web.mockRejectedValue({ statusCode: 410 });
    expect(await sendPushNotification("u", alert)).toMatchObject(none);
  });

  it("fails, sending nothing, when the person's devices cannot be read, so it is tried again", async () => {
    m.readFails = true;
    m.app.mockResolvedValue({ status: "none", devices: 0 });
    await expect(sendPushNotification("u", alert)).rejects.toThrow(
      "The person's devices could not be read."
    );
    expect(m.app).not.toHaveBeenCalled();
    m.readFails = false;
    m.subs = [browser(1)];
    expect((await sendPushNotification("u", alert)).outcome).toBe("sent");
  });

  it("asks for a retry only when a retry could work", async () => {
    m.subs = [browser(1)];
    m.web.mockRejectedValue({ statusCode: 503 });
    const busy = await sendPushNotification("u", alert);
    expect(busy.outcome).toBe("failed");
    expect(busy.notSentReason).toBeUndefined();
    m.web.mockRejectedValue({ statusCode: 403 });
    expect(await sendPushNotification("u", alert)).toMatchObject({
      outcome: "refused",
      notSentReason: "the alert service refused it",
    });
    expect(m.removed).not.toHaveBeenCalled();
    m.subs = [];
    m.app.mockResolvedValue({
      status: "failed",
      devices: 0,
      error: "x",
      permanent: true,
    });
    expect((await sendPushNotification("u", alert)).outcome).toBe("refused");
    m.app.mockResolvedValue({ status: "failed", devices: 0, error: "x" });
    expect((await sendPushNotification("u", alert)).outcome).toBe("failed");
  });

  it("gives up on a push service that never answers", async () => {
    vi.useFakeTimers();
    try {
      m.subs = [browser(1), browser(2)];
      m.web.mockReturnValueOnce(new Promise(() => {}));
      const sending = sendPushNotification("u", alert);
      await vi.advanceTimersByTimeAsync(WEB_PUSH_TIMEOUT_MS);
      const result = await sending;
      expect(result.results.map(r => r.status)).toEqual(["failed", "sent"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives each alert an end, a day unless told", async () => {
    m.subs = [browser(1)];
    await sendPushNotification("u", alert);
    await sendPushNotification("u", { ...alert, ttlSeconds: 3600 });
    const options = m.web.mock.calls.map(call => call[2]);
    expect(options).toMatchObject([
      { TTL: 86400, timeout: WEB_PUSH_TIMEOUT_MS },
      { TTL: 3600 },
    ]);
  });

  it("sends once to a browser saved twice, and never to an unknown address", async () => {
    m.subs = [
      browser(1),
      { ...browser(1), id: 2 },
      { ...browser(3), endpoint: "http://127.0.0.1:3000/admin" },
    ];
    const result = await sendPushNotification("u", alert);
    expect(m.web).toHaveBeenCalledTimes(1);
    expect(result.results.map(r => r.status)).toEqual(["sent", "refused"]);
  });

  it("does not retry browsers while the server has no usable keys", async () => {
    m.ready = false;
    m.subs = [browser(1)];
    expect((await sendPushNotification("u", alert)).outcome).toBe("refused");
    expect(m.web).not.toHaveBeenCalled();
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

describe("subscribeToPush", () => {
  const input = {
    endpoint: browser(1).endpoint,
    keys: { p256dh: "p", auth: "a" },
    userAgent: "x".repeat(400),
  };
  /** A stand-in that records what is locked, read and written, in order. */
  function database(rows: { id: number }[]) {
    const did: Array<[string, any?]> = [];
    m.tx = {
      select: () => ({
        from: () => ({
          where: () =>
            Object.assign(
              Promise.resolve().then(() => {
                did.push(["read"]);
                return rows;
              }),
              {
                for: async (how: string) => {
                  did.push(["lock", how]);
                  return [{ id: "u" }];
                },
              }
            ),
        }),
      }),
      insert: () => ({
        values: async (value: any) => {
          did.push(["insert", value]);
          return [{ insertId: 9 }];
        },
      }),
      update: () => ({
        set: (value: any) => ({
          where: async () => void did.push(["update", value]),
        }),
      }),
      delete: () => ({ where: async () => void did.push(["delete"]) }),
    };
    return did;
  }

  it("holds the person's row before looking, and fits the browser's name in its column", async () => {
    const did = database([]);
    expect(await subscribeToPush("u", input)).toEqual({
      success: true,
      subscriptionId: 9,
    });
    expect(did[0]).toEqual(["lock", "update"]);
    expect(did.at(-1)?.[0]).toBe("insert");
    expect(did.at(-1)?.[1].userAgent).toHaveLength(255);
  });

  it("keeps one row for a browser, for the person who turned alerts on last", async () => {
    const did = database([{ id: 4 }, { id: 5 }]);
    expect((await subscribeToPush("u", input)).subscriptionId).toBe(4);
    const writes = did.filter(([what]) => !["lock", "read"].includes(what));
    expect(writes.map(([what]) => what)).toEqual(["update", "delete"]);
    expect(writes[0][1].userId).toBe("u");
  });

  it("refuses an address that is not a browser's push service", async () => {
    const did = database([]);
    await expect(
      subscribeToPush("u", { ...input, endpoint: "https://evil.test/x" })
    ).rejects.toThrow();
    expect(did).toEqual([]);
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
