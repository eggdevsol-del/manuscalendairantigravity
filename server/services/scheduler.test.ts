// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  balance: vi.fn(),
  lapse: vi.fn(),
  nudge: vi.fn(),
  links: vi.fn(),
  offers: vi.fn(),
  moves: vi.fn(),
  forms: vi.fn(),
  aftercare: vi.fn(),
  bookNow: vi.fn(),
  tracking: vi.fn(),
  // for the real tracking poll: its database and the store reader
  db: null as any,
  read: vi.fn(),
}));
vi.mock("./supplierFulfilment", () => ({ pollSupplierTracking: m.tracking }));
// only the real tracking poll, loaded with vi.importActual below, reaches these
vi.mock("./core", () => ({
  getDb: async () => m.db,
  withDatabaseTransaction: async (work: (tx: unknown) => unknown) => work(m.db),
}));
vi.mock("./email", () => ({ sendEmail: vi.fn() }));
vi.mock("./shopifyDraftOrder", () => ({ createShopifyDraftOrder: vi.fn() }));
vi.mock("./shopifyAdminApi", () => {
  class ShopifyAccessDeniedError extends Error {}
  class ShopifyUnavailableError extends Error {}
  return {
    readDraftOrderFulfilment: m.read,
    ShopifyAccessDeniedError,
    ShopifyUnavailableError,
  };
});
vi.mock("./bookNowHolds", () => ({ releaseBookNowHolds: m.bookNow }));
vi.mock("./balanceReminder", () => ({
  sendMorningBalanceReminders: m.balance,
}));
vi.mock("./quoteLapse", () => ({ lapseQuotes: m.lapse, nudgeQuotes: m.nudge }));
vi.mock("./paymentRequestClose", () => ({
  expireLapsedPaymentRequests: m.links,
}));
vi.mock("./offerExpiry", () => ({
  expireOffersStep: {
    name: "close lapsed waitlist offers",
    everyMinutes: 5,
    run: (now: Date) => m.offers(now),
  },
}));

vi.mock("./moveRequestExpiry", () => ({
  expireMoveRequestsStep: {
    name: "expire move requests",
    everyMinutes: 5,
    run: (now: Date) => m.moves(now),
  },
}));
vi.mock("./shopifyStockSync", () => ({
  shopifyStockSyncStep: {
    name: "shopify stock sync",
    everyMinutes: 15,
    run: async () => 0,
  },
}));
vi.mock("./outboxCleanup", () => ({
  outboxCleanupStep: {
    name: "clear finished emails",
    everyMinutes: 60,
    run: async () => 0,
  },
}));
vi.mock("./reminderJobs", () => ({
  formsDayBeforeStep: {
    name: "forms day before",
    everyMinutes: 5,
    run: (now: Date) => m.forms(now),
  },
  aftercareCheckInsStep: {
    name: "aftercare check-ins",
    everyMinutes: 5,
    run: (now: Date) => m.aftercare(now),
  },
}));

import {
  balanceReminderStep,
  resetScheduler,
  runTick,
  STEPS,
  TICK_MS,
  type SchedulerStep,
} from "./scheduler";

const at = (iso: string) => new Date(iso);
const MIN = 60000;

beforeEach(() => {
  resetScheduler();
  vi.clearAllMocks();
  m.balance.mockResolvedValue([]);
  m.lapse.mockResolvedValue({});
  m.nudge.mockResolvedValue({});
  m.links.mockResolvedValue({});
  m.offers.mockResolvedValue({});
  m.moves.mockResolvedValue({});
  m.forms.mockResolvedValue({});
  m.aftercare.mockResolvedValue({});
  m.bookNow.mockResolvedValue({});
  m.tracking.mockResolvedValue({ checked: 0, changed: 0 });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("the tick", () => {
  it("runs every five minutes and registers every step, the move-request expiry and both reminder jobs included", () => {
    expect(TICK_MS).toBe(5 * MIN);
    expect(STEPS.map(s => [s.name, s.everyMinutes])).toEqual([
      ["balance reminders", 5],
      ["lapse quotes", 5],
      ["nudge quotes", 5],
      ["release book-now holds", 5],
      ["close lapsed payment links", 60],
      ["close lapsed waitlist offers", 5],
      ["expire move requests", 5],
      ["forms day before", 5],
      ["aftercare check-ins", 5],
      ["supplier order tracking", 60],
      ["shopify stock sync", 15],
      ["clear finished emails", 60],
    ]);
    expect(new Set(STEPS.map(s => s.name)).size).toBe(STEPS.length);
  });

  it("a step that throws does not stop the others", async () => {
    const order: string[] = [];
    const steps: SchedulerStep[] = [
      {
        name: "a",
        everyMinutes: 5,
        run: async () => {
          order.push("a");
          throw new Error("broken");
        },
      },
      { name: "b", everyMinutes: 5, run: async () => void order.push("b") },
    ];
    expect(await runTick(at("2027-01-01T00:00:00Z"), steps)).toEqual({
      a: "failed",
      b: "ran",
    });
    expect(order).toEqual(["a", "b"]);
  });

  it("runs each step at most as often as it asks", async () => {
    const run = vi.fn().mockResolvedValue(undefined);
    const hourly: SchedulerStep[] = [{ name: "hourly", everyMinutes: 60, run }];
    const start = +at("2027-01-01T00:00:00Z");
    for (let t = 0; t <= 125; t += 5)
      await runTick(new Date(start + t * MIN), hourly);
    expect(run.mock.calls.map(c => (+c[0] - start) / MIN)).toEqual([
      0, 60, 120,
    ]);
  });

  it("does not overlap a tick that is still running", async () => {
    let finish!: () => void;
    const slow: SchedulerStep[] = [
      {
        name: "slow",
        everyMinutes: 5,
        run: () => new Promise<void>(resolve => (finish = resolve)),
      },
    ];
    const first = runTick(at("2027-01-01T00:00:00Z"), slow);
    expect(await runTick(at("2027-01-01T00:05:00Z"), slow)).toBeNull();
    finish();
    expect(await first).toEqual({ slow: "ran" });
  });

  it("runs the real steps with the tick's time", async () => {
    const now = at("2027-01-01T03:00:00Z");
    await runTick(now);
    expect(m.lapse).toHaveBeenCalledWith(now);
    expect(m.nudge).toHaveBeenCalledWith(now);
    expect(m.bookNow).toHaveBeenCalledWith(now);
    expect(m.links).toHaveBeenCalledWith(now);
    expect(m.moves).toHaveBeenCalledWith(now);
    expect(m.forms).toHaveBeenCalledWith(now);
    expect(m.aftercare).toHaveBeenCalledWith(now);
    expect(m.tracking).toHaveBeenCalledWith(now);
    // the balance service decides what is due on each sitting's clock, so it runs every tick
    expect(m.balance).toHaveBeenCalledWith(now);
  });
});

describe("the balance reminder step", () => {
  it("hands every tick's time to the service, which claims what is due in the database", async () => {
    await balanceReminderStep.run(at("2027-01-01T03:00:00Z"));
    await balanceReminderStep.run(at("2027-01-01T03:05:00Z"));
    expect(m.balance.mock.calls.map(c => c[0])).toEqual([
      at("2027-01-01T03:00:00Z"),
      at("2027-01-01T03:05:00Z"),
    ]);
  });

  it("is one failing step among others in a tick, and runs again on the next", async () => {
    m.balance.mockRejectedValueOnce(new Error("mail down"));
    expect(await runTick(at("2027-01-01T21:00:00Z"))).toEqual({
      "balance reminders": "failed",
      "lapse quotes": "ran",
      "nudge quotes": "ran",
      "release book-now holds": "ran",
      "close lapsed payment links": "ran",
      "close lapsed waitlist offers": "ran",
      "expire move requests": "ran",
      "forms day before": "ran",
      "aftercare check-ins": "ran",
      "supplier order tracking": "ran",
      "shopify stock sync": "ran",
      "clear finished emails": "ran",
    });
    expect(
      (await runTick(at("2027-01-01T21:05:00Z")))?.["balance reminders"]
    ).toBe("ran");
  });

  it("a failing move-request or reminder step does not stop the steps after it", async () => {
    m.moves.mockRejectedValueOnce(new Error("deadlock"));
    m.forms.mockRejectedValueOnce(new Error("deadlock"));
    const report = await runTick(at("2027-01-01T21:00:00Z"));
    expect(report).toMatchObject({
      "expire move requests": "failed",
      "forms day before": "failed",
      "aftercare check-ins": "ran",
    });
    expect(m.aftercare).toHaveBeenCalled();
  });
});

describe("the book-now hold step", () => {
  it("runs every tick, and a failing sweep does not stop the steps after it", async () => {
    m.bookNow.mockRejectedValueOnce(new Error("stripe down"));
    const report = await runTick(at("2027-01-01T21:00:00Z"));
    expect(report).toMatchObject({
      "release book-now holds": "failed",
      "close lapsed payment links": "ran",
      "aftercare check-ins": "ran",
    });
    expect(
      (await runTick(at("2027-01-01T21:05:00Z")))?.["release book-now holds"]
    ).toBe("ran");
    expect(m.bookNow.mock.calls.map(c => c[0])).toEqual([
      at("2027-01-01T21:00:00Z"),
      at("2027-01-01T21:05:00Z"),
    ]);
  });
});

describe("the supplier tracking step", () => {
  it("runs after the five-minute booking and money steps in a tick", async () => {
    const order: string[] = [];
    m.bookNow.mockImplementation(async () => void order.push("holds"));
    m.lapse.mockImplementation(async () => void order.push("lapse"));
    m.balance.mockImplementation(async () => void order.push("balance"));
    m.tracking.mockImplementation(async () => void order.push("tracking"));
    await runTick(at("2027-01-01T00:00:00Z"));
    expect(order[order.length - 1]).toBe("tracking");
  });

  it("gives the tick back within its budget when every store hangs, so the next tick runs", async () => {
    const actual = await vi.importActual<typeof import("./supplierFulfilment")>(
      "./supplierFulfilment"
    );
    const { ShopifyUnavailableError } = await import("./shopifyAdminApi");
    const start = +at("2027-01-01T00:00:00Z");
    vi.useFakeTimers({ now: start, toFake: ["Date"] });
    try {
      // 50 due orders, each from its own store, and every store hangs until the read times out
      const due = Array.from({ length: 50 }, (_, n) => ({
        id: n + 1,
        supplierId: n + 1,
        shopifyDraftOrderId: `${n + 1}`,
      }));
      let store = 0;
      const rows: any = {
        where: () => rows,
        orderBy: () => rows,
        limit: async () => due,
      };
      m.db = {
        select: () => ({ from: () => rows }),
        update: () => ({
          set: () => ({ where: async () => [{ affectedRows: 1 }] }),
        }),
        query: {
          suppliers: {
            findFirst: async () => ({ id: ++store, merchantId: store }),
          },
          merchants: {
            findFirst: async () => ({
              id: store,
              shopifyDomain: `s${store}.myshopify.com`,
              shopifyToken: "t",
            }),
          },
        },
      };
      m.read.mockImplementation(
        async (_d: string, _t: string, _id: string, opts: any) => {
          // the read's own timeout: at most 8 s, cut to the poll's time left
          vi.setSystemTime(Date.now() + Math.min(opts.timeoutMs, 8000));
          throw new ShopifyUnavailableError("timed out");
        }
      );
      m.tracking.mockImplementation((now: Date) =>
        actual.pollSupplierTracking(now)
      );
      const first = await runTick(new Date(start));
      expect(first?.["supplier order tracking"]).toBe("ran");
      // without the budget this tick would have waited 50 x 8 s, past the next two ticks
      expect(Date.now() - start).toBeLessThanOrEqual(
        actual.TRACK_BUDGET_MS + 1000
      );
      expect(m.read.mock.calls.length).toBeLessThan(due.length);
      const next = await runTick(new Date(start + 5 * MIN));
      expect(next?.["release book-now holds"]).toBe("ran");
      expect(m.bookNow).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads stores hourly, and a failing read does not stop the steps before it", async () => {
    const start = +at("2027-01-01T00:00:00Z");
    m.tracking.mockRejectedValueOnce(new Error("store down"));
    const first = await runTick(new Date(start));
    expect(first?.["supplier order tracking"]).toBe("failed");
    expect(first?.["aftercare check-ins"]).toBe("ran");
    for (let t = 5; t <= 125; t += 5) await runTick(new Date(start + t * MIN));
    expect(m.tracking.mock.calls.map(c => (+c[0] - start) / MIN)).toEqual([
      0, 60, 120,
    ]);
  });
});
