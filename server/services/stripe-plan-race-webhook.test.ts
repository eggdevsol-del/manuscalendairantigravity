// @vitest-environment node
/* Two clients pay for the same time: the first deposit books it, the second is refunded in full, and
   both webhook events are marked processed (Stripe stops retrying). End to end through
   handleStripeWebhook and the real processWebhookOnce, over an in-memory database. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryDb } from "./testing/memoryDb";

const h = vi.hoisted(() => ({ m: null as unknown as MemoryDb }));
vi.mock("./core", () => ({
  getDb: async () => h.m.db,
  withDatabaseTransaction: (work: (tx: unknown) => unknown) =>
    h.m.db.transaction(work),
}));
vi.mock("./appointmentService", () => ({
  generateRequiredForms: vi.fn(async () => undefined),
}));
vi.mock("./busyTime", async original => {
  const real = await original<typeof import("./busyTime")>();
  const fake = await import("./testing/busyFake");
  return {
    ...real,
    firstBusyConflict: fake.firstBusyConflict,
    overlappingPendingPlans: fake.overlappingPendingPlans,
  };
});

import { handleStripeWebhook, stripe } from "./stripe";
import { memoryDb } from "./testing/memoryDb";

const AT = "2099-10-01 01:00:00";
const plan = (id: number, clientId: string, over = {}) => ({
  id,
  artistId: "artist",
  clientId,
  conversationId: id + 100,
  messageId: null,
  status: "pending",
  totalEstimateCents: 40000,
  depositTotalCents: 20000,
  platformFeeCents: 400,
  stripeSessionId: `pi_${id}`,
  expiresAt: null,
  ...over,
});
const item = (id: number, sessionPlanId: number) => ({
  id,
  sessionPlanId,
  sessionIndex: 1,
  startsAt: AT,
  durationMinutes: 90,
  estimateCents: 40000,
  depositCents: 20000,
  appointmentId: null,
});
const succeeded = (id: string) => ({
  id: `evt_${id}`,
  type: "payment_intent.succeeded",
  data: {
    object: {
      id,
      status: "succeeded",
      currency: "aud",
      amount_received: 20400,
      latest_charge: `ch_${id}`,
      transfer_data: { destination: "acct_artist" },
      metadata: {
        type: "session_plan_deposit",
        artistFeeCents: "0",
        tier: "free",
      },
    },
  },
});

async function deliver(event: unknown) {
  vi.spyOn(stripe.webhooks, "constructEvent").mockReturnValue(event as any);
  const res = { status: vi.fn().mockReturnThis(), send: vi.fn() };
  await handleStripeWebhook(
    { headers: { "stripe-signature": "sig" }, body: Buffer.from("") } as any,
    res as any
  );
  return res;
}

const world = (over: Record<string, any[]> = {}) => {
  h.m = memoryDb({
    users: [{ id: "artist" }, { id: "ana" }, { id: "ben" }],
    artistSettings: [
      {
        id: 1,
        userId: "artist",
        stripeConnectAccountId: "acct_artist",
        timeZone: "Australia/Brisbane",
      },
    ],
    sessionPlans: [plan(8, "ana"), plan(9, "ben")],
    sessionPlanItems: [item(1, 8), item(2, 9)],
    conversations: [
      { id: 108, artistId: "artist", clientId: "ana" },
      { id: 109, artistId: "artist", clientId: "ben" },
    ],
    ...over,
  });
  return h.m;
};

let refunded: Record<string, number>;
beforeEach(() => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  refunded = {};
  // Ben is paying at the same moment: his payment is going through
  vi.spyOn(stripe.paymentIntents, "retrieve").mockImplementation((async (
    id: string
  ) => ({ id, status: "processing" })) as any);
  vi.spyOn(stripe.paymentIntents, "cancel").mockResolvedValue({} as any);
  vi.spyOn(stripe.charges, "retrieve").mockImplementation((async (
    id: string
  ) => ({ id, amount: 20400, amount_refunded: refunded[id] ?? 0 })) as any);
  vi.spyOn(stripe.refunds, "create").mockImplementation((async (
    params: any
  ) => {
    refunded[params.charge] = 20400;
    return { id: "re_1" };
  }) as any);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const processed = (key: string) =>
  h.m.tables.stripe_webhook_events.find(r => r.id === key)?.processedAt;

describe("two people pay for the same time", () => {
  it("books the first, refunds the second, and settles both events", async () => {
    world();
    expect((await deliver(succeeded("pi_8"))).status).toHaveBeenCalledWith(200);
    expect((await deliver(succeeded("pi_9"))).status).toHaveBeenCalledWith(200);
    expect(h.m.tables.appointments).toHaveLength(1);
    expect(h.m.tables.appointments[0]).toMatchObject({
      clientId: "ana",
      sessionPlanId: 8,
    });
    expect(h.m.tables.sessionPlans.map(p => p.status)).toEqual([
      "accepted",
      "refunded",
    ]);
    expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
    expect(vi.mocked(stripe.refunds.create).mock.calls[0][1]).toEqual({
      idempotencyKey: "plan-unfulfilled-refund:pi_9",
    });
    expect(processed("payment:pi_8")).toBeTruthy();
    expect(processed("payment:pi_9")).toBeTruthy();
    // both deposits are in the ledger; only Ana's books a sitting
    expect(
      h.m.tables.payment_ledger.map(r => [r.stripePaymentId, r.transactionType])
    ).toEqual([
      ["pi_8", "deposit"],
      ["pi_9", "deposit"],
    ]);
    // Stripe delivers Ben's event again: nothing more happens
    await deliver(succeeded("pi_9"));
    expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
    expect(h.m.tables.payment_ledger).toHaveLength(2);
  });

  it("two siblings of one group offer pay at once: one booking, one refund", async () => {
    const offered = {
      artistId: "artist",
      startsAt: AT,
      durationMinutes: 90,
      estimateCents: 40000,
      depositCents: 20000,
      expiresAt: "2099-09-30 00:00:00",
      offerGroupId: "g1",
    };
    world({
      sessionPlans: [
        plan(8, "ana", { expiresAt: "2099-09-30 00:00:00" }),
        plan(9, "ben", { expiresAt: "2099-09-30 00:00:00" }),
      ],
      waitlist_entries: [
        {
          id: 1,
          clientId: "ana",
          conversationId: 108,
          status: "accepted",
          sessionPlanId: 8,
          ...offered,
        },
        {
          id: 2,
          clientId: "ben",
          conversationId: 109,
          status: "accepted",
          sessionPlanId: 9,
          ...offered,
        },
      ],
    });
    await deliver(succeeded("pi_9"));
    await deliver(succeeded("pi_8"));
    expect(h.m.tables.appointments).toHaveLength(1);
    expect(h.m.tables.appointments[0].clientId).toBe("ben");
    expect(h.m.tables.sessionPlans.map(p => p.status)).toEqual([
      "refunded",
      "accepted",
    ]);
    expect(h.m.tables.waitlist_entries.map(e => e.status)).toEqual([
      "waiting",
      "accepted",
    ]);
    expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
    expect(processed("payment:pi_8")).toBeTruthy();
  });

  it("retries (500) and refunds nothing when Stripe cannot refund just now", async () => {
    world();
    await deliver(succeeded("pi_8"));
    vi.mocked(stripe.refunds.create).mockRejectedValueOnce(
      new Error("Stripe is down")
    );
    const res = await deliver(succeeded("pi_9"));
    expect(res.status).toHaveBeenCalledWith(500);
    expect(processed("payment:pi_9")).toBeFalsy();
    expect(h.m.tables.sessionPlans[1].status).toBe("pending");
    expect(h.m.tables.payment_ledger).toHaveLength(1);
    // the retry goes through
    expect((await deliver(succeeded("pi_9"))).status).toHaveBeenCalledWith(200);
    expect(h.m.tables.sessionPlans[1].status).toBe("refunded");
  });
});
