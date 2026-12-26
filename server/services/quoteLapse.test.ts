// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as s from "../../drizzle/schema";

const dialect = new MySqlDialect();
const render = (condition: any) =>
  condition ? dialect.sqlToQuery(condition) : { sql: "", params: [] };

const m = vi.hoisted(() => ({
  world: null as any,
  stripe: {
    paymentIntents: { retrieve: vi.fn(), cancel: vi.fn() },
  },
  offersOn: false,
  release: vi.fn(),
  push: vi.fn(),
  message: vi.fn(),
  lead: vi.fn(),
  email: vi.fn(),
}));
vi.mock("./stripe", () => ({ stripe: m.stripe }));
vi.mock("./offerAvailability", () => ({ offersEnabled: () => m.offersOn }));
vi.mock("./offerCheckout", () => ({ releasePlanOffer: m.release }));
vi.mock("./notify", async original => ({
  ...(await original<typeof import("./notify")>()),
  queuePush: m.push,
  postSystemMessage: m.message,
}));
vi.mock("./leadClaim", async original => ({
  ...(await original<typeof import("./leadClaim")>()),
  unclaimedLead: m.lead,
  emailAnswer: m.email,
}));
vi.mock("./core", () => ({
  getDb: async () => m.world?.db ?? null,
  // each plan in its own transaction: a failure puts the rows back as they were
  withDatabaseTransaction: async (work: (tx: unknown) => unknown) => {
    const before = structuredClone(m.world.rows);
    const pushes = m.push.mock.calls.length;
    const messages = m.message.mock.calls.length;
    try {
      return await work(m.world.db);
    } catch (error) {
      m.world.rows = before;
      m.push.mock.calls.length = pushes;
      m.message.mock.calls.length = messages;
      throw error;
    } finally {
      m.world.locks.clear();
    }
  },
}));

import {
  halfWay,
  lapseQuotes,
  LAPSE_RETRY_MS,
  nudgeQuotes,
  QUOTE_BATCH,
  quoteExpiry,
  remindQuote,
  resetLapseRetries,
} from "./quoteLapse";

const NOW = new Date("2027-05-10T12:00:00Z");
const stamp = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const hoursFromNow = (h: number) => stamp(new Date(+NOW + h * 3600000));

type Plan = Record<string, any>;
const plan = (id: number, over: Plan = {}): Plan => ({
  id,
  artistId: "artist",
  clientId: `client-${id}`,
  conversationId: 100 + id,
  status: "pending",
  stripeSessionId: null,
  messageId: 500 + id,
  expiresAt: hoursFromNow(-1),
  nudgedAt: null,
  lapsedAt: null,
  createdAtUnix: Math.floor(+NOW / 1000) - 48 * 3600,
  ...over,
});

/**
 * The database as these steps use it: plans, artists' settings, proposal messages, waitlist entries and
 * offer applications. It answers by table and by the ids in the condition, and records every lock and
 * write. `taken` holds plan ids another transaction has locked (SKIP LOCKED passes them by).
 */
function world(
  plans: Plan[],
  opts: {
    remind?: boolean;
    entries?: Plan[];
    applications?: Plan[];
    taken?: number[];
  } = {}
) {
  const rows = {
    plans,
    settings: [
      {
        userId: "artist",
        timeZone: "Australia/Brisbane",
        remindQuote: opts.remind ? 1 : 0,
      },
    ],
    messages: plans.map(p => ({
      id: p.messageId,
      metadata: JSON.stringify({ type: "session_plan", sessionPlanId: p.id }),
    })),
    entries: opts.entries ?? [],
    applications: opts.applications ?? [],
    offers: [{ id: 9, interestAt: "2027-05-01 00:00:00" }],
  };
  const w: any = {
    rows,
    locks: new Set<string>(),
    lockLog: [] as string[],
    skipLocked: [] as number[],
    taken: new Set(opts.taken ?? []),
    updates: [] as { table: unknown; values: any; where: string }[],
    queries: [] as { table: unknown; sql: string; params: unknown[] }[],
  };
  const firstId = (params: unknown[]) =>
    params.find(p => typeof p === "number") as number;
  const read = (table: unknown, condition: any) => {
    const q = render(condition);
    w.queries.push({ table, ...q });
    const id = firstId(q.params);
    if (table === s.sessionPlans) {
      // the scans: lapse (status and expiry) and nudge (artists with reminders on)
      if (!q.sql.includes("`sessionPlans`.`id` = ?"))
        return w.rows.plans
          .filter((p: Plan) =>
            q.sql.includes("remindQuote")
              ? p.status === "pending" &&
                !p.nudgedAt &&
                w.rows.settings.some(
                  (a: Plan) => a.userId === p.artistId && a.remindQuote === 1
                )
              : p.status === "pending" &&
                p.expiresAt &&
                p.expiresAt <= String(q.params[1]) &&
                // NOT IN: the quotes the step is passing over for now
                !q.params.slice(2).includes(p.id)
          )
          .sort((a: Plan, b: Plan) =>
            String(a.expiresAt).localeCompare(String(b.expiresAt))
          );
      return w.rows.plans.filter((p: Plan) => p.id === id);
    }
    if (table === s.users) return [{ id: "artist" }];
    if (table === s.artistSettings) return w.rows.settings;
    if (table === s.messages)
      return w.rows.messages.filter((x: Plan) => x.id === id);
    if (table === s.waitlistEntries)
      return w.rows.entries.filter((e: Plan) => e.sessionPlanId === id);
    if (table === s.offerApplications)
      return w.rows.applications.filter(
        (a: Plan) => a.planId === id && a.status === "reserved"
      );
    return [];
  };
  const chain = (table: unknown, columns?: Record<string, unknown>) => {
    let condition: any;
    const rowsOut = () =>
      read(table, condition).map((r: Plan) =>
        columns && "createdUnix" in columns
          ? { id: r.id, createdUnix: r.createdAtUnix, expiresAt: r.expiresAt }
          : r
      );
    const api: any = {
      innerJoin: () => api,
      where: (c: any) => {
        condition = c;
        return api;
      },
      orderBy: () => api,
      limit: async (n?: number) => rowsOut().slice(0, n ?? Infinity),
      for: async (_mode: string, config?: { skipLocked?: boolean }) => {
        const result = rowsOut();
        if (table === s.sessionPlans) {
          const id = result[0]?.id;
          if (config?.skipLocked) {
            w.skipLocked.push(id);
            if (w.taken.has(id)) return [];
          }
          w.lockLog.push(`plan:${id}`);
        } else if (table === s.users) w.lockLog.push("artist");
        return result;
      },
      then: (resolve: any, reject: any) =>
        Promise.resolve(rowsOut()).then(resolve, reject),
    };
    return api;
  };
  w.db = {
    select: (columns?: Record<string, unknown>) => ({
      from: (table: unknown) => chain(table, columns),
    }),
    update: (table: unknown) => ({
      set: (values: any) => ({
        where: async (condition: any) => {
          const q = render(condition);
          w.updates.push({ table, values, where: q.sql });
          const id = firstId(q.params);
          if (table === s.sessionPlans) {
            const row = w.rows.plans.find((p: Plan) => p.id === id);
            // the nudge claim: only while no reminder was sent
            if (
              q.sql.includes("`nudgedAt` is null") &&
              (!row || row.nudgedAt || row.status !== "pending")
            )
              return [{ affectedRows: 0 }];
            if (q.sql.includes("`status` = ?") && row?.status !== "pending")
              return [{ affectedRows: 0 }];
            if (row) Object.assign(row, values);
            return [{ affectedRows: row ? 1 : 0 }];
          }
          if (table === s.messages) {
            const row = w.rows.messages.find((x: Plan) => x.id === id);
            if (row) Object.assign(row, values);
          }
          if (table === s.waitlistEntries) {
            const row = w.rows.entries.find((e: Plan) => e.id === id);
            if (row) Object.assign(row, values);
          }
          if (table === s.clientOffers) {
            const row = w.rows.offers.find((o: Plan) => o.id === id);
            if (row) Object.assign(row, values);
          }
          return [{ affectedRows: 1 }];
        },
      }),
    }),
  };
  m.world = w;
  return w;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetLapseRetries();
  m.offersOn = false;
  m.push.mockResolvedValue(true);
  m.message.mockResolvedValue(77);
  m.lead.mockResolvedValue({ id: 7, clientEmail: "sam@example.com" });
  m.email.mockResolvedValue("queued");
  m.stripe.paymentIntents.retrieve.mockReset();
  m.stripe.paymentIntents.cancel.mockReset().mockResolvedValue({});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("quoteExpiry", () => {
  it("holds for the artist's hours, or until the first sitting if sooner, and only when chosen", () => {
    const far = new Date(+NOW + 30 * 86400000);
    expect(quoteExpiry(NOW, 48, far)).toEqual(new Date(+NOW + 48 * 3600000));
    const soon = new Date(+NOW + 5 * 3600000);
    expect(quoteExpiry(NOW, 72, soon)).toEqual(soon);
    expect(quoteExpiry(NOW, null, far)).toBeNull();
    expect(quoteExpiry(NOW, undefined, far)).toBeNull();
    // only 24, 48 or 72
    expect(quoteExpiry(NOW, 12, far)).toBeNull();
  });

  it("puts the nudge half-way through the hold", () => {
    expect(
      halfWay(
        new Date("2027-05-10T00:00:00Z"),
        new Date("2027-05-12T00:00:00Z")
      )
    ).toEqual(new Date("2027-05-11T00:00:00Z"));
  });
});

describe("lapseQuotes", () => {
  it("lapses only pending quotes whose hold has run out, plan locked before the artist", async () => {
    const w = world([
      plan(1),
      plan(2, { expiresAt: hoursFromNow(5) }),
      plan(3, { expiresAt: null }),
      plan(4, { status: "accepted" }),
    ]);
    expect(await lapseQuotes(NOW)).toEqual({
      lapsed: 1,
      paying: 0,
      skipped: 0,
      failed: 0,
    });
    const scan = w.queries.find(
      (q: any) => q.table === s.sessionPlans && !q.sql.includes("`id` = ?")
    );
    expect(scan.sql).toContain("`sessionPlans`.`status` = ?");
    expect(scan.sql).toContain("`sessionPlans`.`expiresAt` is not null");
    expect(scan.sql).toContain("`sessionPlans`.`expiresAt` <= ?");
    expect(scan.params).toEqual(["pending", stamp(NOW)]);

    expect(w.rows.plans.map((p: Plan) => p.status)).toEqual([
      "lapsed",
      "pending",
      "pending",
      "accepted",
    ]);
    expect(w.rows.plans[0].lapsedAt).toBe(stamp(NOW));
    expect(w.lockLog).toEqual(["plan:1", "artist"]);
    expect(w.skipLocked).toEqual([1]);
    expect(m.release).toHaveBeenCalledWith(w.db, 1);
    expect(JSON.parse(w.rows.messages[0].metadata)).toMatchObject({
      type: "session_plan",
      status: "lapsed",
    });
    expect(m.message).toHaveBeenCalledWith(w.db, {
      conversationId: 101,
      senderId: "artist",
      text: "This quote lapsed and its dates are free again",
      metadata: { type: "session_plan_lapsed", sessionPlanId: 1 },
    });
    expect(m.push).toHaveBeenCalledWith(
      w.db,
      expect.objectContaining({
        toUserId: "client-1",
        fromUserId: "artist",
        url: "/chat/101",
      })
    );
    expect(m.stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
  });

  it("leaves a quote whose payment is going through for the webhook, and tries again next run", async () => {
    for (const status of ["processing", "succeeded", "requires_capture"]) {
      resetLapseRetries();
      const w = world([plan(1, { stripeSessionId: "pi_1" })]);
      m.stripe.paymentIntents.retrieve.mockResolvedValue({
        id: "pi_1",
        status,
      });
      expect(await lapseQuotes(NOW)).toMatchObject({ lapsed: 0, paying: 1 });
      expect(w.rows.plans[0].status).toBe("pending");
      expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
      expect(m.message).not.toHaveBeenCalled();
      expect(m.release).not.toHaveBeenCalled();
    }
  });

  it("cancels a checkout that cannot be paid any more before lapsing", async () => {
    const w = world([plan(1, { stripeSessionId: "pi_1" })]);
    m.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "requires_payment_method",
    });
    expect(await lapseQuotes(NOW)).toMatchObject({ lapsed: 1 });
    expect(m.stripe.paymentIntents.cancel).toHaveBeenCalledWith("pi_1");
    expect(w.rows.plans[0].status).toBe("lapsed");
  });

  it("leaves a checkout waiting on the client's card check open for a short grace past the hold", async () => {
    // accept tells this client to finish the check, so it is not cancelled under them
    const w = world([
      plan(1, { stripeSessionId: "pi_1", expiresAt: hoursFromNow(-0.25) }),
    ]);
    m.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "requires_action",
    });
    expect(await lapseQuotes(NOW)).toMatchObject({ lapsed: 0, paying: 1 });
    expect(w.rows.plans[0].status).toBe("pending");
    expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(m.message).not.toHaveBeenCalled();
  });

  it("cancels a card check left open past the grace, then lapses", async () => {
    const w = world([
      plan(1, { stripeSessionId: "pi_1", expiresAt: hoursFromNow(-1) }),
    ]);
    m.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "requires_action",
    });
    expect(await lapseQuotes(NOW)).toMatchObject({ lapsed: 1 });
    expect(m.stripe.paymentIntents.cancel).toHaveBeenCalledWith("pi_1");
    expect(w.rows.plans[0].status).toBe("lapsed");
  });

  it("does not cancel an already cancelled checkout", async () => {
    world([plan(1, { stripeSessionId: "pi_1" })]);
    m.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "canceled",
    });
    expect(await lapseQuotes(NOW)).toMatchObject({ lapsed: 1 });
    expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
  });

  it("rolls back when Stripe refuses the cancel (the client paid in between) and goes on with the next quote", async () => {
    const w = world([plan(1, { stripeSessionId: "pi_1" }), plan(2)]);
    m.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "requires_payment_method",
    });
    m.stripe.paymentIntents.cancel.mockRejectedValue(
      new Error("This PaymentIntent has already succeeded")
    );
    expect(await lapseQuotes(NOW)).toMatchObject({ lapsed: 1, failed: 1 });
    expect(w.rows.plans.map((p: Plan) => p.status)).toEqual([
      "pending",
      "lapsed",
    ]);
    // only the second quote's line and push were written
    expect(m.message).toHaveBeenCalledTimes(1);
    expect(m.message.mock.calls[0][1].metadata.sessionPlanId).toBe(2);
  });

  it("releases the offer and lets go of the client's interest in it", async () => {
    m.offersOn = true;
    const w = world([plan(1)], {
      applications: [{ planId: 1, offerId: 9, status: "reserved" }],
    });
    await lapseQuotes(NOW);
    expect(m.release).toHaveBeenCalledWith(w.db, 1);
    expect(w.rows.offers[0].interestAt).toBeNull();
  });

  it("puts a waitlist client back on the waitlist, offer fields cleared, by the entry's own id", async () => {
    const w = world([plan(1)], {
      entries: [
        {
          id: 61,
          sessionPlanId: 1,
          status: "accepted",
          startsAt: "2027-05-20 00:00:00",
          durationMinutes: 120,
          estimateCents: 50000,
          depositCents: 10000,
          expiresAt: "2027-05-10 11:00:00",
          offerGroupId: "group-1",
          offeredAt: "2027-05-09 11:00:00",
          serviceName: "Fine line",
        },
        { id: 62, sessionPlanId: 7, status: "accepted" },
      ],
    });
    await lapseQuotes(NOW);
    expect(w.rows.entries[0]).toEqual({
      id: 61,
      sessionPlanId: null,
      status: "waiting",
      startsAt: null,
      durationMinutes: null,
      estimateCents: null,
      depositCents: null,
      expiresAt: null,
      // a group offer's fields go too, so the entry is plainly waiting again
      offerGroupId: null,
      offeredAt: null,
      // the client's own wish stays
      serviceName: "Fine line",
    });
    expect(w.rows.entries[1].status).toBe("accepted");
    const entryUpdate = w.updates.find(
      (u: any) => u.table === s.waitlistEntries
    );
    expect(entryUpdate.where).toContain("`waitlist_entries`.`id` = ?");
  });

  it("cancels a last-minute slot offer's entry instead: its client never joined the waitlist", async () => {
    const w = world([plan(1)], {
      entries: [
        {
          id: 63,
          sessionPlanId: 1,
          source: "slot_offer",
          status: "accepted",
          startsAt: "2027-05-20 00:00:00",
          durationMinutes: 120,
          estimateCents: 40000,
          listEstimateCents: 50000,
          depositCents: 10000,
          expiresAt: "2027-05-10 11:00:00",
          offerGroupId: "slot-1",
          offeredAt: "2027-05-09 11:00:00",
        },
      ],
    });
    await lapseQuotes(NOW);
    expect(w.rows.entries[0]).toMatchObject({
      id: 63,
      sessionPlanId: null,
      status: "cancelled",
      offerGroupId: null,
    });
  });

  it("does nothing on a second run", async () => {
    world([plan(1)]);
    expect(await lapseQuotes(NOW)).toMatchObject({ lapsed: 1 });
    vi.clearAllMocks();
    expect(await lapseQuotes(NOW)).toEqual({
      lapsed: 0,
      paying: 0,
      skipped: 0,
      failed: 0,
    });
    expect(m.message).not.toHaveBeenCalled();
    expect(m.push).not.toHaveBeenCalled();
  });

  it("passes by a quote another transaction holds (SKIP LOCKED) and leaves it for next time", async () => {
    const w = world([plan(1, { stripeSessionId: "pi_1" })], { taken: [1] });
    expect(await lapseQuotes(NOW)).toMatchObject({ skipped: 1, lapsed: 0 });
    expect(w.rows.plans[0].status).toBe("pending");
    expect(w.lockLog).toEqual([]);
    expect(m.stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
  });

  it("checks again under the lock: a quote paid since the scan is left alone", async () => {
    const w = world([plan(1)]);
    const scan = w.db.select;
    // the scan sees it pending; by the time the lock is taken the webhook has accepted it
    w.db.select = (columns?: any) => {
      const from = scan(columns).from;
      return {
        from: (table: unknown) => {
          const api = from(table);
          const lock = api.for;
          api.for = async (...args: any[]) => {
            w.rows.plans[0].status = "accepted";
            return lock(...args);
          };
          return api;
        },
      };
    };
    expect(await lapseQuotes(NOW)).toMatchObject({ skipped: 1, lapsed: 0 });
    expect(w.rows.plans[0].status).toBe("accepted");
    expect(m.message).not.toHaveBeenCalled();
  });

  it("passes over a quote it could not close for a while, then tries it again", async () => {
    world([plan(1, { stripeSessionId: "pi_1" })]);
    m.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "processing",
    });
    expect(await lapseQuotes(NOW)).toMatchObject({ paying: 1 });
    // the next ticks leave it alone, so Stripe is not asked every five minutes
    m.stripe.paymentIntents.retrieve.mockClear();
    expect(await lapseQuotes(new Date(+NOW + 5 * 60000))).toMatchObject({
      paying: 0,
      lapsed: 0,
    });
    expect(m.stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
    // once the wait is over it is tried again; the payment failed meanwhile, so it lapses now
    m.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_1",
      status: "requires_payment_method",
    });
    expect(await lapseQuotes(new Date(+NOW + LAPSE_RETRY_MS))).toMatchObject({
      lapsed: 1,
    });
  });

  it("never lets a full batch of stuck quotes keep a later quote from lapsing", async () => {
    // QUOTE_BATCH quotes that expired first and stay 'paying' (or keep failing), ahead of one that can lapse
    const stuck = Array.from({ length: QUOTE_BATCH }, (_, i) =>
      plan(i + 1, {
        stripeSessionId: `pi_${i + 1}`,
        expiresAt: hoursFromNow(-10 - i),
      })
    );
    const late = plan(QUOTE_BATCH + 1, { expiresAt: hoursFromNow(-1) });
    const w = world([...stuck, late]);
    m.stripe.paymentIntents.retrieve.mockImplementation(async (id: string) => {
      if (id === "pi_2") throw new Error("No such payment_intent");
      return { id, status: "succeeded" };
    });
    expect(await lapseQuotes(NOW)).toMatchObject({
      paying: QUOTE_BATCH - 1,
      failed: 1,
      lapsed: 0,
    });
    expect(w.rows.plans.at(-1).status).toBe("pending");
    // the next run passes over every stuck quote and reaches the later one
    expect(await lapseQuotes(new Date(+NOW + 5 * 60000))).toMatchObject({
      lapsed: 1,
      paying: 0,
      failed: 0,
    });
    expect(w.rows.plans.at(-1).status).toBe("lapsed");
  });

  it("does nothing without a database", async () => {
    m.world = null;
    expect(await lapseQuotes(NOW)).toMatchObject({ lapsed: 0 });
  });
});

describe("nudgeQuotes", () => {
  const created = (hoursAgo: number) =>
    Math.floor(+NOW / 1000) - hoursAgo * 3600;

  it("sends one reminder once half the hold has passed, only for artists who turned it on", async () => {
    const w = world(
      [
        // 48 h hold, 30 h in: past half-way
        plan(1, { expiresAt: hoursFromNow(18), createdAtUnix: created(30) }),
        // 48 h hold, 10 h in: not yet
        plan(2, { expiresAt: hoursFromNow(38), createdAtUnix: created(10) }),
      ],
      { remind: true }
    );
    expect(await nudgeQuotes(NOW)).toEqual({ nudged: 1, failed: 0 });
    expect(w.rows.plans[0].nudgedAt).toBe(stamp(NOW));
    expect(w.rows.plans[1].nudgedAt).toBeNull();
    expect(m.message).toHaveBeenCalledTimes(1);
    expect(m.message.mock.calls[0][1]).toMatchObject({
      conversationId: 101,
      senderId: "artist",
      metadata: {
        type: "quote_reminder",
        sessionPlanId: 1,
        expiresAt: new Date(+NOW + 18 * 3600000).toISOString(),
      },
    });
    // the time is on the artist's clock: 18 h after noon UTC is 4 pm the next day in Brisbane
    expect(m.message.mock.calls[0][1].text).toBe(
      "Reminder: this quote holds its dates until Tue 11 May, 4:00 pm. Pay the deposit to book them."
    );
    expect(m.push).toHaveBeenCalledWith(
      w.db,
      expect.objectContaining({
        toUserId: "client-1",
        body: "Pay the deposit by Tue 11 May, 4:00 pm to keep these dates.",
      })
    );
    const scan = w.queries.find((q: any) => q.sql.includes("remindQuote"));
    expect(scan.sql).toContain("`artistSettings`.`remindQuote` = ?");
    expect(scan.sql).toContain("`sessionPlans`.`nudgedAt` is null");
    expect(scan.sql).toContain(
      "UNIX_TIMESTAMP(`sessionPlans`.`createdAt`) + TIMESTAMPDIFF(SECOND, '1970-01-01 00:00:00', `sessionPlans`.`expiresAt`) <= ?"
    );
    expect(scan.params).toContain(2 * Math.floor(+NOW / 1000));
  });

  it("sends it once only: a second run, or a second server, finds it claimed", async () => {
    const w = world(
      [plan(1, { expiresAt: hoursFromNow(18), createdAtUnix: created(30) })],
      { remind: true }
    );
    await nudgeQuotes(NOW);
    expect(await nudgeQuotes(NOW)).toEqual({ nudged: 0, failed: 0 });
    expect(m.message).toHaveBeenCalledTimes(1);
    // a second server read it before the first claimed it: its claim changes no row, so it writes nothing
    w.rows.plans[0].nudgedAt = null;
    const update = w.db.update;
    w.db.update = (table: unknown) => {
      w.rows.plans[0].nudgedAt = stamp(NOW);
      return update(table);
    };
    expect(await nudgeQuotes(NOW)).toEqual({ nudged: 0, failed: 0 });
    expect(m.message).toHaveBeenCalledTimes(1);
  });

  it("sends nothing while the artist has reminders off (the default)", async () => {
    const w = world([
      plan(1, { expiresAt: hoursFromNow(18), createdAtUnix: created(30) }),
    ]);
    expect(await nudgeQuotes(NOW)).toEqual({ nudged: 0, failed: 0 });
    expect(w.rows.plans[0].nudgedAt).toBeNull();
    expect(m.push).not.toHaveBeenCalled();
  });

  it("rolls the claim back when the reminder cannot be written, so the next run tries again", async () => {
    const w = world(
      [plan(1, { expiresAt: hoursFromNow(18), createdAtUnix: created(30) })],
      { remind: true }
    );
    m.message.mockRejectedValueOnce(new Error("database went away"));
    expect(await nudgeQuotes(NOW)).toEqual({ nudged: 0, failed: 1 });
    expect(w.rows.plans[0].nudgedAt).toBeNull();
    expect(await nudgeQuotes(NOW)).toEqual({ nudged: 1, failed: 0 });
  });
});

describe("remindQuote (Remind now)", () => {
  it("writes the reminder and push and records when, on the plan row lock", async () => {
    const w = world([plan(1, { expiresAt: hoursFromNow(20) })]);
    expect(await remindQuote(w.db, 1, "artist", NOW)).toEqual({
      nudgedAt: NOW.toISOString(),
    });
    expect(w.lockLog).toEqual(["plan:1"]);
    expect(w.rows.plans[0].nudgedAt).toBe(stamp(NOW));
    expect(m.message).toHaveBeenCalledTimes(1);
    expect(m.push).toHaveBeenCalledTimes(1);
  });

  it("works for a quote with no hold, with words that promise no deadline", async () => {
    const w = world([plan(1, { expiresAt: null })]);
    await remindQuote(w.db, 1, "artist", NOW);
    expect(m.message.mock.calls[0][1]).toMatchObject({
      text: "Reminder: this quote is waiting for its deposit. Its dates are not held.",
      metadata: { type: "quote_reminder", sessionPlanId: 1, expiresAt: null },
    });
    expect(m.push.mock.calls[0][1]).toMatchObject({
      body: "Your quote is waiting for its deposit. Its dates are not held, so someone else can still book them.",
    });
  });

  it("is refused within 12 hours of the last reminder, naming when on the artist's clock", async () => {
    const w = world([
      plan(1, { expiresAt: hoursFromNow(20), nudgedAt: hoursFromNow(-3) }),
    ]);
    await expect(remindQuote(w.db, 1, "artist", NOW)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
      message: "You reminded them at Mon 10 May, 7:00 pm",
    });
    expect(m.message).not.toHaveBeenCalled();
    w.rows.plans[0].nudgedAt = hoursFromNow(-13);
    await expect(remindQuote(w.db, 1, "artist", NOW)).resolves.toBeTruthy();
  });

  it("is the quote's own artist's only: a client or another artist is refused", async () => {
    const w = world([plan(1, { expiresAt: hoursFromNow(20) })]);
    for (const who of ["client-1", "someone-else"])
      await expect(remindQuote(w.db, 1, who, NOW)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    expect(w.rows.plans[0].nudgedAt).toBeNull();
    await expect(remindQuote(w.db, 99, "artist", NOW)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("is refused for a quote that lapsed, ran out or is no longer pending", async () => {
    for (const over of [
      { expiresAt: hoursFromNow(-1) },
      { status: "lapsed" },
      { status: "accepted" },
    ]) {
      const w = world([plan(1, over)]);
      await expect(remindQuote(w.db, 1, "artist", NOW)).rejects.toMatchObject({
        code: "CONFLICT",
      });
    }
    expect(m.message).not.toHaveBeenCalled();
  });
});

describe("a quote on a request nobody has claimed", () => {
  const guest = (over: Plan = {}) =>
    plan(1, { clientId: "client_lead_7", ...over });
  const due = {
    expiresAt: hoursFromNow(18),
    createdAtUnix: Math.floor(+NOW / 1000) - 30 * 3600,
  };
  const emailed = (reason: string) =>
    expect(m.email).toHaveBeenCalledWith(expect.anything(), {
      leadId: 7,
      email: "sam@example.com",
      reason,
      now: expect.any(Date),
    });

  it("emails that it lapsed, and lapses the same when no email can go out", async () => {
    world([guest()]);
    expect(await lapseQuotes(NOW)).toMatchObject({ lapsed: 1 });
    expect(m.lead).toHaveBeenCalledWith(expect.anything(), 101, "artist");
    emailed("lapsed");
    m.email.mockResolvedValue("limit");
    const w = world([guest()]);
    expect(await lapseQuotes(NOW)).toMatchObject({ lapsed: 1 });
    expect(w.rows.plans[0].status).toBe("lapsed");
    expect(m.push).not.toHaveBeenCalled();
  });

  it("emails the half-way reminder", async () => {
    const w = world([guest(due)], { remind: true });
    expect(await nudgeQuotes(NOW)).toEqual({ nudged: 1, failed: 0 });
    emailed("reminder");
    expect(w.rows.plans[0].nudgedAt).toBe(stamp(NOW));
    expect(m.message).toHaveBeenCalledTimes(1);
    expect(m.push).not.toHaveBeenCalled();
  });

  it("tells the artist when Tattoi cannot send email, and marks nothing as reminded", async () => {
    const w = world([guest(due)], { remind: true });
    m.email.mockResolvedValue("off");
    await expect(remindQuote(w.db, 1, "artist", NOW)).rejects.toThrow(
      "Tattoi cannot send email right now"
    );
    expect(w.rows.plans[0].nudgedAt).toBeNull();
  });

  it("never reads as reminded when no email went out, and is tried again later", async () => {
    const w = world([guest(due)], { remind: true });
    m.email.mockResolvedValue("limit");
    expect(await nudgeQuotes(NOW)).toEqual({ nudged: 0, failed: 0 });
    expect(w.rows.plans[0].nudgedAt).toBeNull();
    expect(m.message).not.toHaveBeenCalled();
    // passed over by the next run's scan, so it cannot hold up the others
    await nudgeQuotes(new Date(+NOW + 5 * 60000));
    expect(
      w.queries.filter((q: any) => q.sql.includes("remindQuote")).at(-1).sql
    ).toContain("`sessionPlans`.`id` not in (?)");
    m.email.mockResolvedValue("queued");
    const later = new Date(+NOW + LAPSE_RETRY_MS);
    expect(await nudgeQuotes(later)).toEqual({ nudged: 1, failed: 0 });
  });
});

describe("book-now plans", () => {
  /** A book-now plan holds by holdUntil, never expiresAt; one that somehow had both is still skipped. */
  const bookNow = (id: number, over: Plan = {}) =>
    plan(id, {
      source: "booknow",
      holdUntil: hoursFromNow(-1),
      expiresAt: hoursFromNow(-1),
      ...over,
    });

  it("are left out of the lapse scan and never lapsed, even if one is read", async () => {
    const w = world([bookNow(1), plan(2)]);
    expect(await lapseQuotes(NOW)).toEqual({
      lapsed: 1,
      paying: 0,
      skipped: 1,
      failed: 0,
    });
    const scan = w.queries.find(
      (q: any) => q.table === s.sessionPlans && !q.sql.includes("`id` = ?")
    );
    expect(scan.sql).toContain("`sessionPlans`.`source` <> 'booknow'");
    // nothing new is bound: the scan's values are as before
    expect(scan.params).toEqual(["pending", stamp(NOW)]);
    expect(w.rows.plans.map((p: Plan) => p.status)).toEqual([
      "pending",
      "lapsed",
    ]);
    expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(m.push).toHaveBeenCalledTimes(1);
  });

  it("are left out of the nudge scan and its claim", async () => {
    const w = world([bookNow(1, { expiresAt: hoursFromNow(10) })], {
      remind: true,
    });
    await nudgeQuotes(NOW);
    const scan = w.queries.find(
      (q: any) => q.table === s.sessionPlans && q.sql.includes("remindQuote")
    );
    expect(scan.sql).toContain("`sessionPlans`.`source` <> 'booknow'");
    for (const update of w.updates.filter(
      (u: any) => u.table === s.sessionPlans
    ))
      expect(update.where).toContain("`sessionPlans`.`source` <> 'booknow'");
  });

  it("cannot be reminded by the artist", async () => {
    const w = world([
      bookNow(1, { expiresAt: null, holdUntil: hoursFromNow(1) }),
    ]);
    await expect(remindQuote(w.db, 1, "artist", NOW)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(m.push).not.toHaveBeenCalled();
  });
});
