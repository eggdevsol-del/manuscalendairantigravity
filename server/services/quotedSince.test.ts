// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { memoryDb } from "./testing/memoryDb";

const m = vi.hoisted(() => ({ memory: null as any }));
vi.mock("./core", () => ({
  getDb: async () => m.memory.db,
  withDatabaseTransaction: vi.fn(),
}));
import { getQuotedSince } from "./consultationService";

const request = (id: number, conversationId: number | null, over = {}) => ({
  id,
  conversationId,
  status: "pending",
  createdAt: "2026-12-10 01:00:00",
  ...over,
});
const quote = (id: number, conversationId: number, over = {}) => ({
  id,
  artistId: "artist",
  conversationId,
  source: "quote",
  createdAt: "2026-12-11 01:00:00",
  ...over,
});

beforeEach(() => {
  m.memory = memoryDb({
    sessionPlans: [
      quote(1, 11),
      quote(2, 12, { createdAt: "2026-12-01 01:00:00" }),
      quote(3, 13, { source: "booknow" }),
      quote(4, 14, { artistId: "someone" }),
    ],
  });
});

it("finds only waiting requests this artist quoted after they were sent", async () => {
  const found = await getQuotedSince("artist", [
    request(1, 11),
    request(2, 12), // the quote is older than the request
    request(3, 13), // the client booked a time themselves
    request(4, 14), // another artist's quote
    request(5, null),
    request(6, 11, { status: "responded" }),
  ]);
  expect([...found]).toEqual([1]);
});
