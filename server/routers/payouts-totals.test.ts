// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, notInArray } from "drizzle-orm";
import { paymentLedger, supplierOrders, users } from "../../drizzle/schema";
import { createLedgerDb } from "./payouts-ledger.testkit";

const m = vi.hoisted(() => ({
  db: null as any,
  settings: null as any,
  stripe: {
    balance: { retrieve: vi.fn() },
    payouts: { list: vi.fn() },
    accounts: { retrieve: vi.fn(), retrieveExternalAccount: vi.fn() },
  },
}));
vi.mock("../services/core", () => ({ getDb: async () => m.db }));
vi.mock("../services/stripe", () => ({ stripe: m.stripe }));

import { payoutsRouter } from "./payouts";

const caller = (id = "me") =>
  payoutsRouter.createCaller({
    user: { id, role: "artist" },
    req: {},
    res: {},
  } as any);

const stamp = (daysAgo: number) =>
  new Date(Date.now() - daysAgo * 86400000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");

let nextId = 1;
const row = (o: Record<string, unknown>) => ({
  id: nextId++,
  artistId: "me",
  clientId: null,
  bookingId: null,
  transactionType: "deposit",
  amountCents: 0,
  platformFeeCents: 0,
  artistFeeCents: 0,
  stripePaymentId: null,
  payoutStatus: "pending",
  paymentMethod: "card",
  metadata: null,
  createdAt: stamp(2),
  ...o,
});

/** The two rows charge.dispute.created and charge.dispute.closed write for one dispute. */
const dispute = (
  chargeId: string,
  amountCents: number,
  outcome: "won" | "lost",
  artistId = "me"
) => [
  row({
    artistId,
    transactionType: "dispute",
    amountCents,
    paymentMethod: null,
    payoutStatus: "held",
    stripePaymentId: chargeId,
    metadata: JSON.stringify({
      disputeId: `dp_${chargeId}`,
      status: "needs_response",
    }),
  }),
  row({
    artistId,
    transactionType: "dispute",
    amountCents: outcome === "won" ? 0 : -amountCents,
    paymentMethod: null,
    payoutStatus: outcome === "won" ? "paid" : "held",
    stripePaymentId: chargeId,
    metadata: JSON.stringify({
      disputeId: `dp_${chargeId}`,
      outcome,
      status: outcome,
    }),
  }),
];

let ledger: any[];
let orders: any[];
function mount() {
  const kit = createLedgerDb({
    tables: [
      { table: paymentLedger, rows: ledger },
      { table: supplierOrders, rows: orders },
      { table: users, rows: [] },
    ],
    artistSettings: () => m.settings,
  });
  m.db = kit.db;
  return kit;
}

beforeEach(() => {
  vi.clearAllMocks();
  nextId = 1;
  m.settings = { userId: "me", stripeConnectAccountId: null };
  ledger = [
    // a card deposit: A$100 with a A$2 plan fee, A$98 waiting for a payout
    row({
      amountCents: 10000,
      platformFeeCents: 340,
      artistFeeCents: 200,
      stripePaymentId: "pi_card",
    }),
    // cash and a bank transfer are already with the artist
    row({
      transactionType: "balance",
      amountCents: 20000,
      paymentMethod: "cash",
      stripePaymentId: "manual_cash",
    }),
    row({
      transactionType: "balance",
      amountCents: 5000,
      paymentMethod: "bank",
      stripePaymentId: "manual_bank",
    }),
    // a refund is written with no payment method and must still come off
    row({
      transactionType: "refund",
      amountCents: -3000,
      artistFeeCents: -60,
      paymentMethod: null,
      stripePaymentId: "re_1",
    }),
    // disputes as the webhook writes them: on the charge, with no payment method, the artist taken from
    // the disputed payment. A lost dispute is held, then taken (negative)...
    ...dispute("ch_lost", 4000, "lost"),
    // ...and a won one is held, then released at zero
    ...dispute("ch_won", 2500, "won"),
    // a dispute the webhook could not tie to a payment has no artist and is nobody's
    row({
      artistId: null,
      transactionType: "dispute",
      amountCents: 6000,
      paymentMethod: null,
      payoutStatus: "held",
      stripePaymentId: "ch_unknown",
    }),
    // the artist's own supply purchase, matched on the supplier order's payment
    row({
      transactionType: "store_order",
      amountCents: 7000,
      platformFeeCents: 300,
      stripePaymentId: "pi_supply",
    }),
    // a supply purchase whose order is not found, marked by the webhook's metadata
    row({
      transactionType: "store_order",
      amountCents: 1500,
      stripePaymentId: "cs_supply_lost",
      metadata: JSON.stringify({ supplierOrderId: 99 }),
    }),
    // the artist's own shop sale is takings, even though another artist's supply order shares its id
    row({
      transactionType: "store_order",
      amountCents: 4000,
      platformFeeCents: 136,
      stripePaymentId: "pi_shop",
    }),
    // already paid out
    row({
      transactionType: "balance",
      amountCents: 9000,
      payoutStatus: "paid",
      stripePaymentId: "pi_paid",
    }),
    // another artist's rows never count
    row({ artistId: "other", amountCents: 50000, stripePaymentId: "pi_other" }),
    ...dispute("ch_other", 8000, "lost", "other"),
  ];
  orders = [
    {
      id: 1,
      artistId: "me",
      stripePaymentIntentId: "pi_supply",
      stripeCheckoutSessionId: "cs_supply",
    },
    {
      id: 2,
      artistId: "other",
      stripePaymentIntentId: "pi_shop",
      stripeCheckoutSessionId: null,
    },
  ];
});

describe("Not paid out yet, with no bank connected", () => {
  it("counts card takings and refunds, and leaves out cash, bank, supply purchases and other artists", async () => {
    mount();
    const out = await caller().nextPayout();
    // 9,800 card deposit - 2,940 refund + 4,000 shop sale
    expect(out).toMatchObject({ connected: false, pendingAmountCents: 10860 });
  });

  it("still counts a refund with no payment method", async () => {
    ledger = ledger.filter(r => r.transactionType === "refund");
    mount();
    expect((await caller().nextPayout()).pendingAmountCents).toBe(-2940);
  });

  it("filters the method null-safely and the supply purchase by the artist's own orders", async () => {
    const kit = mount();
    await caller().nextPayout();
    const q = kit.log[0];
    expect(q.where).toContain(
      "(`payment_ledger`.`paymentMethod` is null or `payment_ledger`.`paymentMethod` not in (?, ?))"
    );
    expect(q.where).toContain(
      "`supplierOrders`.`artistId` = `payment_ledger`.`artistId`"
    );
    expect(q.params).toEqual(
      expect.arrayContaining(["me", "cash", "bank", "pending"])
    );
  });

  it("is another artist's own figure for them", async () => {
    mount();
    expect((await caller("other").nextPayout()).pendingAmountCents).toBe(50000);
  });

  it("leaves a connected artist on Stripe's balance, with no ledger total", async () => {
    m.settings = { userId: "me", stripeConnectAccountId: "acct_1" };
    m.stripe.balance.retrieve.mockResolvedValue({
      pending: [{ currency: "aud", amount: 1234 }],
      available: [{ currency: "aud", amount: 5678 }],
    });
    m.stripe.payouts.list.mockResolvedValue({ data: [] });
    m.stripe.accounts.retrieve.mockResolvedValue({ default_currency: "aud" });
    const kit = mount();
    expect(await caller().nextPayout()).toMatchObject({
      connected: true,
      pendingAmountCents: 1234,
      availableAmountCents: 5678,
    });
    expect(kit.log).toHaveLength(0);
  });
});

describe("a refunded supply purchase", () => {
  // charge.refunded writes the refund on the buying artist, with the purchase's payment intent and method
  const supplyRefund = () =>
    row({
      transactionType: "refund",
      amountCents: -7000,
      platformFeeCents: -300,
      paymentMethod: "card",
      stripePaymentId: "pi_supply",
      metadata: JSON.stringify({ chargeId: "ch_supply" }),
    });

  it("leaves Not paid out yet and the earnings as they were", async () => {
    mount();
    const pendingBefore = (await caller().nextPayout()).pendingAmountCents;
    const before = {
      recent: await caller().earningsBreakdown({
        period: "30d",
        timeZone: "UTC",
      }),
      all: await caller().earningsBreakdown({ period: "all", timeZone: "UTC" }),
    };
    ledger.push(supplyRefund());
    mount();
    expect((await caller().nextPayout()).pendingAmountCents).toBe(
      pendingBefore
    );
    expect(
      await caller().earningsBreakdown({ period: "30d", timeZone: "UTC" })
    ).toEqual(before.recent);
    expect(
      await caller().earningsBreakdown({ period: "all", timeZone: "UTC" })
    ).toEqual(before.all);
  });

  it("is marked as part of the supply purchase in the payment history", async () => {
    ledger = [supplyRefund()];
    mount();
    const page = await caller().ledgerHistory({});
    expect(page.entries).toHaveLength(1);
    expect(page.entries[0]).toMatchObject({
      type: "refund",
      isSupplyPurchase: true,
    });
  });

  it("still counts the refund of the artist's own shop sale", async () => {
    // pi_shop is another artist's supply order, never this artist's
    ledger = [
      row({
        transactionType: "refund",
        amountCents: -4000,
        stripePaymentId: "pi_shop",
      }),
    ];
    mount();
    expect((await caller().nextPayout()).pendingAmountCents).toBe(-4000);
    const page = await caller().ledgerHistory({});
    expect(page.entries[0].isSupplyPurchase).toBe(false);
  });
});

describe("the in-memory ledger", () => {
  it("drops NULL rows from a plain NOT IN, as MySQL does: the reason the filter is null-safe", async () => {
    const kit = mount();
    const rows = await kit.db
      .select({ id: paymentLedger.id })
      .from(paymentLedger)
      .where(
        and(
          eq(paymentLedger.artistId, "me"),
          notInArray(paymentLedger.paymentMethod, ["cash", "bank"])
        )
      );
    const kept = new Set(rows.map((r: any) => r.id));
    expect(
      ledger.filter(r => r.paymentMethod === null).some(r => kept.has(r.id))
    ).toBe(false);
  });
});

describe("Earnings breakdown", () => {
  for (const period of ["30d", "all"] as const) {
    it(`over ${period}: leaves out supply purchases and cash, counts refunds and disputes`, async () => {
      mount();
      const out = await caller().earningsBreakdown({ period, timeZone: "UTC" });
      expect(out).toMatchObject({
        // card deposit, shop sale and the paid-out balance; no cash, bank or supply purchases
        grossCents: 10000 + 4000 + 9000,
        platformFeeCents: 340 + 136,
        // the deposit's fee less the refunded fee
        artistFeeCents: 200 - 60,
        refundsCents: 3000,
        disputesCents: 4000,
        netCents: 23000 - 140 - 3000,
        transactionCount: 3,
      });
    });
  }

  it("counts a lost dispute once and a won one not at all", async () => {
    ledger = [
      ...dispute("ch_a", 4000, "lost"),
      ...dispute("ch_b", 2500, "won"),
    ];
    mount();
    for (const period of ["30d", "all"] as const) {
      const out = await caller().earningsBreakdown({ period, timeZone: "UTC" });
      expect(out.disputesCents).toBe(4000);
    }
  });

  it("counts nothing for a dispute that is still open", async () => {
    ledger = [dispute("ch_open", 4000, "lost")[0]];
    mount();
    for (const period of ["30d", "all"] as const) {
      const out = await caller().earningsBreakdown({ period, timeZone: "UTC" });
      expect(out.disputesCents).toBe(0);
    }
  });

  it("never counts another artist's dispute", async () => {
    ledger = ledger.filter(r => r.artistId === "other");
    mount();
    const out = await caller("me").earningsBreakdown({
      period: "30d",
      timeZone: "UTC",
    });
    expect(out.disputesCents).toBe(0);
    expect(out.grossCents).toBe(0);
  });

  it("counts a voucher sale in all time as it does over 30 days", async () => {
    ledger = [
      row({
        transactionType: "voucher_sale",
        amountCents: 15000,
        stripePaymentId: "pi_voucher",
      }),
    ];
    mount();
    const recent = await caller().earningsBreakdown({
      period: "30d",
      timeZone: "UTC",
    });
    const all = await caller().earningsBreakdown({
      period: "all",
      timeZone: "UTC",
    });
    expect(recent.grossCents).toBe(15000);
    expect(all.grossCents).toBe(15000);
  });
});
