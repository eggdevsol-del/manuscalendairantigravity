// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  appointments,
  paymentLedger,
  sessionPlanItems,
  sessionPlans,
  supplierOrders,
  users,
} from "../../drizzle/schema";
import { createLedgerDb } from "./payouts-ledger.testkit";

const m = vi.hoisted(() => ({
  db: null as any,
  settings: null as any,
  stripe: {
    payouts: { list: vi.fn() },
    accounts: { retrieveExternalAccount: vi.fn() },
  },
}));
vi.mock("../services/core", () => ({
  getDb: async () => m.db,
  withDatabaseTransaction: async (run: (db: unknown) => unknown) => run(m.db),
}));
vi.mock("../db", () => ({ getDb: async () => m.db }));
vi.mock("../services/stripe", () => ({ stripe: m.stripe }));
vi.mock("../services/offerAvailability", () => ({
  offersEnabled: () => false,
}));
// recording cash closes the sitting's open payment links; that is tested with the links themselves
vi.mock("../services/paymentRequestClose", async importActual => ({
  ...(await importActual<object>()),
  closeOpenPaymentLinks: async () => 0,
}));

import {
  decodeLedgerCursor,
  encodeLedgerCursor,
  payoutsRouter,
} from "./payouts";

const caller = (id = "me", role = "artist") =>
  payoutsRouter.createCaller({
    user: { id, role },
    req: {},
    res: {},
  } as any);

let ledger: any[];
let plans: any[] = [];
let planItems: any[] = [];
let kit: ReturnType<typeof createLedgerDb>;
const row = (
  id: number,
  createdAt: string,
  o: Record<string, unknown> = {}
) => ({
  id,
  artistId: "me",
  clientId: "c1",
  transactionType: "deposit",
  amountCents: 10000,
  platformFeeCents: 340,
  artistFeeCents: 200,
  stripePaymentId: `pi_${id}`,
  payoutStatus: "pending",
  paymentMethod: "card",
  metadata: null,
  createdAt,
  ...o,
});
function mount() {
  kit = createLedgerDb({
    tables: [
      { table: paymentLedger, rows: ledger },
      {
        table: supplierOrders,
        rows: [
          {
            id: 1,
            artistId: "me",
            stripePaymentIntentId: "pi_supply",
            stripeCheckoutSessionId: null,
          },
        ],
      },
      { table: users, rows: [{ id: "c1", name: "Hana Sato" }] },
      { table: sessionPlans, rows: plans },
      { table: sessionPlanItems, rows: planItems },
    ],
    artistSettings: () => m.settings,
  });
  m.db = kit.db;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.settings = { userId: "me", stripeConnectAccountId: null };
  plans = [];
  planItems = [];
  ledger = [
    row(1, "2026-12-01 00:00:00"),
    row(2, "2026-12-07 13:59:59"),
    row(3, "2026-12-07 14:00:00"),
    row(4, "2026-11-30 23:59:59"),
    row(5, "2026-12-03 10:00:00", { artistId: "other" }),
  ];
  mount();
});

const ids = (entries: { id: number }[]) => entries.map(e => e.id);

describe("payouts.ledgerHistory", () => {
  it("takes from inclusive and to exclusive, converted to UTC", async () => {
    // Melbourne midnight 1 Dec is 13:00 UTC on 30 Nov; 1 am 8 Dec is 14:00 UTC on 7 Dec
    const out = await caller().ledgerHistory({
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-08T01:00:00+11:00",
    });
    expect(ids(out.entries)).toEqual([2, 1]);
    expect(out.nextCursor).toBeNull();
    expect(out.entries[0]).toMatchObject({
      type: "deposit",
      netCents: 9800,
      clientName: "Hana Sato",
      isSupplyPurchase: false,
    });
  });

  it("pages rows with the same time without skipping or repeating one", async () => {
    ledger.splice(
      0,
      ledger.length,
      ...[11, 12, 13, 14, 15].map(id => row(id, "2026-12-05 09:00:00")),
      row(10, "2026-12-05 08:59:59"),
      row(16, "2026-12-05 09:00:01")
    );
    const seen: number[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await caller().ledgerHistory({ cursor, limit: 2 });
      seen.push(...ids(page.entries));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor && pages < 10);
    expect(seen).toEqual([16, 15, 14, 13, 12, 11, 10]);
    expect(kit.log[0].orderBy).toEqual([
      "`payment_ledger`.`createdAt` desc",
      "`payment_ledger`.`id` desc",
    ]);
  });

  it("reads limit + 1 rows, so the last full page says nothing is left", async () => {
    const exact = await caller().ledgerHistory({ limit: 4 });
    expect(ids(exact.entries)).toEqual([3, 2, 1, 4]);
    expect(exact.nextCursor).toBeNull();
    expect(kit.log[0].limit).toBe(5);
    const short = await caller().ledgerHistory({ limit: 3 });
    expect(short.nextCursor).not.toBeNull();
    expect(decodeLedgerCursor(short.nextCursor!)).toEqual({
      createdAt: "2026-12-01 00:00:00",
      id: 1,
    });
  });

  it("refuses a cursor it cannot read", async () => {
    for (const cursor of [
      "not a cursor!",
      Buffer.from("yesterday|1").toString("base64url"),
      Buffer.from("2026-12-01 00:00:00|0").toString("base64url"),
      Buffer.from("2026-12-01 00:00:00|1|2").toString("base64url"),
      Buffer.from("2026-12-01 00:00:00|1 OR 1=1").toString("base64url"),
    ])
      await expect(caller().ledgerHistory({ cursor })).rejects.toThrow(
        "Refresh payment history"
      );
    expect(kit.log).toHaveLength(0);
  });

  it("refuses a reversed, empty or too long range", async () => {
    await expect(
      caller().ledgerHistory({
        from: "2026-12-02T00:00:00Z",
        to: "2026-12-01T00:00:00Z",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().ledgerHistory({
        from: "2026-12-01T00:00:00Z",
        to: "2026-12-01T00:00:00Z",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().ledgerHistory({
        from: "2025-01-01T00:00:00Z",
        to: "2026-02-06T00:00:01Z",
      })
    ).rejects.toThrow("400 days");
    // exactly 400 days is allowed
    await expect(
      caller().ledgerHistory({
        from: "2025-01-01T00:00:00Z",
        to: "2026-02-05T00:00:00Z",
      })
    ).resolves.toBeTruthy();
  });

  it("only ever lists the caller's rows, and refuses clients", async () => {
    expect(ids((await caller("other").ledgerHistory({})).entries)).toEqual([5]);
    expect(ids((await caller().ledgerHistory({})).entries)).not.toContain(5);
    await expect(
      caller("c1", "client").ledgerHistory({})
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("marks the artist's own supply purchases", async () => {
    ledger.push(
      row(20, "2026-12-09 00:00:00", {
        transactionType: "store_order",
        stripePaymentId: "pi_supply",
        clientId: null,
      }),
      row(21, "2026-12-09 00:00:01", {
        transactionType: "store_order",
        stripePaymentId: "cs_gone",
        metadata: '{"supplierOrderId":7}',
      }),
      row(22, "2026-12-09 00:00:02", {
        transactionType: "store_order",
        stripePaymentId: "pi_shop_sale",
      })
    );
    const out = await caller().ledgerHistory({ limit: 3 });
    expect(
      out.entries.map(e => [e.id, e.isSupplyPurchase, e.clientName])
    ).toEqual([
      [22, false, "Hana Sato"],
      [21, true, "Hana Sato"],
      [20, true, null],
    ]);
  });

  it("reads back a cursor made from an ISO time", () => {
    expect(
      decodeLedgerCursor(encodeLedgerCursor("2026-12-01T00:00:00.000Z", 7))
    ).toEqual({ createdAt: "2026-12-01 00:00:00", id: 7 });
  });

  it("round-trips its cursor", () => {
    const c = encodeLedgerCursor("2026-12-01 00:00:00", 42);
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeLedgerCursor(c)).toEqual({
      createdAt: "2026-12-01 00:00:00",
      id: 42,
    });
  });
});

describe("payouts.payoutHistory", () => {
  it("lists payouts in one Stripe call with the bank expanded, never one call per payout", async () => {
    m.settings = { userId: "me", stripeConnectAccountId: "acct_1" };
    m.stripe.payouts.list.mockResolvedValue({
      has_more: true,
      data: [
        {
          id: "po_2",
          amount: 5000,
          currency: "aud",
          status: "paid",
          arrival_date: 1765000000,
          created: 1764900000,
          type: "bank_account",
          description: null,
          destination: { object: "bank_account", last4: "6789" },
        },
        {
          id: "po_1",
          amount: 2000,
          currency: "aud",
          status: "paid",
          arrival_date: 1764000000,
          created: 1763900000,
          type: "card",
          description: null,
          destination: { object: "card", last4: "4242" },
        },
        {
          id: "po_0",
          amount: 1000,
          currency: "aud",
          status: "paid",
          arrival_date: 1763000000,
          created: 1762900000,
          type: "bank_account",
          description: null,
          destination: { id: "ba_x", object: "bank_account", deleted: true },
        },
      ],
    });
    const out = await caller().payoutHistory({
      limit: 3,
      from: "2026-11-01T00:00:00Z",
      to: "2026-12-08T00:00:00Z",
    });
    expect(m.stripe.payouts.list).toHaveBeenCalledTimes(1);
    expect(m.stripe.payouts.list).toHaveBeenCalledWith(
      {
        limit: 3,
        expand: ["data.destination"],
        created: {
          gte: Date.parse("2026-11-01T00:00:00Z") / 1000,
          lt: Date.parse("2026-12-08T00:00:00Z") / 1000,
        },
      },
      { stripeAccount: "acct_1" }
    );
    expect(m.stripe.accounts.retrieveExternalAccount).not.toHaveBeenCalled();
    expect(out.payouts.map(p => p.bankLast4)).toEqual(["6789", "4242", null]);
    expect(out).toMatchObject({ hasMore: true, nextCursor: "po_0" });
    expect(ids(out.entries)).toEqual([3, 2, 1]);
    // row 4 (30 Nov) is also in the range, on the next page
    expect(out.entriesNextCursor).not.toBeNull();
  });

  it("pages the ledger entries with their own cursor when no bank is connected", async () => {
    const first = await caller().payoutHistory({ limit: 2 });
    expect(ids(first.entries)).toEqual([3, 2]);
    expect(first.hasMore).toBe(true);
    const second = await caller().payoutHistory({
      limit: 2,
      entriesCursor: first.entriesNextCursor!,
    });
    expect(ids(second.entries)).toEqual([1, 4]);
    expect(second.hasMore).toBe(false);
    expect(second.entriesNextCursor).toBeNull();
    expect(m.stripe.payouts.list).not.toHaveBeenCalled();
  });

  it("refuses an unreadable entries cursor instead of starting again from the top", async () => {
    await expect(
      caller().payoutHistory({ limit: 2, entriesCursor: "%%%" })
    ).rejects.toThrow("Refresh payment history");
  });
});

describe("what a payment history row was for", () => {
  it("links a refund to the payment it gave back", async () => {
    ledger.splice(
      0,
      ledger.length,
      row(1, "2026-12-01 10:00:00", { bookingId: 7, stripePaymentId: "pi_a" }),
      row(2, "2026-12-02 10:00:00", {
        transactionType: "refund",
        amountCents: -4000,
        bookingId: 7,
        stripePaymentId: "pi_a",
      }),
      // another artist's row on the same payment never answers for this one
      row(3, "2026-11-01 10:00:00", {
        artistId: "other",
        stripePaymentId: "pi_b",
      }),
      row(4, "2026-12-03 10:00:00", {
        transactionType: "refund",
        amountCents: -1000,
        stripePaymentId: "pi_b",
      }),
      // a payout row sharing the id is not a payment
      row(5, "2026-11-30 10:00:00", {
        transactionType: "payout",
        stripePaymentId: "pi_c",
      }),
      row(6, "2026-12-04 10:00:00", {
        transactionType: "refund",
        amountCents: -500,
        stripePaymentId: "pi_c",
      })
    );
    const out = await caller().ledgerHistory({});
    const byId = new Map(out.entries.map(e => [e.id, e]));
    expect(byId.get(2)).toMatchObject({
      originalLedgerId: 1,
      bookingId: 7,
      bookingIds: [7],
    });
    expect(byId.get(4)?.originalLedgerId).toBeNull();
    expect(byId.get(6)?.originalLedgerId).toBeNull();
    expect(byId.get(1)?.originalLedgerId).toBeNull();
  });

  it("gives a plan deposit the sittings its plan made", async () => {
    ledger.splice(
      0,
      ledger.length,
      row(1, "2026-12-01 10:00:00", {
        bookingId: null,
        stripePaymentId: "pi_plan",
      }),
      row(2, "2026-12-02 10:00:00", { bookingId: 9, stripePaymentId: "pi_9" })
    );
    plans.push(
      { id: 30, artistId: "me", stripeSessionId: "pi_plan" },
      { id: 31, artistId: "other", stripeSessionId: "pi_9" }
    );
    planItems.push(
      { id: 1, sessionPlanId: 30, appointmentId: 12 },
      { id: 2, sessionPlanId: 30, appointmentId: 11 },
      { id: 3, sessionPlanId: 30, appointmentId: null },
      { id: 4, sessionPlanId: 31, appointmentId: 99 }
    );
    const out = await caller().ledgerHistory({});
    const byId = new Map(out.entries.map(e => [e.id, e]));
    expect(byId.get(1)).toMatchObject({
      bookingId: null,
      bookingIds: [11, 12],
    });
    expect(byId.get(2)).toMatchObject({ bookingId: 9, bookingIds: [9] });
  });

  it("carries the client, the tier and the metadata, in both histories", async () => {
    ledger.splice(
      0,
      ledger.length,
      row(1, "2026-12-01 10:00:00", {
        bookingId: 4,
        tier: "pro",
        metadata: JSON.stringify({ requestId: 3 }),
      }),
      row(2, "2026-12-02 10:00:00", { tier: "free", metadata: "not json" })
    );
    const ledgerOut = await caller().ledgerHistory({});
    const payoutOut = await caller().payoutHistory({});
    for (const entries of [ledgerOut.entries, payoutOut.entries]) {
      const byId = new Map(entries.map(e => [e.id, e]));
      expect(byId.get(1)).toMatchObject({
        clientId: "c1",
        tier: "pro",
        metadata: { requestId: 3 },
        bookingIds: [4],
      });
      expect(byId.get(2)).toMatchObject({ tier: "free", metadata: null });
    }
  });

  it("asks for nothing more when no row needs linking", async () => {
    for (const r of ledger) r.bookingId = 1;
    await caller().ledgerHistory({});
    expect(kit.log).toHaveLength(1);
  });
});

describe("the payout each card payment went out in", () => {
  it("returns the payout, its arrival and when it was paid as ISO, in both histories", async () => {
    ledger.splice(
      0,
      ledger.length,
      row(1, "2026-12-01 10:00:00", {
        stripePayoutId: "po_1",
        payoutArrivalDate: "2026-12-04 00:00:00",
        payoutPaidAt: "2026-12-04 03:15:00",
      }),
      row(2, "2026-12-02 10:00:00", {
        stripePayoutId: "po_2",
        payoutArrivalDate: "2026-12-11 00:00:00",
        payoutPaidAt: null,
      }),
      // unlinked: no payout and no date, never an estimate
      row(3, "2026-12-03 10:00:00"),
      // a stray date without its payout is not shown
      row(4, "2026-12-03 11:00:00", {
        payoutArrivalDate: "2026-12-11 00:00:00",
      })
    );
    m.settings = { userId: "me", stripeConnectAccountId: "acct_1" };
    m.stripe.payouts.list.mockResolvedValue({ has_more: false, data: [] });
    const ledgerOut = await caller().ledgerHistory({});
    const payoutOut = await caller().payoutHistory({});
    for (const entries of [ledgerOut.entries, payoutOut.entries]) {
      const byId = new Map(entries.map(e => [e.id, e]));
      expect(byId.get(1)).toMatchObject({
        stripePayoutId: "po_1",
        payoutArrivalDate: "2026-12-04T00:00:00.000Z",
        payoutPaidAt: "2026-12-04T03:15:00.000Z",
      });
      expect(byId.get(2)).toMatchObject({
        stripePayoutId: "po_2",
        payoutArrivalDate: "2026-12-11T00:00:00.000Z",
        payoutPaidAt: null,
      });
      for (const id of [3, 4])
        expect(byId.get(id)).toMatchObject({
          stripePayoutId: null,
          payoutArrivalDate: null,
          payoutPaidAt: null,
        });
    }
  });
});

describe("cash recorded by the artist", () => {
  const writes: { table: unknown; value: any }[] = [];
  const record = async (settings: Record<string, unknown>) => {
    writes.length = 0;
    const { dashboardRouter } = await import("./dashboard");
    const sitting = {
      id: 7,
      artistId: "me",
      clientId: "c1",
      status: "confirmed",
      totalExpectedAmountCents: 20000,
      totalPaidAmountCents: 5000,
    };
    m.db = {
      select: () => ({
        from: () => ({ where: () => ({ for: async () => [sitting] }) }),
      }),
      query: {
        artistSettings: { findFirst: async () => settings },
        studioMembers: { findFirst: async () => undefined },
      },
      update: (table: unknown) => ({
        set: (value: unknown) => ({
          where: async () => {
            writes.push({ table, value });
          },
        }),
      }),
      insert: (table: unknown) => ({
        values: async (value: unknown) => {
          writes.push({ table, value });
          return [{ insertId: 1 }];
        },
      }),
    };
    await dashboardRouter
      .createCaller({
        user: { id: "me", role: "artist", name: "Me" },
        req: {},
        res: {},
      } as any)
      .recordManualPayment({
        appointmentId: 7,
        amountCents: 5000,
        paymentMethod: "cash",
      });
    return writes.find(w => w.table === paymentLedger)?.value;
  };

  it("records the tier of a Pro artist", async () => {
    const row = await record({
      userId: "me",
      subscriptionTier: "pro",
      subscriptionStatus: "active",
      stripeSubscriptionId: "sub_1",
    });
    expect(row).toMatchObject({
      tier: "pro",
      paymentMethod: "cash",
      platformFeeCents: 0,
      artistFeeCents: 0,
    });
    expect(writes.some(w => w.table === appointments)).toBe(true);
  });

  it("records free for an artist with no live subscription", async () => {
    const row = await record({
      userId: "me",
      subscriptionTier: "pro",
      subscriptionStatus: "canceled",
      stripeSubscriptionId: "sub_1",
    });
    expect(row).toMatchObject({ tier: "free" });
  });
});
