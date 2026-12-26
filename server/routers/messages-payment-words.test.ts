// @vitest-environment node
/** The lines messages.requestBalance and requestAdditional store: previews show them as they are. */
import { beforeEach, expect, it, vi } from "vitest";
import { memoryDb } from "../services/testing/memoryDb";

const m = vi.hoisted(() => ({ memory: null as any, said: [] as any[] }));
vi.mock("../db", () => ({
  getDb: async () => m.memory.db,
  getConversationById: async () => ({
    id: 101,
    artistId: "artist",
    clientId: "client",
  }),
  createMessage: async (row: any) => {
    m.said.push(row);
    return { id: 900 };
  },
}));
vi.mock("../services/safety", async original => ({
  ...(await original<typeof import("../services/safety")>()),
  messagingBlocked: async () => false,
}));
// every real function still runs (email is off here, so nothing is queued); calls can be read
vi.mock("../services/clientEmails", { spy: true });
import { emailExtraCharge } from "../services/clientEmails";
import { messagesRouter } from "./messages";

const caller = messagesRouter.createCaller({
  user: { id: "artist", role: "artist", name: "Jo" },
} as any);
/** The lines the request wrote, by whichever helper. */
const lines = () => [...m.said, ...m.memory.tables.messages];
const outbox = () =>
  m.memory.tables.notification_outbox.map((r: any) => ({
    eventType: r.eventType,
    ...JSON.parse(r.payloadJson),
  }));
const world = (sitting: object, more: object[] = []) => {
  m.memory = memoryDb({
    appointments: [
      {
        id: 7,
        conversationId: 101,
        title: "Session 1",
        startTime: "2027-01-05 00:00:00",
        status: "confirmed",
        depositAmount: 200,
        totalExpectedAmountCents: 80000,
        timeZone: "Australia/Sydney",
        ...sitting,
      },
      ...more,
    ],
    notification_outbox: [],
    messages: [],
    conversations: [{ id: 101 }],
    push_subscriptions: [],
    users: [
      { id: "client", name: "Sam Hill", email: "sam@x.test", password: "hash" },
    ],
  });
};
beforeEach(() => {
  m.said = [];
  vi.stubEnv("JWT_SECRET", "test-secret-for-this-file-only-0123456789");
});

it("names what the card is charged for a balance, and keeps the amount itself in the metadata", async () => {
  world({ remainingBalanceCents: 60000, totalPaidAmountCents: 20000 });
  await caller.requestBalance({ conversationId: 101 });
  expect(lines()[0].content).toBe(
    "Payment request: A$620.40, including the A$20.40 booking fee, to pay the balance for Session 1 by card."
  );
  expect(JSON.parse(lines()[0].metadata).amountCents).toBe(60000);
});

it("does the same for an additional charge", async () => {
  world({ paymentStatus: "fully_paid", totalPaidAmountCents: 80000 });
  await caller.requestAdditional({
    conversationId: 101,
    amountDollars: 600,
    description: "two more hours",
  });
  expect(lines()[0].content).toBe(
    "Additional charge: A$620.40, including the A$20.40 booking fee, to pay for two more hours by card."
  );
  expect(JSON.parse(lines()[0].metadata).amountCents).toBe(60000);
  expect(vi.mocked(emailExtraCharge).mock.calls[0][1]).toEqual({
    messageId: 900,
    appointmentId: 7,
    artistId: "artist",
    clientId: "client",
    amountCents: 60000,
  });
});

it("alerts the client with the amount and opens the payment page", async () => {
  world({ remainingBalanceCents: 60000, totalPaidAmountCents: 20000 });
  await caller.requestBalance({ conversationId: 101 });
  expect(outbox()).toEqual([
    expect.objectContaining({
      eventType: "push_message",
      targetUserId: "client",
      title: "Payment request",
      body: "Pay A$620.40, including the A$20.40 booking fee, for your sitting with Jo",
      url: expect.stringMatching(/\/balance\/7\?token=/),
    }),
  ]);
});

it("never asks for the balance of a no-show, and picks the next sitting instead", async () => {
  world({
    status: "no-show",
    remainingBalanceCents: 60000,
    totalPaidAmountCents: 20000,
  });
  await expect(caller.requestBalance({ conversationId: 101 })).rejects.toThrow(
    "No sittings have a remaining balance."
  );
  expect(lines()).toEqual([]);
  expect(outbox()).toEqual([]);
  world({ status: "no-show", remainingBalanceCents: 60000 }, [
    {
      id: 8,
      conversationId: 101,
      title: "Session 2",
      startTime: "2027-01-12 00:00:00",
      status: "confirmed",
      timeZone: "Australia/Sydney",
      remainingBalanceCents: 30000,
    },
  ]);
  await caller.requestBalance({ conversationId: 101 });
  expect(JSON.parse(lines()[0].metadata).bookingId).toBe(8);
});
