// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ conversation: {} as any, update: vi.fn() }));
vi.mock("../db", () => ({
  getConsultationsForUser: async () => [
    { id: 1, artistId: "artist", clientId: "client" },
  ],
  getConsultation: async () => ({
    id: 1,
    artistId: "artist",
    clientId: "client",
  }),
  getUser: async (id: string) => ({
    id,
    name: id,
    role: id,
    password: "secret-hash",
    email: "private@example.test",
    signature: "private-signature",
  }),
  getConversationById: async () => mocks.conversation,
  updateConsultation: mocks.update,
}));
// createConsultation's transaction: the artist's row under its lock, their settings, and the
// client's thread with them, if any.
const tx = vi.hoisted(() => ({
  settings: undefined as any,
  conversation: undefined as any,
  inserts: [] as { table: string; value: any }[],
  locked: 0,
  // the client's history with the artist, as knownToArtist reads it
  history: {} as {
    consultation?: unknown;
    appointment?: unknown;
    plan?: unknown;
    artistMessage?: unknown;
  },
  asked: [] as string[],
}));
vi.mock("./core", async () => {
  const { getTableName } = await import("drizzle-orm");
  return {
    getDb: async () => null,
    withDatabaseTransaction: async (work: any) =>
      work({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: () => ({
                for: async () => {
                  tx.locked++;
                  return [{ id: "artist", role: "artist" }];
                },
              }),
            }),
          }),
        }),
        query: {
          artistSettings: { findFirst: async () => tx.settings },
          conversations: { findFirst: async () => tx.conversation },
          messages: {
            findFirst: async () => {
              tx.asked.push("messages");
              return tx.history.artistMessage;
            },
          },
          consultations: {
            findFirst: async () => {
              tx.asked.push("consultations");
              return tx.history.consultation;
            },
          },
          appointments: {
            findFirst: async () => {
              tx.asked.push("appointments");
              return tx.history.appointment;
            },
          },
          sessionPlans: {
            findFirst: async () => {
              tx.asked.push("sessionPlans");
              return tx.history.plan;
            },
          },
        },
        insert: (table: any) => ({
          values: async (value: any) => {
            tx.inserts.push({ table: getTableName(table), value });
            return [{ insertId: tx.inserts.length }];
          },
        }),
        update: () => ({ set: () => ({ where: async () => undefined }) }),
      }),
  };
});
import { consultationsRouter } from "../routers/consultations";
import { createConsultation } from "./consultationService";
const caller = () =>
  consultationsRouter.createCaller({
    user: { id: "artist", role: "artist" },
    req: {},
    res: {},
  } as any);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.conversation = { id: 3, artistId: "artist", clientId: "client" };
});
describe("consultation data boundaries", () => {
  it("returns only public participant fields", async () => {
    const result = await caller().list();
    for (const person of [result[0].artist, result[0].client]) {
      expect(person).not.toHaveProperty("password");
      expect(person).not.toHaveProperty("signature");
      expect(person).not.toHaveProperty("email");
    }
  });
  it("cannot attach an unrelated conversation", async () => {
    mocks.conversation.clientId = "another-client";
    await expect(
      caller().update({ id: 1, conversationId: 3 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("allows the consultation’s own conversation", async () => {
    await caller().update({ id: 1, conversationId: 3 });
    expect(mocks.update).toHaveBeenCalledWith(1, { conversationId: 3 });
  });
});

describe("a booking request to a paused artist", () => {
  const request = {
    artistId: "artist",
    clientId: "client",
    subject: "Booking request from Sam",
    description: "A small fern",
  };
  beforeEach(() => {
    tx.inserts = [];
    tx.locked = 0;
    tx.conversation = undefined;
    tx.settings = { userId: "artist", funnelEnabled: 0 };
    tx.history = {};
    tx.asked = [];
  });

  it("is refused for someone new to the artist, under the artist's lock, writing nothing", async () => {
    for (const settings of [
      { userId: "artist", funnelEnabled: 0 },
      { userId: "artist", funnelEnabled: null },
      undefined,
    ]) {
      tx.settings = settings;
      await expect(createConsultation(request)).rejects.toMatchObject({
        code: "CONFLICT",
        message: "This artist isn't taking new requests right now.",
      });
    }
    expect(tx.locked).toBe(3);
    expect(tx.inserts).toEqual([]);
  });

  it("is refused for a stranger who only opened an empty thread first", async () => {
    // conversations.getOrCreate lets any client open a thread with any artist, paused or not
    tx.conversation = { id: 7, artistId: "artist", clientId: "client" };
    await expect(createConsultation(request)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This artist isn't taking new requests right now.",
    });
    expect(tx.asked).toEqual([
      "consultations",
      "appointments",
      "sessionPlans",
      "messages",
    ]);
    expect(tx.inserts).toEqual([]);
  });

  it("is taken from a client with real history with the artist", async () => {
    tx.conversation = { id: 7, artistId: "artist", clientId: "client" };
    for (const history of [
      { consultation: { id: 2 } },
      { appointment: { id: 3 } },
      { plan: { id: 4 } },
      { artistMessage: { id: 5 } },
    ]) {
      tx.history = history;
      tx.inserts = [];
      const saved = await createConsultation(request);
      expect(saved).toMatchObject({ conversationId: 7 });
      expect(tx.inserts.map(i => i.table)).toEqual([
        "consultations",
        "messages",
        "notification_outbox",
      ]);
    }
  });

  it("is taken from a client with a past sitting even without a thread", async () => {
    tx.history = { appointment: { id: 3 } };
    const saved = await createConsultation(request);
    expect(saved.conversationId).toBe(1);
    expect(tx.inserts.map(i => i.table)[0]).toBe("conversations");
  });

  it("is taken from anyone while the booking page is on", async () => {
    tx.settings = { userId: "artist", funnelEnabled: 1 };
    const saved = await createConsultation(request);
    // history is read only while the page is paused
    expect(tx.asked).toEqual([]);
    expect(saved.conversationId).toBe(1);
    expect(tx.inserts[0]).toMatchObject({
      table: "conversations",
      value: { artistId: "artist", clientId: "client" },
    });
  });
});
