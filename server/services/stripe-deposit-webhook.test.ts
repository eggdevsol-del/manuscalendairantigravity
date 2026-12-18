// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";

const state = vi.hoisted(() => ({ db: null as any }));
const forms = vi.hoisted(() => vi.fn());
// A held quote now covers every time: settling a legacy deposit must not ask, and must not be refused.
const busy = vi.hoisted(() => vi.fn());
// the in-memory tests below read pending quotes in JavaScript; the others never reach this
const overlapping = vi.hoisted(() => ({
  fake: null as null | ((...a: any[]) => any),
}));
vi.mock("./busyTime", async original => {
  const real = await original<typeof import("./busyTime")>();
  return {
    ...real,
    firstBusyConflict: busy,
    overlappingPendingPlans: (...a: any[]) =>
      overlapping.fake
        ? overlapping.fake(...a)
        : (real.overlappingPendingPlans as any)(...a),
  };
});
vi.mock("./appointmentService", () => ({ generateRequiredForms: forms }));
vi.mock("./core", async original => ({
  ...(await original<typeof import("./core")>()),
  getDb: async () => state.db,
}));
// The receipt/transaction wrapper is tested on its own; run the handler directly.
vi.mock("./webhookProcessing", () => ({
  processWebhookOnce: async (_event: unknown, handle: (db: any) => unknown) =>
    handle(state.db),
}));
import { handleStripeWebhook, stripe } from "./stripe";

const CREATED = 1_767_268_800; // 2026-01-01T12:00:00Z

function database(opts: { lead: any; message: any; sittings: any[] }) {
  const updates: { table: unknown; values: any }[] = [];
  const inserts: { table: unknown; values: any }[] = [];
  const db = {
    query: {
      leads: { findFirst: async () => opts.lead },
      conversations: {
        findFirst: async () => ({
          id: 9,
          artistId: "artist",
          clientId: "client",
        }),
      },
      messages: { findFirst: async () => opts.message },
      sessionPlans: { findFirst: async () => undefined },
    },
    select: () => ({
      from: () => ({ where: () => ({ for: async () => opts.sittings }) }),
    }),
    update: (table: unknown) => ({
      set: (values: any) => ({
        where: async () => void updates.push({ table, values }),
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: any) => void inserts.push({ table, values }),
    }),
  };
  state.db = db;
  return { updates, inserts };
}

const lead = {
  id: 5,
  artistId: "artist",
  clientId: "client",
  conversationId: 9,
  depositAmount: 20000,
  depositVerifiedAt: null,
  status: "deposit_requested",
};
const sitting = (id: number, over = {}) => ({
  id,
  conversationId: 9,
  artistId: "artist",
  clientId: "client",
  status: "pending",
  depositAmount: 100,
  sessionPlanId: null,
  createdAtUnix: CREATED - 60,
  ...over,
});
const proposal = (appointmentIds: number[]) => ({
  id: 43,
  conversationId: 9,
  senderId: "artist",
  messageType: "appointment_request",
  metadata: JSON.stringify({ status: "pending", appointmentIds }),
});
const metadata = (over = {}) => ({
  type: "deposit",
  leadId: "5",
  messageId: "43",
  platformFeeCents: "500",
  artistFeeCents: "0",
  baseAmountCents: "20000",
  stripeConnectAccountId: "acct_artist",
  tier: "free",
  ...over,
});

/** One deposit payment, delivered as either webhook event. */
const events = {
  "checkout.session.completed": (meta: Record<string, string>) => ({
    id: "evt_1",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_1",
        mode: "payment",
        payment_status: "paid",
        payment_intent: "pi_1",
        amount_total: 20500,
        created: CREATED,
        metadata: meta,
      },
    },
  }),
  "payment_intent.succeeded": (meta: Record<string, string>) => ({
    id: "evt_1",
    type: "payment_intent.succeeded",
    data: {
      object: {
        id: "pi_1",
        amount_received: 20500,
        created: CREATED,
        metadata: meta,
      },
    },
  }),
} as const;

async function deliver(event: unknown) {
  vi.spyOn(stripe.webhooks, "constructEvent").mockReturnValue(event as any);
  const res = { status: vi.fn().mockReturnThis(), send: vi.fn() };
  await handleStripeWebhook(
    { headers: { "stripe-signature": "sig" }, body: Buffer.from("") } as any,
    res as any
  );
  return res;
}

describe.each([
  ["checkout.session.completed", "cs_1"],
  ["payment_intent.succeeded", "pi_1"],
] as const)("deposit webhook — %s", (type, paymentId) => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
    forms.mockReset();
    busy.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("confirms only the paid proposal's sittings and verifies the lead", async () => {
    const { updates, inserts } = database({
      lead,
      message: proposal([1, 2]),
      sittings: [sitting(1), sitting(2), sitting(3)],
    });
    const res = await deliver(events[type](metadata()));

    expect(res.status).toHaveBeenCalledWith(200);
    expect(updates.map(update => update.table)).toEqual([
      schema.appointments,
      schema.messages,
      schema.leads,
    ]);
    expect(forms.mock.calls.map(call => call[0])).toEqual([1, 2]);
    expect(updates[2].values).toMatchObject({
      status: "deposit_verified",
      depositMethod: "stripe",
      stripeCheckoutSessionId: paymentId,
    });
    expect(updates[2].values.depositVerifiedAt).toBeTruthy();
    expect(inserts).toHaveLength(1);
    expect(inserts[0].table).toBe(schema.paymentLedger);
    expect(inserts[0].values).toMatchObject({
      transactionType: "deposit",
      amountCents: 20000,
      stripePaymentId: "pi_1",
    });
    expect(JSON.parse(inserts[0].values.metadata)).toEqual({
      leadId: 5,
      conversationId: 9,
      messageId: 43,
      appointmentIds: [1, 2],
      paidCents: 20000,
      dueCents: 20000,
      basis: "proposal",
    });
  });

  it("settles a legacy deposit even when another client's quote now holds its time", async () => {
    busy.mockResolvedValue({
      kind: "quote",
      start: new Date("2026-02-01T00:00:00Z"),
      end: new Date("2026-02-01T03:00:00Z"),
      planId: 77,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    });
    const { updates } = database({
      lead,
      message: proposal([1, 2]),
      sittings: [sitting(1), sitting(2)],
    });
    const res = await deliver(events[type](metadata()));

    // Stripe is answered 200 and never retries: the pending rows already held this time
    expect(res.status).toHaveBeenCalledWith(200);
    expect(updates.map(update => update.table)).toEqual([
      schema.appointments,
      schema.messages,
      schema.leads,
    ]);
    expect(updates[0].values).toMatchObject({ status: "confirmed" });
    expect(updates[2].values.status).toBe("deposit_verified");
    expect(busy).not.toHaveBeenCalled();
  });

  it("holds a payment that does not cover the proposal: 200, ledger flagged, lead not verified", async () => {
    const { updates, inserts } = database({
      lead,
      message: proposal([1, 2, 3]),
      sittings: [sitting(1), sitting(2), sitting(3)],
    });
    const res = await deliver(events[type](metadata()));

    // Stripe must not retry: the payment is recorded, not rejected.
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.status).not.toHaveBeenCalledWith(500);
    // No sitting and no proposal message was touched.
    expect(updates.map(update => update.table)).toEqual([schema.leads]);
    expect(forms).not.toHaveBeenCalled();
    expect(updates[0].values).toMatchObject({
      status: "deposit_pending",
      depositMethod: "stripe",
      stripeCheckoutSessionId: paymentId,
    });
    expect(updates[0].values.depositClaimedAt).toBeTruthy();
    expect(updates[0].values).not.toHaveProperty("depositVerifiedAt");
    expect(inserts).toHaveLength(1);
    expect(inserts[0].table).toBe(schema.paymentLedger);
    expect(inserts[0].values).toMatchObject({
      transactionType: "deposit",
      amountCents: 20000,
      stripePaymentId: "pi_1",
    });
    expect(JSON.parse(inserts[0].values.metadata)).toEqual({
      leadId: 5,
      conversationId: 9,
      messageId: 43,
      appointmentIds: [1, 2, 3],
      paidCents: 20000,
      dueCents: 30000,
      needsReview: true,
      reviewReason: "amount_short",
    });
  });

  it("confirms exactly the sittings recorded on the payment when there is no proposal id", async () => {
    const { updates, inserts } = database({
      lead,
      message: null,
      sittings: [sitting(1), sitting(2), sitting(3, { depositAmount: 0 })],
    });
    const res = await deliver(
      events[type](metadata({ messageId: "", appointmentIds: "1,2" }))
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(updates.map(update => update.table)).toEqual([
      schema.appointments,
      schema.leads,
    ]);
    expect(forms.mock.calls.map(call => call[0])).toEqual([1, 2]);
    expect(JSON.parse(inserts[0].values.metadata)).toMatchObject({
      appointmentIds: [1, 2],
      basis: "recorded_sittings",
    });
  });

  it("holds a legacy payment when a sitting was added after it and the amount is not exact", async () => {
    const { updates, inserts } = database({
      lead,
      message: null,
      sittings: [
        sitting(1),
        sitting(2),
        sitting(3, { createdAtUnix: CREATED + 60, depositAmount: 0 }),
      ],
    });
    const res = await deliver(events[type](metadata({ messageId: "" })));

    expect(res.status).toHaveBeenCalledWith(200);
    expect(updates.map(update => update.table)).toEqual([schema.leads]);
    expect(updates[0].values.status).toBe("deposit_pending");
    expect(JSON.parse(inserts[0].values.metadata)).toMatchObject({
      needsReview: true,
      reviewReason: "sittings_changed",
    });
  });

  it("does not pull an already verified lead back when a second payment is held", async () => {
    const { updates, inserts } = database({
      lead: {
        ...lead,
        status: "deposit_verified",
        depositVerifiedAt: "2026-01-01 00:00:00",
      },
      message: proposal([1]),
      sittings: [sitting(1, { status: "confirmed" })],
    });
    const res = await deliver(events[type](metadata()));

    expect(res.status).toHaveBeenCalledWith(200);
    expect(updates).toEqual([]);
    expect(JSON.parse(inserts[0].values.metadata)).toMatchObject({
      needsReview: true,
      reviewReason: "no_matching_sittings",
    });
  });
});

/* Last-minute slot offers: a time posted to several people. Two of them accept and pay at the same
   moment; the first deposit books it, the second is refunded in full, and nobody who was sent the slot
   is put on a waitlist they never joined. Over the in-memory database. */
describe("two people pay for one last-minute slot", () => {
  const AT = "2099-10-01 01:00:00";
  const offered = {
    artistId: "artist",
    source: "slot_offer",
    startsAt: AT,
    durationMinutes: 90,
    estimateCents: 40000,
    listEstimateCents: 50000,
    depositCents: 20000,
    expiresAt: "2099-09-30 00:00:00",
    offerGroupId: "slot-1",
    note: "",
  };
  const plan = (id: number, clientId: string) => ({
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
    expiresAt: "2099-09-30 00:00:00",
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
  const paid = (id: string) => ({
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
  let m: Awaited<ReturnType<typeof world>>;
  let refunded: Record<string, number>;
  async function world() {
    const { memoryDb } = await import("./testing/memoryDb");
    const memory = memoryDb({
      users: [{ id: "artist" }, { id: "ana" }, { id: "ben" }, { id: "cy" }],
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
        { id: 110, artistId: "artist", clientId: "cy" },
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
        {
          id: 3,
          clientId: "cy",
          conversationId: 110,
          status: "offered",
          sessionPlanId: null,
          ...offered,
        },
      ],
    });
    state.db = memory.db;
    return memory;
  }
  beforeEach(async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const fake = await import("./testing/busyFake");
    busy.mockReset();
    busy.mockImplementation(fake.firstBusyConflict as any);
    overlapping.fake = fake.overlappingPendingPlans as any;
    refunded = {};
    // the other payer's payment is going through: it cannot be cancelled, only refunded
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
    m = await world();
  });
  afterEach(() => {
    overlapping.fake = null;
    busy.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("books the first payer, refunds the second, and closes every other slot offer", async () => {
    expect((await deliver(paid("pi_9"))).status).toHaveBeenCalledWith(200);
    expect((await deliver(paid("pi_8"))).status).toHaveBeenCalledWith(200);
    expect(m.tables.appointments).toHaveLength(1);
    expect(m.tables.appointments[0].clientId).toBe("ben");
    expect(m.tables.sessionPlans.map((p: any) => p.status)).toEqual([
      "refunded",
      "accepted",
    ]);
    expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
    // nobody sent the slot ends up on a waitlist they never joined
    expect(m.tables.waitlist_entries.map((e: any) => e.status)).toEqual([
      "cancelled",
      "accepted",
      "cancelled",
    ]);
    expect(
      m.tables.waitlist_entries.every((e: any) => e.source === "slot_offer")
    ).toBe(true);
  });

  it("a repeat of the refunded payment refunds nothing more", async () => {
    await deliver(paid("pi_9"));
    await deliver(paid("pi_8"));
    await deliver(paid("pi_8"));
    expect(stripe.refunds.create).toHaveBeenCalledTimes(1);
    expect(m.tables.appointments).toHaveLength(1);
  });
});
