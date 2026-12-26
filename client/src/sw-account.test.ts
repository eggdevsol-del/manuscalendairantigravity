// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, it, expect, vi } from "vitest";
function worker(windows: any[] = []) {
  const handlers: Record<string, Function> = {};
  const store = new Map(); const show = vi.fn(); const openWindow = vi.fn(); const subscribe = vi.fn(async () => {}); const deleted: string[] = [];
  const source = readFileSync(new URL("./sw.js", import.meta.url), "utf8");
  runInNewContext(source.slice(source.indexOf('const ownerCache')), {
    self: { location: { origin: "https://fixture.test" }, addEventListener: (name: string, fn: Function) => handlers[name] = fn, registration: { showNotification: show, pushManager: { subscribe } } },
    clients: { matchAll: async () => windows, openWindow },
    caches: { keys: async () => ["tattoi-notification-owner", "images-v1"], delete: async (name: string) => deleted.push(name), open: async () => ({ match: async (key: string) => store.get(key)?.clone(), put: async (key: string, value: any) => store.set(key, value) }) },
    Response, URL, console: { log() {}, error() {} },
  });
  const fire = async (name: string, data: any) => {
    let pending: Promise<any> | undefined;
    handlers[name]({ ...(name === "pushsubscriptionchange" ? data : {}), notification: { data, close() {} }, ports: [], data: name === "push" ? data && { json: () => { if (typeof data === "string") throw new Error("not JSON"); return data; } } : data, waitUntil: (p: Promise<any>) => pending = p });
    await pending;
  };
  return { show, fire, openWindow, subscribe, deleted };
}
describe("account-bound PWA push", () => {
  it("shows neutral words, and nothing else, for an alert to somebody else", async () => {
    const w = worker();
    await w.fire("message", { type: "NOTIFICATION_OWNER", userId: "client" });
    await w.fire("push", { title: "Artist payment", body: "Mia paid", data: { recipientUserId: "artist", url: "/chat/7", tag: "Mia" } });
    expect(w.show).toHaveBeenCalledTimes(1);
    expect(w.show.mock.calls[0]).toMatchObject(["Tattoi", { body: "You have a new update in Tattoi." }]);
    expect(JSON.stringify(w.show.mock.calls[0])).not.toMatch(/Artist|Mia|artist|chat/);
    await w.fire("push", { title: "Client payment", data: { recipientUserId: "client" } });
    expect(w.show.mock.calls[1][0]).toBe("Client payment");
    await w.fire("message", { type: "NOTIFICATION_OWNER", userId: "" });
    await w.fire("push", { title: "Client payment", data: { recipientUserId: "client" } });
    expect(w.show.mock.calls[2][0]).toBe("Tattoi");
  });
  it("shows something for every push, even one it cannot read", async () => {
    const w = worker();
    for (const data of [null, "words", {}, { custom: {}, title: "Hi" }])
      await w.fire("push", data);
    expect(w.show).toHaveBeenCalledTimes(4);
  });
  it("still knows who is signed in after the caches are cleared", async () => {
    const w = worker();
    await w.fire("message", { type: "CLEAR_CACHES" });
    expect(w.deleted).toEqual(["images-v1"]);
  });
  it("opens the page of a tapped alert, but never somebody else's", async () => {
    const w = worker();
    await w.fire("message", { type: "NOTIFICATION_OWNER", userId: "client" });
    await w.fire("notificationclick", { url: "/chat/7", recipientUserId: "client" });
    await w.fire("notificationclick", { url: "/chat/8", recipientUserId: "artist" });
    expect(w.openWindow.mock.calls.map(([url]) => decodeURIComponent(url))).toEqual([
      "https://fixture.test/?deeplink=/chat/7",
      "https://fixture.test/?deeplink=/",
    ]);
  });
  it("signs up again when the browser drops the subscription, and tells the open page", async () => {
    const page = { postMessage: vi.fn() };
    const w = worker([page]);
    await w.fire("pushsubscriptionchange", { oldSubscription: { options: { applicationServerKey: "key" } } });
    expect(w.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: "key" });
    expect(page.postMessage).toHaveBeenCalledWith({ type: "ALERTS_CHANGED" });
  });
  it("loads nothing from another company", () => {
    expect(readFileSync(new URL("./sw.js", import.meta.url), "utf8")).not.toMatch(/onesignal/i);
  });
  it("files each alert under its own label, so only news about the same thing replaces it", async () => {
    const w = worker();
    const push = (title: string, tag?: string) =>
      w.fire("push", { title, body: "Hello", data: { url: "/chat/12", tag } });
    await push("Mia Chen", "Mia Chen:conversationId-12");
    await push("New booking request", "New booking request:consultationId-3");
    await push("Mia Chen");
    await push("Ana Ruiz");
    const tags = w.show.mock.calls.map(([, options]) => options.tag);
    expect(tags.slice(0, 2)).toEqual([
      "Mia Chen:conversationId-12",
      "New booking request:consultationId-3",
    ]);
    expect(new Set(tags).size).toBe(4);
  });
});
