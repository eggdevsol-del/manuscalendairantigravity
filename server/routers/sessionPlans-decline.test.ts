// @vitest-environment node
/** A declined quote tells the artist, a withdrawn one tells the client: once, and never past a block. */
import { beforeEach, expect, it, vi } from "vitest";
import { memoryDb, type MemoryDb } from "../services/testing/memoryDb";

const m = vi.hoisted(() => ({ mem: null as any }));
vi.mock("../db", () => ({ getDb: async () => m.mem.db }));
vi.mock("../services/core", async original => ({
  ...(await original<typeof import("../services/core")>()),
  withDatabaseTransaction: (work: (tx: unknown) => unknown) =>
    m.mem.db.transaction(work),
}));
vi.mock("../services/stripe", () => ({ stripe: { paymentIntents: {} } }));
vi.mock("../services/offerAvailability", () => ({
  offersEnabled: () => false,
}));
vi.mock("../services/waitlistOffers", async original => ({
  ...(await original<typeof import("../services/waitlistOffers")>()),
  returnPlanEntry: async () => {},
}));
import { sessionPlansRouter } from "./sessionPlans";

const as = (id: string, name: string) =>
  sessionPlansRouter.createCaller({
    user: { id, name, role: id === "artist" ? "artist" : "client" },
    req: {},
    res: {},
  } as any);
const client = () => as("client", "Sam Hill");
const artist = () => as("artist", "Jo Park");
const seed = (plan: object = {}, over: Record<string, any[]> = {}) => {
  m.mem = memoryDb({
    sessionPlans: [
      {
        id: 7,
        artistId: "artist",
        clientId: "client",
        conversationId: 101,
        status: "pending",
        source: "quote",
        projectName: "Koi sleeve",
        stripeSessionId: null,
        ...plan,
      },
    ],
    conversations: [{ id: 101, lastMessageAt: "2026-01-01 00:00:00" }],
    messages: [],
    notification_outbox: [],
    user_blocks: [],
    ...over,
  });
};
const mem = () => m.mem as MemoryDb;
const pushes = () =>
  (mem().tables.notification_outbox ?? []).map(r => JSON.parse(r.payloadJson));

beforeEach(() => seed());

it("tells the artist who declined, once, and moves the conversation up", async () => {
  await client().decline({ sessionPlanId: 7 });
  expect(pushes()).toEqual([
    {
      targetUserId: "artist",
      title: "Quote declined",
      body: "Sam Hill declined your quote for Koi sleeve. Nothing was charged.",
      url: "/chat/101",
      data: { type: "session_plan_declined", sessionPlanId: 7 },
    },
  ]);
  expect(mem().tables.messages).toHaveLength(1);
  expect(mem().tables.conversations[0].lastMessageAt).not.toBe(
    "2026-01-01 00:00:00"
  );
  await expect(client().decline({ sessionPlanId: 7 })).rejects.toBeTruthy();
  expect(pushes()).toHaveLength(1);
});

it("tells the client a quote was withdrawn", async () => {
  await artist().withdraw({ sessionPlanId: 7 });
  expect(pushes()).toEqual([
    expect.objectContaining({
      targetUserId: "client",
      title: "Quote withdrawn",
      body: "Jo Park took back their quote for Koi sleeve. Nothing was charged.",
      url: "/chat/101",
    }),
  ]);
  expect(mem().tables.conversations[0].lastMessageAt).not.toBe(
    "2026-01-01 00:00:00"
  );
});

it("calls a quote a quote in the conversation too", async () => {
  await client().decline({ sessionPlanId: 7 });
  expect(mem().tables.messages[0].content).toMatch(/^Quote declined/);
  seed();
  await artist().withdraw({ sessionPlanId: 7 });
  expect(mem().tables.messages[0].content).toMatch(/^Quote withdrawn/);
});

it("does not call a let-go booking a quote", async () => {
  seed({ source: "booknow", projectName: null });
  await client().decline({ sessionPlanId: 7 });
  expect(pushes()[0]).toMatchObject({
    title: "Booking not finished",
    body: "Sam Hill let go of the time they were booking. Nothing was charged.",
  });
  expect(mem().tables.messages[0].content).toMatch(/^Booking not finished/);
});

it("alerts nobody past a block, and still writes the line in the conversation", async () => {
  seed({}, { user_blocks: [{ blockerId: "artist", blockedId: "client" }] });
  await client().decline({ sessionPlanId: 7 });
  expect(pushes()).toEqual([]);
  expect(mem().tables.messages).toHaveLength(1);
});

it("queues nothing for the record an unclaimed request is kept under", async () => {
  seed({ clientId: "client_lead_9" });
  await artist().withdraw({ sessionPlanId: 7 });
  expect(pushes()).toEqual([]);
  expect(mem().tables.messages).toHaveLength(1);
});
