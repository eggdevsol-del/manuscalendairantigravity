// @vitest-environment node
import webpush from "web-push";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const load = () => import("./webPushSetup");
const keys = webpush.generateVAPIDKeys();

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("VAPID_PUBLIC_KEY", keys.publicKey);
  vi.stubEnv("VAPID_PRIVATE_KEY", keys.privateKey);
  vi.stubEnv("VAPID_SUBJECT", "mailto:alerts@tattoi.test");
  vi.stubEnv("SUPPORT_EMAIL", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("webPushReady", () => {
  it("is ready with good keys, whichever contact is set", async () => {
    for (const [subject, support] of [
      ["mailto:alerts@tattoi.test", ""],
      ["alerts@tattoi.test", ""],
      ["", "help@tattoi.test"],
      ["", ""],
    ]) {
      vi.resetModules();
      vi.stubEnv("VAPID_SUBJECT", subject);
      vi.stubEnv("SUPPORT_EMAIL", support);
      const setup = await load();
      expect(setup.webPushReady()).toBe(true);
      expect(setup.webPushPublicKey()).toBe(keys.publicKey);
    }
  });

  it("turns browser alerts off, without stopping the server or printing the key, when a key is mistyped", async () => {
    vi.stubEnv("VAPID_PRIVATE_KEY", "not-a-key");
    const setup = await load();
    expect(setup.webPushReady()).toBe(false);
    expect(setup.webPushPublicKey()).toBe("");
    const printed = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(printed).toContain("VAPID");
    expect(printed).not.toContain("not-a-key");
  });

  it("is off when a key is missing", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "");
    expect((await load()).webPushReady()).toBe(false);
  });
});

describe("isPushEndpoint", () => {
  it("takes the browsers' push services and nothing else", async () => {
    const { isPushEndpoint } = await load();
    for (const url of [
      "https://fcm.googleapis.com/fcm/send/a:b",
      "https://web.push.apple.com/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://wns2-by3p.notify.windows.com/w/?token=abc",
    ])
      expect(isPushEndpoint(url), url).toBe(true);
    for (const url of [
      "http://fcm.googleapis.com/fcm/send/a",
      "https://fcm.googleapis.com:8443/a",
      "https://user@fcm.googleapis.com/a",
      "https://fcm.googleapis.com.evil.test/a",
      "https://evilnotify.windows.com/a",
      "https://localhost/a",
      "https://169.254.169.254/latest",
      "words",
      "",
      `https://web.push.apple.com/${"a".repeat(500)}`,
    ])
      expect(isPushEndpoint(url), url).toBe(false);
  });
});
