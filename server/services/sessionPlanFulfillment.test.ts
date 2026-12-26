// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import * as schema from "../../drizzle/schema";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { getTableName } from "drizzle-orm";
const forms = vi.hoisted(() => vi.fn());
vi.mock("./appointmentService", () => ({ generateRequiredForms: forms }));
const stripeMock = vi.hoisted(() => ({
  paymentIntents: { retrieve: vi.fn(), cancel: vi.fn() },
  charges: { retrieve: vi.fn() },
  refunds: { create: vi.fn() },
}));
vi.mock("./stripe", () => ({ stripe: stripeMock }));
// The busy-time queries that use raw SQL run in JavaScript over the in-memory database; the hand-made
// database below keeps the real ones (it answers every query itself).
vi.mock("./busyTime", async original => {
  const real = await original<typeof import("./busyTime")>();
  const fake = await import("./testing/busyFake");
  return {
    ...real,
    firstBusyConflict: (db: any, ...rest: any[]) =>
      db.__memory
        ? fake.firstBusyConflict(db, ...(rest as [any, any, any, any]))
        : real.firstBusyConflict(db, ...(rest as [any, any, any, any])),
    overlappingPendingPlans: (db: any, ...rest: any[]) =>
      db.__memory
        ? fake.overlappingPendingPlans(db, ...(rest as [any, any, any]))
        : Promise.resolve([]),
  };
});
import {
  BOOKED_ELSEWHERE_TEXT,
  BOOK_NOW_CLOSED_TEXT,
  fulfillSessionPlan,
  PLAN_CLOSED_TEXT,
  SLOT_TAKEN_TEXT,
} from "./sessionPlanFulfillment";
import { memoryDb } from "./testing/memoryDb";
import { BOOK_NOW_REFUNDED_TEXT } from "./bookNowHolds";
import { TAKEN_TEXT } from "./waitlistOffers";
import { SLOT_TAKEN_TEXT as SLOT_OFFER_TAKEN_TEXT } from "../domain/waitlist";
const payment = {
  id: "pi_plan",
  status: "succeeded",
  currency: "aud",
  amount_received: 20400,
  latest_charge: "ch_plan",
  transfer_data: { destination: "acct_artist" },
  metadata: { artistFeeCents: "0", tier: "free" },
} as unknown as Stripe.PaymentIntent;
function database(status = "pending", conflict = false, credit = false) {
  const state = {
    plan: {
      id: 8,
      artistId: "artist",
      clientId: "client",
      conversationId: 10,
      messageId: 43,
      stripeSessionId: credit ? null : "pi_plan",
      status,
      depositTotalCents: credit ? 0 : 20000,
      platformFeeCents: credit ? 0 : 400,
    },
    writes: [] as string[],
    appointments: [] as any[],
    /** One-row busy-time reads, by table, with the locking clause each was made with. */
    reads: [] as { table: string; lock: string | null }[],
  };
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          // a plain read of a list (the offers a booking may release): none here
          then: (resolve: (rows: unknown[]) => unknown) => resolve([]),
          for: async () =>
            table === schema.sessionPlans
              ? [state.plan]
              : table === schema.clientOffers
                ? [
                    {
                      id: 1,
                      remainingValue: 80000,
                      reservedPlanId: 8,
                      transferTo: null,
                      rulesJson: JSON.stringify({
                        name: "Gift",
                        kind: "voucher",
                        valueType: "fixed",
                        value: 80000,
                        currency: "AUD",
                        eligibility: "unpaid",
                        expiresAt: null,
                        sittingFrom: null,
                        sittingUntil: null,
                      }),
                    },
                  ]
                : [{ id: "artist" }],
          limit: () => {
            const rows = conflict ? [{ id: 91 }] : [];
            const name = getTableName(table as any);
            const read = { table: name, lock: null as string | null };
            state.reads.push(read);
            return {
              then: (resolve: any, reject: any) =>
                Promise.resolve(rows).then(resolve, reject),
              for: async (mode: string) => {
                read.lock = mode;
                return rows;
              },
            };
          },
        }),
      }),
    }),
    query: {
      messages: {findFirst: async () => ({metadata: JSON.stringify({scheduling:{timeZone:"Pacific/Auckland"}})})},
      offerApplications: {
        findFirst: async () =>
          credit
            ? {
                id: 1,
                offerId: 1,
                quoteJson: JSON.stringify({
                  amount: 80000,
                  creditCents: 80000,
                  items: [
                    { id: 1, creditCents: 40000 },
                    { id: 2, creditCents: 40000 },
                  ],
                }),
              }
            : null,
      },
      studioMembers: { findFirst: async () => null },
      paymentLedger: { findFirst: async () => null },
      sessionPlanItems: {
        findMany: async () =>
          [1, 2].map(i => ({
            id: i,
            sessionIndex: i,
            startsAt: `2026-10-0${i} 01:00:00`,
            durationMinutes: 90,
            depositCents: credit ? 0 : 10000,
            estimateCents: 40000,
          })),
      },
      artistSettings: {
        findFirst: async () => ({ stripeConnectAccountId: "acct_artist" }),
      },
    },
    insert: (table: unknown) => ({
      values: async (values: any) => {
        if (table === schema.appointments) state.appointments.push(values);
        state.writes.push(
          table === schema.appointments
            ? "appointment"
            : table === schema.paymentLedger
              ? "ledger"
              : "alert"
        );
        return [{ insertId: state.writes.length }];
      },
    }),
    update: (table: unknown) => ({
      set: (value: any) => ({
        where: async () => {
          if (table === schema.sessionPlans) state.plan.status = value.status;
          state.writes.push("update");
        },
      }),
    }),
  };
  return {
    state,
    transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
      const snapshot = structuredClone(state);
      try {
        return await work(tx);
      } catch (e) {
        state.plan = snapshot.plan;
        state.writes = snapshot.writes;
        state.appointments = snapshot.appointments;
        throw e;
      }
    }),
  };
}
// every real function still runs (email is off here, so nothing is queued); calls can be read
vi.mock("./clientEmails", { spy: true });
import { emailBooked, emailUnbookedRefund } from "./clientEmails";
beforeEach(() => {
  vi.mocked(emailBooked).mockClear();
  vi.mocked(emailUnbookedRefund).mockClear();
  forms.mockReset();
  for (const fn of [
    stripeMock.paymentIntents.retrieve,
    stripeMock.paymentIntents.cancel,
    stripeMock.charges.retrieve,
    stripeMock.refunds.create,
  ])
    fn.mockReset();
  // the charge behind a paid deposit, nothing refunded yet
  stripeMock.charges.retrieve.mockImplementation(async (id: string) => ({
    id,
    amount: 20400,
    amount_refunded: 0,
  }));
});
describe("session plan fulfilment", () => {
  it("creates every session and its forms before accepting, then ignores replay", async () => {
    const db = database();
    await fulfillSessionPlan(db, 8, payment);
    expect(db.state.plan.status).toBe("accepted");
    expect(db.state.appointments.every(a => a.timeZone === "Pacific/Auckland")).toBe(true);
    expect(forms).toHaveBeenCalledTimes(2);
    expect(db.state.writes.filter(x => x === "appointment")).toHaveLength(2);
    const before = [...db.state.writes];
    await expect(fulfillSessionPlan(db, 8, payment)).resolves.toEqual({
      alreadyProcessed: true,
    });
    expect(db.state.writes).toEqual(before);
    // a repeated webhook tells the client once
    expect(emailBooked).toHaveBeenCalledOnce();
    expect(vi.mocked(emailBooked).mock.calls[0][1].appointmentIds).toHaveLength(
      2
    );
  });
  it("rolls back all writes if a later form fails; a retry can finish", async () => {
    const db = database();
    forms
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("form insert failed"));
    await expect(fulfillSessionPlan(db, 8, payment)).rejects.toThrow(
      "form insert failed"
    );
    expect(db.state.writes).toEqual([]);
    expect(db.state.plan.status).toBe("pending");
    await fulfillSessionPlan(db, 8, payment);
    expect(db.state.plan.status).toBe("accepted");
  });
  it("rejects wrong amounts and recipients: those need a person", async () => {
    for (const [db, pi] of [
      [database(), { ...payment, amount_received: 1 }],
      [
        database(),
        { ...payment, transfer_data: { destination: "acct_other" } },
      ],
      [database("withdrawn"), { ...payment, currency: "usd" }],
    ] as const) {
      await expect(
        fulfillSessionPlan(db, 8, pi as Stripe.PaymentIntent)
      ).rejects.toThrow();
      expect(db.state.writes).toEqual([]);
    }
  });
});

it("rejects zero-payment confirmation without an authenticated matching client", async () => {
  const db = database();
  await expect(
    fulfillSessionPlan(db, 8, null, "another-client")
  ).rejects.toThrow("does not match");
  expect(db.state.writes).toHaveLength(0);
});

it("confirms a fully covered voucher booking without a fictitious Stripe payment or cash ledger entry", async () => {
  const db = database("pending", false, true);
  await fulfillSessionPlan(db, 8, null, "client");
  expect(db.state.plan.status).toBe("accepted");
  expect(db.state.writes.filter(x => x === "ledger")).toHaveLength(0);
  expect(db.state.appointments).toHaveLength(2);
  for (const appointment of db.state.appointments) {
    expect(appointment.remainingBalanceCents).toBe(0);
    expect(appointment.paymentStatus).toBe("fully_paid");
    expect(appointment.depositPaymentId).toBeNull();
  }
  const writes = db.state.writes.length;
  await fulfillSessionPlan(db, 8, null, "client");
  expect(db.state.writes).toHaveLength(writes);
});

describe("held quotes", () => {
  /**
   * The same database, recording the busy-time query each sitting is checked with. `heldByOther`
   * answers the quote source with another client's live held quote over the same time, as the real
   * subquery would.
   */
  const recording = (status = "pending", conflict = false, heldByOther = false) => {
    const db = database(status, conflict);
    const quoteChecks: { sql: string; params: unknown[] }[] = [];
    const run = db.transaction.getMockImplementation()!;
    db.transaction.mockImplementation(async work =>
      run(async (tx: any) =>
        work({
          ...tx,
          select: (columns?: unknown) => {
            const chain = tx.select(columns);
            return {
              from: (table: unknown) => {
                const api = chain.from(table);
                return {
                  where: (condition: any) => {
                    if (table !== schema.sessionPlanItems)
                      return api.where(condition);
                    quoteChecks.push(new MySqlDialect().sqlToQuery(condition));
                    return {
                      limit: async () =>
                        heldByOther
                          ? [
                              {
                                planId: 99,
                                startsAt: "2026-10-01 01:00:00",
                                durationMinutes: 90,
                                expiresAt: "2099-01-01 00:00:00",
                                clientId: "someone-else",
                              },
                            ]
                          : [],
                    };
                  },
                };
              },
            };
          },
        })
      )
    );
    return { db, quoteChecks };
  };

  it("fulfils a payment that succeeded after the quote's hold ran out: money first", async () => {
    const { db } = recording();
    (db.state.plan as any).expiresAt = "2020-01-01 00:00:00";
    await expect(fulfillSessionPlan(db, 8, payment)).resolves.toEqual({
      alreadyProcessed: false,
    });
    expect(db.state.plan.status).toBe("accepted");
    expect(db.state.appointments).toHaveLength(2);
  });

  it("books a payment that arrived even when another client's unpaid quote now holds the time", async () => {
    // e.g. the artist turned holds on and quoted someone else over these dates while this client
    // was already on the payment screen: the money that arrived wins, the later quote's accept refuses
    const { db, quoteChecks } = recording("pending", false, true);
    await expect(fulfillSessionPlan(db, 8, payment)).resolves.toEqual({
      alreadyProcessed: false,
    });
    expect(db.state.plan.status).toBe("accepted");
    expect(db.state.appointments).toHaveLength(2);
    // held quotes are not even asked about
    expect(quoteChecks).toEqual([]);
  });

  it("checks sittings and held move requests with FOR SHARE, so it sees what committed while it waited", async () => {
    // the webhook's own plain read of the plan fixed its snapshot before it waited for the artist lock
    const { db } = recording();
    await fulfillSessionPlan(db, 8, payment);
    const checks = db.state.reads.filter(r =>
      ["appointments", "reschedule_requests"].includes(r.table)
    );
    expect(checks.map(r => r.table)).toEqual([
      "appointments",
      "reschedule_requests",
      "appointments",
      "reschedule_requests",
    ]);
    for (const check of checks) expect(check.lock).toBe("share");
  });

  it("is refused by a sitting over the same time, and refunds instead of booking", async () => {
    stripeMock.charges.retrieve.mockResolvedValue({
      id: "ch_plan",
      amount: 20400,
      amount_refunded: 0,
    });
    const { db } = recording("pending", true);
    await expect(
      fulfillSessionPlan(db, 8, { ...payment, latest_charge: "ch_plan" } as any)
    ).resolves.toMatchObject({ refunded: true });
    expect(db.state.appointments).toEqual([]);
    expect(db.state.plan.status).toBe("refunded");
    expect(emailBooked).not.toHaveBeenCalled();
    expect(vi.mocked(emailUnbookedRefund).mock.calls[0][1]).toMatchObject({
      reason: "slot_taken",
    });
  });
});

/* ---------------------------------------------------------------- first deposit wins */

describe("first deposit wins", () => {
  const AT = "2099-10-01 01:00:00";
  const pi = (id: string, over: Record<string, unknown> = {}) =>
    ({
      id,
      status: "succeeded",
      currency: "aud",
      amount_received: 20400,
      latest_charge: `ch_${id}`,
      transfer_data: { destination: "acct_artist" },
      metadata: {
        artistFeeCents: "0",
        tier: "free",
        type: "session_plan_deposit",
      },
      ...over,
    }) as unknown as Stripe.PaymentIntent;
  const plan = (id: number, clientId: string, over = {}) => ({
    id,
    artistId: "artist",
    clientId,
    conversationId: id + 100,
    messageId: id + 200,
    status: "pending",
    totalEstimateCents: 40000,
    depositTotalCents: 20000,
    platformFeeCents: 400,
    stripeSessionId: `pi_${id}`,
    expiresAt: null,
    ...over,
  });
  const item = (id: number, sessionPlanId: number, startsAt = AT) => ({
    id,
    sessionPlanId,
    sessionIndex: 1,
    startsAt,
    durationMinutes: 90,
    estimateCents: 40000,
    depositCents: 20000,
    appointmentId: null,
  });
  /** Two clients quoted the same time; plan 8 is Ana's, plan 9 is Ben's. */
  const world = (over: Record<string, any[]> = {}) =>
    memoryDb({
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
      messages: [
        { id: 208, conversationId: 108, metadata: "{}" },
        { id: 209, conversationId: 109, metadata: "{}" },
      ],
      conversations: [
        { id: 108, artistId: "artist", clientId: "ana" },
        { id: 109, artistId: "artist", clientId: "ben" },
        { id: 110, artistId: "artist", clientId: "cy" },
      ],
      ...over,
    });
  const intents = (statuses: Record<string, string>) =>
    stripeMock.paymentIntents.retrieve.mockImplementation(async (id: string) => ({
      id,
      status: statuses[id] ?? "requires_payment_method",
    }));
  const unrefundedCharge = () =>
    stripeMock.charges.retrieve.mockImplementation(async (id: string) => ({
      id,
      amount: 20400,
      amount_refunded: 0,
    }));
  const isDepositAlert = (type: unknown) => type === "deposit_paid";
  const allLines = (m: ReturnType<typeof memoryDb>) =>
    (m.tables.messages ?? []).filter(x => x.messageType === "system");
  const allPushes = (m: ReturnType<typeof memoryDb>) =>
    (m.tables.notification_outbox ?? []).map(r => JSON.parse(r.payloadJson));
  /** What the other people were told. The artist's own deposit alert is read by depositAlerts. */
  const systemLines = (m: ReturnType<typeof memoryDb>) =>
    allLines(m).filter(
      x => !isDepositAlert(JSON.parse(x.metadata || "{}").type)
    );
  const pushes = (m: ReturnType<typeof memoryDb>) =>
    allPushes(m).filter(p => !isDepositAlert(p.data?.type));
  const depositAlerts = (m: ReturnType<typeof memoryDb>) => ({
    pushes: allPushes(m).filter(p => isDepositAlert(p.data?.type)),
    lines: allLines(m).filter(x =>
      isDepositAlert(JSON.parse(x.metadata || "{}").type)
    ),
  });

  it("tells the artist once that a deposit was paid, in a line and a push", async () => {
    const m = world({
      users: [{ id: "artist" }, { id: "ana", name: "Ana Reid" }],
      sessionPlans: [plan(8, "ana")],
      sessionPlanItems: [item(1, 8)],
    });
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    // Stripe repeats the event
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    const told = depositAlerts(m);
    expect(told.pushes).toHaveLength(1);
    expect(told.pushes[0]).toMatchObject({
      targetUserId: "artist",
      title: "Deposit paid",
      url: "/chat/108",
    });
    // the deposit, not the deposit and booking fee; 01:00 UTC is 11:00 am in Brisbane
    expect(told.pushes[0].body).toMatch(
      /^Ana Reid, Thu 1 Oct.*11:00 am\. A\$200\.00 paid\.$/
    );
    expect(told.lines).toHaveLength(1);
    expect(told.lines[0]).toMatchObject({ conversationId: 108 });
    expect(told.lines[0].content).toContain("Deposit paid: A$200.00");
  });

  it("keeps the booking when the alert cannot be written", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const m = world({ sessionPlans: [plan(8, "ana")], sessionPlanItems: [item(1, 8)] });
    const insert = m.db.insert;
    m.db.insert = (table: unknown) => {
      if (table === schema.notificationOutbox) throw new Error("queue is down");
      return insert(table);
    };
    await expect(fulfillSessionPlan(m.db, 8, pi("pi_8"))).resolves.toEqual({
      alreadyProcessed: false,
    });
    expect(m.tables.appointments).toHaveLength(1);
    expect(m.tables.sessionPlans[0].status).toBe("accepted");
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it("books an older offer that saved no zone on the artist's clock, not Brisbane", async () => {
    const m = world({
      artistSettings: [
        {
          id: 1,
          userId: "artist",
          stripeConnectAccountId: "acct_artist",
          timeZone: "Pacific/Auckland",
        },
      ],
      sessionPlans: [plan(8, "ana")],
      sessionPlanItems: [item(1, 8)],
    });
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    expect(m.tables.appointments[0].timeZone).toBe("Pacific/Auckland");
  });

  it("refunds a payment for a time that is already booked, and books nothing", async () => {
    const m = world({
      appointments: [
        {
          id: 70,
          artistId: "artist",
          status: "confirmed",
          startTime: "2099-10-01 00:30:00",
          endTime: "2099-10-01 02:00:00",
        },
      ],
    });
    unrefundedCharge();
    stripeMock.refunds.create.mockResolvedValue({ id: "re_1" });
    await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).resolves.toEqual({
      alreadyProcessed: false,
      refunded: true,
    });
    // the deposit is recorded as a fulfilled plan's would be, with no booking
    const ledger = m.tables.payment_ledger;
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      bookingId: null,
      transactionType: "deposit",
      amountCents: 20000,
      platformFeeCents: 400,
      stripePaymentId: "pi_9",
    });
    expect(JSON.parse(ledger[0].metadata)).toMatchObject({
      unfulfilled: true,
      reason: "slot_taken",
    });
    expect(m.tables.sessionPlans.find(p => p.id === 9)!.status).toBe("refunded");
    expect(
      JSON.parse(m.tables.messages.find(x => x.id === 209)!.metadata)
    ).toEqual({ status: "refunded", refundReason: "slot_taken" });
    expect(m.tables.appointments).toHaveLength(1);
    expect(systemLines(m).map(x => x.content)).toEqual([SLOT_TAKEN_TEXT]);
    expect(pushes(m).map(p => p.targetUserId).sort()).toEqual(["artist", "ben"]);
    expect(stripeMock.refunds.create).toHaveBeenCalledTimes(1);
    expect(stripeMock.refunds.create).toHaveBeenCalledWith(
      {
        charge: "ch_pi_9",
        reverse_transfer: true,
        refund_application_fee: true,
        metadata: { sessionPlanId: "9", reason: "slot_taken" },
      },
      { idempotencyKey: "plan-unfulfilled-refund:pi_9" }
    );
    // a replay of the event refunds nothing more
    await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).resolves.toMatchObject({
      alreadyProcessed: true,
      refunded: true,
    });
    expect(stripeMock.refunds.create).toHaveBeenCalledTimes(1);
    expect(m.tables.payment_ledger).toHaveLength(1);
  });

  it("never refunds twice when the transaction rolled back after the refund", async () => {
    const m = world({
      appointments: [
        {
          id: 70,
          artistId: "artist",
          status: "confirmed",
          startTime: AT,
          endTime: "2099-10-01 02:30:00",
        },
      ],
    });
    let refunded = 0;
    stripeMock.charges.retrieve.mockImplementation(async (id: string) => ({
      id,
      amount: 20400,
      amount_refunded: refunded,
    }));
    stripeMock.refunds.create.mockImplementation(async () => {
      refunded = 20400;
      return { id: "re_1" };
    });
    // the commit fails after the refund went out
    const run = m.db.transaction;
    m.db.transaction = (work: any) =>
      run(async (tx: any) => {
        await work(tx);
        throw new Error("connection lost at commit");
      });
    await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).rejects.toThrow(
      "connection lost"
    );
    expect(m.tables.payment_ledger ?? []).toHaveLength(0);
    expect(m.tables.sessionPlans.find(p => p.id === 9)!.status).toBe("pending");
    // Stripe retries the webhook
    m.db.transaction = run;
    await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).resolves.toMatchObject({
      refunded: true,
    });
    expect(stripeMock.refunds.create).toHaveBeenCalledTimes(1);
    expect(m.tables.payment_ledger).toHaveLength(1);
    expect(m.tables.sessionPlans.find(p => p.id === 9)!.status).toBe("refunded");
  });

  it.each(["withdrawn", "lapsed", "declined"])(
    "refunds a payment that arrived for a %s quote",
    async status => {
      const m = world({
        sessionPlans: [plan(8, "ana", { status })],
        sessionPlanItems: [item(1, 8)],
      });
      unrefundedCharge();
      await expect(fulfillSessionPlan(m.db, 8, pi("pi_8"))).resolves.toEqual({
        alreadyProcessed: false,
        refunded: true,
      });
      expect(m.tables.sessionPlans[0].status).toBe("refunded");
      expect(m.tables.appointments ?? []).toHaveLength(0);
      expect(systemLines(m).map(x => x.content)).toEqual([PLAN_CLOSED_TEXT]);
      expect(stripeMock.refunds.create.mock.calls[0][0].metadata.reason).toBe(
        "plan_closed"
      );
    }
  );

  it("still throws, writing nothing, for a wrong amount, currency or recipient", async () => {
    for (const wrong of [
      { amount_received: 100 },
      { currency: "usd" },
      { transfer_data: { destination: "acct_other" } },
    ]) {
      const m = world({
        appointments: [
          { id: 70, artistId: "artist", status: "confirmed", startTime: AT, endTime: "2099-10-01 03:00:00" },
        ],
      });
      await expect(
        fulfillSessionPlan(m.db, 9, pi("pi_9", wrong))
      ).rejects.toThrow();
      expect(m.log).toEqual([]);
    }
    expect(stripeMock.refunds.create).not.toHaveBeenCalled();
  });

  it("books the first deposit and closes the other client's open checkout", async () => {
    const m = world();
    intents({ pi_9: "requires_payment_method" });
    await expect(fulfillSessionPlan(m.db, 8, pi("pi_8"))).resolves.toEqual({
      alreadyProcessed: false,
    });
    expect(m.tables.appointments).toHaveLength(1);
    expect(m.tables.sessionPlans.map(p => p.status)).toEqual([
      "accepted",
      "withdrawn",
    ]);
    expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledWith("pi_9");
    // the losing quote says why it closed, for its card and Pay sheet
    expect(
      JSON.parse(m.tables.messages.find(x => x.id === 209)!.metadata).status
    ).toBe("taken");
    expect(systemLines(m)).toMatchObject([
      { conversationId: 109, content: BOOKED_ELSEWHERE_TEXT },
    ]);
    expect(pushes(m)).toMatchObject([{ targetUserId: "ben" }]);
    expect(stripeMock.refunds.create).not.toHaveBeenCalled();
  });

  it("cancels the other checkout only once the booking has committed", async () => {
    const m = world();
    intents({ pi_9: "requires_payment_method" });
    // the commit fails after every write ran (a deadlock, a dropped connection)
    const real = m.db.transaction.bind(m.db);
    m.db.transaction = (work: (tx: any) => Promise<unknown>) =>
      real(async (tx: any) => {
        await work(tx);
        throw new Error("Lock wait timeout exceeded");
      });
    await expect(fulfillSessionPlan(m.db, 8, pi("pi_8"))).rejects.toThrow(
      /Lock wait/
    );
    // nothing booked, and Ben's checkout was never cancelled: his quote is still payable
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(m.tables.sessionPlans.map(p => p.status)).toEqual([
      "pending",
      "pending",
    ]);
    // Stripe's retry then books it and cancels Ben's checkout after that commit
    m.db.transaction = real;
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledWith("pi_9");
  });

  it("leaves a client who is already paying for their own webhook to refund", async () => {
    const m = world();
    intents({ pi_9: "processing" });
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    expect(m.tables.sessionPlans[1].status).toBe("pending");
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
    // then Ben's payment lands: refunded, never booked
    unrefundedCharge();
    await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).resolves.toMatchObject({
      refunded: true,
    });
    expect(m.tables.appointments).toHaveLength(1);
    expect(m.tables.sessionPlans[1].status).toBe("refunded");
  });

  it("does not fail the booking when Stripe will not cancel the other checkout", async () => {
    const m = world();
    intents({ pi_9: "requires_action" });
    stripeMock.paymentIntents.cancel.mockRejectedValue(new Error("Stripe is down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(fulfillSessionPlan(m.db, 8, pi("pi_8"))).resolves.toEqual({
      alreadyProcessed: false,
    });
    log.mockRestore();
    expect(m.tables.sessionPlans.map(p => p.status)).toEqual([
      "accepted",
      "withdrawn",
    ]);
  });

  it("leaves alone a quote for another time", async () => {
    const m = world({
      sessionPlanItems: [item(1, 8), item(2, 9, "2099-10-02 01:00:00")],
    });
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    expect(m.tables.sessionPlans[1].status).toBe("pending");
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled();
  });

  it("puts the rest of a group offer back on the waitlist and tells them", async () => {
    const offered = {
      artistId: "artist",
      startsAt: AT,
      durationMinutes: 90,
      estimateCents: 40000,
      depositCents: 20000,
      expiresAt: "2099-09-30 00:00:00",
      offerGroupId: "g1",
      offeredAt: "2099-09-29 00:00:00",
    };
    const m = world({
      sessionPlans: [
        plan(8, "ana", { expiresAt: "2099-09-30 00:00:00" }),
        plan(9, "ben", { expiresAt: "2099-09-30 00:00:00" }),
      ],
      waitlist_entries: [
        { id: 1, clientId: "ana", conversationId: 108, status: "accepted", sessionPlanId: 8, ...offered },
        { id: 2, clientId: "ben", conversationId: 109, status: "accepted", sessionPlanId: 9, ...offered },
        { id: 3, clientId: "cy", conversationId: 110, status: "offered", sessionPlanId: null, ...offered },
      ],
    });
    intents({ pi_9: "requires_payment_method" });
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    const [ana, ben, cy] = m.tables.waitlist_entries;
    expect(ana).toMatchObject({ status: "accepted", sessionPlanId: 8 });
    for (const back of [ben, cy])
      expect(back).toMatchObject({
        status: "waiting",
        startsAt: null,
        durationMinutes: null,
        estimateCents: null,
        depositCents: null,
        expiresAt: null,
        offerGroupId: null,
        offeredAt: null,
      });
    expect(ben.sessionPlanId).toBeNull();
    expect(m.tables.sessionPlans[1].status).toBe("withdrawn");
    expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledWith("pi_9");
    expect(
      systemLines(m).map(x => [x.conversationId, x.content])
    ).toEqual([
      [109, TAKEN_TEXT],
      [110, TAKEN_TEXT],
    ]);
    expect(pushes(m).map(p => p.targetUserId)).toEqual(["ben", "cy"]);
    // plan, then artist, then the entries
    const order = m.locks.map(l => l.split(":")[0]);
    expect(order.indexOf("sessionPlans")).toBeLessThan(order.indexOf("users"));
    expect(order.indexOf("users")).toBeLessThan(
      order.indexOf("waitlist_entries")
    );
  });

  it("closes the rest of a last-minute slot instead of putting them on a waitlist", async () => {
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
      offeredAt: "2099-09-29 00:00:00",
    };
    const m = world({
      sessionPlans: [
        plan(8, "ana", { expiresAt: "2099-09-30 00:00:00" }),
        plan(9, "ben", { expiresAt: "2099-09-30 00:00:00" }),
      ],
      waitlist_entries: [
        { id: 1, clientId: "ana", conversationId: 108, status: "accepted", sessionPlanId: 8, ...offered },
        { id: 2, clientId: "ben", conversationId: 109, status: "accepted", sessionPlanId: 9, ...offered },
        { id: 3, clientId: "cy", conversationId: 110, status: "offered", sessionPlanId: null, ...offered },
      ],
    });
    intents({ pi_9: "requires_payment_method" });
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    const [ana, ben, cy] = m.tables.waitlist_entries;
    expect(ana).toMatchObject({ status: "accepted", sessionPlanId: 8 });
    expect(ben).toMatchObject({ status: "cancelled", sessionPlanId: null });
    expect(cy).toMatchObject({ status: "cancelled" });
    expect(m.tables.sessionPlans[1].status).toBe("withdrawn");
    expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledWith("pi_9");
    // they are told the time was taken, never that they are still on a waitlist
    const said = systemLines(m).map(x => [x.conversationId, x.content]);
    expect(said).toEqual([
      [109, SLOT_OFFER_TAKEN_TEXT],
      [110, SLOT_OFFER_TAKEN_TEXT],
    ]);
    expect(pushes(m).map(p => p.targetUserId)).toEqual(["ben", "cy"]);
  });

  it("two siblings paying at once: one booking, one refund", async () => {
    const offered = {
      artistId: "artist",
      startsAt: AT,
      durationMinutes: 90,
      estimateCents: 40000,
      depositCents: 20000,
      expiresAt: "2099-09-30 00:00:00",
      offerGroupId: "g1",
    };
    const m = world({
      sessionPlans: [
        plan(8, "ana", { expiresAt: "2099-09-30 00:00:00" }),
        plan(9, "ben", { expiresAt: "2099-09-30 00:00:00" }),
      ],
      waitlist_entries: [
        { id: 1, clientId: "ana", conversationId: 108, status: "accepted", sessionPlanId: 8, ...offered },
        { id: 2, clientId: "ben", conversationId: 109, status: "accepted", sessionPlanId: 9, ...offered },
      ],
    });
    intents({ pi_9: "succeeded" });
    unrefundedCharge();
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).resolves.toMatchObject({
      refunded: true,
    });
    expect(m.tables.appointments).toHaveLength(1);
    expect(m.tables.appointments[0].clientId).toBe("ana");
    expect(m.tables.sessionPlans.map(p => p.status)).toEqual([
      "accepted",
      "refunded",
    ]);
    expect(stripeMock.refunds.create).toHaveBeenCalledTimes(1);
    // Ben is back on the waitlist
    expect(m.tables.waitlist_entries[1]).toMatchObject({
      status: "waiting",
      sessionPlanId: null,
    });
  });

  it("never books a retry whose deposit an earlier attempt already refunded, even once the clash is gone", async () => {
    const m = world({
      appointments: [
        {
          id: 70,
          artistId: "artist",
          status: "confirmed",
          startTime: AT,
          endTime: "2099-10-01 02:30:00",
        },
      ],
    });
    let refunded = 0;
    stripeMock.charges.retrieve.mockImplementation(async (id: string) => ({
      id,
      amount: 20400,
      amount_refunded: refunded,
    }));
    stripeMock.refunds.create.mockImplementation(async () => {
      refunded = 20400;
      return { id: "re_1" };
    });
    // Ben loses to Ana's sitting; the refund goes out, then the commit fails
    const run = m.db.transaction;
    m.db.transaction = (work: any) =>
      run(async (tx: any) => {
        await work(tx);
        throw new Error("deadlock at commit");
      });
    await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).rejects.toThrow(
      "deadlock"
    );
    expect(m.tables.sessionPlans.find(p => p.id === 9)!.status).toBe("pending");
    // Ana's sitting is cancelled before Stripe retries Ben's event
    m.tables.appointments[0].status = "cancelled";
    m.db.transaction = run;
    await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).resolves.toMatchObject({
      refunded: true,
    });
    // nothing is booked on money that went back, and nothing is refunded twice
    expect(m.tables.appointments.filter(a => a.status !== "cancelled")).toEqual(
      []
    );
    expect(m.tables.sessionPlans.find(p => p.id === 9)!.status).toBe("refunded");
    expect(stripeMock.refunds.create).toHaveBeenCalledTimes(1);
    expect(m.tables.payment_ledger).toHaveLength(1);
    expect(JSON.parse(m.tables.payment_ledger[0].metadata)).toMatchObject({
      unfulfilled: true,
    });
  });

  it("checks the charge only after every database check, and books when nothing was refunded", async () => {
    const m = world({ sessionPlans: [plan(8, "ana")], sessionPlanItems: [item(1, 8)] });
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    expect(stripeMock.charges.retrieve).toHaveBeenCalledWith("ch_pi_8");
    expect(m.tables.appointments).toHaveLength(1);
    // a Stripe that cannot answer leaves the event to be retried, writing nothing
    const fresh = world({ sessionPlans: [plan(8, "ana")], sessionPlanItems: [item(1, 8)] });
    stripeMock.charges.retrieve.mockRejectedValueOnce(new Error("Stripe is down"));
    await expect(fulfillSessionPlan(fresh.db, 8, pi("pi_8"))).rejects.toThrow(
      "Stripe is down"
    );
    expect(fresh.log).toEqual([]);
  });

  it("closes the same client's other quote for this time quietly, never saying someone else booked it", async () => {
    // Ana was sent two options over Tue 10:00 (or an older copy of one quote is still pending)
    const m = world({
      sessionPlans: [plan(8, "ana"), plan(9, "ana", { conversationId: 108 })],
      waitlist_entries: [],
    });
    intents({ pi_9: "requires_payment_method" });
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    expect(m.tables.sessionPlans.map(p => p.status)).toEqual([
      "accepted",
      "withdrawn",
    ]);
    expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledWith("pi_9");
    // no "Booked by someone else" on the other card, no line, no push
    expect(
      JSON.parse(m.tables.messages.find(x => x.id === 209)!.metadata).status
    ).toBeUndefined();
    expect(systemLines(m)).toEqual([]);
    expect(pushes(m)).toEqual([]);
  });

  it("still cancels the checkout of a quote another writer has locked right now", async () => {
    const m = world();
    // Ben is mid re-accept: his quote row is locked, so SKIP LOCKED passes over it
    const select = m.db.select;
    m.db.select = (...args: any[]) => {
      const builder = select(...args);
      const lockFor = builder.for;
      builder.for = (mode: string, options?: { skipLocked?: boolean }) =>
        options?.skipLocked
          ? {
              then: (resolve: any, reject: any) =>
                Promise.resolve([]).then(resolve, reject),
            }
          : lockFor(mode, options);
      return builder;
    };
    intents({ pi_9: "requires_payment_method" });
    await expect(fulfillSessionPlan(m.db, 8, pi("pi_8"))).resolves.toEqual({
      alreadyProcessed: false,
    });
    // the Pay sheet Ben still has open can no longer charge him for a time that is gone
    expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledWith("pi_9");
    // the row itself is left to its holder, whose accept refuses on the new sitting
    expect(m.tables.sessionPlans[1].status).toBe("pending");
    expect(systemLines(m)).toEqual([]);
  });

  it("leaves a locked quote's payment alone when its client is already paying", async () => {
    const m = world();
    const select = m.db.select;
    m.db.select = (...args: any[]) => {
      const builder = select(...args);
      const lockFor = builder.for;
      builder.for = (mode: string, options?: { skipLocked?: boolean }) =>
        options?.skipLocked
          ? { then: (resolve: any) => Promise.resolve([]).then(resolve) }
          : lockFor(mode, options);
      return builder;
    };
    intents({ pi_9: "processing" });
    await fulfillSessionPlan(m.db, 8, pi("pi_8"));
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
  });

  it("books an unheld quote paid over a live waitlist offer, and sends the offer back to waiting", async () => {
    const m = world({
      sessionPlans: [plan(8, "ana")],
      sessionPlanItems: [item(1, 8)],
      waitlist_entries: [
        {
          id: 3,
          artistId: "artist",
          clientId: "cy",
          conversationId: 110,
          status: "offered",
          sessionPlanId: null,
          startsAt: AT,
          durationMinutes: 60,
          estimateCents: 40000,
          depositCents: 20000,
          expiresAt: "2099-09-30 00:00:00",
          offerGroupId: null,
          offeredAt: "2099-09-29 00:00:00",
        },
      ],
    });
    await expect(fulfillSessionPlan(m.db, 8, pi("pi_8"))).resolves.toEqual({
      alreadyProcessed: false,
    });
    expect(m.tables.appointments).toHaveLength(1);
    expect(m.tables.waitlist_entries[0]).toMatchObject({
      status: "waiting",
      startsAt: null,
      expiresAt: null,
    });
    expect(systemLines(m).map(x => [x.conversationId, x.content])).toEqual([
      [110, TAKEN_TEXT],
    ]);
  });

  it("books a plan exactly as before when nothing overlaps it", async () => {
    const m = world({ sessionPlans: [plan(8, "ana")], sessionPlanItems: [item(1, 8)] });
    await expect(fulfillSessionPlan(m.db, 8, pi("pi_8"))).resolves.toEqual({
      alreadyProcessed: false,
    });
    expect(m.tables.appointments).toHaveLength(1);
    expect(m.tables.payment_ledger).toHaveLength(1);
    expect(m.tables.payment_ledger[0].bookingId).toBeNull();
    expect(m.tables.payment_ledger[0].metadata).toBeNull();
    expect(systemLines(m)).toEqual([]);
    expect(stripeMock.refunds.create).not.toHaveBeenCalled();
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled();
  });

  describe("book now", () => {
    /** Ben booked Flash without a quote; plan 9 is his book-now plan. */
    const bookNowWorld = (over: Record<string, any[]> = {}) =>
      world({
        sessionPlans: [
          plan(9, "ben", {
            source: "booknow",
            holdUntil: "2099-09-01 00:15:00",
            totalEstimateCents: 80000,
          }),
        ],
        sessionPlanItems: [item(2, 9)],
        messages: [
          {
            id: 209,
            conversationId: 109,
            metadata: JSON.stringify({
              type: "session_plan",
              source: "booknow",
              serviceName: "Flash",
              scheduling: { timeZone: "Australia/Brisbane" },
            }),
          },
        ],
        ...over,
      });
    const takenBy70 = {
      appointments: [
        {
          id: 70,
          artistId: "artist",
          status: "confirmed",
          startTime: AT,
          endTime: "2099-10-01 02:30:00",
        },
      ],
    };

    it("refunds in full, once, when its payment lands on a time that was taken, and tells the client so", async () => {
      const m = bookNowWorld(takenBy70);
      unrefundedCharge();
      stripeMock.refunds.create.mockResolvedValue({ id: "re_1" });
      await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).resolves.toEqual({
        alreadyProcessed: false,
        refunded: true,
      });
      expect(m.tables.sessionPlans[0].status).toBe("refunded");
      expect(m.tables.appointments).toHaveLength(1);
      expect(stripeMock.refunds.create).toHaveBeenCalledTimes(1);
      expect(stripeMock.refunds.create).toHaveBeenCalledWith(
        expect.objectContaining({
          charge: "ch_pi_9",
          reverse_transfer: true,
          refund_application_fee: true,
        }),
        { idempotencyKey: "plan-unfulfilled-refund:pi_9" }
      );
      expect(systemLines(m).map(x => x.content)).toEqual([
        BOOK_NOW_REFUNDED_TEXT,
      ]);
      const client = pushes(m).find(p => p.targetUserId === "ben");
      expect(client).toMatchObject({
        title: "That time was taken",
        body: "That time was taken. Your deposit has been refunded in full.",
      });
      // a retried webhook refunds nothing more
      await expect(
        fulfillSessionPlan(m.db, 9, pi("pi_9"))
      ).resolves.toMatchObject({ alreadyProcessed: true, refunded: true });
      expect(stripeMock.refunds.create).toHaveBeenCalledTimes(1);
      expect(m.tables.payment_ledger).toHaveLength(1);
    });

    it("refunds a retry whose refund went out before its transaction rolled back, never twice", async () => {
      const m = bookNowWorld(takenBy70);
      let refunded = 0;
      stripeMock.charges.retrieve.mockImplementation(async (id: string) => ({
        id,
        amount: 20400,
        amount_refunded: refunded,
      }));
      stripeMock.refunds.create.mockImplementation(async () => {
        refunded = 20400;
        return { id: "re_1" };
      });
      const run = m.db.transaction;
      m.db.transaction = (work: any) =>
        run(async (tx: any) => {
          await work(tx);
          throw new Error("connection lost at commit");
        });
      await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).rejects.toThrow(
        "connection lost"
      );
      m.db.transaction = run;
      await expect(
        fulfillSessionPlan(m.db, 9, pi("pi_9"))
      ).resolves.toMatchObject({ refunded: true });
      expect(stripeMock.refunds.create).toHaveBeenCalledTimes(1);
      expect(m.tables.sessionPlans[0].status).toBe("refunded");
    });

    it("refunds a payment that arrived after its hold was released, in its own words", async () => {
      const m = bookNowWorld({
        sessionPlans: [
          plan(9, "ben", {
            source: "booknow",
            status: "withdrawn",
            holdUntil: "2099-09-01 00:15:00",
          }),
        ],
      });
      unrefundedCharge();
      await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).resolves.toEqual({
        alreadyProcessed: false,
        refunded: true,
      });
      expect(systemLines(m).map(x => x.content)).toEqual([BOOK_NOW_CLOSED_TEXT]);
      expect(stripeMock.refunds.create).toHaveBeenCalledTimes(1);
    });

    it("books a free time and tells the artist on their own clock", async () => {
      const m = bookNowWorld();
      await expect(fulfillSessionPlan(m.db, 9, pi("pi_9"))).resolves.toEqual({
        alreadyProcessed: false,
      });
      expect(m.tables.appointments).toHaveLength(1);
      expect(m.tables.appointments[0]).toMatchObject({
        clientId: "ben",
        timeZone: "Australia/Brisbane",
        status: "confirmed",
      });
      expect(forms).toHaveBeenCalledTimes(1);
      expect(m.tables.sessionPlans[0].status).toBe("accepted");
      const artist = pushes(m).filter(p => p.targetUserId === "artist");
      // 2099-10-01 01:00 UTC is 11 am in Brisbane
      expect(artist).toEqual([
        expect.objectContaining({
          title: "New booking",
          body: "New booking: Flash, Thu 1 Oct, 11:00 am",
          url: "/chat/109",
        }),
      ]);
      expect(stripeMock.refunds.create).not.toHaveBeenCalled();
    });

    it("tells the artist nothing new for a quote, as before", async () => {
      const m = world({
        sessionPlans: [plan(8, "ana")],
        sessionPlanItems: [item(1, 8)],
      });
      await fulfillSessionPlan(m.db, 8, pi("pi_8"));
      expect(pushes(m).filter(p => p.title === "New booking")).toEqual([]);
    });
  });
});
