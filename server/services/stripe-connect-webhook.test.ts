// @vitest-environment node
/** The two webhook secrets, and what Stripe's news about a supplier's account may change. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb, type MemoryDb } from "./testing/memoryDb";

const m = vi.hoisted(() => ({ db: null as any, handled: 0 }));
vi.mock("./appointmentService", () => ({ createProcedureLog: vi.fn() }));
vi.mock("./core", async original => ({
  ...(await original<typeof import("./core")>()),
  getDb: async () => m.db,
}));
vi.mock("./webhookProcessing", () => ({
  processWebhookOnce: (_event: unknown, handle: (db: any) => unknown) => {
    m.handled++;
    return m.db.transaction(handle);
  },
}));
vi.mock("./email", async original => ({
  ...(await original<typeof import("./email")>()),
  emailAvailable: () => true,
}));
vi.mock("./queueEmail", () => ({
  queueEmail: vi.fn(),
  alreadyQueued: async (db: any, _type: string, key: string) =>
    (db.__memory.tables.notification_outbox ?? []).some((row: any) =>
      row.payloadJson.includes(`"${key}"`)
    ),
}));
import {
  CONNECT_WEBHOOK_EVENTS,
  handleStripeWebhook,
  REQUIRED_WEBHOOK_EVENTS,
  stripe,
} from "./stripe";

const PLATFORM = "whsec_platform_fixture";
const CONNECT = "whsec_connect_fixture";
let db: MemoryDb;
const store = () => db.tables.merchants[0];
const emails = () => db.tables.notification_outbox ?? [];

/** Sends an event signed with `secret`, as Stripe does. */
async function deliver(event: object, secret: string | null = PLATFORM) {
  const body = JSON.stringify(event);
  const res = {
    status: vi.fn().mockReturnThis(),
    send: vi.fn(),
    json: vi.fn(),
  };
  await handleStripeWebhook(
    {
      headers: secret
        ? {
            "stripe-signature": stripe.webhooks.generateTestHeaderString({
              payload: body,
              secret,
            }),
          }
        : {},
      body: Buffer.from(body),
    } as any,
    res as any
  );
  return res.status.mock.calls.at(-1)?.[0];
}
const account = (enabled: boolean, before?: object, id = "evt_1") => ({
  id,
  object: "event",
  type: "account.updated",
  account: "acct_1",
  data: {
    object: {
      id: "acct_1",
      object: "account",
      charges_enabled: enabled,
      payouts_enabled: enabled,
    },
    ...(before ? { previous_attributes: before } : {}),
  },
});

beforeEach(() => {
  m.handled = 0;
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", PLATFORM);
  vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", CONNECT);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  db = memoryDb({
    users: [{ id: "seller", role: "merchant", email: "seller@store.test" }],
    merchants: [
      { id: 7, userId: "seller", stripeAccountId: "acct_1", status: "pending" },
    ],
  });
  m.db = db.db;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("webhook secrets", () => {
  it("takes an event signed with either", async () => {
    expect(await deliver(account(true), PLATFORM)).toBe(200);
    expect(await deliver(account(true), CONNECT)).toBe(200);
    expect(m.handled).toBe(2);
  });
  it("refuses any other, and none", async () => {
    expect(await deliver(account(true), "whsec_someone_else")).toBe(400);
    expect(await deliver(account(true), null)).toBe(400);
    expect(m.handled).toBe(0);
  });
  it("works as before with only the first one set", async () => {
    vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", "");
    expect(await deliver(account(true), PLATFORM)).toBe(200);
    expect(await deliver(account(true), CONNECT)).toBe(400);
    // an empty secret is not a secret
    expect(m.handled).toBe(1);
  });
  it("lists the fee refund, and every connected-account event", () => {
    expect(REQUIRED_WEBHOOK_EVENTS).toContain("application_fee.refunded");
    expect(REQUIRED_WEBHOOK_EVENTS).toEqual(
      expect.arrayContaining([...CONNECT_WEBHOOK_EVENTS])
    );
  });
});

describe("a payment on someone's own Stripe account", () => {
  // an artist can make a checkout of their own with any metadata they like
  const payment = (type: string, amounts: object) => ({
    id: "evt_forged",
    object: "event",
    type,
    account: "acct_artist",
    data: {
      object: {
        id: "cs_forged",
        mode: "payment",
        payment_status: "paid",
        payment_intent: "pi_forged",
        metadata: { type: "supplier_order", orderId: "41" },
        ...amounts,
      },
    },
  });
  it("never pays a Tattoi order, even for the right amount", async () => {
    db.tables.supplier_orders = [
      { id: 41, artistId: "artist", status: "pending", totalCents: 5300 },
    ];
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const secret of [CONNECT, PLATFORM])
      for (const event of [
        payment("checkout.session.completed", { amount_total: 5300 }),
        payment("payment_intent.succeeded", { amount_received: 5300 }),
      ])
        // answered, so Stripe stops sending it
        expect(await deliver(event, secret)).toBe(200);
    expect(m.handled).toBe(0);
    expect(db.tables.supplier_orders[0].status).toBe("pending");
  });
});

describe("a supplier's Stripe account", () => {
  const wasOff = { charges_enabled: false };

  it("becoming ready leaves an unpublished store unpublished, and emails once", async () => {
    await deliver(account(true, wasOff), CONNECT);
    await deliver(account(true, wasOff, "evt_2"), CONNECT);
    expect(store().status).toBe("pending");
    expect(emails()).toHaveLength(1);
    expect(JSON.parse(emails()[0].payloadJson).to).toBe("seller@store.test");
  });
  it("being restricted leaves a published store's own choice alone", async () => {
    store().status = "active";
    await deliver(account(false, { charges_enabled: true }), CONNECT);
    expect(store().status).toBe("active");
    expect(emails()).toEqual([]);
  });
  it("never lifts a suspension", async () => {
    store().status = "suspended";
    await deliver(account(true, wasOff), CONNECT);
    expect(store().status).toBe("suspended");
    expect(emails()).toEqual([]);
  });
  it("sends no email for a change that is not about being ready", async () => {
    await deliver(account(true, { email: "old@store.test" }), CONNECT);
    expect(emails()).toEqual([]);
  });
});
