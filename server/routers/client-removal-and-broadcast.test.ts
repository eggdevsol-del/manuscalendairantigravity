// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  conversation: null as any,
  conversations: {} as Record<string, { id: number }>,
  preferences: [] as { userId: string; sms: number; push: number }[],
  related: [] as string[],
  relationships: vi.fn(),
  createAppointment: vi.fn(),
  createMessage: vi.fn(),
  createConversation: vi.fn(),
  overlap: vi.fn(),
  wipeAppointments: vi.fn(),
  wipeClients: vi.fn(),
  rawDelete: vi.fn(),
  /** A fake database for removeClient; the simple one above otherwise. */
  fake: null as null | FakeDatabase,
  placeholders: vi.fn(),
  blocked: false,
  inserted: vi.fn(),
}));
const database = {
  select: () => ({ from: () => ({ where: async () => m.preferences }) }),
  delete: m.rawDelete,
  insert: () => ({ values: m.inserted }),
};
vi.mock("../services/safety", () => ({
  messagingBlocked: async () => m.blocked,
}));
vi.mock("../db", () => ({
  getDb: async () => database,
  getConversationById: async () => m.conversation,
  getConversation: async (_artistId: string, clientId: string) =>
    m.conversations[clientId],
  getArtistSettings: async () => null,
  checkAppointmentOverlap: m.overlap,
  createAppointment: m.createAppointment,
  generateRequiredForms: vi.fn(),
  createMessage: m.createMessage,
  createConversation: m.createConversation,
  deleteAllAppointmentsForArtist: m.wipeAppointments,
  deleteAllClientsForArtist: m.wipeClients,
}));
vi.mock("../services/core", () => ({
  getDb: async () => m.fake?.db ?? database,
  withDatabaseTransaction: async (work: (db: any) => Promise<unknown>) =>
    m.fake ? m.fake.transaction(work) : work(database),
}));
// The last step's own checks are tested with the service (placeholder-clients.test.ts); here it is
// seen being called inside the same transaction, and does the delete the real one would.
vi.mock("../services/appointmentService", async importOriginal => ({
  ...(await importOriginal<object>()),
  removeUnusedPlaceholderClients: m.placeholders,
}));
vi.mock("../services/pushService", () => ({ hasActiveSubscription: vi.fn() }));
vi.mock("../services/userService", () => ({
  getClientRelationships: m.relationships,
  shareStudio: vi.fn(),
}));
vi.mock("../services/artistTimezone", () => ({
  artistTimezone: async () => "Australia/Brisbane",
}));

import { inArray } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "../services/whereTestKit";
import { appointmentsRouter } from "./appointments";
import { conversationsRouter } from "./conversations";

const as = (id: string, role: string) =>
  ({ user: { id, role }, req: {}, res: {} }) as any;
const sitting = {
  startTime: new Date("2030-03-04T00:00:00Z"),
  endTime: new Date("2030-03-04T02:00:00Z"),
  title: "Sleeve",
  serviceName: "Sleeve",
  price: 1,
  depositAmount: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.fake = null;
  m.blocked = false;
  m.conversation = { id: 4, artistId: "artist", clientId: "client" };
  m.conversations = {};
  m.preferences = [];
  m.overlap.mockResolvedValue(false);
  m.createAppointment.mockResolvedValue(undefined);
  m.relationships.mockImplementation(async () => ({
    related: new Set(m.related),
    unclaimed: new Set(),
  }));
});

describe("appointments.bookProject", () => {
  it("refuses the conversation's client, who would be naming their own price", async () => {
    await expect(
      appointmentsRouter
        .createCaller(as("client", "client"))
        .bookProject({ conversationId: 4, appointments: [sitting] })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("Only the artist"),
    });
    expect(m.createAppointment).not.toHaveBeenCalled();
  });

  it("refuses an artist who is not the conversation's artist", async () => {
    await expect(
      appointmentsRouter
        .createCaller(as("other-artist", "artist"))
        .bookProject({ conversationId: 4, appointments: [sitting] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.createAppointment).not.toHaveBeenCalled();
  });

  it("rejects a negative price", async () => {
    await expect(
      appointmentsRouter.createCaller(as("artist", "artist")).bookProject({
        conversationId: 4,
        appointments: [{ ...sitting, price: -5 }],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(m.createAppointment).not.toHaveBeenCalled();
  });

  it("still books for the conversation's artist", async () => {
    await appointmentsRouter.createCaller(as("artist", "artist")).bookProject({
      conversationId: 4,
      appointments: [sitting],
    });
    expect(m.createAppointment).toHaveBeenCalledWith(
      expect.objectContaining({
        artistId: "artist",
        clientId: "client",
        price: 1,
        status: "pending",
      })
    );
  });

  it("alerts the client, unless one of the two has blocked the other", async () => {
    m.createAppointment.mockResolvedValue({ id: 8 });
    const book = () =>
      appointmentsRouter.createCaller(as("artist", "artist")).bookProject({
        conversationId: 4,
        appointments: [sitting],
      });
    await book();
    expect(JSON.parse(m.inserted.mock.calls[0][0].payloadJson)).toMatchObject({
      targetUserId: "client",
      title: "Your booking is ready to review",
      url: "/chat/4",
    });
    m.inserted.mockClear();
    m.blocked = true;
    expect(await book()).toMatchObject({ success: true, count: 1 });
    expect(m.inserted).not.toHaveBeenCalled();
  });
});

describe("danger-zone wipes", () => {
  it("hands both wipes to the guarded service and deletes nothing itself", async () => {
    m.wipeAppointments.mockRejectedValue(new Error("Nothing was deleted"));
    m.wipeClients.mockResolvedValue({ success: true });
    await expect(
      appointmentsRouter
        .createCaller(as("artist", "artist"))
        .deleteAllForArtist()
    ).rejects.toThrow("Nothing was deleted");
    await conversationsRouter
      .createCaller(as("artist", "artist"))
      .deleteAllClientsForArtist();
    expect(m.wipeAppointments).toHaveBeenCalledWith("artist");
    expect(m.wipeClients).toHaveBeenCalledWith("artist");
    expect(m.rawDelete).not.toHaveBeenCalled();
  });

  it("is not open to clients", async () => {
    await expect(
      conversationsRouter
        .createCaller(as("client", "client"))
        .deleteAllClientsForArtist()
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      appointmentsRouter
        .createCaller(as("client", "client"))
        .deleteAllForArtist()
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.wipeClients).not.toHaveBeenCalled();
    expect(m.wipeAppointments).not.toHaveBeenCalled();
  });
});

describe("conversations.bulkMessageClients", () => {
  const send = (clientIds: string[]) =>
    conversationsRouter
      .createCaller(as("artist", "artist"))
      .bulkMessageClients({ clientIds, messageContent: "Flash day Friday" });

  it("skips people who have a conversation with the artist but are not their client", async () => {
    m.related = ["mia"];
    m.conversations = { mia: { id: 1 }, stranger: { id: 2 } };
    const result = await send(["mia", "stranger", "mia"]);
    expect(m.relationships).toHaveBeenCalledWith(database, "artist", [
      "mia",
      "stranger",
    ]);
    expect(result).toMatchObject({
      count: 1,
      skipped: 1,
      optedOut: 0,
      notClients: 1,
    });
    expect(m.createConversation).not.toHaveBeenCalled();
    expect(m.createMessage).toHaveBeenCalledTimes(1);
    expect(m.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 1, senderId: "artist" })
    );
  });

  it("skips clients who have promotions switched off", async () => {
    m.related = ["mia", "unsubscribed", "push-on"];
    m.conversations = {
      mia: { id: 1 },
      unsubscribed: { id: 2 },
      "push-on": { id: 3 },
    };
    m.preferences = [
      { userId: "unsubscribed", sms: 0, push: 0 },
      { userId: "push-on", sms: 0, push: 1 },
    ];
    const result = await send(["mia", "unsubscribed", "push-on"]);
    expect(result).toMatchObject({
      count: 2,
      skipped: 1,
      optedOut: 1,
      notClients: 0,
    });
    expect(
      m.createMessage.mock.calls.map(([message]) => message.conversationId)
    ).toEqual([1, 3]);
  });

  it("opens a chat for a client who has none yet, and never for a stranger", async () => {
    // Related through a lead, consultation or plan, with no conversation row.
    m.related = ["lead-only"];
    m.createConversation.mockResolvedValue({ id: 9 });
    const result = await send(["lead-only", "stranger"]);
    expect(m.createConversation).toHaveBeenCalledTimes(1);
    expect(m.createConversation).toHaveBeenCalledWith({
      artistId: "artist",
      clientId: "lead-only",
    });
    expect(m.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 9, senderId: "artist" })
    );
    expect(result).toMatchObject({ count: 1, skipped: 1, notClients: 1 });
  });

  it("does not open a chat for a client who has promotions switched off", async () => {
    m.related = ["unsubscribed"];
    m.preferences = [{ userId: "unsubscribed", sms: 0, push: 0 }];
    const result = await send(["unsubscribed"]);
    expect(m.createConversation).not.toHaveBeenCalled();
    expect(result).toMatchObject({ count: 0, optedOut: 1, notClients: 0 });
  });
});

describe("conversations.removeClient (Undo after Add someone)", () => {
  const NOW = Date.UTC(2026, 11, 19, 2, 0);
  const minutesAgo = (n: number) =>
    new Date(NOW - n * 60000).toISOString().slice(0, 19).replace("T", " ");
  const fresh = "client_1766109600000_abc123";
  const person = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    name: "Theo Grant",
    role: "client",
    password: null,
    clerkId: null,
    googleSub: null,
    loginMethod: null,
    createdAt: minutesAgo(1),
    ...over,
  });
  const world = (tables: Record<string, Record<string, unknown>[]> = {}) => {
    m.fake = fakeDatabase(
      {
        users: [
          { id: "artist", role: "artist", createdAt: minutesAgo(9999) },
          { id: "other-artist", role: "artist" },
          person(fresh),
        ],
        conversations: [{ id: 30, artistId: "artist", clientId: fresh }],
        client_notes: [
          {
            id: "n1",
            artistId: "artist",
            clientId: fresh,
            note: "Email: t@x.co",
          },
        ],
        client_tags: [
          { id: 1, artistId: "artist", clientId: fresh, tag: "Faints" },
        ],
        ...tables,
      },
      schema
    );
    return m.fake;
  };
  const remove = (clientId = fresh, as_ = as("artist", "artist")) =>
    conversationsRouter.createCaller(as_).removeClient({ clientId });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    m.placeholders.mockImplementation(async (tx: any, ids: string[]) => {
      await tx.delete(schema.users).where(inArray(schema.users.id, ids));
      return ids.length;
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("removes someone just added: their record, conversation, notes and tags", async () => {
    const fake = world();
    expect(await remove()).toEqual({ removed: true });
    expect(fake.tables.users.map(u => u.id)).toEqual([
      "artist",
      "other-artist",
    ]);
    expect(fake.tables.conversations).toEqual([]);
    expect(fake.tables.client_notes).toEqual([]);
    expect(fake.tables.client_tags).toEqual([]);
    expect(m.placeholders).toHaveBeenCalledWith(expect.anything(), [fresh]);
    expect(fake.locks.slice(0, 2)).toEqual(["users:update", "users:update"]);
  });

  it("leaves other people's notes and tags alone", async () => {
    const fake = world({
      client_notes: [
        { id: "n1", artistId: "artist", clientId: fresh, note: "x" },
        { id: "n2", artistId: "artist", clientId: "mia", note: "keep" },
      ],
      client_tags: [
        { id: 1, artistId: "artist", clientId: fresh, tag: "Faints" },
        { id: 2, artistId: "artist", clientId: "mia", tag: "Faints" },
      ],
    });
    await remove();
    expect(fake.tables.client_notes.map(n => n.id)).toEqual(["n2"]);
    expect(fake.tables.client_tags.map(t => t.id)).toEqual([2]);
  });

  const KEEPS = "Tattoi keeps people with messages, bookings or payments.";
  it.each([
    ["a message", { messages: [{ id: 1, conversationId: 30 }] }],
    ["an appointment", { appointments: [{ id: 1, clientId: fresh }] }],
    [
      "a payment request",
      { payment_requests: [{ id: 1, clientId: fresh, status: "pending" }] },
    ],
    ["a request in the thread", { leads: [{ id: 1, conversationId: 30 }] }],
    [
      "a quote",
      { sessionPlans: [{ id: 1, clientId: fresh, conversationId: 30 }] },
    ],
    [
      "a waitlist place",
      { waitlist_entries: [{ id: 1, clientId: fresh, status: "waiting" }] },
    ],
  ])("keeps someone with %s", async (_what, tables) => {
    const fake = world(tables as any);
    await expect(remove()).rejects.toMatchObject({
      code: "CONFLICT",
      message: KEEPS,
    });
    expect(fake.tables.users).toHaveLength(3);
    expect(fake.tables.conversations).toHaveLength(1);
    expect(fake.tables.client_tags).toHaveLength(1);
    expect(m.placeholders).not.toHaveBeenCalled();
  });

  it.each([
    ["a password", { password: "hash" }],
    ["Clerk", { clerkId: "clerk_1" }],
    ["Google", { googleSub: "g-1" }],
    ["a sign-in method", { loginMethod: "email" }],
    ["an older record", { createdAt: minutesAgo(24 * 60 + 1) }],
    ["no creation time", { createdAt: null }],
    ["an artist", { role: "artist" }],
  ])("refuses a record with %s", async (_what, over) => {
    const fake = world({
      users: [
        { id: "artist", role: "artist" },
        { id: "other-artist", role: "artist" },
        person(fresh, over as Record<string, unknown>),
      ],
    });
    await expect(remove()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fake.tables.users).toHaveLength(3);
    expect(fake.tables.client_notes).toHaveLength(1);
  });

  it("refuses someone another artist also has a conversation with", async () => {
    const fake = world({
      conversations: [
        { id: 30, artistId: "artist", clientId: fresh },
        { id: 31, artistId: "other-artist", clientId: fresh },
      ],
    });
    await expect(remove()).rejects.toMatchObject({ code: "NOT_FOUND" });
    // and another artist cannot remove the first artist's person
    await expect(
      remove(fresh, as("other-artist", "artist"))
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fake.tables.conversations).toHaveLength(2);
  });

  it("refuses another artist's person outright", async () => {
    const fake = world();
    await expect(
      remove(fresh, as("other-artist", "artist"))
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fake.tables.users).toHaveLength(3);
  });

  it("refuses an imported record and an id that is not a hand-made one", async () => {
    world({
      users: [
        { id: "artist", role: "artist" },
        person("usr_imp_1"),
        person("user_real"),
      ],
      conversations: [
        { id: 30, artistId: "artist", clientId: "usr_imp_1" },
        { id: 31, artistId: "artist", clientId: "user_real" },
      ],
    });
    await expect(remove("usr_imp_1")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(remove("user_real")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(remove("client_missing")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("is for artists only", async () => {
    const fake = world();
    await expect(remove(fresh, as(fresh, "client"))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(fake.tables.users).toHaveLength(3);
  });

  it("removes once when Undo is pressed twice, and then says they are gone", async () => {
    const fake = world();
    const results = await Promise.allSettled([remove(), remove()]);
    expect(results.map(r => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const refused = results.find(r => r.status === "rejected") as
      | PromiseRejectedResult
      | undefined;
    expect(refused?.reason).toMatchObject({ code: "NOT_FOUND" });
    expect(m.placeholders).toHaveBeenCalledTimes(1);
    expect(fake.tables.users.map(u => u.id)).toEqual([
      "artist",
      "other-artist",
    ]);
  });

  it("writes nothing when the last step fails", async () => {
    const fake = world();
    m.placeholders.mockRejectedValueOnce(new Error("lost connection"));
    await expect(remove()).rejects.toThrow();
    expect(fake.tables.conversations).toHaveLength(1);
    expect(fake.tables.client_notes).toHaveLength(1);
    expect(fake.tables.client_tags).toHaveLength(1);
  });

  it("checks a message only in this person's conversation", async () => {
    const fake = world({ messages: [{ id: 1, conversationId: 99 }] });
    expect(await remove()).toEqual({ removed: true });
    expect(fake.tables.messages).toHaveLength(1);
  });
});
