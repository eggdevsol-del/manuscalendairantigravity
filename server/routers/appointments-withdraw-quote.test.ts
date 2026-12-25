// @vitest-environment node
/** An older quote taken back tells the client: once, never past a block, and never after their own no. */
import { beforeEach, expect, it, vi } from "vitest";
import { memoryDb, type MemoryDb } from "../services/testing/memoryDb";
import * as schema from "../../drizzle/schema";
import { eq } from "drizzle-orm";

const m = vi.hoisted(() => ({ mem: null as any }));
vi.mock("../services/core", async original => ({
  ...(await original<typeof import("../services/core")>()),
  getDb: async () => m.mem.db,
  withDatabaseTransaction: (work: (tx: unknown) => unknown) =>
    m.mem.db.transaction(work),
}));
vi.mock("../db", () => ({
  getDb: async () => m.mem.db,
  getMessageById: async (id: number) =>
    m.mem.tables.messages.find((r: any) => r.id === id),
  getAppointment: async (id: number) =>
    m.mem.tables.appointments.find((r: any) => r.id === id),
  updateAppointment: async (id: number, set: object) =>
    m.mem.db
      .update(schema.appointments)
      .set(set)
      .where(eq(schema.appointments.id, id)),
  logAppointmentAction: async () => {},
  updateMessageMetadata: async (id: number, metadata: string) =>
    m.mem.db
      .update(schema.messages)
      .set({ metadata })
      .where(eq(schema.messages.id, id)),
  createMessage: async (row: object) =>
    m.mem.db.insert(schema.messages).values(row),
}));
import { appointmentsRouter } from "./appointments";

const artist = () =>
  appointmentsRouter.createCaller({
    user: { id: "artist", name: "Jo Park", role: "artist" },
    req: {},
    res: {},
  } as any);
const mem = () => m.mem as MemoryDb;
const seed = (
  over: {
    meta?: object;
    sitting?: object;
    clientId?: string;
    blocks?: object[];
  } = {}
) => {
  const clientId = over.clientId ?? "client";
  m.mem = memoryDb({
    users: [{ id: "artist", name: "Jo Park" }],
    conversations: [{ id: 12, artistId: "artist", clientId }],
    messages: [
      {
        id: 71,
        conversationId: 12,
        senderId: "artist",
        messageType: "appointment_request",
        metadata: JSON.stringify({
          type: "project_proposal",
          status: "pending",
          serviceName: "Koi sleeve",
          appointmentIds: [101],
          ...over.meta,
        }),
      },
    ],
    appointments: [
      {
        id: 101,
        conversationId: 12,
        artistId: "artist",
        clientId,
        status: "pending",
        depositPaid: 0,
        totalPaidAmountCents: 0,
        ...over.sitting,
      },
    ],
    notification_outbox: [],
    user_blocks: over.blocks ?? [],
  });
};
const alerts = () =>
  mem().tables.notification_outbox.map(r => JSON.parse(r.payloadJson));
const lines = () =>
  mem().tables.messages.filter(r => r.content === "Quote withdrawn");

beforeEach(() => seed());

it("tells the client once, however often it is sent", async () => {
  await expect(artist().deleteProposal({ messageId: 71 })).resolves.toEqual({
    success: true,
    cancelledCount: 1,
  });
  await expect(artist().deleteProposal({ messageId: 71 })).resolves.toEqual({
    success: true,
    cancelledCount: 0,
  });
  expect(mem().tables.appointments[0].status).toBe("cancelled");
  expect(lines()).toHaveLength(1);
  expect(alerts()).toEqual([
    {
      targetUserId: "client",
      title: "Quote withdrawn",
      body: "Jo Park took back their quote for Koi sleeve. Nothing was charged.",
      url: "/chat/12",
      data: {
        type: "quote_withdrawn",
        messageId: 71,
        conversationId: 12,
        tag: "quote_withdrawn:messageId-71",
      },
    },
  ]);
});

it("does not say nothing was charged when money was paid", async () => {
  seed({
    meta: { status: "confirmed" },
    sitting: { status: "confirmed", depositPaid: 1 },
  });
  await artist().deleteProposal({ messageId: 71 });
  expect(alerts()[0].body).toBe(
    "Jo Park took back their quote for Koi sleeve."
  );
});

it.each([
  ["a block", { blocks: [{ blockerId: "client", blockedId: "artist" }] }],
  ["the client's own decline", { meta: { status: "declined" } }],
  ["a client nobody signs in as", { clientId: "client_lead_8" }],
])("sends no alert past %s", async (_label, over) => {
  seed(over);
  await artist().deleteProposal({ messageId: 71 });
  expect(lines()).toHaveLength(1);
  expect(alerts()).toEqual([]);
});
