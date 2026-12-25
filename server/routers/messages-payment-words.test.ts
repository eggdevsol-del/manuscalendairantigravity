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
  createMessage: async (row: any) => void m.said.push(row),
}));
vi.mock("../services/safety", async original => ({
  ...(await original<typeof import("../services/safety")>()),
  messagingBlocked: async () => false,
}));
import { messagesRouter } from "./messages";

const caller = messagesRouter.createCaller({
  user: { id: "artist", role: "artist", name: "Jo" },
} as any);
const world = (sitting: object) => {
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
        ...sitting,
      },
    ],
    notification_outbox: [],
  });
};
beforeEach(() => {
  m.said = [];
  vi.stubEnv("JWT_SECRET", "test-secret-for-this-file-only-0123456789");
});

it("names what the card is charged for a balance, and keeps the amount itself in the metadata", async () => {
  world({ remainingBalanceCents: 60000, totalPaidAmountCents: 20000 });
  await caller.requestBalance({ conversationId: 101 });
  expect(m.said[0].content).toBe(
    "Payment request: A$620.40, including the A$20.40 booking fee, to pay the balance for Session 1 by card."
  );
  expect(JSON.parse(m.said[0].metadata).amountCents).toBe(60000);
});

it("does the same for an additional charge", async () => {
  world({ paymentStatus: "fully_paid", totalPaidAmountCents: 80000 });
  await caller.requestAdditional({
    conversationId: 101,
    amountDollars: 600,
    description: "two more hours",
  });
  expect(m.said[0].content).toBe(
    "Additional charge: A$620.40, including the A$20.40 booking fee, to pay for two more hours by card."
  );
  expect(JSON.parse(m.said[0].metadata).amountCents).toBe(60000);
});
