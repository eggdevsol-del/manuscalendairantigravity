// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({
  message: {} as any,
  appointment: {} as any,
  clientId: "client",
  writes: [] as any[],
  inserts: [] as any[],
  blocks: [] as any[],
}));
vi.mock("./core", () => ({
  withDatabaseTransaction: async (work: any) => {
    let read = 0;
    return work({
      select: () => ({
        from: (table: any) => ({
          where: () => ({
            limit: async () =>
              table === schema.userBlocks
                ? fixture.blocks
                : [{ name: "Sam Hill" }],
            for: async () =>
              ++read === 1 ? [fixture.message] : [fixture.appointment],
          }),
        }),
      }),
      query: {
        conversations: {
          findFirst: async () => ({
            clientId: fixture.clientId,
            artistId: "artist",
          }),
        },
      },
      update: () => ({
        set: (data: any) => ({ where: async () => fixture.writes.push(data) }),
      }),
      insert: (table: any) => ({
        values: async (row: any) => {
          fixture.inserts.push({ table, row });
          return [{ insertId: fixture.inserts.length }];
        },
      }),
    });
  },
}));
import * as schema from "../../drizzle/schema";
import { declineLegacyProposal } from "./declineLegacyProposal";
const lines = () =>
  fixture.inserts.filter(i => i.table === schema.messages).map(i => i.row);
const alerts = () =>
  fixture.inserts
    .filter(i => i.table === schema.notificationOutbox)
    .map(i => JSON.parse(i.row.payloadJson));
beforeEach(() => {
  fixture.clientId = "client";
  fixture.writes = [];
  fixture.inserts = [];
  fixture.blocks = [];
  fixture.message = {
    id: 71,
    conversationId: 12,
    metadata: JSON.stringify({
      type: "project_proposal",
      status: "pending",
      serviceName: "Koi sleeve",
      appointmentIds: [101],
    }),
  };
  fixture.appointment = {
    id: 101,
    conversationId: 12,
    artistId: "artist",
    clientId: "client",
    status: "pending",
    depositPaid: 0,
    totalPaidAmountCents: 0,
  };
});
describe("legacy proposal decline", () => {
  it("releases pending dates and records the decline", async () => {
    await declineLegacyProposal(71, "client");
    expect(fixture.writes[0]).toEqual({ status: "cancelled" });
    expect(JSON.parse(fixture.writes[1].metadata)).toMatchObject({
      status: "declined",
    });
  });
  it("writes the line and tells the artist once", async () => {
    await declineLegacyProposal(71, "client");
    expect(lines()).toEqual([
      expect.objectContaining({
        conversationId: 12,
        senderId: "client",
        messageType: "system",
        content: "Quote declined",
      }),
    ]);
    // the line moves the conversation up the artist's inbox
    expect(fixture.writes[2]).toHaveProperty("lastMessageAt");
    expect(alerts()).toEqual([
      {
        targetUserId: "artist",
        title: "Quote declined",
        body: "Sam Hill declined your quote for Koi sleeve. Nothing was charged.",
        url: "/chat/12",
        data: {
          type: "quote_declined",
          messageId: 71,
          conversationId: 12,
          tag: "quote_declined:messageId-71",
        },
      },
    ]);
  });
  it("writes the line past a block, with no alert", async () => {
    fixture.blocks = [{ blockerId: "artist" }];
    await declineLegacyProposal(71, "client");
    expect(lines()).toHaveLength(1);
    expect(alerts()).toEqual([]);
  });
  it("does not let an unrelated user or artist decline for the client", async () => {
    await expect(declineLegacyProposal(71, "artist")).rejects.toThrow(
      "Only this client"
    );
    expect(fixture.writes).toEqual([]);
  });
  it.each([
    { depositPaid: 1 },
    { totalPaidAmountCents: 100 },
    { status: "confirmed" },
    { depositPaymentId: "pi_paid" },
  ])("does not cancel a progressed session: %j", async change => {
    Object.assign(fixture.appointment, change);
    await expect(declineLegacyProposal(71, "client")).rejects.toThrow(
      "already progressed"
    );
    expect(fixture.writes).toEqual([]);
  });
  it("rejects metadata referencing a different conversation", async () => {
    fixture.appointment.conversationId = 99;
    await expect(declineLegacyProposal(71, "client")).rejects.toThrow();
    expect(fixture.writes).toEqual([]);
  });
  it("makes a repeated decline harmless", async () => {
    fixture.message.metadata = JSON.stringify({
      type: "project_proposal",
      status: "declined",
    });
    await expect(declineLegacyProposal(71, "client")).resolves.toEqual({
      success: true,
    });
    expect(fixture.writes).toEqual([]);
    expect(fixture.inserts).toEqual([]);
  });
});
