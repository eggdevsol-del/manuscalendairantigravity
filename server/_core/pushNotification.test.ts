// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { idempotencyUuid, sendAppPush } from "./pushNotification";

const fetchMock = vi.fn();
const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const user = (...subscriptions: object[]) => answer({ subscriptions });
const phone = (id: string, over = {}) => ({
  id,
  type: "iOSPush",
  token: `token-${id}`,
  enabled: true,
  ...over,
});
const alert = {
  userId: "client-1",
  title: "Booking confirmed",
  message: "See you Friday",
  path: "/chat/7",
  dedupeKey: "outbox-42",
};
const sentBody = () => JSON.parse(fetchMock.mock.calls[1][1].body);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("VITE_ONESIGNAL_APP_ID", "app-id");
  vi.stubEnv("ONESIGNAL_API_KEY", "os_v2_app_test");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("sendAppPush", () => {
  it("does nothing at all when OneSignal is not set up", async () => {
    vi.stubEnv("ONESIGNAL_API_KEY", "");
    expect(await sendAppPush(alert)).toEqual({ status: "off", devices: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends only to app devices with alerts on, once each, never to a browser", async () => {
    fetchMock
      .mockResolvedValueOnce(
        user(
          phone("iphone"),
          phone("android", { type: "AndroidPush" }),
          phone("reinstalled", { token: "token-iphone" }),
          phone("off", { enabled: false }),
          phone("chrome", { type: "ChromePush" }),
          phone("mail", { type: "Email" })
        )
      )
      .mockResolvedValueOnce(answer({ id: "message" }));
    expect(await sendAppPush(alert)).toEqual({ status: "sent", devices: 2 });
    expect(sentBody().include_subscription_ids).toEqual([
      "reinstalled",
      "android",
    ]);
  });

  it("puts the page in the data, not a web address that would leave the app", async () => {
    fetchMock
      .mockResolvedValueOnce(user(phone("iphone")))
      .mockResolvedValueOnce(answer({ id: "message" }));
    await sendAppPush({ ...alert, data: { conversationId: 7 } });
    expect(sentBody()).not.toHaveProperty("url");
    expect(sentBody().data).toEqual({
      conversationId: 7,
      url: "/chat/7",
      recipientUserId: "client-1",
    });
  });

  it("retries with the same key, so a lost answer never becomes a second alert", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock
      .mockResolvedValueOnce(user(phone("iphone")))
      .mockRejectedValueOnce(new Error("socket closed"))
      .mockResolvedValueOnce(user(phone("iphone")))
      .mockResolvedValueOnce(answer({ id: "message" }));
    expect((await sendAppPush(alert)).status).toBe("failed");
    expect((await sendAppPush(alert)).status).toBe("sent");
    const keys = [1, 3].map(
      i => JSON.parse(fetchMock.mock.calls[i][1].body).idempotency_key
    );
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    expect(idempotencyUuid("another")).not.toBe(keys[0]);
    // the same after a restart or on another server: worked out from the key alone
    expect(idempotencyUuid("outbox-42:client-1")).toBe(keys[0]);
  });

  it("says none when the person has no app, or no device is still subscribed", async () => {
    fetchMock.mockResolvedValueOnce(answer({}, 404));
    expect((await sendAppPush(alert)).status).toBe("none");
    fetchMock
      .mockResolvedValueOnce(user(phone("iphone")))
      .mockResolvedValueOnce(
        answer({
          id: "",
          errors: ["All included players are not subscribed"],
        })
      );
    expect((await sendAppPush(alert)).status).toBe("none");
  });

  it("fails without throwing, and never logs a device id or token", async () => {
    const logs = (["log", "warn", "error"] as const).map(level =>
      vi.spyOn(console, level).mockImplementation(() => {})
    );
    fetchMock
      .mockResolvedValueOnce(user(phone("secret-device")))
      .mockResolvedValueOnce(
        answer({ errors: ["secret-device is invalid"] }, 400)
      );
    expect((await sendAppPush(alert)).status).toBe("failed");
    const printed = JSON.stringify(logs.map(l => l.mock.calls));
    expect(printed).not.toContain("secret-device");
    expect(printed).toContain("400");
  });

  it("says when a retry would be turned down again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [status, permanent] of [
      [401, true],
      [429, undefined],
      [500, undefined],
    ] as const) {
      fetchMock.mockResolvedValueOnce(answer({}, status));
      const result = await sendAppPush(alert);
      expect(result.status).toBe("failed");
      expect(result.permanent).toBe(permanent);
    }
  });

  it("uses the scheme each kind of key needs", async () => {
    fetchMock.mockImplementation(async () => answer({}, 404));
    await sendAppPush(alert);
    vi.stubEnv("ONESIGNAL_API_KEY", "legacy");
    await sendAppPush(alert);
    expect(fetchMock.mock.calls.map(c => c[1].headers.Authorization)).toEqual([
      "Key os_v2_app_test",
      "Basic legacy",
    ]);
  });
});
