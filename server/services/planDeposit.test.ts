// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as s from "../../drizzle/schema";

const m = vi.hoisted(() => ({
  retrieve: vi.fn(),
  update: vi.fn(),
  createIntent: vi.fn(),
  canAccept: vi.fn(),
  tier: vi.fn(),
  offers: false,
}));
vi.mock("./stripe", () => ({
  stripe: { paymentIntents: { retrieve: m.retrieve, update: m.update } },
}));
vi.mock("./paymentIntents", () => ({
  createDepositPaymentIntent: m.createIntent,
}));
vi.mock("./artistPaymentReadiness", () => ({
  artistCanAcceptPayments: m.canAccept,
}));
vi.mock("./paymentEntitlements", () => ({ effectivePaymentTier: m.tier }));
vi.mock("./offerAvailability", () => ({ offersEnabled: () => m.offers }));

import { startPlanDeposit, type DepositPlan } from "./planDeposit";

const dialect = new MySqlDialect();

/** The transaction startPlanDeposit runs in: settings, the two people, offers, and every update. */
function tx(
  opts: {
    settings?: Record<string, unknown> | null;
    version?: number | null;
    application?: boolean;
  } = {}
) {
  const updates: { table: unknown; values: any; id: unknown }[] = [];
  const db = {
    query: {
      artistSettings: {
        findFirst: async () =>
          opts.settings === undefined
            ? {
                userId: "artist",
                displayName: "Mia Rossi",
                stripeConnectAccountId: "acct_1",
              }
            : opts.settings,
      },
      users: {
        findFirst: async ({ where }: any) => {
          const id = dialect.sqlToQuery(where).params[0];
          return id === "artist"
            ? { id, name: "Mia" }
            : { id, email: "kai@example.test" };
        },
      },
      offerPlanCheckoutVersions: {
        findFirst: async () =>
          opts.version ? { planId: 7, version: opts.version } : null,
      },
      offerApplications: {
        findFirst: async () =>
          opts.application ? { planId: 7, status: "reserved" } : null,
      },
    },
    update: (table: unknown) => ({
      set: (values: any) => ({
        where: async (where: any) => {
          updates.push({
            table,
            values,
            id: dialect.sqlToQuery(where).params[0],
          });
          return [{ affectedRows: 1 }];
        },
      }),
    }),
  };
  return { db, updates };
}

const plan = (over: Partial<DepositPlan> = {}): DepositPlan => ({
  id: 7,
  artistId: "artist",
  depositTotalCents: 5000,
  platformFeeCents: 500,
  stripeSessionId: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.offers = false;
  m.canAccept.mockResolvedValue(true);
  m.tier.mockResolvedValue("free");
  m.createIntent.mockResolvedValue({
    clientSecret: "secret_new",
    paymentIntentId: "pi_new",
  });
});

describe("startPlanDeposit", () => {
  it("creates one checkout per plan by its key, with the plan's own amounts, and stores it", async () => {
    const t = tx();
    await expect(startPlanDeposit(t.db, plan(), "client")).resolves.toEqual({
      clientSecret: "secret_new",
      paymentIntentId: "pi_new",
      depositTotalCents: 5000,
      platformFeeCents: 500,
      totalCents: 5500,
    });
    expect(m.createIntent).toHaveBeenCalledWith({
      leadId: 7,
      sessionPlanId: 7,
      idempotencyKey: "session-plan-7-deposit",
      depositAmountCents: 5000,
      platformFeeCents: 500,
      // Free takes 2% of the deposit from the artist
      artistFeeCents: 100,
      clientTotalCents: 5500,
      clientEmail: "kai@example.test",
      artistName: "Mia Rossi",
      depositToken: "sp_7",
      stripeConnectAccountId: "acct_1",
      tier: "free",
    });
    expect(t.updates).toEqual([
      { table: s.sessionPlans, values: { stripeSessionId: "pi_new" }, id: 7 },
    ]);
  });

  it("takes no artist fee on Pro", async () => {
    m.tier.mockResolvedValue("pro");
    await startPlanDeposit(tx().db, plan(), "client");
    expect(m.createIntent.mock.calls[0][0]).toMatchObject({
      artistFeeCents: 0,
      tier: "pro",
    });
  });

  it("picks up the plan's own open checkout again instead of making another", async () => {
    m.retrieve.mockResolvedValue({
      id: "pi_old",
      status: "requires_payment_method",
      client_secret: "secret_old",
    });
    const t = tx();
    const result = await startPlanDeposit(
      t.db,
      plan({ stripeSessionId: "pi_old" }),
      "client"
    );
    expect(result).toMatchObject({
      clientSecret: "secret_old",
      paymentIntentId: "pi_old",
      totalCents: 5500,
    });
    expect(m.createIntent).not.toHaveBeenCalled();
    expect(t.updates[0].values).toEqual({ stripeSessionId: "pi_old" });
  });

  it.each(["succeeded", "processing"])(
    "refuses a checkout that is %s: never a second payment",
    async status => {
      m.retrieve.mockResolvedValue({ id: "pi_old", status });
      const t = tx();
      await expect(
        startPlanDeposit(t.db, plan({ stripeSessionId: "pi_old" }), "client")
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message:
          "This payment is already processing. Check Bookings for confirmation; do not pay again.",
      });
      expect(m.createIntent).not.toHaveBeenCalled();
      expect(t.updates).toEqual([]);
    }
  );

  it("refuses a cancelled checkout", async () => {
    m.retrieve.mockResolvedValue({ id: "pi_old", status: "canceled" });
    await expect(
      startPlanDeposit(tx().db, plan({ stripeSessionId: "pi_old" }), "client")
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.createIntent).not.toHaveBeenCalled();
  });

  it("refuses while the artist cannot take card payments, before asking Stripe", async () => {
    for (const settings of [
      null,
      { userId: "artist", stripeConnectAccountId: null },
    ]) {
      await expect(
        startPlanDeposit(tx({ settings }).db, plan(), "client")
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    }
    m.canAccept.mockResolvedValue(false);
    await expect(
      startPlanDeposit(tx().db, plan(), "client")
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(m.retrieve).not.toHaveBeenCalled();
    expect(m.createIntent).not.toHaveBeenCalled();
  });

  it("refuses a card deposit under A$1", async () => {
    const t = tx();
    await expect(
      startPlanDeposit(t.db, plan({ depositTotalCents: 99 }), "client")
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(m.createIntent).not.toHaveBeenCalled();
    expect(t.updates).toEqual([]);
  });

  it("keys a checkout by the offer version and marks one paid with an offer", async () => {
    m.offers = true;
    await startPlanDeposit(
      tx({ version: 3, application: true }).db,
      plan(),
      "client"
    );
    expect(m.createIntent.mock.calls[0][0].idempotencyKey).toBe(
      "session-plan-7-deposit-v3"
    );
    expect(m.update).toHaveBeenCalledWith("pi_new", {
      metadata: { ivoryOffers: "1" },
    });
  });

  it("gives the same checkout on a retry: the key makes Stripe answer with the first one", async () => {
    const t = tx();
    const first = await startPlanDeposit(t.db, plan(), "client");
    const again = await startPlanDeposit(t.db, plan(), "client");
    expect(again.paymentIntentId).toBe(first.paymentIntentId);
    expect(
      m.createIntent.mock.calls.map(call => call[0].idempotencyKey)
    ).toEqual(["session-plan-7-deposit", "session-plan-7-deposit"]);
  });

  it("names a new checkout to the caller before its later writes, so a failed write can cancel it", async () => {
    const t = tx();
    const heard: string[] = [];
    // the plan's update fails once the checkout exists at Stripe
    t.db.update = () => ({
      set: () => ({
        where: async () => {
          throw new Error("connection lost");
        },
      }),
    });
    await expect(
      startPlanDeposit(t.db, plan(), "client", {
        onCreated: id => heard.push(id),
      })
    ).rejects.toThrow("connection lost");
    expect(heard).toEqual(["pi_new"]);
  });

  it("also names it before the offers mark, and never names a checkout it only picked up again", async () => {
    m.offers = true;
    m.update.mockRejectedValueOnce(new Error("Stripe is down"));
    const heard: string[] = [];
    await expect(
      startPlanDeposit(tx({ application: true }).db, plan(), "client", {
        onCreated: id => heard.push(id),
      })
    ).rejects.toThrow("Stripe is down");
    expect(heard).toEqual(["pi_new"]);
    m.offers = false;
    m.retrieve.mockResolvedValue({
      id: "pi_old",
      status: "requires_payment_method",
      client_secret: "secret_old",
    });
    heard.length = 0;
    await startPlanDeposit(
      tx().db,
      plan({ stripeSessionId: "pi_old" }),
      "client",
      { onCreated: id => heard.push(id) }
    );
    expect(heard).toEqual([]);
  });
});
