// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";

const state = vi.hoisted(() => ({ db: null as any }));
const closeOthers = vi.hoisted(() => vi.fn());
vi.mock("./appointmentService", () => ({ createProcedureLog: vi.fn() }));
vi.mock("./paymentRequestClose", () => ({
  closeOtherPaymentWays: closeOthers,
}));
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

/** A sitting and, for payment links, its request; records every write. */
function database(booking: any, request?: any) {
  const updates: { table: unknown; values: any }[] = [];
  const inserts: { table: unknown; values: any }[] = [];
  state.db = {
    // Any other lookup finds nothing.
    query: new Proxy(
      {
        appointments: { findFirst: async () => booking },
        paymentRequests: { findFirst: async () => request },
      } as Record<string, unknown>,
      {
        get: (known, table: string) =>
          known[table] ?? {
            findFirst: async () => undefined,
            findMany: async () => [],
          },
      }
    ),
    select: () => ({
      from: () => ({ where: () => ({ for: async () => [booking] }) }),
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
  return { updates, inserts };
}

const sitting = (over = {}) => ({
  id: 7,
  artistId: "artist",
  clientId: "client",
  conversationId: 9,
  status: "completed",
  totalExpectedAmountCents: 100000,
  totalPaidAmountCents: 25000,
  remainingBalanceCents: 75000,
  openBalancePaymentId: "pi_1",
  ...over,
});

const succeeded = (metadata: Record<string, string>) => ({
  id: "evt_1",
  type: "payment_intent.succeeded",
  data: {
    object: {
      id: "pi_1",
      amount_received: 77550,
      created: 1_767_268_800,
      metadata,
    },
  },
});
const balance = {
  type: "balance",
  bookingId: "7",
  baseAmountCents: "75000",
  platformFeeCents: "2550",
  artistFeeCents: "1500",
  stripeConnectAccountId: "acct_artist",
  tier: "free",
};
const link = {
  type: "payment_request",
  requestId: "3",
  appointmentId: "7",
  baseAmountCents: "75000",
  platformFeeCents: "2550",
  artistFeeCents: "1500",
  stripeConnectAccountId: "acct_artist",
  tier: "free",
};

async function deliver(event: unknown) {
  vi.spyOn(stripe.webhooks, "constructEvent").mockReturnValue(event as any);
  const res = { status: vi.fn().mockReturnThis(), send: vi.fn() };
  await handleStripeWebhook(
    { headers: { "stripe-signature": "sig" }, body: Buffer.from("") } as any,
    res as any
  );
  return res;
}
const overpaidAlerts = (inserts: { table: unknown; values: any }[]) =>
  inserts.filter(
    i =>
      i.table === schema.notificationOutbox &&
      String(i.values.payloadJson).includes("payment_overpaid")
  );

beforeEach(() => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  closeOthers.mockReset();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("balance payment webhook", () => {
  it("records the payment, clears the stored payment and closes other ways to pay", async () => {
    const db = database(sitting());
    await deliver(succeeded(balance));
    const sittingWrite = db.updates.find(u => u.table === schema.appointments);
    expect(sittingWrite?.values).toMatchObject({
      balancePaymentId: "pi_1",
      openBalancePaymentId: null,
      totalPaidAmountCents: 100000,
    });
    expect(closeOthers).toHaveBeenCalledWith(state.db, 7, "pi_1", 0);
    expect(overpaidAlerts(db.inserts)).toEqual([]);
  });

  it("keeps a different stored payment for closeOtherPaymentWays to handle", async () => {
    const db = database(sitting({ openBalancePaymentId: "pi_other" }));
    await deliver(succeeded(balance));
    const sittingWrite = db.updates.find(u => u.table === schema.appointments);
    expect(sittingWrite?.values).not.toHaveProperty("openBalancePaymentId");
    expect(closeOthers).toHaveBeenCalledWith(state.db, 7, "pi_1", 0);
  });

  it("still records money that was not owed, and tells the artist", async () => {
    const db = database(
      sitting({ totalPaidAmountCents: 100000, remainingBalanceCents: 0 })
    );
    await deliver(succeeded(balance));
    expect(db.inserts.some(i => i.table === schema.paymentLedger)).toBe(true);
    expect(overpaidAlerts(db.inserts)).toHaveLength(1);
  });
});

describe("payment link webhook", () => {
  it("does not alert for an ordinary on-time payment", async () => {
    const db = database(sitting({ openBalancePaymentId: null }), {
      id: 3,
      status: "pending",
    });
    await deliver(succeeded(link));
    expect(overpaidAlerts(db.inserts)).toEqual([]);
    expect(closeOthers).toHaveBeenCalledWith(state.db, 7, "pi_1", 0);
  });

  it("alerts the artist when the link had been closed by cash", async () => {
    const db = database(
      sitting({
        openBalancePaymentId: null,
        totalPaidAmountCents: 100000,
        remainingBalanceCents: 0,
      }),
      { id: 3, status: "cancelled" }
    );
    await deliver(succeeded(link));
    expect(overpaidAlerts(db.inserts)).toHaveLength(1);
  });
});
