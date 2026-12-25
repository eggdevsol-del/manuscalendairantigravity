// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { memoryDb, type MemoryDb } from "./testing/memoryDb";
import { tellPaymentLink } from "./paymentLinkSend";

let memory: MemoryDb;
const client = {
  id: "client",
  name: "Sam Hill",
  email: "sam@x.test",
  loginMethod: "email",
  password: "hash",
  clerkId: null,
  googleSub: null,
};
const world = (over: Record<string, any[]> = {}) => {
  memory = memoryDb({
    users: [client],
    conversations: [{ id: 101 }],
    messages: [],
    notification_outbox: [],
    push_subscriptions: [],
    user_blocks: [],
    ...over,
  });
};
const send = (sitting: object = {}) =>
  tellPaymentLink(memory.db, {
    artistId: "artist",
    artistName: "Jo",
    sitting: {
      id: 7,
      clientId: "client",
      conversationId: 101,
      title: "Koi sleeve",
      startTime: "2027-01-05 00:00:00",
      timeZone: "Australia/Sydney",
      ...sitting,
    },
    amountCents: 60000,
    url: "https://www.tattoi.app/pay/abc",
    requestId: 42,
    expiresAt: new Date("2027-01-07T00:00:00Z"),
  });
const queued = (type: string) =>
  (memory.tables.notification_outbox ?? memory.tables.notificationOutbox)
    .filter(r => r.eventType === type)
    .map(r => JSON.parse(r.payloadJson));
const email = (on: boolean) => {
  vi.stubEnv("RESEND_API_KEY", on ? "test" : "");
  vi.stubEnv("EMAIL_FROM", on ? "Tattoi <hi@x.test>" : "");
};
beforeEach(() => {
  world();
  email(false);
});
afterEach(() => vi.unstubAllEnvs());

it("puts a payment card in the conversation and claims no email while email is off", async () => {
  expect(await send()).toEqual({
    conversation: true,
    email: false,
    alert: false,
  });
  const [card] = memory.tables.messages;
  expect(card).toMatchObject({
    conversationId: 101,
    senderId: "artist",
    messageType: "system",
    content:
      "Payment request: A$620.40, including the A$20.40 booking fee, to pay the balance for Koi sleeve by card.",
  });
  expect(JSON.parse(card.metadata)).toMatchObject({
    type: "payment_request",
    bookingId: 7,
    amountCents: 60000,
    requestId: 42,
    sittingDate: "Tue 5 Jan",
    sittingTime: "11:00 am",
  });
  // the link is a key to the payment page: it stays out of the stored card
  expect(JSON.stringify(card)).not.toContain("/pay/abc");
  expect(queued("email")).toEqual([]);
  expect(queued("push_message")).toHaveLength(1);
});

it("claims an alert only for a browser with alerts on", async () => {
  world({ push_subscriptions: [{ id: 1, userId: "client" }] });
  expect(await send()).toMatchObject({ alert: true });
});

it("queues one email with the total, the link and when it ends once email is on", async () => {
  email(true);
  expect(await send()).toMatchObject({ email: true });
  const [mail] = queued("email");
  expect(mail).toMatchObject({
    to: "sam@x.test",
    subject: "Payment request from Jo",
  });
  expect(mail.body).toContain(
    "Hi Sam, Jo has asked you to pay the balance for your sitting on Tue 5 Jan, 11:00 am."
  );
  expect(mail.body).toContain(
    "You pay A$620.40, including the A$20.40 booking fee."
  );
  expect(mail.body).toContain("https://www.tattoi.app/pay/abc");
  expect(mail.body).toContain("until Thu 7 Jan, 11:00 am.");
});

it("sends a blocked pair no alert and no email, and keeps the card", async () => {
  email(true);
  world({
    user_blocks: [{ blockerId: "client", blockedId: "artist" }],
    push_subscriptions: [{ id: 1, userId: "client" }],
  });
  expect(await send()).toEqual({
    conversation: true,
    email: false,
    alert: false,
  });
  expect(memory.tables.messages).toHaveLength(1);
  expect(queued("push_message")).toEqual([]);
  expect(queued("email")).toEqual([]);
});

it("does not claim the conversation for a client who has never signed in", async () => {
  world({
    users: [{ ...client, email: null, loginMethod: null, password: null }],
  });
  expect(await send()).toEqual({
    conversation: false,
    email: false,
    alert: false,
  });
});

it("says nobody was told when a sitting has no conversation", async () => {
  expect(await send({ conversationId: null })).toMatchObject({
    conversation: false,
  });
  expect(memory.tables.messages).toEqual([]);
});
