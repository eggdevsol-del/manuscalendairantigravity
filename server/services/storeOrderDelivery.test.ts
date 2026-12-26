// @vitest-environment node
/**
 * One paid store order from Stripe's event to what leaves Tattoi: the real webhook receipt, queue and
 * worker, on the in-memory database. Only Stripe's signature, the push service and the email service's
 * address are stood in for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { catalogueTestDb } from "./catalogueTestDb";

const m = vi.hoisted(() => ({
  test: null as any,
  push: vi.fn(),
  resend: vi.fn(),
}));
vi.mock("./core", async original => ({
  ...(await original<typeof import("./core")>()),
  getDb: async () => m.test.db,
  withDatabaseTransaction: (work: any) => m.test.transaction(work),
  withDatabaseSavepoint: (work: any) => work(m.test.db),
}));
vi.mock("./pushService", () => ({ sendPushNotification: m.push }));

import { processOutbox } from "../workers/outboxProcessor";
import { handleStripeWebhook, stripe } from "./stripe";

const { orders, orderItems, notificationOutbox, users, merchants } = schema;

/** The plain order: a guest buys five boxes from a supplier. */
async function seedOrder(id: number, clientId: string | null = null) {
  const { db } = m.test;
  await db.insert(orders).values({
    id,
    artistId: "seller",
    clientId,
    currency: "aud",
    status: "pending",
    totalAmountCents: 5500,
    platformFeeCents: 500,
    artistFeeCents: 110,
    shippingCostCents: 500,
    fulfillmentMethod: "delivery",
    stripeCheckoutSessionId: `cs_${id}`,
  });
  // no product: low stock has its own alert, tested in storeOrders.test.ts
  await db.insert(orderItems).values({
    orderId: id,
    productName: "Needles",
    quantity: 5,
    priceAtPurchaseCents: 1000,
  });
}
const paidEvent = (id: number, eventId = `evt_${id}`) => ({
  id: eventId,
  type: "checkout.session.completed",
  data: {
    object: {
      id: `cs_${id}`,
      mode: "payment",
      payment_status: "paid",
      payment_intent: `pi_${id}`,
      amount_total: 6000,
      payment_method_types: ["card"],
      customer_details: {
        name: "Sam Buyer",
        email: "sam@buyer.test",
        phone: "0400111222",
        address: {
          line1: "12 Smith St",
          city: "Fitzroy",
          state: "VIC",
          postal_code: "3065",
          country: "AU",
        },
      },
      metadata: {
        type: "store_order",
        orderId: String(id),
        platformFeeCents: "500",
        artistFeeCents: "110",
        stockReserved: "1",
      },
    },
  },
});
/** Stripe's other event for the same payment. */
const intentEvent = (id: number) => ({
  id: `evt_pi_${id}`,
  type: "payment_intent.succeeded",
  data: {
    object: {
      id: `pi_${id}`,
      amount_received: 6000,
      metadata: { type: "store_order", orderId: String(id) },
    },
  },
});
async function deliver(event: unknown) {
  vi.spyOn(stripe.webhooks, "constructEvent").mockReturnValue(event as any);
  const res = {
    status: vi.fn().mockReturnThis(),
    send: vi.fn(),
    json: vi.fn(),
  };
  await handleStripeWebhook(
    { headers: { "stripe-signature": "sig" }, body: Buffer.from("") } as any,
    res as any
  );
  return res.status.mock.calls.at(-1)?.[0];
}
/** Every email that reached the email service: who to, and its subject. */
const emails = () =>
  m.resend.mock.calls.map(([url, request]) => {
    expect(url).toBe("https://api.resend.com/emails");
    const { to, subject } = JSON.parse(request.body);
    return `${to}: ${subject}`;
  });
const pushes = () =>
  m.push.mock.calls.map(([userId, push]) => `${userId}: ${push.title}`);
const minutesAgo = (n: number) =>
  new Date(Date.now() - n * 60000).toISOString().slice(0, 19).replace("T", " ");
const queue = () => m.test.db.select().from(notificationOutbox);
const setEmail = (on: boolean) => {
  vi.stubEnv("RESEND_API_KEY", on ? "re_fixture" : "");
  vi.stubEnv("EMAIL_FROM", on ? "Tattoi <hello@tattoi.test>" : "");
};

beforeEach(async () => {
  vi.restoreAllMocks();
  m.push.mockReset().mockResolvedValue({ success: true, outcome: "sent" });
  m.resend
    .mockReset()
    .mockImplementation(async () => new Response('{"id":"1"}'));
  vi.stubGlobal("fetch", m.resend);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("APP_URL", "https://app.example.test");
  setEmail(true);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.test = catalogueTestDb();
  await m.test.db.insert(users).values([
    { id: "seller", role: "merchant", email: "seller@store.test" },
    { id: "buyer", role: "client", email: "buyer@login.test" },
  ]);
  await m.test.db.insert(merchants).values({
    id: 7,
    userId: "seller",
    businessName: "Ink House",
    country: "AU",
    status: "active",
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("one paid store order", () => {
  it("gives the supplier one push and one email, and the buyer one email, however often Stripe tells us", async () => {
    await seedOrder(5);
    expect(await deliver(paidEvent(5))).toBe(200);
    // the same event again, before and after the alerts go out, and under a new id
    expect(await deliver(paidEvent(5))).toBe(200);
    await processOutbox();
    expect(await deliver(paidEvent(5))).toBe(200);
    expect(await deliver(paidEvent(5, "evt_resent"))).toBe(200);
    expect(await deliver(intentEvent(5))).toBe(200);
    await processOutbox();
    await processOutbox();

    expect(pushes()).toEqual(["seller: New order #5"]);
    expect(emails().sort()).toEqual([
      expect.stringMatching(/^sam@buyer\.test: /),
      "seller@store.test: New order #5 in Ink House",
    ]);
    expect((await queue()).map((row: any) => row.status)).toEqual([
      "sent",
      "sent",
      "sent",
    ]);
  });
  it("does not repeat them when only one of the three could not be sent", async () => {
    await seedOrder(5);
    await deliver(paidEvent(5));
    m.resend.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    await processOutbox();
    await m.test.db.update(notificationOutbox).set({ nextAttemptAt: null });
    await processOutbox();
    expect(pushes()).toHaveLength(1);
    // the failed one was tried twice, with the same key
    const keys = m.resend.mock.calls.map(
      ([, request]) => request.headers["Idempotency-Key"]
    );
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(2);
  });
});

describe("turning email on", () => {
  const legacy = [
    {
      eventType: "email",
      payload: { to: "old@buyer.test", subject: "Old", body: "Old news" },
    },
    { eventType: "lead_claim_link", payload: { claimId: 1 } },
    { eventType: "supplier_order_email", payload: { orderId: 1 } },
    {
      eventType: "store_order_paid_email",
      payload: { toUserId: "seller", ids: { orderId: 5 }, dedupeKey: "x" },
    },
  ];
  const queueLegacy = (over = {}) =>
    m.test.db.insert(notificationOutbox).values(
      legacy.map(({ eventType, payload }) => ({
        eventType,
        status: "pending",
        payloadJson: JSON.stringify(payload),
        ...over,
      }))
    );

  it("sends nothing from while it was off, and starts with the next order", async () => {
    setEmail(false);
    await seedOrder(5);
    await deliver(paidEvent(5));
    // nothing is queued to email while it is off; an earlier version did queue some
    expect((await queue()).map((row: any) => row.eventType)).toEqual([
      "push_message",
    ]);
    await queueLegacy({ createdAt: minutesAgo(20) });
    await processOutbox();
    // alerts do not wait for email
    expect(pushes()).toEqual(["seller: New order #5"]);

    setEmail(true);
    await m.test.db.update(notificationOutbox).set({ nextAttemptAt: null });
    await deliver(paidEvent(5));
    await processOutbox();
    expect(emails()).toEqual([]);

    await seedOrder(6);
    await deliver(paidEvent(6));
    await processOutbox();
    expect(emails()).toHaveLength(2);
    expect(emails().join()).not.toContain("#5");
  });
  it("leaves a new row for the server that can send it, while the old one still runs", async () => {
    await seedOrder(6);
    await deliver(paidEvent(6));
    setEmail(false);
    await processOutbox();
    expect(emails()).toEqual([]);
    setEmail(true);
    await processOutbox();
    expect(emails()).toHaveLength(2);
  });
  it("sends nothing from a backlog left by an earlier version, tried or not", async () => {
    await queueLegacy({ createdAt: "2026-01-01 00:00:00" });
    await queueLegacy({
      createdAt: "2026-01-01 00:00:00",
      status: "failed",
      attemptCount: 3,
    });
    await processOutbox();
    expect(emails()).toEqual([]);
    for (const row of await queue())
      expect(row).toMatchObject({
        status: "failed",
        attemptCount: 5,
        lastError: expect.stringMatching(/^Not sent: /),
      });
  });
});
