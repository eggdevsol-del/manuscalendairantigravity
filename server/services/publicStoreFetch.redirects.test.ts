// @vitest-environment node
import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({
  lookup: vi.fn(),
  answers: {} as Record<string, any>,
  asked: [] as string[],
}));
vi.mock("node:dns/promises", () => ({
  default: { lookup: f.lookup },
  lookup: f.lookup,
}));
vi.mock("node:https", () => {
  const request = (url: URL, _options: unknown, done: (r: any) => void) => {
    f.asked.push(url.href);
    const call = Object.assign(new EventEmitter(), {
      end: () => {
        const answer = f.answers[url.href] ?? { status: 404 };
        const incoming = Object.assign(new EventEmitter(), {
          statusCode: answer.status ?? 200,
          headers: answer.location ? { location: answer.location } : {},
          destroy(error: Error) {
            this.emit("error", error);
          },
        });
        done(incoming);
        incoming.emit("data", Buffer.from(answer.body ?? ""));
        incoming.emit("end");
      },
    });
    return call;
  };
  return { default: { request }, request };
});
import { publicStoreFetch } from "./publicStoreFetch";

beforeEach(() => {
  f.asked.length = 0;
  f.lookup.mockReset().mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
  f.answers = {};
});
const go = (to: string) => ({ status: 301, location: to });

it("follows a store between its bare and www names", async () => {
  f.answers = {
    "https://ink.example.com/": go("https://www.ink.example.com/"),
    "https://www.ink.example.com/": { body: "hi" },
  };
  expect(await (await publicStoreFetch("https://ink.example.com")).text()).toBe(
    "hi"
  );
});
it("refuses another website, plain http and private addresses, without asking them", async () => {
  f.answers = { "https://ink.example.com/": go("https://other.example.com/") };
  await expect(publicStoreFetch("https://ink.example.com")).rejects.toThrow(
    "import:other_site"
  );
  f.answers = { "https://ink.example.com/": go("http://ink.example.com/") };
  await expect(publicStoreFetch("https://ink.example.com")).rejects.toThrow(
    "import:not_https"
  );
  await expect(publicStoreFetch("http://ink.example.com")).rejects.toThrow(
    "import:not_https"
  );
  f.lookup.mockResolvedValue([
    { address: "8.8.8.8", family: 4 },
    { address: "10.0.0.1", family: 4 },
  ]);
  await expect(publicStoreFetch("https://ink.example.com")).rejects.toThrow(
    "import:address"
  );
  expect(f.asked).toEqual([
    "https://ink.example.com/",
    "https://ink.example.com/",
  ]);
});
it("stops when an import has used up its size or time", async () => {
  f.answers = { "https://ink.example.com/": { body: "x".repeat(60) } };
  const budget = { signal: new AbortController().signal, bytesLeft: 100 };
  await publicStoreFetch("https://ink.example.com", { budget });
  await expect(
    publicStoreFetch("https://ink.example.com", { budget })
  ).rejects.toThrow("import:too_large");
  await expect(
    publicStoreFetch("https://ink.example.com", {
      budget: { signal: AbortSignal.abort(), bytesLeft: 100 },
    })
  ).rejects.toThrow("import:too_large");
});
it("gives up on an address lookup when the caller does", async () => {
  f.lookup.mockReturnValue(new Promise(() => {}));
  const stop = new AbortController();
  const asked = publicStoreFetch("https://ink.example.com", {
    signal: stop.signal,
  });
  stop.abort();
  await expect(asked).rejects.toThrow("import:unavailable");
});
