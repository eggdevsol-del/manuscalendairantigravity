// @vitest-environment node
/* waitlist.takeAsMove: a client takes an offered earlier time as a move of a sitting they already
   have. Runs on the in-memory database; busy time's raw SQL is replaced by its JavaScript twin. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryDb } from "../services/testing/memoryDb";

const h = vi.hoisted(() => ({
  m: null as unknown as MemoryDb,
  /** Set to make the transaction fail as it commits, after all its work ran. */
  failCommit: false,
}));
const stripeMock = vi.hoisted(() => ({
  paymentIntents: {
    retrieve: vi.fn(async () => ({ status: "requires_payment_method" })),
    cancel: vi.fn(async () => ({})),
  },
}));
vi.mock("../services/core", () => ({
  getDb: async () => h.m.db,
  withDatabaseTransaction: (work: (tx: unknown) => unknown) =>
    h.m.db.transaction(async (tx: unknown) => {
      const done = await work(tx);
      if (h.failCommit)
        throw new Error("Deadlock found when trying to get lock");
      return done;
    }),
}));
vi.mock("../services/artistPaymentReadiness", () => ({
  artistCanAcceptPayments: async () => true,
}));
vi.mock("../services/busyTime", async original => {
  const real = await original<typeof import("../services/busyTime")>();
  const fake = await import("../services/testing/busyFake");
  return {
    ...real,
    firstBusyConflict: fake.firstBusyConflict,
    overlappingPendingPlans: fake.overlappingPendingPlans,
    overlappingCheckouts: fake.overlappingCheckouts,
  };
});
vi.mock("../services/stripe", () => ({ stripe: stripeMock }));

import { waitlistRouter } from "./waitlist";
import { memoryDb } from "../services/testing/memoryDb";
import { MOVE_WORDS } from "../domain/waitlist";
import { SOMEONE_PAYING_MESSAGE } from "./sessionPlans";
import { OUTSIDE_ARTIST_HOURS } from "../services/businessHoursGuard";
import { TAKEN_TEXT } from "../services/waitlistOffers";
import type { TrpcContext } from "../_core/context";

const caller = (id = "ana", role = "client") =>
  waitlistRouter.createCaller({
    user: { id, role, name: id === "ana" ? "Ana Reyes" : undefined },
    req: {},
    res: {},
  } as TrpcContext);

/** Thursday 2099-09-10, 10:00 am in Brisbane: the offered time. */
const OFFERED = "2099-09-10 00:00:00";
/** Her sitting: Thursday 2099-09-24, 10:00 am to noon. */
const LATER_START = "2099-09-24 00:00:00";
const LATER_END = "2099-09-24 02:00:00";
const OPEN_UNTIL = "2099-09-09 12:00:00";

const offered = (
  id: number,
  clientId: string,
  over: Record<string, unknown> = {}
) => ({
  id,
  artistId: "artist",
  clientId,
  conversationId: clientId === "ana" ? 100 : 101,
  note: "",
  source: "waitlist",
  status: "offered",
  startsAt: OFFERED,
  durationMinutes: 120,
  estimateCents: 30000,
  depositCents: 7500,
  expiresAt: OPEN_UNTIL,
  sessionPlanId: null,
  offerGroupId: "g1",
  offeredAt: "2099-09-08 00:00:00",
  ...over,
});

const sitting = (over: Record<string, unknown> = {}) => ({
  id: 50,
  artistId: "artist",
  clientId: "ana",
  conversationId: 100,
  status: "confirmed",
  startTime: LATER_START,
  endTime: LATER_END,
  timeZone: "Australia/Brisbane",
  sessionPlanId: 9,
  price: 300,
  depositAmount: 75,
  depositPaid: 1,
  depositPaymentId: "pi_paid",
  paymentStatus: "deposit_paid",
  totalExpectedAmountCents: 30000,
  totalPaidAmountCents: 7500,
  remainingBalanceCents: 22500,
  reminderSent: 1,
  ...over,
});

function world(more: Record<string, any[]> = {}) {
  h.m = memoryDb({
    users: [
      { id: "artist", name: "Kai" },
      { id: "ana", name: "Ana Reyes" },
      { id: "ben", name: "Ben" },
    ],
    artistSettings: [
      {
        id: 1,
        userId: "artist",
        subscriptionTier: "basic",
        stripeConnectAccountId: "acct_artist",
        timeZone: "Australia/Brisbane",
        workSchedule: JSON.stringify({
          thursday: { enabled: true, start: "08:00", end: "20:00" },
        }),
      },
    ],
    conversations: [
      { id: 100, artistId: "artist", clientId: "ana" },
      { id: 101, artistId: "artist", clientId: "ben" },
    ],
    waitlist_entries: [offered(1, "ana"), offered(2, "ben")],
    appointments: [sitting()],
    sessionPlans: [
      {
        id: 9,
        artistId: "artist",
        clientId: "ana",
        conversationId: 100,
        status: "accepted",
        depositTotalCents: 7500,
      },
    ],
    sessionPlanItems: [
      {
        id: 90,
        sessionPlanId: 9,
        appointmentId: 50,
        startsAt: LATER_START,
        durationMinutes: 120,
        estimateCents: 30000,
        depositCents: 7500,
      },
    ],
    ...more,
  });
  return h.m;
}
const entries = () => h.m.tables.waitlist_entries;
const appt = () => h.m.tables.appointments.find(a => a.id === 50)!;
const lines = () =>
  (h.m.tables.messages ?? []).filter(x => x.messageType === "system");
const pushes = () =>
  (h.m.tables.notification_outbox ?? []).map(r => JSON.parse(r.payloadJson));

beforeEach(() => {
  h.failCommit = false;
  stripeMock.paymentIntents.retrieve.mockReset();
  stripeMock.paymentIntents.retrieve.mockImplementation(async () => ({
    status: "requires_payment_method",
  }));
  stripeMock.paymentIntents.cancel.mockClear();
});

/** Ben accepted the same offer: his quote for the offered time, with a checkout started. */
const bensQuote = () => ({
  waitlist_entries: [
    offered(1, "ana"),
    offered(2, "ben", { status: "accepted", sessionPlanId: 11 }),
  ],
  sessionPlans: [
    {
      id: 9,
      artistId: "artist",
      clientId: "ana",
      conversationId: 100,
      status: "accepted",
      depositTotalCents: 7500,
    },
    {
      id: 11,
      artistId: "artist",
      clientId: "ben",
      conversationId: 101,
      status: "pending",
      stripeSessionId: "pi_ben",
      depositTotalCents: 7500,
    },
  ],
  sessionPlanItems: [
    {
      id: 90,
      sessionPlanId: 9,
      appointmentId: 50,
      startsAt: LATER_START,
      durationMinutes: 120,
    },
    {
      id: 91,
      sessionPlanId: 11,
      startsAt: OFFERED,
      durationMinutes: 120,
    },
  ],
});

/** A promotion that applies only to sittings in late September 2099. */
const lateSeptember = {
  id: 3,
  artistId: "artist",
  clientId: "ana",
  rulesJson: JSON.stringify({
    name: "September only",
    description: "",
    kind: "discount",
    valueType: "percentage",
    value: 10,
    currency: "AUD",
    eligibility: "new",
    expiresAt: null,
    sittingFrom: "2099-09-20T00:00:00.000Z",
    sittingUntil: "2099-09-30T00:00:00.000Z",
    backgroundImageUrl: "",
  }),
};
afterEach(() => vi.useRealTimers());

describe("waitlist.takeAsMove", () => {
  it("moves her sitting to the offered time and keeps every payment field", async () => {
    world();
    const before = { ...appt() };
    const result = await caller().takeAsMove({ id: 1, appointmentId: 50 });
    expect(result).toEqual({
      moved: true,
      appointmentId: 50,
      startsAt: "2099-09-10T00:00:00.000Z",
    });
    expect(appt()).toMatchObject({
      startTime: OFFERED,
      endTime: "2099-09-10 02:00:00",
      reminderSent: 0,
      status: "confirmed",
    });
    for (const key of [
      "price",
      "depositAmount",
      "depositPaid",
      "depositPaymentId",
      "paymentStatus",
      "totalExpectedAmountCents",
      "totalPaidAmountCents",
      "remainingBalanceCents",
      "sessionPlanId",
    ])
      expect(appt()[key]).toEqual(before[key]);
    expect(h.m.tables.sessionPlanItems[0].startsAt).toBe(OFFERED);
    expect(entries()[0]).toMatchObject({
      status: "accepted",
      movedAppointmentId: 50,
      sessionPlanId: null,
    });
    // no new quote, no second deposit, nothing at Stripe
    expect(h.m.tables.sessionPlans).toHaveLength(1);
    expect(h.m.tables.payment_ledger ?? []).toEqual([]);
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
    // the artist is told, in the thread and by push
    const moved = lines().find(
      l => JSON.parse(l.metadata).type === "waitlist_moved"
    )!;
    expect(moved.content).toMatch(
      /^Ana Reyes took the earlier time; the booking moved/
    );
    expect(moved.content).toContain("Thu 10 Sep, 10:00 am");
    expect(pushes().find(p => p.targetUserId === "artist")).toBeTruthy();
    // locks: artist, then the entry, then the sitting
    expect(h.m.locks.slice(0, 3)).toEqual([
      "users:artist:update",
      "waitlist_entries:1:update",
      "appointments:50:update",
    ]);
  });

  it("lets the rest of the group go back to the waitlist, unpaid, with no refund", async () => {
    world();
    await caller().takeAsMove({ id: 1, appointmentId: 50 });
    expect(entries()[1]).toMatchObject({
      status: "waiting",
      startsAt: null,
      offerGroupId: null,
    });
    expect(
      lines().filter(l => l.conversationId === 101 && l.content === TAKEN_TEXT)
    ).toHaveLength(1);
  });

  it("closes a sibling's unpaid quote for the time and cancels its checkout", async () => {
    world(bensQuote());
    await caller().takeAsMove({ id: 1, appointmentId: 50 });
    expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledWith("pi_ben");
    expect(h.m.tables.sessionPlans.find(p => p.id === 11)!.status).toBe(
      "withdrawn"
    );
    expect(entries()[1]).toMatchObject({
      status: "waiting",
      sessionPlanId: null,
    });
  });

  it("cancels a sibling's checkout only once the move has committed", async () => {
    world(bensQuote());
    h.failCommit = true;
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toThrow(/Deadlock/);
    // the move rolled back, so Ben's quote is still payable and Stripe was never asked to cancel it
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(h.m.tables.sessionPlans.find(p => p.id === 11)!.status).toBe(
      "pending"
    );
    expect(appt().startTime).toBe(LATER_START);
    expect(h.m.log).toEqual([]);
  });

  for (const status of ["succeeded", "processing"])
    it(`refuses while a sibling's payment for the time is ${status}: the first deposit wins`, async () => {
      world(bensQuote());
      stripeMock.paymentIntents.retrieve.mockImplementation(async () => ({
        status,
      }));
      await expect(
        caller().takeAsMove({ id: 1, appointmentId: 50 })
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: SOMEONE_PAYING_MESSAGE,
      });
      expect(stripeMock.paymentIntents.retrieve).toHaveBeenCalledWith("pi_ben");
      expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
      expect(h.m.log).toEqual([]);
      expect(appt().startTime).toBe(LATER_START);
      expect(entries()[0].status).toBe("offered");
      expect(h.m.tables.sessionPlans.find(p => p.id === 11)!.status).toBe(
        "pending"
      );
    });

  it("refuses calmly when Stripe cannot say whether a sibling is paying", async () => {
    world(bensQuote());
    stripeMock.paymentIntents.retrieve.mockImplementation(async () => {
      throw Object.assign(new Error("Stripe is down"), { code: "api_error" });
    });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: MOVE_WORDS.unchecked,
    });
    expect(h.m.log).toEqual([]);
  });

  it("passes over a checkout Stripe no longer has", async () => {
    world(bensQuote());
    stripeMock.paymentIntents.retrieve.mockImplementation(async () => {
      throw Object.assign(new Error("No such payment_intent"), {
        code: "resource_missing",
      });
    });
    await caller().takeAsMove({ id: 1, appointmentId: 50 });
    expect(appt().startTime).toBe(OFFERED);
  });

  it("writes the move to the sitting's history", async () => {
    world();
    await caller().takeAsMove({ id: 1, appointmentId: 50 });
    const [log] = h.m.tables.appointment_logs;
    expect(log).toMatchObject({
      appointmentId: 50,
      action: "rescheduled",
      performedBy: "ana",
    });
    expect(JSON.parse(log.oldValue).startTime).toBe(LATER_START);
    expect(JSON.parse(log.newValue)).toMatchObject({
      startTime: OFFERED,
      endTime: "2099-09-10 02:00:00",
      depositPaymentId: "pi_paid",
    });
  });

  it("closes a move request waiting on the sitting", async () => {
    world({
      reschedule_requests: [
        {
          id: 4,
          appointmentId: 50,
          artistId: "artist",
          clientId: "ana",
          conversationId: 100,
          initiator: "client",
          status: "pending",
          startsAt: "2099-09-17 00:00:00",
          endsAt: "2099-09-17 02:00:00",
          expiresAt: "2099-09-15 00:00:00",
        },
      ],
    });
    await caller().takeAsMove({ id: 1, appointmentId: 50 });
    expect(h.m.tables.reschedule_requests[0].status).toBe("withdrawn");
  });

  it("is idempotent: a retry after success changes nothing", async () => {
    world();
    const first = await caller().takeAsMove({ id: 1, appointmentId: 50 });
    const written = h.m.log.length;
    const again = await caller().takeAsMove({ id: 1, appointmentId: 50 });
    expect(again).toEqual(first);
    expect(h.m.log.length).toBe(written);
  });

  it("refuses a sitting of a different length, before writing", async () => {
    world({ appointments: [sitting({ endTime: "2099-09-24 03:00:00" })] });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: MOVE_WORDS.differentLength,
    });
    expect(h.m.log).toEqual([]);
  });

  it("refuses another client's sitting, and someone else's offer", async () => {
    world({ appointments: [sitting({ clientId: "ben" })] });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    world();
    await expect(
      caller("ben").takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.m.log).toEqual([]);
  });

  it("refuses a sitting with another artist", async () => {
    world({ appointments: [sitting({ artistId: "other-artist" })] });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("refuses a sitting priced under a promotion that does not allow the new day", async () => {
    world({
      offer_applications: [
        {
          id: 1,
          offerId: 3,
          planId: 9,
          status: "redeemed",
          originalJson: "{}",
          quoteJson: "{}",
          createdAt: "2099-01-01 00:00:00",
        },
      ],
      client_offers: [lateSeptember],
    });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: MOVE_WORDS.promotion,
    });
    expect(h.m.log).toEqual([]);
  });

  it("refuses a sitting whose balance was paid with a promotion that does not allow the new day", async () => {
    world({
      offer_balance_checkouts: [
        {
          id: 7,
          bookingId: 50,
          offerId: 3,
          clientId: "ana",
          artistId: "artist",
          quoteJson: "{}",
          originalJson: "{}",
          paymentId: "pi_balance",
          status: "paid",
          createdAt: "2099-09-01 00:00:00",
        },
      ],
      client_offers: [lateSeptember],
    });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: MOVE_WORDS.promotion,
    });
    expect(h.m.log).toEqual([]);
    expect(appt().startTime).toBe(LATER_START);
  });

  it("refuses while a discounted balance checkout is open on the sitting", async () => {
    world({
      offer_balance_checkouts: [
        {
          id: 8,
          bookingId: 50,
          offerId: 4,
          clientId: "ana",
          artistId: "artist",
          quoteJson: "{}",
          originalJson: "{}",
          paymentId: "pi_balance",
          status: "reserved",
          createdAt: "2099-09-01 00:00:00",
        },
      ],
      // a promotion with no dates: only the open checkout refuses
      client_offers: [
        {
          ...lateSeptember,
          id: 4,
          rulesJson: JSON.stringify({
            ...JSON.parse(lateSeptember.rulesJson),
            sittingFrom: null,
            sittingUntil: null,
          }),
        },
      ],
    });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: MOVE_WORDS.promotion,
    });
    expect(h.m.log).toEqual([]);
  });

  it("moves a sitting whose balance checkout without a promotion is open", async () => {
    world({
      offer_balance_checkouts: [
        {
          id: 9,
          bookingId: 50,
          offerId: null,
          clientId: "ana",
          artistId: "artist",
          quoteJson: "{}",
          originalJson: "{}",
          paymentId: "pi_balance",
          status: "reserved",
          createdAt: "2099-09-01 00:00:00",
        },
      ],
    });
    await caller().takeAsMove({ id: 1, appointmentId: 50 });
    expect(appt().startTime).toBe(OFFERED);
  });

  it("takes the artist lock before reading anything in its transaction", async () => {
    world();
    const reads: string[] = [];
    const real = h.m.db.transaction.bind(h.m.db);
    h.m.db.transaction = (work: (tx: any) => Promise<unknown>) =>
      real((tx: any) =>
        work(
          new Proxy(tx, {
            get(target, key) {
              if (key === "select" || key === "query")
                reads.push(`${String(key)}:${h.m.locks.length}`);
              return target[key];
            },
          })
        )
      );
    await caller().takeAsMove({ id: 1, appointmentId: 50 });
    // the first statement of the transaction is the artist's users row, FOR UPDATE: the read after
    // it already finds the lock taken
    expect(reads.slice(0, 2)).toEqual(["select:0", "select:1"]);
    expect(h.m.locks[0]).toBe("users:artist:update");
  });

  it("refuses a time held for a move request or another quote", async () => {
    world({
      reschedule_requests: [
        {
          id: 5,
          appointmentId: 77,
          artistId: "artist",
          clientId: "zed",
          status: "pending",
          startsAt: OFFERED,
          endsAt: "2099-09-10 01:00:00",
          expiresAt: OPEN_UNTIL,
        },
      ],
    });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({ code: "CONFLICT", message: MOVE_WORDS.taken });
    expect(h.m.log).toEqual([]);
  });

  /** 9 to 11 pm on the same Thursday: after the artist closes at 8 pm. */
  const LATE = "2099-09-10T11:00:00.000Z";
  const LATE_KEY = `${LATE}/2099-09-10T13:00:00.000Z`;
  const waiting = () =>
    offered(1, "ana", {
      status: "waiting",
      startsAt: null,
      durationMinutes: null,
      expiresAt: null,
      offerGroupId: null,
    });
  const lateTerms = {
    startsAt: LATE,
    durationMinutes: 120,
    estimateCents: 30000,
    depositCents: 7500,
    expiresInHours: 24,
    confirmedOutsideHours: [LATE_KEY],
  };

  it("moves into an outside-hours time the artist confirmed when offering it", async () => {
    world({ waitlist_entries: [waiting()] });
    await caller("artist", "artist").offer({ id: 1, ...lateTerms });
    await caller().takeAsMove({ id: 1, appointmentId: 50 });
    expect(appt()).toMatchObject({
      startTime: "2099-09-10 11:00:00",
      endTime: "2099-09-10 13:00:00",
      totalPaidAmountCents: 7500,
    });
  });

  it("moves into a last-minute time the artist confirmed outside their hours", async () => {
    world({ waitlist_entries: [] });
    await caller("artist", "artist").offerSlot({
      ...lateTerms,
      listEstimateCents: 30000,
      audience: {},
    });
    const id = entries().find(e => e.clientId === "ana")!.id;
    await caller().takeAsMove({ id, appointmentId: 50 });
    expect(appt().startTime).toBe("2099-09-10 11:00:00");
  });

  it("still refuses a confirmed outside-hours time something else has taken", async () => {
    world({ waitlist_entries: [waiting()] });
    await caller("artist", "artist").offer({ id: 1, ...lateTerms });
    h.m.tables.appointments.push(
      sitting({
        id: 60,
        clientId: "ben",
        startTime: "2099-09-10 12:00:00",
        endTime: "2099-09-10 14:00:00",
      })
    );
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({ code: "CONFLICT", message: MOVE_WORDS.taken });
    expect(appt().startTime).toBe(LATER_START);
  });

  it("does not take a confirmation for one time as one for another", async () => {
    world({ waitlist_entries: [waiting()] });
    await caller("artist", "artist").offer({ id: 1, ...lateTerms });
    // the offer now names another time than the one the artist confirmed
    entries()[0].startsAt = "2099-09-10 11:30:00";
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({ message: OUTSIDE_ARTIST_HOURS });
  });

  it("refuses a time the artist's hours no longer cover and they never confirmed", async () => {
    world({ waitlist_entries: [waiting()] });
    await caller("artist", "artist").offer({
      id: 1,
      ...lateTerms,
      startsAt: "2099-09-10T00:00:00.000Z",
      confirmedOutsideHours: undefined,
    });
    h.m.tables.artistSettings[0].workSchedule = JSON.stringify({
      thursday: { enabled: false },
    });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({ message: OUTSIDE_ARTIST_HOURS });
  });

  it("refuses a time outside the artist's hours that they never confirmed", async () => {
    world({
      waitlist_entries: [
        offered(1, "ana", { startsAt: "2099-09-10 11:00:00" }),
      ],
    });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: OUTSIDE_ARTIST_HOURS,
    });
  });

  it("refuses an offer that closed, a sitting not booked, and one sooner than the offer", async () => {
    world({
      waitlist_entries: [
        offered(1, "ana", { expiresAt: "2000-01-01 00:00:00" }),
      ],
    });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    world({ appointments: [sitting({ status: "pending" })] });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: MOVE_WORDS.notBooked,
    });
    world({
      appointments: [
        sitting({
          startTime: "2099-09-03 00:00:00",
          endTime: "2099-09-03 02:00:00",
        }),
      ],
    });
    await expect(
      caller().takeAsMove({ id: 1, appointmentId: 50 })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: MOVE_WORDS.notLater,
    });
    expect(h.m.log).toEqual([]);
  });

  it("tells a client their time is kept only when no one else could take it", async () => {
    const mine = async () => {
      const [row] = await caller().list();
      return [row.sharedOffer, row.keptUntil];
    };
    // sent to Ben as well
    world();
    expect(await mine()).toEqual([true, null]);
    // hers alone, until the offer closes
    world({ waitlist_entries: [offered(1, "ana")] });
    expect(await mine()).toEqual([false, "2099-09-09T12:00:00.000Z"]);
    // another client's unpaid quote for the same time could still be paid first
    const quoted = bensQuote();
    world({ ...quoted, waitlist_entries: [offered(1, "ana")] });
    expect(await mine()).toEqual([false, null]);
    // she accepted: kept until her quote lapses, not until the offer would have closed
    world({
      waitlist_entries: [
        offered(1, "ana", { status: "accepted", sessionPlanId: 12 }),
      ],
      sessionPlans: [
        {
          id: 12,
          artistId: "artist",
          clientId: "ana",
          conversationId: 100,
          status: "pending",
          depositTotalCents: 7500,
          expiresAt: "2099-09-09 12:20:00",
        },
      ],
      sessionPlanItems: [
        { id: 92, sessionPlanId: 12, startsAt: OFFERED, durationMinutes: 120 },
      ],
    });
    expect(await mine()).toEqual([false, "2099-09-09T12:20:00.000Z"]);
  });

  it("refuses a second sibling once the first has moved into the time", async () => {
    world({
      appointments: [
        sitting(),
        sitting({
          id: 51,
          clientId: "ben",
          conversationId: 101,
          sessionPlanId: null,
        }),
      ],
    });
    await caller().takeAsMove({ id: 1, appointmentId: 50 });
    await expect(
      caller("ben").takeAsMove({ id: 2, appointmentId: 51 })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.m.tables.appointments.find(a => a.id === 51)!.startTime).toBe(
      LATER_START
    );
  });
});
