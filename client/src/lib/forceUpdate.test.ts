import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forceUpdate } from "./forceUpdate";

const OWNER = "tattoi-notification-owner";
const PRECACHE = "artist-booking-precache-v3";
let names: string[];
const unregister = vi.fn();
const place = { href: "https://tattoi.test/settings?x=1" };

function worker(registration: object | undefined) {
  const target = new EventTarget();
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: Object.assign(target, {
      getRegistration: async () => registration,
      getRegistrations: async () => [{ unregister }],
    }),
  });
  return target;
}
beforeEach(() => {
  vi.clearAllMocks();
  names = [OWNER, PRECACHE, "images-v3"];
  place.href = "https://tattoi.test/settings?x=1";
  vi.stubGlobal("location", place);
  vi.stubGlobal("caches", {
    keys: async () => [...names],
    delete: async (name: string) => {
      names = names.filter(n => n !== name);
      return true;
    },
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (navigator as any).serviceWorker;
});

describe("forceUpdate", () => {
  it("hands over to the new worker without unregistering or forgetting who is signed in", async () => {
    const waiting = { postMessage: vi.fn() };
    const target = worker({
      update: async () => {},
      installing: null,
      waiting,
    });
    waiting.postMessage.mockImplementation(() =>
      target.dispatchEvent(new Event("controllerchange"))
    );
    await forceUpdate();
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(unregister).not.toHaveBeenCalled();
    expect(names).toEqual([OWNER, PRECACHE]);
    expect(place.href).toMatch(/^https:\/\/tattoi\.test\/settings\?_v=\d+$/);
  });

  it("waits for a new worker that is still installing", async () => {
    const installing = Object.assign(new EventTarget(), {
      state: "installing",
    });
    const registration: any = {
      update: async () => {},
      installing,
      waiting: null,
    };
    const target = worker(registration);
    const waiting = {
      postMessage: vi.fn(() =>
        target.dispatchEvent(new Event("controllerchange"))
      ),
    };
    setTimeout(() => {
      installing.state = "installed";
      registration.waiting = waiting;
      installing.dispatchEvent(new Event("statechange"));
    }, 5);
    await forceUpdate();
    expect(waiting.postMessage).toHaveBeenCalled();
  });

  it("drops the saved app, never the owner, when the update check fails online", async () => {
    worker({
      update: async () => Promise.reject(new Error("no")),
      installing: null,
      waiting: null,
    });
    await forceUpdate();
    expect(names).toEqual([OWNER]);
    expect(unregister).not.toHaveBeenCalled();
  });

  it("keeps everything when there is no connection", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    worker({
      update: async () => Promise.reject(new Error("offline")),
      installing: null,
      waiting: null,
    });
    await forceUpdate();
    expect(names).toHaveLength(3);
  });
});
