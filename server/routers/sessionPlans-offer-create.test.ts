// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as s from "../../drizzle/schema";
import { OutsideHoursError } from "../../shared/businessHours";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { TRPCError } from "@trpc/server";
const m = vi.hoisted(() => ({
  database: {} as any,
  setOffer: vi.fn(),
  access: vi.fn(),
  conflict: false,
  hold: null as any,
  settings: {} as any,
}));
vi.mock("../db", () => ({ getDb: async () => m.database }));
const q = vi.hoisted(() => ({
  tx: null as any,
  retrieve: vi.fn(),
  cancel: vi.fn(),
  createIntent: vi.fn(),
  /** Other clients' quotes over the same time with a checkout started (busyTime.overlappingCheckouts). */
  overlapping: vi.fn(async (..._args: unknown[]) => [] as any[]),
}));
vi.mock("../services/busyTime", async original => ({
  ...(await original<typeof import("../services/busyTime")>()),
  overlappingCheckouts: q.overlapping,
}));
vi.mock("../services/stripe", () => ({
  stripe: {
    paymentIntents: {
      retrieve: q.retrieve,
      cancel: q.cancel,
      update: vi.fn(),
    },
  },
}));
vi.mock("../services/core", async original => ({
  ...(await original<typeof import("../services/core")>()),
  withDatabaseTransaction: async (work: (tx: unknown) => unknown) =>
    work(q.tx),
}));
vi.mock("../services/paymentIntents", () => ({
  createDepositPaymentIntent: q.createIntent,
}));
vi.mock("../services/artistPaymentReadiness", () => ({
  artistCanAcceptPayments: async () => true,
}));
vi.mock("../services/offerAvailability", () => ({ offersEnabled: () => false }));
vi.mock("../services/offerCheckout", () => ({
  setPlanOffer: m.setOffer,
  cancelPlanOfferCheckout: vi.fn(),
  planOfferOptions: vi.fn(),
  releasePlanOffer: vi.fn(),
  validateReservedPlanOffer: vi.fn(),
}));
vi.mock("../services/access", () => ({
  requireArtist: (user: any) => {
    if (user.role !== "artist") throw new Error("artist only");
  },
  requireConversationAccess: m.access,
}));
import { sessionPlansRouter } from "./sessionPlans";
const sessions = [
  {
    sessionIndex: 1,
    startsAt: "2027-02-01T00:00:00Z",
    durationMinutes: 60,
    estimateCents: 10000,
    depositCents: 2500,
  },
];
beforeEach(() => {
  vi.clearAllMocks();
  q.overlapping.mockReset().mockResolvedValue([]);
  m.conflict = false;
  m.hold = null;
  m.settings = { subscriptionTier: "free" };
  m.access.mockResolvedValue({ clientId: "client", artistId: "artist" });
});
describe("offer-backed artist proposal", () => {
  const propose = async (
    conflict: boolean,
    confirmedOutsideHours?: string[]
  ) => {
    m.conflict = conflict;
    const writes: any[] = [];
    const tx: any = {
      query: {
        artistSettings: {
          findFirst: async () => m.settings,
        },
        sessionPlans: {
          findMany: async () => [],
          findFirst: async () => ({
            totalEstimateCents: 8500,
            depositTotalCents: 2125,
            items: sessions,
          }),
        },
        offerApplications: { findFirst: async () => null },
      },
      select: () => ({
        from: (table: any) => ({ where: () => ({ for: async () => [{ id: 1 }], limit: async () => table === s.appointments && m.conflict ? [{id:99}] : table === s.rescheduleRequests && m.hold ? [m.hold] : [] }) }),
      }),
      insert: (table: any) => ({
        values: async (value: any) => {
          writes.push({ table, value });
          return [{ insertId: table === s.sessionPlans ? 42 : 43 }];
        },
      }),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    };
    m.database = { transaction: async (fn: any) => fn(tx) };
    const operation = sessionPlansRouter
      .createCaller({ user: { id: "artist", role: "artist" } } as any)
      .create({
        conversationId: 1,
        clientId: "client",
        offerId: 7,
        sessions,
        scheduling: { frequency: "weekly", timeZone: "Australia/Brisbane" },
        confirmedOutsideHours,
      });
    if (conflict) {
      await expect(operation).rejects.toMatchObject({
        code: "CONFLICT",
        message: "This time is already booked.",
      });
      expect(writes).toEqual([]);
      expect(m.setOffer).not.toHaveBeenCalled();
      return;
    }
    const result = await operation;
    expect(result.sessionPlanId).toBe(42);
    expect(m.setOffer).toHaveBeenCalledWith(
      tx,
      42,
      "client",
      7,
      "Australia/Brisbane"
    );
    const message = writes.find(w => w.table === s.messages);
    expect(JSON.parse(message.value.metadata)).toMatchObject({
      offerId: 7,
      totalEstimateCents: 8500,
      depositTotalCents: 2125,
    });
  };
  it.each([false, true])(
    "checks occupied dates before writing the proposal (conflict=%s)",
    conflict => propose(conflict)
  );
  describe("outside business hours", () => {
    // The sitting is Monday 10:00–11:00 am in Brisbane; the artist only works Tuesdays.
    const key = "2027-02-01T00:00:00.000Z/2027-02-01T01:00:00.000Z";
    beforeEach(() => {
      m.settings = {
        subscriptionTier: "free",
        // Hours belong to the artist's zone even when the proposal names another.
        timeZone: "Australia/Brisbane",
        workSchedule: JSON.stringify({
          tuesday: { enabled: true, start: "09:00", end: "17:00" },
        }),
      };
    });
    it("refuses an unconfirmed sitting and names it", async () => {
      const error = await propose(false).catch(e => e);
      expect(error).toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(error.cause).toBeInstanceOf(OutsideHoursError);
      expect(error.cause.issues).toMatchObject([
        { key, reason: "closed", day: "Monday", sessionIndex: 1 },
      ]);
      expect(m.setOffer).not.toHaveBeenCalled();
    });
    it("is not satisfied by a confirmation for a different time", async () => {
      await expect(
        propose(false, ["2027-02-08T00:00:00.000Z/2027-02-08T01:00:00.000Z"])
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(m.setOffer).not.toHaveBeenCalled();
    });
    it("sends the proposal once the sitting is confirmed", () =>
      propose(false, [key]));
    it("does not ask when hours were never set up", async () => {
      m.settings.workSchedule = "{}";
      await propose(false);
    });
  });
  it("refuses a mismatched client before applying an offer", async () => {
    m.database = { transaction: async (fn: any) => fn({}) };
    await expect(
      sessionPlansRouter
        .createCaller({ user: { id: "artist", role: "artist" } } as any)
        .create({
          conversationId: 1,
          clientId: "outsider",
          offerId: 7,
          sessions,
        })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.setOffer).not.toHaveBeenCalled();
  });
});

describe("deposits on the artist's plan", () => {
  const send = (
    over: Partial<(typeof sessions)[number]>[],
    settings: any = { subscriptionTier: "free" }
  ) => {
    m.settings = settings;
    const writes: any[] = [];
    const tx: any = {
      query: {
        artistSettings: { findFirst: async () => m.settings },
        sessionPlans: { findMany: async () => [], findFirst: async () => null },
        offerApplications: { findFirst: async () => null },
      },
      select: () => ({
        from: (table: any) => ({
          where: () => ({
            for: async () => [{ id: 1 }],
            limit: async () =>
              table === s.rescheduleRequests && m.hold ? [m.hold] : [],
          }),
        }),
      }),
      insert: (table: any) => ({
        values: async (value: any) => {
          writes.push({ table, value });
          return [{ insertId: table === s.sessionPlans ? 42 : 43 }];
        },
      }),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    };
    m.database = { transaction: async (fn: any) => fn(tx) };
    const operation = sessionPlansRouter
      .createCaller({ user: { id: "artist", role: "artist" } } as any)
      .create({
        conversationId: 1,
        clientId: "client",
        sessions: over.map((o, i) => ({
          ...sessions[0],
          sessionIndex: i + 1,
          startsAt: new Date(
            Date.parse(sessions[0].startsAt) + i * 7 * 86400000
          ).toISOString(),
          ...o,
        })),
      });
    return { operation, writes };
  };

  it("refuses a Free plan deposit that is not 25% of the sitting, before writing anything", async () => {
    const { operation, writes } = send([{ depositCents: 3000 }]);
    await expect(operation).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Free plan deposits are 25% of each sitting's estimate.",
    });
    expect(writes).toEqual([]);
  });

  it("checks every sitting, not only the first", async () => {
    const { operation, writes } = send([
      { depositCents: 2500 },
      { estimateCents: 20000, depositCents: 2500 },
    ]);
    await expect(operation).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes).toEqual([]);
  });

  it("takes exactly 25% on Free, rounded as the quote screens round it", async () => {
    const { operation, writes } = send([
      { depositCents: 2500 },
      // 25% of $333.33 is 8333.25 cents: rounds to 8333
      { estimateCents: 33333, depositCents: 8333 },
    ]);
    expect(await operation).toMatchObject({ sessionPlanId: 42 });
    expect(writes.find(w => w.table === s.sessionPlans).value).toMatchObject({
      depositTotalCents: 10833,
    });
  });

  it("holds a lapsed Pro subscription to the Free deposit", async () => {
    const { operation } = send([{ depositCents: 5000 }], {
      subscriptionTier: "pro",
      subscriptionStatus: "canceled",
    });
    await expect(operation).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("lets Pro choose its own deposit", async () => {
    const { operation } = send([{ depositCents: 5000 }], {
      subscriptionTier: "pro",
      stripeSubscriptionId: "sub_1",
      subscriptionStatus: "active",
    });
    expect(await operation).toMatchObject({ sessionPlanId: 42 });
  });

  it("says a held move request holds the time, on the artist's clock", async () => {
    m.hold = {
      id: 5,
      appointmentId: 8,
      startsAt: "2027-01-31 23:00:00",
      endsAt: "2027-02-01 02:00:00",
      expiresAt: "2027-01-30 06:00:00",
    };
    const { operation, writes } = send([{ depositCents: 2500 }], {
      subscriptionTier: "free",
      timeZone: "Australia/Sydney",
    });
    await expect(operation).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This time is held for a move request until Sat 30 Jan, 5:00 pm.",
    });
    expect(writes).toEqual([]);
  });
});

/* ---------------------------------------------------------------- held quotes, lapse and replace */

const dialect = new MySqlDialect();
const STAMP = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const inHours = (h: number) => STAMP(new Date(Date.now() + h * 3600000));

type Row = Record<string, any>;
/**
 * The database as create, accept and remind use it. `quotes` are held quote sittings: the busy-time
 * query keeps those whose plan has a live expiry and is not excluded, as the real subquery does.
 */
function quoteWorld(
  opts: {
    plans?: Row[];
    quotes?: { planId: number; clientId: string; expiresAt: string | null }[];
    /** Live waitlist offers, as busy time's offer source reads them. */
    offers?: Row[];
    settings?: Row;
  } = {}
) {
  const plans = opts.plans ?? [];
  const writes: { table: unknown; value: any }[] = [];
  const updates: { table: unknown; values: any; id: unknown }[] = [];
  const locks: string[] = [];
  const itemQueries: { sql: string; params: unknown[] }[] = [];
  const findPlan = (where: any) => {
    const { params } = dialect.sqlToQuery(where);
    return plans.find(p => p.id === params[0]);
  };
  const tx: any = {
    query: {
      artistSettings: {
        findFirst: async () => opts.settings ?? { subscriptionTier: "free" },
      },
      sessionPlans: {
        findMany: async ({ where }: any) => {
          const { sql, params } = dialect.sqlToQuery(where);
          if (sql.includes("`conversationId`"))
            return plans.filter(p => p.conversationId === params[0]);
          return plans;
        },
        findFirst: async ({ where }: any) => findPlan(where) ?? null,
      },
      offerApplications: { findFirst: async () => null },
      offerPlanCheckoutVersions: { findFirst: async () => null },
      users: { findFirst: async () => ({ name: "Kai", email: "c@x.test" }) },
      messages: { findFirst: async () => null },
    },
    select: () => ({
      from: (table: any) => {
        let condition: any;
        const rows = () => {
          if (table === s.sessionPlans) {
            const plan = findPlan(condition);
            return plan ? [plan] : [];
          }
          if (table === s.sessionPlanItems) {
            const { sql, params } = dialect.sqlToQuery(condition);
            itemQueries.push({ sql, params });
            const now = params[1] as string;
            return (opts.quotes ?? [])
              .filter(
                h =>
                  h.expiresAt &&
                  h.expiresAt > now &&
                  !params.slice(2, -2).includes(h.planId)
              )
              .map(h => ({
                planId: h.planId,
                startsAt: "2027-02-01 00:00:00",
                durationMinutes: 60,
                expiresAt: h.expiresAt,
                clientId: h.clientId,
              }));
          }
          if (table === s.waitlistEntries) {
            // the offer source; offerGroupOfPlan asks by sessionPlanId and finds no group here
            const { sql } = dialect.sqlToQuery(condition);
            return sql.includes("`sessionPlanId`") ? [] : (opts.offers ?? []);
          }
          return [];
        };
        const api: any = {
          where: (c: any) => {
            condition = c;
            return api;
          },
          for: async () => {
            locks.push(
              table === s.sessionPlans
                ? "plan"
                : table === s.users
                  ? "artist"
                  : table === s.conversations
                    ? "conversation"
                    : "other"
            );
            return table === s.sessionPlans ? rows() : [{ id: 1 }];
          },
          limit: async () => rows(),
          then: (resolve: any, reject: any) =>
            Promise.resolve(rows()).then(resolve, reject),
        };
        return api;
      },
    }),
    insert: (table: any) => ({
      values: async (value: any) => {
        writes.push({ table, value });
        return [{ insertId: table === s.sessionPlans ? 42 : 43 }];
      },
    }),
    update: (table: any) => ({
      set: (values: any) => ({
        where: async (where: any) => {
          const { params } = dialect.sqlToQuery(where);
          updates.push({ table, values, id: params[0] });
          const plan =
            table === s.sessionPlans
              ? plans.find(p => p.id === params[0])
              : null;
          if (plan) Object.assign(plan, values);
          return [{ affectedRows: 1 }];
        },
      }),
    }),
  };
  m.database = { transaction: async (fn: any) => fn(tx) };
  q.tx = tx;
  return { tx, writes, updates, locks, itemQueries, plans };
}

const artist = () =>
  sessionPlansRouter.createCaller({
    user: { id: "artist", role: "artist" },
  } as any);
const client = (id = "client") =>
  sessionPlansRouter.createCaller({ user: { id, role: "user" } } as any);
const quote = (over: Record<string, unknown> = {}) =>
  artist().create({
    conversationId: 1,
    clientId: "client",
    sessions,
    ...over,
  } as any);
const waiting = (id: number, over: Row = {}): Row => ({
  id,
  artistId: "artist",
  clientId: "client",
  conversationId: 1,
  status: "pending",
  stripeSessionId: null,
  depositTotalCents: 2500,
  totalEstimateCents: 10000,
  platformFeeCents: 100,
  expiresAt: null,
  nudgedAt: null,
  messageId: 600 + id,
  items: [
    {
      sessionIndex: 1,
      startsAt: "2027-03-01 00:00:00",
      durationMinutes: 60,
      estimateCents: 10000,
      depositCents: 2500,
    },
  ],
  ...over,
});

describe("quotes that hold their dates", () => {
  beforeEach(() => {
    q.retrieve.mockReset();
    q.cancel.mockReset().mockResolvedValue({});
    q.createIntent
      .mockReset()
      .mockResolvedValue({ clientSecret: "secret", paymentIntentId: "pi_new" });
  });

  it("sets no expiry while the artist holds no dates (the default)", async () => {
    const w = quoteWorld();
    await quote();
    const row = w.writes.find(x => x.table === s.sessionPlans)!.value;
    expect(row.expiresAt).toBeNull();
    const meta = JSON.parse(w.writes.find(x => x.table === s.messages)!.value.metadata);
    expect(meta.expiresAt).toBeUndefined();
  });

  it("holds for the artist's hours, or until the first sitting if that is sooner", async () => {
    const w = quoteWorld({ settings: { subscriptionTier: "free", quoteHoldHours: 48 } });
    const before = Date.now();
    await quote();
    const row = w.writes.find(x => x.table === s.sessionPlans)!.value;
    const at = Date.parse(row.expiresAt.replace(" ", "T") + "Z");
    expect(at).toBeGreaterThanOrEqual(before + 48 * 3600000 - 1000);
    expect(at).toBeLessThanOrEqual(Date.now() + 48 * 3600000);

    const soon = new Date(Date.now() + 5 * 3600000);
    soon.setUTCSeconds(0, 0);
    const near = quoteWorld({ settings: { subscriptionTier: "free", quoteHoldHours: 72 } });
    await quote({ sessions: [{ ...sessions[0], startsAt: soon.toISOString() }] });
    expect(near.writes.find(x => x.table === s.sessionPlans)!.value.expiresAt).toBe(
      STAMP(soon)
    );
  });

  it("refuses dates held by another client's quote, and says until when", async () => {
    const w = quoteWorld({
      quotes: [{ planId: 9, clientId: "other", expiresAt: "2099-01-01 00:00:00" }],
      settings: { subscriptionTier: "free", timeZone: "Australia/Brisbane" },
    });
    await expect(quote()).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "This time is held for another client's quote until Thu 1 Jan, 10:00 am.",
    });
    expect(w.writes).toEqual([]);
  });

  it("sends over a quote that holds nothing: no expiry, or one that has run out", async () => {
    for (const expiresAt of [null, inHours(-1)]) {
      quoteWorld({ quotes: [{ planId: 9, clientId: "other", expiresAt }] });
      await expect(quote()).resolves.toMatchObject({ sessionPlanId: 42 });
    }
  });

  it("points the artist to the client's own held quote rather than another client's", async () => {
    quoteWorld({
      quotes: [{ planId: 9, clientId: "client", expiresAt: "2099-01-01 00:00:00" }],
    });
    await expect(quote()).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "These dates are held for their other quote. Update that quote instead of sending another.",
    });
  });

  it("returns an identical quote again, even though its own dates are held", async () => {
    const same = waiting(7, {
      expiresAt: "2099-01-01 00:00:00",
      items: [{ ...sessions[0], startsAt: "2027-02-01 00:00:00" }],
    });
    const w = quoteWorld({
      plans: [same],
      quotes: [{ planId: 7, clientId: "client", expiresAt: "2099-01-01 00:00:00" }],
    });
    await expect(quote()).resolves.toEqual({
      sessionPlanId: 7,
      messageId: 607,
    });
    expect(w.writes).toEqual([]);
  });
});

describe("paying a quote whose hold ran out", () => {
  beforeEach(() => {
    q.retrieve.mockReset();
    q.createIntent
      .mockReset()
      .mockResolvedValue({ clientSecret: "secret", paymentIntentId: "pi_new" });
  });

  it("is refused with calm words and no checkout is made", async () => {
    for (const over of [{ expiresAt: inHours(-1) }, { status: "lapsed" }]) {
      const w = quoteWorld({ plans: [waiting(5, over)] });
      await expect(
        client().accept({ sessionPlanId: 5 })
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: "This quote has lapsed. Ask your artist to send it again.",
      });
      expect(q.createIntent).not.toHaveBeenCalled();
      expect(q.retrieve).not.toHaveBeenCalled();
      expect(w.updates).toEqual([]);
    }
  });

  it("is paid while the hold is live, its own held dates never blocking it", async () => {
    const w = quoteWorld({
      plans: [
        waiting(5, {
          expiresAt: inHours(10),
          items: [{ ...waiting(5).items[0], id: 1 }],
        }),
      ],
      quotes: [{ planId: 5, clientId: "client", expiresAt: inHours(10) }],
      settings: { stripeConnectAccountId: "acct_1" },
    });
    await expect(client().accept({ sessionPlanId: 5 })).resolves.toMatchObject({
      clientSecret: "secret",
    });
    expect(w.itemQueries[0].sql).toContain("AND `id` NOT IN (?))");
    expect(w.itemQueries[0].params).toContain(5);
    expect(w.locks.slice(0, 2)).toEqual(["plan", "artist"]);
  });

  it("is still refused over another client's held quote", async () => {
    quoteWorld({
      plans: [waiting(5, { items: [{ ...waiting(5).items[0], id: 1 }] })],
      quotes: [{ planId: 9, clientId: "other", expiresAt: inHours(10) }],
      settings: { stripeConnectAccountId: "acct_1" },
    });
    await expect(client().accept({ sessionPlanId: 5 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(q.createIntent).not.toHaveBeenCalled();
  });
});

describe("paying a quote over a live waitlist offer", () => {
  beforeEach(() => {
    q.retrieve.mockReset();
    q.overlapping.mockReset().mockResolvedValue([]);
    q.createIntent
      .mockReset()
      .mockResolvedValue({ clientSecret: "secret", paymentIntentId: "pi_new" });
  });
  /** Ben is offered the time of Kai's quote, which holds nothing (holds off, the default). */
  const offer = (startsAt: string) => ({
    id: 3,
    clientId: "ben",
    startsAt,
    durationMinutes: 60,
    expiresAt: "2099-01-01 00:00:00",
    offerGroupId: null,
  });

  it("lets the client pay an unheld quote: the first deposit wins, the offer does not lock them out", async () => {
    quoteWorld({
      plans: [waiting(5, { items: [{ ...waiting(5).items[0], id: 1 }] })],
      offers: [offer("2027-03-01 00:00:00")],
      settings: { stripeConnectAccountId: "acct_1" },
    });
    await expect(client().accept({ sessionPlanId: 5 })).resolves.toMatchObject({
      clientSecret: "secret",
    });
    expect(q.createIntent).toHaveBeenCalled();
  });

  it("still refuses the artist a new quote over the live offer", async () => {
    const w = quoteWorld({
      offers: [offer("2027-02-01 00:00:00")],
      settings: { subscriptionTier: "free", timeZone: "Australia/Brisbane" },
    });
    await expect(quote()).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "This time has been offered to someone on your waitlist until Thu 1 Jan, 10:00 am.",
    });
    expect(w.writes).toEqual([]);
  });
});

describe("declining a quote accepted from a waitlist offer", () => {
  it("puts its client back on the waitlist, with the offer cleared", async () => {
    const { memoryDb } = await import("../services/testing/memoryDb");
    const mem = memoryDb({
      sessionPlans: [
        {
          id: 5,
          artistId: "artist",
          clientId: "ben",
          conversationId: 1,
          status: "pending",
          stripeSessionId: null,
        },
      ],
      waitlist_entries: [
        {
          id: 3,
          artistId: "artist",
          clientId: "ben",
          conversationId: 1,
          status: "accepted",
          sessionPlanId: 5,
          startsAt: "2027-03-01 00:00:00",
          durationMinutes: 60,
          estimateCents: 10000,
          depositCents: 2500,
          expiresAt: "2027-02-01 00:00:00",
          offerGroupId: "g1",
          offeredAt: "2027-01-30 00:00:00",
        },
      ],
    });
    q.tx = mem.db;
    await expect(client("ben").decline({ sessionPlanId: 5 })).resolves.toEqual({
      success: true,
    });
    expect(mem.tables.sessionPlans[0].status).toBe("declined");
    expect(mem.tables.waitlist_entries[0]).toMatchObject({
      status: "waiting",
      sessionPlanId: null,
      startsAt: null,
      expiresAt: null,
      offerGroupId: null,
    });
  });
});

describe("first deposit wins", () => {
  beforeEach(() => {
    q.retrieve.mockReset();
    q.overlapping.mockReset().mockResolvedValue([]);
    q.createIntent
      .mockReset()
      .mockResolvedValue({ clientSecret: "secret", paymentIntentId: "pi_new" });
  });
  const world = () =>
    quoteWorld({
      plans: [waiting(5, { items: [{ ...waiting(5).items[0], id: 1 }] })],
      settings: { stripeConnectAccountId: "acct_1" },
    });

  it.each(["processing", "succeeded", "requires_capture"])(
    "refuses while another client's payment for the same time is %s, before any checkout",
    async status => {
      const w = world();
      q.overlapping.mockResolvedValue([
        { id: 9, clientId: "other", conversationId: 2, stripeSessionId: "pi_other" },
      ]);
      q.retrieve.mockResolvedValue({ id: "pi_other", status });
      await expect(client().accept({ sessionPlanId: 5 })).rejects.toMatchObject({
        code: "CONFLICT",
        message:
          "Someone else is paying for this time right now. Ask your artist for another time.",
      });
      expect(q.retrieve).toHaveBeenCalledWith("pi_other");
      expect(q.createIntent).not.toHaveBeenCalled();
      expect(w.updates).toEqual([]);
      // asked under the plan and artist locks, for this quote's own sittings, leaving itself out
      expect(w.locks.slice(0, 2)).toEqual(["plan", "artist"]);
      const [, artistId, ranges, exclude] = q.overlapping.mock.calls[0];
      expect(artistId).toBe("artist");
      expect(ranges).toEqual([
        {
          start: new Date("2027-03-01T00:00:00Z"),
          end: new Date("2027-03-01T01:00:00Z"),
        },
      ]);
      expect(exclude).toEqual([5]);
    }
  );

  it.each(["requires_payment_method", "requires_action", "canceled"])(
    "lets a client pay while another only has a checkout open (%s)",
    async status => {
      world();
      q.overlapping.mockResolvedValue([
        { id: 9, clientId: "other", conversationId: 2, stripeSessionId: "pi_other" },
      ]);
      q.retrieve.mockResolvedValue({ id: "pi_other", status });
      await expect(client().accept({ sessionPlanId: 5 })).resolves.toMatchObject({
        clientSecret: "secret",
      });
    }
  );

  it("passes over a checkout Stripe no longer has, and refuses calmly when Stripe cannot answer", async () => {
    world();
    q.overlapping.mockResolvedValue([
      { id: 9, clientId: "other", conversationId: 2, stripeSessionId: "pi_gone" },
    ]);
    q.retrieve.mockRejectedValueOnce({ code: "resource_missing" });
    await expect(client().accept({ sessionPlanId: 5 })).resolves.toMatchObject({
      clientSecret: "secret",
    });
    world();
    q.retrieve.mockRejectedValueOnce(new Error("Stripe is down"));
    await expect(client().accept({ sessionPlanId: 5 })).rejects.toMatchObject({
      code: "CONFLICT",
      message: "We could not check this time just now. Try again in a minute.",
    });
  });
});

describe("every lock before the first plain read", () => {
  // Under REPEATABLE READ the first plain read fixes what a transaction sees; a busy-time check made
  // after it would miss a sitting another writer committed while this one waited for the lock.
  beforeEach(() => {
    q.retrieve.mockReset();
    q.cancel.mockReset().mockResolvedValue({});
    q.createIntent
      .mockReset()
      .mockResolvedValue({ clientSecret: "secret", paymentIntentId: "pi_new" });
  });

  const recordReads = (w: ReturnType<typeof quoteWorld>) => {
    const reads: { what: string; locks: string[] }[] = [];
    const wrap = (what: string, holder: any, key: string) => {
      const real = holder[key];
      holder[key] = async (...args: any[]) => {
        reads.push({ what, locks: [...w.locks] });
        return real(...args);
      };
    };
    wrap("settings", w.tx.query.artistSettings, "findFirst");
    wrap("plans", w.tx.query.sessionPlans, "findMany");
    wrap("plan", w.tx.query.sessionPlans, "findFirst");
    m.access.mockImplementation(async (database: unknown) => {
      if (database === w.tx) reads.push({ what: "access", locks: [...w.locks] });
      return { clientId: "client", artistId: "artist" };
    });
    return reads;
  };

  it("create takes plan, artist and conversation locks first", async () => {
    const w = quoteWorld({ plans: [waiting(5)] });
    const reads = recordReads(w);
    await quote({ replacesPlanId: 5 });
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads)
      expect(read.locks.slice(0, 3)).toEqual(["plan", "artist", "conversation"]);
  });

  it("accept takes the plan and artist locks first", async () => {
    const w = quoteWorld({
      plans: [waiting(5, { items: [{ ...waiting(5).items[0], id: 1 }] })],
      settings: { stripeConnectAccountId: "acct_1" },
    });
    const reads = recordReads(w);
    await client().accept({ sessionPlanId: 5 });
    expect(reads[0]).toEqual({ what: "plan", locks: ["plan", "artist"] });
    expect(w.locks).toEqual(["plan", "artist"]);
  });

  it("accept takes no artist lock for someone else's quote", async () => {
    const w = quoteWorld({ plans: [waiting(5)] });
    await expect(
      client("stranger").accept({ sessionPlanId: 5 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(w.locks).toEqual(["plan"]);
  });
});

describe("Remind now", () => {
  it("is the artist's: a client is refused and nothing is sent", async () => {
    const w = quoteWorld({ plans: [waiting(5, { expiresAt: inHours(10) })] });
    await expect(client().remind({ sessionPlanId: 5 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(w.writes).toEqual([]);
  });

  it("reminds once, then refuses a second within 12 hours", async () => {
    const w = quoteWorld({
      plans: [waiting(5, { expiresAt: inHours(10) })],
      settings: { timeZone: "Australia/Brisbane" },
    });
    const { nudgedAt } = await artist().remind({ sessionPlanId: 5 });
    expect(Date.parse(nudgedAt)).toBeGreaterThan(Date.now() - 5000);
    expect(
      w.writes.filter(x => x.table === s.messages).map(x => JSON.parse(x.value.metadata).type)
    ).toEqual(["quote_reminder"]);
    expect(w.writes.some(x => x.table === s.notificationOutbox)).toBe(true);
    await expect(artist().remind({ sessionPlanId: 5 })).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: expect.stringMatching(/^You reminded them at /),
    });
  });
});

describe("replacing a waiting quote in one step", () => {
  beforeEach(() => {
    q.retrieve.mockReset();
    q.cancel.mockReset().mockResolvedValue({});
  });

  it("withdraws the old quote and sends the new one, locking plan, artist, then conversation", async () => {
    const w = quoteWorld({ plans: [waiting(5, { stripeSessionId: "pi_old" })] });
    q.retrieve.mockResolvedValue({ id: "pi_old", status: "requires_payment_method" });
    await expect(quote({ replacesPlanId: 5 })).resolves.toEqual({
      sessionPlanId: 42,
      messageId: 43,
    });
    expect(w.locks.slice(0, 3)).toEqual(["plan", "artist", "conversation"]);
    expect(q.cancel).toHaveBeenCalledWith("pi_old");
    expect(w.plans[0].status).toBe("withdrawn");
    expect(m.setOffer).not.toHaveBeenCalled();
    const metas = w.writes
      .filter(x => x.table === s.messages)
      .map(x => JSON.parse(x.value.metadata));
    expect(metas[0]).toMatchObject({ type: "session_plan", replacesPlanId: 5 });
    expect(metas[1]).toEqual({
      type: "session_plan_replaced",
      sessionPlanId: 5,
      replacedBy: 42,
    });
    expect(
      w.writes.find(x => x.table === s.messages && JSON.parse(x.value.metadata).type === "session_plan_replaced")!.value.content
    ).toBe("Quote updated");
  });

  it("frees the old quote's held dates for the new one", async () => {
    const w = quoteWorld({
      plans: [waiting(5, { expiresAt: "2099-01-01 00:00:00" })],
      quotes: [{ planId: 5, clientId: "client", expiresAt: "2099-01-01 00:00:00" }],
    });
    await expect(quote({ replacesPlanId: 5 })).resolves.toMatchObject({
      sessionPlanId: 42,
    });
    expect(w.itemQueries[0].params).toContain(5);
    expect(w.plans[0].status).toBe("withdrawn");
  });

  it("refuses another artist's quote, or one already paid, declined or replaced, and changes nothing", async () => {
    for (const over of [
      { artistId: "someone-else" },
      { status: "accepted" },
      { status: "declined" },
      { status: "withdrawn" },
      { status: "refunded" },
      { conversationId: 2 },
      { status: "lapsed", conversationId: 2 },
    ]) {
      const w = quoteWorld({ plans: [waiting(5, over)] });
      await expect(quote({ replacesPlanId: 5 })).rejects.toMatchObject({
        code: "CONFLICT",
        message: "That quote has already been paid, declined or replaced.",
      });
      expect(w.writes).toEqual([]);
      expect(w.updates).toEqual([]);
    }
    quoteWorld();
    await expect(quote({ replacesPlanId: 77 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("refuses while the client is paying the old quote, and nothing changes", async () => {
    for (const status of ["processing", "succeeded"]) {
      const w = quoteWorld({ plans: [waiting(5, { stripeSessionId: "pi_old" })] });
      q.retrieve.mockResolvedValue({ id: "pi_old", status });
      await expect(quote({ replacesPlanId: 5 })).rejects.toMatchObject({
        code: "CONFLICT",
        message:
          "They are paying that quote right now. Wait for it to confirm before changing it.",
      });
      expect(q.cancel).not.toHaveBeenCalled();
      expect(w.writes).toEqual([]);
      expect(w.plans[0].status).toBe("pending");
    }
  });

  it("checks the time before cancelling the old checkout: a refused quote leaves it payable", async () => {
    const w = quoteWorld({
      plans: [waiting(5, { stripeSessionId: "pi_old" })],
      quotes: [{ planId: 9, clientId: "other", expiresAt: "2099-01-01 00:00:00" }],
    });
    q.retrieve.mockResolvedValue({ id: "pi_old", status: "requires_payment_method" });
    await expect(quote({ replacesPlanId: 5 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(q.retrieve).not.toHaveBeenCalled();
    expect(q.cancel).not.toHaveBeenCalled();
    expect(w.plans[0].status).toBe("pending");
  });

  it("sends the new quote over one the lapse run already closed, withdrawing nothing", async () => {
    const w = quoteWorld({
      plans: [waiting(5, { status: "lapsed", stripeSessionId: "pi_old" })],
    });
    await expect(quote({ replacesPlanId: 5 })).resolves.toEqual({
      sessionPlanId: 42,
      messageId: 43,
    });
    // already closed: no Stripe call, no withdraw, its offer was let go when it lapsed
    expect(q.retrieve).not.toHaveBeenCalled();
    expect(q.cancel).not.toHaveBeenCalled();
    expect(w.plans[0].status).toBe("lapsed");
    expect(w.updates.some(u => u.table === s.sessionPlans && u.id === 5)).toBe(
      false
    );
    const metas = w.writes
      .filter(x => x.table === s.messages)
      .map(x => JSON.parse(x.value.metadata));
    expect(metas[0]).toMatchObject({ type: "session_plan", replacesPlanId: 5 });
    expect(metas[1]).toEqual({
      type: "session_plan_replaced",
      sessionPlanId: 5,
      replacedBy: 42,
    });
  });

  it("cancels the old checkout only after everything else is written", async () => {
    const w = quoteWorld({ plans: [waiting(5, { stripeSessionId: "pi_old" })] });
    q.retrieve.mockResolvedValue({ id: "pi_old", status: "requires_payment_method" });
    let writesAtCancel = -1;
    q.cancel.mockImplementation(async () => {
      writesAtCancel = w.writes.length;
      return {};
    });
    await quote({ replacesPlanId: 5 });
    expect(writesAtCancel).toBe(w.writes.length);
    expect(w.writes.at(-1)!.table).toBe(s.notificationOutbox);
  });

  it("leaves the old checkout payable when the offer on the new quote is refused", async () => {
    const w = quoteWorld({ plans: [waiting(5, { stripeSessionId: "pi_old" })] });
    q.retrieve.mockResolvedValue({ id: "pi_old", status: "requires_payment_method" });
    m.setOffer.mockRejectedValueOnce(
      new TRPCError({
        code: "CONFLICT",
        message: "This offer cannot be used for these dates.",
      })
    );
    await expect(
      quote({ replacesPlanId: 5, offerId: 7 })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.setOffer).toHaveBeenCalled();
    expect(q.cancel).not.toHaveBeenCalled();
  });

  it("says calmly that they are paying when the old checkout completes between the read and the cancel", async () => {
    quoteWorld({ plans: [waiting(5, { stripeSessionId: "pi_old" })] });
    q.retrieve
      .mockResolvedValueOnce({ id: "pi_old", status: "requires_payment_method" })
      .mockResolvedValueOnce({ id: "pi_old", status: "succeeded" });
    q.cancel.mockRejectedValue(
      new Error("You cannot cancel this PaymentIntent because it has a status of succeeded.")
    );
    await expect(quote({ replacesPlanId: 5 })).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "They are paying that quote right now. Wait for it to confirm before changing it.",
    });
  });

  it("passes on any other Stripe failure of the cancel, so the whole replace rolls back", async () => {
    quoteWorld({ plans: [waiting(5, { stripeSessionId: "pi_old" })] });
    q.retrieve.mockResolvedValue({ id: "pi_old", status: "requires_payment_method" });
    q.cancel.mockRejectedValue(new Error("Stripe is unavailable"));
    await expect(quote({ replacesPlanId: 5 })).rejects.toThrow(
      "Stripe is unavailable"
    );
  });

  it("replaces a quote whose hold has just run out, before the lapse run closes it", async () => {
    const w = quoteWorld({ plans: [waiting(5, { expiresAt: inHours(-1) })] });
    await expect(quote({ replacesPlanId: 5 })).resolves.toMatchObject({
      sessionPlanId: 42,
    });
    expect(w.plans[0].status).toBe("withdrawn");
  });

  it("does not hand back an identical quote whose hold ran out: a fresh one is sent", async () => {
    const stale = waiting(7, {
      expiresAt: inHours(-1),
      items: [{ ...sessions[0], startsAt: "2027-02-01 00:00:00" }],
    });
    quoteWorld({ plans: [stale] });
    await expect(quote()).resolves.toMatchObject({ sessionPlanId: 42 });
  });

  it("returns the new quote on a retry, once the old one is already withdrawn", async () => {
    const sent = waiting(42, {
      messageId: 43,
      items: [{ ...sessions[0], startsAt: "2027-02-01 00:00:00" }],
    });
    const w = quoteWorld({ plans: [waiting(5, { status: "withdrawn" }), sent] });
    await expect(quote({ replacesPlanId: 5 })).resolves.toEqual({
      sessionPlanId: 42,
      messageId: 43,
    });
    expect(w.writes).toEqual([]);
  });
});
