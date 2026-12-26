import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "BAEC"; // the bytes 4, 1, 2
const bytes = (...values: number[]) => new Uint8Array(values).buffer;
let current: any;
const pushManager = {
  getSubscription: vi.fn(async () => current),
  subscribe: vi.fn(),
};
function subscription(key = bytes(4, 1, 2), endpoint = "https://push/new") {
  const sub: any = {
    endpoint,
    options: { applicationServerKey: key },
    toJSON: () => ({ keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: vi.fn(async () => {
      if (current === sub) current = null;
      return true;
    }),
  };
  return sub;
}
const save = vi.fn(async () => {});
const sync = (userId = "ana", getKey = async () => KEY) =>
  alerts.syncAlerts({ userId, getKey, save });
let alerts: typeof import("./webAlerts");

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
  current = null;
  pushManager.subscribe.mockImplementation(
    async () => (current = subscription())
  );
  const registration = { pushManager };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      ready: Promise.resolve(registration),
      getRegistration: async () => registration,
    },
  });
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { permission: "granted" });
  alerts = await import("./webAlerts");
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (navigator as any).serviceWorker;
});

describe("keeping alerts on", () => {
  it("signs up again when an update dropped the subscription", async () => {
    alerts.rememberAlerts("ana", true);
    await sync();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: "https://push/new" })
    );
    expect(alerts.alertsNeedTap()).toBe(false);
  });

  it("signs up again when the server's key has changed, and not otherwise", async () => {
    alerts.rememberAlerts("ana", true);
    const old = (current = subscription(bytes(4, 9, 9), "https://push/old"));
    await sync();
    expect(old.unsubscribe).toHaveBeenCalled();
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ endpoint: "https://push/new" })
    );
    await sync();
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
  });

  it("asks for a tap when the browser will not do it quietly", async () => {
    alerts.rememberAlerts("ana", true);
    pushManager.subscribe.mockRejectedValue(new Error("needs a tap"));
    await sync();
    expect(alerts.alertsNeedTap()).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it("never signs up someone who turned them off or never asked", async () => {
    await sync();
    alerts.rememberAlerts("ana", false);
    await sync();
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("offers them back when an update lost them before choices were kept", async () => {
    await sync();
    expect(alerts.alertsNeedTap()).toBe(true);
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    // said no to it
    alerts.rememberAlerts("ana", false);
    await sync();
    expect(alerts.alertsNeedTap()).toBe(false);
  });

  it("offers nothing back where alerts were never allowed", async () => {
    vi.stubGlobal("Notification", { permission: "default" });
    await sync();
    expect(alerts.alertsNeedTap()).toBe(false);
  });

  it("keeps alerts turned on before choices were kept", async () => {
    current = subscription();
    await sync();
    expect(save).toHaveBeenCalledTimes(1);
    expect(alerts.alertsChoice("ana")).toBe("on");
  });

  it("does not hand one person's alerts to the next person to sign in", async () => {
    alerts.rememberAlerts("ana", true);
    const hers = (current = subscription());
    await sync("ben");
    expect(hers.unsubscribe).toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    await sync("ana");
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe("turning alerts on and off", () => {
  it("is on only once the server has it", async () => {
    alerts.rememberAlerts("ana", false);
    const options = { userId: "ana", publicKey: KEY };
    await expect(
      alerts.turnAlertsOn({
        ...options,
        save: async () => Promise.reject(new Error("offline")),
      })
    ).rejects.toThrow();
    expect(alerts.alertsChoice("ana")).toBe("off");
    await alerts.turnAlertsOn({ ...options, save });
    expect(alerts.alertsChoice("ana")).toBe("on");
  });

  it("turns off the browser and the server's row, and stays off", async () => {
    alerts.rememberAlerts("ana", true);
    const sub = (current = subscription());
    const remove = vi.fn(async () => {});
    await alerts.turnAlertsOff({ userId: "ana", remove });
    expect(remove).toHaveBeenCalledWith(sub.endpoint);
    expect(sub.unsubscribe).toHaveBeenCalled();
    await sync();
    expect(pushManager.subscribe).not.toHaveBeenCalled();
  });

  it("does not say off when neither side let go", async () => {
    alerts.rememberAlerts("ana", true);
    current = subscription();
    current.unsubscribe = async () => false;
    await expect(
      alerts.turnAlertsOff({
        userId: "ana",
        remove: async () => Promise.reject(new Error("offline")),
      })
    ).rejects.toThrow();
    expect(alerts.alertsChoice("ana")).toBe("on");
  });
});

describe("signing out", () => {
  it("removes this browser's row and keeps the choice", async () => {
    alerts.rememberAlerts("ana", true);
    current = subscription();
    const remove = vi.fn(async () => {});
    await alerts.leaveAlerts(remove);
    expect(remove).toHaveBeenCalledWith("https://push/new");
    expect(alerts.alertsChoice("ana")).toBe("on");
  });

  it("never holds up signing out", async () => {
    vi.useFakeTimers();
    current = subscription();
    let left = false;
    void alerts
      .leaveAlerts(() => new Promise(() => {}))
      .then(() => {
        left = true;
      });
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
    expect(left).toBe(true);
    current = subscription();
    await alerts.leaveAlerts(async () => Promise.reject(new Error("offline")));
  });
});

describe("needsHomeScreen", () => {
  const as = (userAgent: string, maxTouchPoints: number, installed = false) => {
    vi.stubGlobal("navigator", {
      userAgent,
      maxTouchPoints,
      standalone: installed,
    });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    return alerts.needsHomeScreen();
  };
  it("is for iPhone and iPad browsers only, not the installed app or a computer", () => {
    expect(as("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)", 5)).toBe(true);
    expect(as("Mozilla/5.0 (Macintosh; Intel Mac OS X)", 5)).toBe(true);
    expect(as("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)", 5, true)).toBe(false);
    expect(as("Mozilla/5.0 (Macintosh; Intel Mac OS X)", 0)).toBe(false);
    expect(as("Mozilla/5.0 (Linux; Android 15)", 5)).toBe(false);
  });
});
