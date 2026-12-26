import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  native: true,
  navigate: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => m.native },
}));
vi.mock("wouter/use-browser-location", () => ({ navigate: m.navigate }));

// The installed plugin itself runs here; only the native side under cordova.exec is stood in for.
const phone = {
  permission: false,
  allows: true,
  optedIn: true,
  id: null as string | null,
  calls: [] as Array<[string, unknown[] | undefined]>,
  click: null as null | ((event: unknown) => void),
};
function exec(
  ok: (value?: unknown) => void,
  _fail: unknown,
  _service: string,
  action: string,
  args?: unknown[]
) {
  phone.calls.push([action, args]);
  if (action === "getPermissionInternal") ok(phone.permission);
  else if (action === "getPushSubscriptionId") ok(phone.id);
  else if (action === "getPushSubscriptionOptedIn") ok(phone.permission && phone.optedIn);
  else if (action === "requestPermission") {
    phone.permission = phone.allows;
    if (phone.allows) phone.id = "device";
    ok(phone.allows);
  } else if (action === "optOutPushSubscription") phone.optedIn = false;
  else if (action === "optInPushSubscription") phone.optedIn = true;
  else if (action === "addNotificationClickListener") phone.click = ok;
}
const named = (action: string) => phone.calls.filter(c => c[0] === action);
const load = () => import("./onesignal");

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("VITE_ONESIGNAL_APP_ID", "app-id");
  localStorage.clear();
  m.native = true;
  Object.assign(phone, {
    permission: false,
    allows: true,
    optedIn: true,
    id: null,
    calls: [],
    click: null,
  });
  const w = window as any;
  w.cordova = { exec };
  delete w.plugins;
  // what the page finds at window.OneSignal: the plugin's whole module, not the plugin. The plugin is
  // made afresh, since the installed module keeps one (and its listeners) between tests
  const plugin = await import("onesignal-cordova-plugin");
  delete w.plugins;
  w.OneSignal = { ...plugin, default: new plugin.OneSignalPlugin() };
});
afterEach(() => {
  vi.unstubAllEnvs();
  const w = window as any;
  delete w.cordova;
  delete w.plugins;
  delete w.OneSignal;
});

describe("the native notification plugin", () => {
  it("starts it and reads that alerts are off", async () => {
    const { nativePushState } = await load();
    expect(await nativePushState()).toEqual({
      available: true,
      permission: false,
      registered: false,
    });
    expect(named("init")).toEqual([["init", ["app-id"]]]);
  });

  it("is on once the phone allows it and the device is signed up", async () => {
    const { enableNativePush, isSubscribed } = await load();
    expect(await enableNativePush()).toEqual({
      available: true,
      permission: true,
      registered: true,
    });
    expect(await isSubscribed()).toBe(true);
  });

  it("is not on when the phone says no", async () => {
    phone.allows = false;
    const { enableNativePush } = await load();
    expect(await enableNativePush()).toMatchObject({
      permission: false,
      registered: false,
    });
  });

  it("can be turned off in the app, and on again", async () => {
    const { enableNativePush, disableNativePush } = await load();
    await enableNativePush();
    expect(await disableNativePush()).toEqual({
      available: true,
      permission: true,
      registered: false,
    });
    expect((await enableNativePush()).registered).toBe(true);
  });

  it("does nothing at all on the website", async () => {
    m.native = false;
    const os = await load();
    await os.initializeOneSignal();
    await os.setExternalUserId("client-1");
    await os.removeExternalUserId();
    expect(phone.calls).toEqual([]);
    expect(os.isOneSignalAvailable()).toBe(false);
  });

  it("is not on while allowed but not signed up yet", async () => {
    phone.permission = true;
    const { nativePushState } = await load();
    expect(await nativePushState()).toMatchObject({
      permission: true,
      registered: false,
    });
  });

  it("is unavailable, without error, when no OneSignal app id was built in", async () => {
    vi.stubEnv("VITE_ONESIGNAL_APP_ID", "");
    const { nativePushState } = await load();
    expect((await nativePushState()).available).toBe(false);
    expect(phone.calls).toEqual([]);
  });

  it("signs the device in and out with the account, printing no ids", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { setExternalUserId, removeExternalUserId } = await load();
    await setExternalUserId("client-1");
    expect(named("login").at(-1)).toEqual(["login", ["client-1"]]);
    await removeExternalUserId();
    expect(named("logout")).toHaveLength(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain("client-1");
    log.mockRestore();
  });

  it("opens the page of a tapped alert, listening only once", async () => {
    const { initializeOneSignal } = await load();
    await Promise.all([initializeOneSignal(), initializeOneSignal()]);
    await initializeOneSignal();
    expect(named("addNotificationClickListener")).toHaveLength(1);
    phone.click!({ notification: { additionalData: { url: "/chat/7" } } });
    expect(m.navigate.mock.calls).toEqual([["/chat/7"]]);
  });
});

describe("notificationPath", () => {
  it("only opens pages of the app, for the person signed in", async () => {
    const { notificationPath } = await load();
    localStorage.setItem("manus-runtime-user-info", '{"id":"client-1"}');
    expect(
      notificationPath({ url: "/chat/7", recipientUserId: "client-1" })
    ).toBe("/chat/7");
    expect(
      notificationPath({ url: "/chat/7", recipientUserId: "someone" })
    ).toBeNull();
    for (const url of ["/", "//evil.test", "https://evil.test", "/\\x", 4])
      expect(notificationPath({ url })).toBeNull();
    expect(notificationPath(undefined)).toBeNull();
  });
});
