// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb } from "../services/testing/memoryDb";

const m = vi.hoisted(() => ({
  mem: null as any,
  retrieve: vi.fn(),
  cancel: vi.fn(),
  createIntent: vi.fn(),
  canAccept: vi.fn(),
  tier: vi.fn(),
  blocked: vi.fn(),
  /** The options every busy-time check was made with. */
  busyCalls: [] as any[],
  /** The artist's connected calendar: a busy range for [start, end), or null. */
  external: vi.fn(),
  /** What happened, in order: "tx" when the transaction opened, "canAccept", "external". */
  order: [] as string[],
  /** Fail the transaction after its work, as a lost commit would. */
  failCommit: false,
}));
const policy = vi.hoisted(() => ({ row: undefined as any, log: vi.fn() }));
vi.mock("../services/policyService", () => ({
  getPolicyByType: async () => policy.row,
}));
vi.mock("../services/systemLogService", () => ({
  sysLogger: { info: policy.log },
  createLog: async () => {},
}));
vi.mock("../db", () => ({ getDb: async () => m.mem?.db ?? null }));
vi.mock("../services/stripe", () => ({
  stripe: {
    paymentIntents: {
      retrieve: m.retrieve,
      cancel: m.cancel,
      update: vi.fn(),
    },
  },
}));
vi.mock("../services/core", async original => ({
  ...(await original<typeof import("../services/core")>()),
  withDatabaseTransaction: (work: (tx: unknown) => Promise<unknown>) => {
    m.order.push("tx");
    return m.mem.db.transaction(async (tx: unknown) => {
      const out = await work(tx);
      if (m.failCommit) throw new Error("commit failed");
      return out;
    });
  },
}));
vi.mock("../services/paymentIntents", () => ({
  createDepositPaymentIntent: m.createIntent,
}));
vi.mock("../services/artistPaymentReadiness", () => ({
  artistCanAcceptPayments: m.canAccept,
}));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: m.tier,
}));
vi.mock("../services/offerAvailability", () => ({
  offersEnabled: () => false,
}));
vi.mock("../services/safety", () => ({ messagingBlocked: m.blocked }));
// The busy-time queries that use raw SQL run in JavaScript over the in-memory database (busyFake), with
// busyTime's rule for held book-now plans added: pending, source 'booknow', and holdUntil ahead or a
// checkout open. busyTime.test.ts checks the real SQL.
vi.mock("../services/busyTime", async original => {
  const real = await original<typeof import("../services/busyTime")>();
  const fake = await import("../services/testing/busyFake");
  const at = (v: string) => new Date(`${v.replace(" ", "T")}Z`);
  return {
    ...real,
    firstBusyConflict: async (
      db: any,
      artistId: string,
      start: Date,
      end: Date,
      opts: any = {}
    ) => {
      m.busyCalls.push(opts);
      if (opts.kinds?.includes("external")) {
        m.order.push("external");
        return opts.includeExternal ? m.external(start, end) : null;
      }
      const hit = await fake.firstBusyConflict(db, artistId, start, end, opts);
      if (hit) return hit;
      if (!(opts.kinds ?? real.WRITER_KINDS).includes("quote")) return null;
      const now = opts.now ?? new Date();
      const tables = db.__memory.tables;
      for (const plan of tables.sessionPlans ?? []) {
        if (
          plan.artistId !== artistId ||
          plan.status !== "pending" ||
          plan.source !== "booknow" ||
          (opts.excludePlanIds ?? []).includes(plan.id) ||
          !(
            (plan.holdUntil && +at(plan.holdUntil) > +now) ||
            plan.stripeSessionId
          )
        )
          continue;
        for (const item of tables.sessionPlanItems ?? []) {
          if (item.sessionPlanId !== plan.id) continue;
          const s = at(item.startsAt);
          const e = new Date(+s + item.durationMinutes * 60000);
          if (+s < +end && +e > +start)
            return {
              kind: "quote",
              start: s,
              end: e,
              planId: plan.id,
              bookNow: true,
            };
        }
      }
      return null;
    },
    overlappingCheckouts: fake.overlappingCheckouts,
    overlappingPendingPlans: fake.overlappingPendingPlans,
  };
});

import { sessionPlansRouter } from "./sessionPlans";
import {
  PAYMENTS_CHECK_MESSAGE,
  EARLIER_PAYMENT_GOING_MESSAGE,
  NO_CARD_PAYMENTS_MESSAGE,
  NO_ONLINE_BOOKING_MESSAGE,
  NOT_BOOKABLE_MESSAGE,
  TIME_CHECK_MESSAGE,
} from "./sessionPlans";
import {
  HOLD_ENDED_MESSAGE,
  SERVICE_CHANGED_MESSAGE,
  TIME_TAKEN_MESSAGE,
} from "../services/bookNowHolds";
import { REQUESTS_PAUSED } from "../../shared/publicOpenings";
import { MESSAGING_BLOCKED } from "../../shared/safety";
import { UNDERAGE_MESSAGE } from "../../shared/age";

// Mon 1 Mar 2027, 1 am in Brisbane (UTC+10), still Sun 28 Feb in UTC
const NOW = new Date("2027-02-28T15:00:00Z");
const stamp = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const brisbane = (local: string) => new Date(`${local}+10:00`).toISOString();
// Tue 2 Mar, 1 pm in Brisbane: after lunch, a day and a half ahead
const START = brisbane("2027-03-02T13:00:00");
const START_STAMP = "2027-03-02 03:00:00";
const REQUEST = "5f0c7a52-3f1e-4d55-9a57-2a3b0e1c9d11";

const service = (over: Record<string, unknown> = {}) => ({
  name: "Flash",
  description: "From the sheet",
  duration: 60,
  price: 200,
  sittings: 1,
  showPrice: true,
  bookNowLive: true,
  ...over,
});
const settingsRow = (over: Record<string, unknown> = {}) => ({
  id: 1,
  userId: "artist",
  publicSlug: "mia",
  displayName: "Mia Rossi",
  funnelEnabled: 1,
  publicOpenings: 1,
  timeZone: "Australia/Brisbane",
  workSchedule: JSON.stringify({
    tuesday: {
      enabled: true,
      start: "09:00",
      end: "17:00",
      breaks: [{ start: "12:00", end: "13:00" }],
    },
  }),
  services: JSON.stringify([service()]),
  stripeConnectAccountId: "acct_1",
  depositPercentage: null,
  ...over,
});

function world(
  opts: {
    settings?: Record<string, unknown>;
    client?: Record<string, unknown>;
    extra?: Record<string, any[]>;
  } = {}
) {
  m.mem = memoryDb({
    users: [
      { id: "artist", role: "artist", name: "Mia" },
      {
        id: "kai",
        role: "client",
        email: "kai@example.test",
        birthday: "1990-01-01 00:00:00",
        ...opts.client,
      },
      { id: "ben", role: "client" },
    ],
    artistSettings: [settingsRow(opts.settings)],
    ...opts.extra,
  });
  return m.mem;
}

const caller = (id = "kai", role = "client") =>
  sessionPlansRouter.createCaller({ user: { id, role } } as any);
const input = (over: Record<string, unknown> = {}) => ({
  artistSlug: "mia",
  serviceName: "Flash",
  startsAt: START,
  expectedPriceCents: 20000,
  expectedMinutes: 60,
  requestId: REQUEST,
  acceptedTerms: true as const,
  ...over,
});
const book = (over: Record<string, unknown> = {}, who = caller()) =>
  who.createFromService(input(over) as any);
const writes = (mem: any) => mem.log.filter((l: any) => l.op !== "lock");

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.clearAllMocks();
  m.busyCalls = [];
  m.order = [];
  m.failCommit = false;
  m.external.mockResolvedValue(null);
  m.canAccept.mockImplementation(async () => {
    m.order.push("canAccept");
    return true;
  });
  m.tier.mockResolvedValue("free");
  m.blocked.mockResolvedValue(false);
  m.cancel.mockResolvedValue({});
  let made = 0;
  m.createIntent.mockImplementation(async () => {
    made++;
    return {
      clientSecret: `secret_${made}`,
      paymentIntentId: `pi_new_${made}`,
    };
  });
  // a checkout reads back as open, with its secret
  m.retrieve.mockImplementation(async (id: string) => ({
    id,
    status: "requires_payment_method",
    client_secret: `secret_of_${id}`,
  }));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("sessionPlans.createFromService", () => {
  it("holds the time, prices it from the artist's row and starts the deposit checkout", async () => {
    const mem = world();
    const result = await book();
    expect(result).toEqual({
      sessionPlanId: 1,
      conversationId: 1,
      clientSecret: "secret_1",
      // Free: 25% of A$200, and the A$5 minimum booking fee
      depositTotalCents: 5000,
      platformFeeCents: 500,
      totalCents: 5500,
      holdUntil: "2027-02-28T15:15:00.000Z",
    });
    const [plan] = mem.tables.sessionPlans;
    expect(plan).toMatchObject({
      artistId: "artist",
      clientId: "kai",
      conversationId: 1,
      status: "pending",
      source: "booknow",
      holdUntil: "2027-02-28 15:15:00",
      expiresAt: null,
      totalEstimateCents: 20000,
      depositTotalCents: 5000,
      platformFeeCents: 500,
      stripeSessionId: "pi_new_1",
      messageId: 1,
    });
    expect(mem.tables.sessionPlanItems).toEqual([
      expect.objectContaining({
        sessionPlanId: 1,
        sessionIndex: 1,
        startsAt: START_STAMP,
        durationMinutes: 60,
        estimateCents: 20000,
        depositCents: 5000,
      }),
    ]);
    expect(mem.tables.conversations).toEqual([
      expect.objectContaining({ id: 1, artistId: "artist", clientId: "kai" }),
    ]);
    const [message] = mem.tables.messages;
    expect(message.messageType).toBe("session_plan");
    expect(JSON.parse(message.metadata)).toMatchObject({
      type: "session_plan",
      source: "booknow",
      sessionPlanId: 1,
      serviceName: "Flash",
      sessionCount: 1,
      scheduling: { timeZone: "Australia/Brisbane" },
      bookingRequestId: REQUEST,
    });
    expect(m.createIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionPlanId: 1,
        idempotencyKey: "session-plan-1-deposit",
        depositAmountCents: 5000,
        platformFeeCents: 500,
        clientTotalCents: 5500,
        stripeConnectAccountId: "acct_1",
      })
    );
    // the artist's lock is the transaction's first statement, and the settings row is never locked
    expect(mem.locks[0]).toBe("users:artist:update");
    expect(
      mem.locks.filter((l: string) => l.startsWith("artistSettings"))
    ).toEqual([]);
    // card payments and the connected calendar are read before the transaction, outside every lock
    expect(m.order.slice(0, 3)).toEqual(["canAccept", "external", "tx"]);
    expect(m.external).toHaveBeenCalledWith(
      new Date(START),
      new Date(+new Date(START) + 3600000)
    );
    // the time is checked under the lock against every writer's source, sittings read FOR SHARE
    expect(m.busyCalls[1]).toMatchObject({
      kinds: ["sitting", "hold", "quote", "offer"],
      lock: true,
    });
    expect(m.cancel).not.toHaveBeenCalled();
  });

  it("uses a Pro artist's own deposit percentage, and holds Free to 25%", async () => {
    m.tier.mockResolvedValue("pro");
    world({ settings: { depositPercentage: 40 } });
    await expect(book()).resolves.toMatchObject({
      depositTotalCents: 8000,
      platformFeeCents: 500,
      totalCents: 8500,
    });
    m.tier.mockResolvedValue("free");
    world({
      settings: {
        depositPercentage: 40,
        services: JSON.stringify([service({ price: 1000 })]),
      },
    });
    await expect(book({ expectedPriceCents: 100000 })).resolves.toMatchObject({
      depositTotalCents: 25000,
      // 3.4% of A$250
      platformFeeCents: 850,
      totalCents: 25850,
    });
  });

  it("refuses a price or length that changed, and writes nothing", async () => {
    for (const over of [
      { expectedPriceCents: 19900 },
      { expectedMinutes: 90 },
    ]) {
      const mem = world();
      await expect(book(over)).rejects.toMatchObject({
        code: "CONFLICT",
        message: SERVICE_CHANGED_MESSAGE,
      });
      expect(writes(mem)).toEqual([]);
    }
    expect(m.createIntent).not.toHaveBeenCalled();
  });

  it("refuses a service the artist does not offer to book now", async () => {
    for (const over of [
      { showPrice: false },
      { bookNowLive: false },
      // the older switch, saved while its caption said clients still get a quote, is never honoured
      { bookNowLive: undefined, bookNow: true },
      { sittings: 2 },
      { showInFunnel: false },
      { price: 0.5 },
    ]) {
      const mem = world({
        settings: { services: JSON.stringify([service(over)]) },
      });
      await expect(book()).rejects.toMatchObject({
        code: "CONFLICT",
        message: NOT_BOOKABLE_MESSAGE,
      });
      expect(writes(mem)).toEqual([]);
    }
    expect(m.createIntent).not.toHaveBeenCalled();
  });

  it("refuses while the page is paused, openings are off, or cards cannot be taken", async () => {
    world({ settings: { funnelEnabled: 0 } });
    await expect(book()).rejects.toMatchObject({
      code: "CONFLICT",
      message: REQUESTS_PAUSED,
    });
    world({ settings: { publicOpenings: 0 } });
    await expect(book()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: NO_ONLINE_BOOKING_MESSAGE,
    });
    world({ settings: { stripeConnectAccountId: null } });
    await expect(book()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: NO_CARD_PAYMENTS_MESSAGE,
    });
    m.canAccept.mockResolvedValue(false);
    world();
    await expect(book()).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    world();
    await expect(book({ artistSlug: "nobody" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(m.createIntent).not.toHaveBeenCalled();
  });

  it("is only for client accounts, and never between people who blocked each other", async () => {
    const mem = world();
    await expect(book({}, caller("artist", "artist"))).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Use a client account to book.",
    });
    await expect(book({}, caller("ben", "admin"))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    m.blocked.mockResolvedValue(true);
    await expect(book()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: MESSAGING_BLOCKED,
    });
    expect(m.blocked).toHaveBeenCalledWith(expect.anything(), "kai", "artist");
    expect(writes(mem)).toEqual([]);
  });

  it("is 18 or over on the artist's own date, the eve of the birthday included, and keeps a typed date", async () => {
    // 18 on 1 Mar 2027: already that date in Brisbane, still 28 Feb in UTC
    let mem = world({ client: { birthday: null } });
    await expect(book({ birthdate: "2009-03-01" })).resolves.toMatchObject({
      sessionPlanId: 1,
    });
    expect(mem.tables.users.find((u: any) => u.id === "kai").birthday).toBe(
      "2009-03-01 00:00:00"
    );
    // 18 tomorrow in Brisbane: refused, nothing written
    mem = world({ client: { birthday: null } });
    await expect(book({ birthdate: "2009-03-02" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: UNDERAGE_MESSAGE,
    });
    expect(writes(mem)).toEqual([]);
    // the birthday on the account wins over a typed one, and is never changed
    mem = world({ client: { birthday: "2009-03-02 00:00:00" } });
    await expect(book({ birthdate: "1990-01-01" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    mem = world({ client: { birthday: null } });
    await expect(book()).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // only the adult's booking made a checkout
    expect(m.createIntent).toHaveBeenCalledTimes(1);
  });

  it("refuses a time outside the artist's hours, in a break, off the grid, too soon or too far", async () => {
    for (const local of [
      "2027-03-02T08:00:00",
      "2027-03-02T12:00:00",
      "2027-03-02T11:30:00",
      "2027-03-02T13:15:00",
      "2027-03-02T16:30:00",
      "2027-03-03T13:00:00",
      "2027-03-01T13:00:00",
      "2027-05-04T13:00:00",
    ]) {
      const mem = world();
      await expect(book({ startsAt: brisbane(local) })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(writes(mem)).toEqual([]);
    }
    expect(m.createIntent).not.toHaveBeenCalled();
  });

  describe("a time that is taken", () => {
    const quotePlan = (over: Record<string, unknown> = {}) => ({
      id: 50,
      artistId: "artist",
      clientId: "ben",
      conversationId: 9,
      status: "pending",
      source: "quote",
      expiresAt: null,
      holdUntil: null,
      stripeSessionId: null,
      totalEstimateCents: 20000,
      depositTotalCents: 5000,
      ...over,
    });
    const overlapping = [
      {
        id: 60,
        sessionPlanId: 50,
        sessionIndex: 1,
        startsAt: "2027-03-02 02:30:00",
        durationMinutes: 60,
        estimateCents: 20000,
        depositCents: 5000,
      },
    ];
    const cases: [string, Record<string, any[]>][] = [
      [
        "a sitting",
        {
          appointments: [
            {
              id: 3,
              artistId: "artist",
              status: "confirmed",
              startTime: "2027-03-02 03:30:00",
              endTime: "2027-03-02 05:00:00",
            },
          ],
        },
      ],
      [
        "a held move request",
        {
          reschedule_requests: [
            {
              id: 4,
              artistId: "artist",
              status: "pending",
              startsAt: START_STAMP,
              endsAt: "2027-03-02 04:00:00",
              expiresAt: "2027-03-01 00:00:00",
            },
          ],
        },
      ],
      [
        "a held quote",
        {
          sessionPlans: [quotePlan({ expiresAt: "2027-03-01 00:00:00" })],
          sessionPlanItems: overlapping,
        },
      ],
      [
        "a client paying a quote that holds nothing",
        {
          sessionPlans: [quotePlan({ stripeSessionId: "pi_paying" })],
          sessionPlanItems: overlapping,
        },
      ],
      [
        "a client checking their card for a quote that holds nothing",
        {
          sessionPlans: [quotePlan({ stripeSessionId: "pi_checking" })],
          sessionPlanItems: overlapping,
        },
      ],
      [
        "another client's held book-now time",
        {
          sessionPlans: [
            quotePlan({ source: "booknow", holdUntil: "2027-02-28 15:10:00" }),
          ],
          sessionPlanItems: overlapping,
        },
      ],
      [
        "another client's book-now checkout past its hold",
        {
          sessionPlans: [
            quotePlan({
              source: "booknow",
              holdUntil: "2027-02-28 14:00:00",
              stripeSessionId: "pi_ben",
            }),
          ],
          sessionPlanItems: overlapping,
        },
      ],
    ];
    it.each(cases)("refuses over %s, and writes nothing", async (_, extra) => {
      m.retrieve.mockImplementation(async (id: string) => ({
        id,
        status:
          id === "pi_paying"
            ? "processing"
            : id === "pi_checking"
              ? "requires_action"
              : "requires_payment_method",
      }));
      const mem = world({ extra });
      await expect(book()).rejects.toMatchObject({
        code: "CONFLICT",
        message: TIME_TAKEN_MESSAGE,
      });
      expect(writes(mem)).toEqual([]);
      expect(m.createIntent).not.toHaveBeenCalled();
    });

    it("books over a quote that holds nothing and is not being paid, and an ended hold with no checkout", async () => {
      world({
        extra: {
          sessionPlans: [
            quotePlan(),
            quotePlan({
              id: 51,
              source: "booknow",
              holdUntil: "2027-02-28 14:00:00",
            }),
          ],
          sessionPlanItems: [
            ...overlapping,
            { ...overlapping[0], id: 61, sessionPlanId: 51 },
          ],
        },
      });
      await expect(book()).resolves.toMatchObject({ clientSecret: "secret_1" });
    });

    it("books over a quote checkout its client opened and left, as the openings offer it", async () => {
      // quote holds off: the quote's client opened Pay once and closed it
      const mem = world({
        extra: {
          sessionPlans: [
            quotePlan({ stripeSessionId: "pi_left" }),
            quotePlan({ id: 51, stripeSessionId: "pi_cancelled" }),
            quotePlan({ id: 52, stripeSessionId: "pi_gone" }),
          ],
          sessionPlanItems: [
            ...overlapping,
            { ...overlapping[0], id: 61, sessionPlanId: 51 },
            { ...overlapping[0], id: 62, sessionPlanId: 52 },
          ],
        },
      });
      m.retrieve.mockImplementation(async (id: string) => {
        if (id === "pi_gone")
          throw Object.assign(new Error("No such payment_intent"), {
            code: "resource_missing",
          });
        return {
          id,
          status:
            id === "pi_cancelled" ? "canceled" : "requires_payment_method",
        };
      });
      await expect(book()).resolves.toMatchObject({ sessionPlanId: 53 });
      expect(m.retrieve.mock.calls.map(c => c[0])).toEqual([
        "pi_left",
        "pi_cancelled",
        "pi_gone",
      ]);
      // the quote is left as it is: whoever pays first books the time, and the other is refunded
      expect(mem.tables.sessionPlans[0]).toMatchObject({
        id: 50,
        status: "pending",
        stripeSessionId: "pi_left",
      });
      expect(m.cancel).not.toHaveBeenCalled();
    });

    it("refuses calmly when Stripe cannot say whether a quote over the time is being paid", async () => {
      const mem = world({
        extra: {
          sessionPlans: [quotePlan({ stripeSessionId: "pi_left" })],
          sessionPlanItems: overlapping,
        },
      });
      m.retrieve.mockRejectedValue(new Error("Stripe is down"));
      await expect(book()).rejects.toMatchObject({
        code: "CONFLICT",
        message: TIME_CHECK_MESSAGE,
      });
      expect(writes(mem)).toEqual([]);
      expect(m.createIntent).not.toHaveBeenCalled();
    });

    it("refuses a time the artist's connected calendar takes, before any lock, and writes nothing", async () => {
      const mem = world();
      m.external.mockResolvedValue({
        kind: "external",
        start: new Date(START),
        end: new Date(+new Date(START) + 7200000),
      });
      await expect(book()).rejects.toMatchObject({
        code: "CONFLICT",
        message: TIME_TAKEN_MESSAGE,
      });
      expect(m.order).toEqual(["canAccept", "external"]);
      expect(mem.locks).toEqual([]);
      expect(writes(mem)).toEqual([]);
      expect(m.createIntent).not.toHaveBeenCalled();
    });

    it("reads the connected calendar for a time past the two weeks the page offers too", async () => {
      // Tue 13 Apr, six weeks out: inside the 60 days, outside the openings' window
      const far = brisbane("2027-04-13T13:00:00");
      world();
      m.external.mockImplementation(async (start: Date) =>
        +start === +new Date(far)
          ? { kind: "external", start, end: new Date(+start + 3600000) }
          : null
      );
      await expect(book({ startsAt: far })).rejects.toMatchObject({
        code: "CONFLICT",
        message: TIME_TAKEN_MESSAGE,
      });
      await expect(book()).resolves.toMatchObject({ sessionPlanId: 1 });
    });
  });

  it("takes no lock on the artist's settings: found by a plain read, payments checked before the transaction", async () => {
    const mem = world();
    // a cold readiness cache refreshes the settings row; that happens here, before any lock is held
    await book();
    expect(m.order.indexOf("canAccept")).toBeLessThan(m.order.indexOf("tx"));
    expect(mem.locks[0]).toBe("users:artist:update");
    expect(mem.locks.some((l: string) => l.startsWith("artistSettings"))).toBe(
      false
    );
    // a page address that names nobody is refused before any transaction opens
    m.order = [];
    await expect(book({ artistSlug: "nobody" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(m.order).toEqual([]);
  });

  it("refuses calmly, with nothing written, when Stripe cannot say whether the artist takes cards", async () => {
    const mem = world();
    m.canAccept.mockRejectedValue(
      new Error("Payment verification is temporarily unavailable.")
    );
    await expect(book()).rejects.toMatchObject({
      code: "CONFLICT",
      message: PAYMENTS_CHECK_MESSAGE,
    });
    expect(m.order).not.toContain("tx");
    expect(writes(mem)).toEqual([]);
  });

  it("answers the same pick again with the same plan and checkout", async () => {
    const mem = world();
    const first = await book();
    const again = await book();
    expect(again).toEqual({ ...first, clientSecret: "secret_of_pi_new_1" });
    expect(m.createIntent).toHaveBeenCalledTimes(1);
    expect(mem.tables.sessionPlans).toHaveLength(1);
    expect(mem.tables.messages).toHaveLength(1);
    expect(m.cancel).not.toHaveBeenCalled();
  });

  it("refuses the same pick again once its own checkout is going through", async () => {
    world();
    await book();
    m.retrieve.mockResolvedValue({ id: "pi_new_1", status: "processing" });
    await expect(book()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.createIntent).toHaveBeenCalledTimes(1);
  });

  it("lets go of the client's earlier hold when they pick another time, cancelling its checkout last", async () => {
    const mem = world();
    await book();
    const later = brisbane("2027-03-02T14:00:00");
    const result = await book({ startsAt: later });
    expect(result.sessionPlanId).toBe(2);
    expect(mem.tables.sessionPlans.map((p: any) => [p.id, p.status])).toEqual([
      [1, "withdrawn"],
      [2, "pending"],
    ]);
    expect(JSON.parse(mem.tables.messages[0].metadata).status).toBe("released");
    expect(m.cancel).toHaveBeenCalledWith("pi_new_1");
    // the new checkout is made before the old one is cancelled
    expect(m.createIntent.mock.invocationCallOrder[1]).toBeLessThan(
      m.cancel.mock.invocationCallOrder[0]
    );
    // its own earlier hold never blocked the new time, even when it overlaps
    await expect(
      book({ startsAt: brisbane("2027-03-02T14:30:00") })
    ).resolves.toMatchObject({ sessionPlanId: 3 });
  });

  it("keeps the earlier hold while its payment is going through, and starts nothing new", async () => {
    const mem = world();
    await book();
    m.retrieve.mockResolvedValue({ id: "pi_new_1", status: "processing" });
    await expect(
      book({ startsAt: brisbane("2027-03-02T14:00:00") })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: EARLIER_PAYMENT_GOING_MESSAGE,
    });
    expect(mem.tables.sessionPlans.map((p: any) => p.status)).toEqual([
      "pending",
    ]);
    expect(m.createIntent).toHaveBeenCalledTimes(1);
  });

  it("cancels a checkout Stripe made when the plan's own write then fails, and stores nothing", async () => {
    const mem = world();
    m.createIntent.mockImplementationOnce(async () => {
      // the connection drops between Stripe's answer and storing it on the plan
      mem.db.update = () => {
        throw new Error("connection lost");
      };
      return { clientSecret: "secret_1", paymentIntentId: "pi_new_1" };
    });
    await expect(book()).rejects.toThrow("connection lost");
    expect(mem.tables.sessionPlans ?? []).toEqual([]);
    expect(writes(mem)).toEqual([]);
    expect(m.cancel.mock.calls.map(c => c[0])).toEqual(["pi_new_1"]);
  });

  it("cancels the client's earlier checkout only once the new booking is stored", async () => {
    const mem = world();
    await book();
    // the commit of the new pick fails: the earlier hold and its checkout stay as they were
    m.failCommit = true;
    await expect(
      book({ startsAt: brisbane("2027-03-02T14:00:00") })
    ).rejects.toThrow("commit failed");
    expect(mem.tables.sessionPlans.map((p: any) => [p.id, p.status])).toEqual([
      [1, "pending"],
    ]);
    // only the checkout made for the plan that was not stored is cancelled
    expect(m.cancel.mock.calls.map(c => c[0])).toEqual(["pi_new_2"]);
  });

  it("keeps the new booking when the earlier checkout cannot be cancelled after it is stored", async () => {
    const mem = world();
    await book();
    // the earlier checkout cannot be cancelled, and Stripe cannot say why: its own webhook refunds a
    // payment that still lands on it (plan_closed)
    m.cancel.mockRejectedValueOnce(new Error("Stripe is down"));
    await expect(
      book({ startsAt: brisbane("2027-03-02T14:00:00") })
    ).resolves.toMatchObject({ sessionPlanId: 2, clientSecret: "secret_2" });
    expect(mem.tables.sessionPlans.map((p: any) => [p.id, p.status])).toEqual([
      [1, "withdrawn"],
      [2, "pending"],
    ]);
    expect(m.cancel.mock.calls.map(c => c[0])).toEqual(["pi_new_1"]);
  });

  it("is refused at accept once its hold has ended, with nothing charged", async () => {
    const mem = world({
      extra: {
        sessionPlans: [
          {
            id: 7,
            artistId: "artist",
            clientId: "kai",
            conversationId: 1,
            status: "pending",
            source: "booknow",
            holdUntil: "2027-02-28 14:59:00",
            stripeSessionId: null,
            totalEstimateCents: 20000,
            depositTotalCents: 5000,
            platformFeeCents: 500,
          },
        ],
      },
    });
    await expect(caller().accept({ sessionPlanId: 7 })).rejects.toMatchObject({
      code: "CONFLICT",
      message: HOLD_ENDED_MESSAGE,
    });
    expect(writes(mem)).toEqual([]);
    expect(m.createIntent).not.toHaveBeenCalled();
    // plan before artist, as the sweep takes them
    expect(mem.locks.slice(0, 2)).toEqual([
      "sessionPlans:7:update",
      "users:artist:update",
    ]);
  });

  it("tells a client whose payment is going through at accept not to pay again, never that the hold ended", async () => {
    world({
      extra: {
        sessionPlans: [
          {
            id: 7,
            artistId: "artist",
            clientId: "kai",
            conversationId: 1,
            status: "pending",
            source: "booknow",
            holdUntil: "2027-02-28 14:59:00",
            stripeSessionId: "pi_7",
            totalEstimateCents: 20000,
            depositTotalCents: 5000,
            platformFeeCents: 500,
          },
        ],
      },
    });
    m.retrieve.mockResolvedValue({ id: "pi_7", status: "processing" });
    await expect(caller().accept({ sessionPlanId: 7 })).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "This payment is already processing. Check Bookings for confirmation; do not pay again.",
    });
  });
});

describe("book now and the cancellation policy", () => {
  it("holds nothing under words the artist has since changed, and keeps the ones shown", async () => {
    policy.row = { content: "A week's notice, please.", enabled: 1 };
    policy.log.mockResolvedValue(undefined);
    world();
    await expect(
      book({ policyShown: "Deposits are non-refundable." })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("policy has just changed"),
    });
    expect(m.createIntent).not.toHaveBeenCalled();
    expect(policy.log).not.toHaveBeenCalled();
    await book({ policyShown: "A week's notice, please." });
    expect(policy.log).toHaveBeenCalledWith(
      "payment:cancellation_policy",
      expect.any(String),
      expect.objectContaining({
        route: "book_now",
        sessionPlanId: 1,
        policy: "A week's notice, please.",
      }),
      expect.any(String)
    );
    policy.row = undefined;
  });
});
