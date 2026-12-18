// @vitest-environment node
/* A client asks to move a confirmed sitting; the artist agrees or declines; the client can withdraw.
   Runs the real router and services on an in-memory MySQL stand-in with real row locks
   (whereTestKit.fakeDatabase), so races are raced the way the database would order them. Busy time,
   free starts and the open-checkout check are stood in for: their SQL is not something the stand-in
   reads. By default the stand-in freeStarts offers exactly the start asked about. */
import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "../services/whereTestKit";

const m = vi.hoisted(() => ({
  fake: null as unknown as FakeDatabase,
  scope: null as unknown as AsyncLocalStorage<any>,
  busy: vi.fn(),
  free: vi.fn(),
  checkout: vi.fn(),
  overlap: vi.fn(),
  update: vi.fn(),
}));
const handle = () => m.scope.getStore() ?? m.fake.db;
vi.mock("../services/core", () => ({
  getDb: async () => handle(),
  withDatabaseTransaction: (work: (tx: unknown) => Promise<unknown>) =>
    m.scope.getStore()
      ? work(m.scope.getStore())
      : m.fake.transaction(tx => m.scope.run(tx, () => work(tx))),
}));
vi.mock("../services/busyTime", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/busyTime")>()),
  firstBusyConflict: m.busy,
  freeStarts: m.free,
}));
vi.mock("../services/moveCheckoutGuard", () => ({
  checkoutOverlaps: m.checkout,
}));
vi.mock("../services/appointmentService", () => ({
  checkAppointmentOverlap: m.overlap,
  updateAppointment: async (id: number, updates: any, by: string) => {
    m.update(id, updates, by);
    await handle()
      .update(schema.appointments)
      .set({
        startTime: updates.startTime.slice(0, 19).replace("T", " "),
        endTime: updates.endTime.slice(0, 19).replace("T", " "),
      })
      .where(eq(schema.appointments.id, id));
    return { id };
  },
}));
vi.mock("../services/conversationService", () => ({ createMessage: vi.fn() }));
m.scope = new AsyncLocalStorage();

import { TRPCError } from "@trpc/server";
import { reschedulesRouter } from "./reschedules";
import {
  ARTIST_PROPOSAL_PENDING,
  ASK_BLOCKED,
  ASK_LIMIT,
  BALANCE_CHECKOUT_OPEN,
  NOT_CONFIRMED,
  NO_HOURS,
  OFFER_DATE_REFUSED,
  OWN_REQUEST_PENDING,
  SITTING_STARTED,
  TIME_TAKEN,
  TOO_FAR,
  noticeRefusal,
} from "../services/clientMoveRequests";
import { OUTSIDE_ARTIST_HOURS } from "../services/businessHoursGuard";

/* Monday 4 Jan 2027, 10:00 am in Brisbane (UTC+10, no daylight saving). */
const NOW = new Date("2027-01-04T00:00:00Z");
const H = 3600000;
const caller = (id: string) =>
  reschedulesRouter.createCaller({
    user: { id, role: id === "artist" ? "artist" : "client" },
    req: {},
    res: {},
  } as any);
const week = ["monday", "tuesday", "wednesday", "thursday", "friday"];
const hours = JSON.stringify(
  Object.fromEntries(
    week.map(d => [
      d,
      { enabled: true, start: "09:00", end: "17:00", type: "work" },
    ])
  )
);

/* Sitting 41: Tue 12 Jan, 10:00 am to 12:00 pm Brisbane, paid A$200 of A$800. */
function world(over: { sitting?: object; settings?: object } = {}) {
  return fakeDatabase(
    {
      users: [
        { id: "artist", name: "Mia Rossi" },
        { id: "client", name: "Sam Carter" },
        { id: "other", name: "Noor Haddad" },
      ],
      appointments: [
        {
          id: 41,
          artistId: "artist",
          clientId: "client",
          conversationId: 9,
          sessionPlanId: null,
          sessionIndex: 2,
          status: "confirmed",
          timeZone: "Australia/Brisbane",
          startTime: "2027-01-12 00:00:00",
          endTime: "2027-01-12 02:00:00",
          totalExpectedAmountCents: 80000,
          totalPaidAmountCents: 20000,
          ...over.sitting,
        },
      ],
      artistSettings: [
        {
          id: 1,
          userId: "artist",
          timeZone: "Australia/Brisbane",
          workSchedule: hours,
          rescheduleNoticePeriodHours: 72,
          ...over.settings,
        },
      ],
      sessionPlanItems: [
        {
          id: 77,
          sessionPlanId: 5,
          appointmentId: 41,
          startsAt: "2027-01-12 00:00:00",
          durationMinutes: 120,
        },
      ],
      reschedule_requests: [],
      offer_applications: [],
      client_offers: [],
      messages: [],
      conversations: [{ id: 9 }],
      notification_outbox: [],
      user_blocks: [],
    },
    schema
  );
}
const rows = (table: string) => m.fake.tables[table] ?? [];
const requests = () => rows("reschedule_requests");
const pushes = () =>
  rows("notification_outbox").map(r => JSON.parse(r.payloadJson));
/** Wed 13 Jan, 10:00 am Brisbane. */
const WED_10 = "2027-01-13T00:00:00.000Z";
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("expected a refusal");
    },
    (e: TRPCError) => e
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  m.fake = world();
  m.busy.mockReset().mockResolvedValue(null);
  m.free
    .mockReset()
    .mockImplementation(async (_db: unknown, _artist: string, o: any) => ({
      timeZone: "Australia/Brisbane",
      slots: [{ start: o.from, end: new Date(+o.from + o.minutes * 60000) }],
      busy: [],
    }));
  m.checkout.mockReset().mockResolvedValue(false);
  m.overlap.mockReset().mockResolvedValue(false);
  m.update.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("reschedules.ask", () => {
  it("holds the asked-for time for the artist's answer and moves nothing", async () => {
    const out = await caller("client").ask({
      appointmentId: 41,
      startsAt: WED_10,
    });
    expect(out).toMatchObject({ status: "pending" });
    expect(out.expiresAt).toBe(new Date(+NOW + 24 * H).toISOString());
    const [r] = requests();
    expect(r).toMatchObject({
      id: out.requestId,
      initiator: "client",
      status: "pending",
      artistId: "artist",
      clientId: "client",
      conversationId: 9,
      startsAt: "2027-01-13 00:00:00",
      endsAt: "2027-01-13 02:00:00",
    });
    expect(JSON.parse(r.termsJson)).toMatchObject({
      kind: "client_ask",
      oldStart: "2027-01-12 00:00:00",
      newStart: WED_10,
      newEnd: "2027-01-13T02:00:00.000Z",
      timeZone: "Australia/Brisbane",
      sessionIndex: 2,
      itemId: 77,
      oldEstimateCents: 80000,
      estimateCents: 80000,
      paidCents: 20000,
      removedDiscountCents: 0,
    });
    // the sitting itself is untouched
    expect(rows("appointments")[0].startTime).toBe("2027-01-12 00:00:00");
    expect(m.update).not.toHaveBeenCalled();
    const [line] = rows("messages");
    expect(JSON.parse(line.metadata)).toEqual({
      type: "reschedule_request",
      requestId: out.requestId,
      initiator: "client",
    });
    expect(line.content).toContain("Sam asked to move sitting 2");
    expect(pushes()).toEqual([
      expect.objectContaining({ targetUserId: "artist", url: "/chat/9" }),
    ]);
    // busy time judged without the sitting's own time; the artist then the sitting are locked
    expect(m.busy).toHaveBeenCalledWith(
      expect.anything(),
      "artist",
      new Date(WED_10),
      new Date("2027-01-13T02:00:00.000Z"),
      expect.objectContaining({ excludeAppointmentId: 41 })
    );
    expect(m.fake.locks).toEqual(["users:update", "appointments:update"]);
  });

  it("caps the hold at the asked-for start", async () => {
    m.fake = world({
      sitting: {
        startTime: "2027-01-08 00:00:00",
        endTime: "2027-01-08 02:00:00",
      },
    });
    // Mon 4 Jan, 3:00 pm Brisbane: five hours away, so the hold ends when it starts
    const out = await caller("client").ask({
      appointmentId: 41,
      startsAt: "2027-01-04T05:00:00.000Z",
    });
    expect(out.expiresAt).toBe("2027-01-04T05:00:00.000Z");
  });

  it("refuses inside the artist's notice, with their number of hours", async () => {
    m.fake = world({
      sitting: {
        startTime: "2027-01-06 00:00:00",
        endTime: "2027-01-06 02:00:00",
      },
    });
    const e = await refusal(
      caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
    );
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toBe(noticeRefusal(72));
    expect(e.message).toBe(
      "Your sitting is less than 72 hours away, so it can no longer be moved here. Message your artist instead."
    );
    // a shorter notice of the artist's own lets the same ask through
    m.fake = world({
      sitting: {
        startTime: "2027-01-06 00:00:00",
        endTime: "2027-01-06 02:00:00",
      },
      settings: { rescheduleNoticePeriodHours: 24 },
    });
    await caller("client").ask({ appointmentId: 41, startsAt: WED_10 });
    expect(requests()).toHaveLength(1);
  });

  it("reads an unset notice as 72 hours", async () => {
    m.fake = world({
      sitting: {
        startTime: "2027-01-06 12:00:00",
        endTime: "2027-01-06 14:00:00",
      },
      settings: { rescheduleNoticePeriodHours: null },
    });
    const e = await refusal(
      caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
    );
    expect(e.message).toBe(noticeRefusal(72));
  });

  it("judges hours on the artist's clock, whatever zone the client sends", async () => {
    // 10:00 am in Los Angeles is 4:00 am Thursday in Brisbane
    const e = await refusal(
      caller("client").ask({
        appointmentId: 41,
        startsAt: "2027-01-13T10:00:00-08:00",
      })
    );
    expect(e.message).toBe(OUTSIDE_ARTIST_HOURS);
    // 6:00 pm Brisbane, sent as UTC
    const late = await refusal(
      caller("client").ask({
        appointmentId: 41,
        startsAt: "2027-01-13T08:00:00Z",
      })
    );
    expect(late.message).toBe(OUTSIDE_ARTIST_HOURS);
    // a time with no zone at all is not accepted
    await expect(
      caller("client").ask({
        appointmentId: 41,
        startsAt: "2027-01-13T10:00:00",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // the same instant written with Brisbane's offset is fine
    await caller("client").ask({
      appointmentId: 41,
      startsAt: "2027-01-13T10:00:00+10:00",
    });
    expect(requests()).toHaveLength(1);
    expect(requests()[0].startsAt).toBe("2027-01-13 00:00:00");
  });

  it("refuses a time held for another client's quote without saying whose", async () => {
    m.busy.mockResolvedValue({
      kind: "quote",
      start: new Date(WED_10),
      end: new Date(+new Date(WED_10) + 2 * H),
      clientName: "Noor Haddad",
    });
    const e = await refusal(
      caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
    );
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toBe(TIME_TAKEN);
    expect(e.message).not.toMatch(/quote|Noor/);
    expect(requests()).toHaveLength(0);
    expect(rows("messages")).toHaveLength(0);
  });

  it("refuses a time another client is checking out for", async () => {
    m.checkout.mockResolvedValue(true);
    const e = await refusal(
      caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
    );
    expect(e.message).toBe(TIME_TAKEN);
    expect(requests()).toHaveLength(0);
  });

  it("treats the same ask twice as one, and refuses a second time while one waits", async () => {
    const a = await caller("client").ask({
      appointmentId: 41,
      startsAt: WED_10,
    });
    const b = await caller("client").ask({
      appointmentId: 41,
      startsAt: WED_10,
    });
    expect(b.requestId).toBe(a.requestId);
    expect(requests()).toHaveLength(1);
    expect(rows("messages")).toHaveLength(1);
    expect(pushes()).toHaveLength(1);
    const e = await refusal(
      caller("client").ask({
        appointmentId: 41,
        startsAt: "2027-01-14T00:00:00Z",
      })
    );
    expect(e.message).toBe(OWN_REQUEST_PENDING);
  });

  it("asks the client to answer the artist's proposal first", async () => {
    m.fake.tables.reschedule_requests.push({
      id: 3,
      appointmentId: 41,
      artistId: "artist",
      clientId: "client",
      conversationId: 9,
      status: "pending",
      initiator: "artist",
      startsAt: "2027-01-15 00:00:00",
      endsAt: "2027-01-15 02:00:00",
      expiresAt: "2027-01-05 00:00:00",
      termsJson: "{}",
    });
    const e = await refusal(
      caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
    );
    expect(e.message).toBe(ARTIST_PROPOSAL_PENDING);
  });

  it("lets two asks raced together make one request", async () => {
    const results = await Promise.allSettled([
      caller("client").ask({ appointmentId: 41, startsAt: WED_10 }),
      caller("client").ask({
        appointmentId: 41,
        startsAt: "2027-01-14T00:00:00Z",
      }),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find(r => r.status === "rejected") as
      | PromiseRejectedResult
      | undefined;
    expect(lost?.reason.message).toBe(OWN_REQUEST_PENDING);
    expect(requests()).toHaveLength(1);
    expect(rows("messages")).toHaveLength(1);
  });

  it("refuses a sitting that is not confirmed", async () => {
    m.fake = world({ sitting: { status: "pending" } });
    const e = await refusal(
      caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
    );
    expect(e.message).toBe(NOT_CONFIRMED);
  });

  it("refuses the sitting's own time and anything within the hour", async () => {
    const same = await refusal(
      caller("client").ask({
        appointmentId: 41,
        startsAt: "2027-01-12T00:00:00Z",
      })
    );
    expect(same.code).toBe("CONFLICT");
    const soon = await refusal(
      caller("client").ask({
        appointmentId: 41,
        startsAt: new Date(+NOW + 30 * 60000).toISOString(),
      })
    );
    expect(soon.message).toMatch(/at least an hour/);
    expect(requests()).toHaveLength(0);
  });

  it("refuses a promotion-bound sitting when the offer's dates rule out the new date", async () => {
    m.fake = world({ sitting: { sessionPlanId: 5 } });
    m.fake.tables.offer_applications.push({
      id: 6,
      offerId: 8,
      planId: 5,
      status: "redeemed",
    });
    m.fake.tables.client_offers.push({
      id: 8,
      rulesJson: JSON.stringify({
        name: "January flash",
        kind: "discount",
        valueType: "percentage",
        value: 10,
        currency: "AUD",
        expiresAt: null,
        sittingFrom: "2027-01-01T00:00:00.000Z",
        sittingUntil: "2027-01-12T23:59:00.000Z",
      }),
    });
    const e = await refusal(
      caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
    );
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toBe(OFFER_DATE_REFUSED);
    // inside the offer's dates the ask goes through
    await caller("client").ask({
      appointmentId: 41,
      startsAt: "2027-01-11T00:00:00Z",
    });
    expect(requests()).toHaveLength(1);
  });

  it("refuses an artist with no working hours, and holds nothing", async () => {
    for (const workSchedule of [
      null,
      "{}",
      "not json",
      JSON.stringify({
        monday: { enabled: false, start: "09:00", end: "17:00" },
      }),
    ]) {
      m.fake = world({ settings: { workSchedule } });
      const e = await refusal(
        caller("client").ask({
          appointmentId: 41,
          // Sun 17 Jan, 3:00 am Brisbane
          startsAt: "2027-01-16T17:00:00Z",
        })
      );
      expect(e.code).toBe("CONFLICT");
      expect(e.message).toBe(NO_HOURS);
      expect(requests()).toHaveLength(0);
      expect(pushes()).toHaveLength(0);
    }
    // nor with no settings row at all
    m.fake = world();
    m.fake.tables.artistSettings = [];
    const e = await refusal(
      caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
    );
    expect(e.message).toBe(NO_HOURS);
  });

  it("refuses a start freeStarts would not offer: a break, or off the start grid", async () => {
    // inside the artist's hours and free of bookings, but freeStarts offers nothing then
    m.free.mockResolvedValue({
      timeZone: "Australia/Brisbane",
      slots: [],
      busy: [],
    });
    const e = await refusal(
      caller("client").ask({
        appointmentId: 41,
        // Wed 13 Jan, 12:07 pm Brisbane
        startsAt: "2027-01-13T02:07:00Z",
      })
    );
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toBe(TIME_TAKEN);
    expect(requests()).toHaveLength(0);
    // asked about the one start, on the artist's own rules, without the sitting's own time
    expect(m.free).toHaveBeenCalledWith(
      expect.anything(),
      "artist",
      expect.objectContaining({
        from: new Date("2027-01-13T02:07:00Z"),
        to: new Date("2027-01-13T02:08:00Z"),
        minutes: 120,
        leadMinutes: 60,
        includeExternal: false,
        exclude: { excludeAppointmentId: 41 },
      })
    );
    // a neighbouring start it does offer is not the one asked for
    m.free.mockResolvedValue({
      timeZone: "Australia/Brisbane",
      slots: [{ start: new Date("2027-01-13T02:00:00Z"), end: new Date() }],
      busy: [],
    });
    expect(
      (
        await refusal(
          caller("client").ask({
            appointmentId: 41,
            startsAt: "2027-01-13T02:07:00Z",
          })
        )
      ).message
    ).toBe(TIME_TAKEN);
    // and an artist whose hours freeStarts cannot read is told calmly
    m.free.mockRejectedValue(
      new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Set your working hours first",
      })
    );
    expect(
      (
        await refusal(
          caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
        )
      ).message
    ).toBe(NO_HOURS);
  });

  it("refuses a time on the artist's connected calendar, read before any lock", async () => {
    const locksAtRead: number[] = [];
    m.busy.mockImplementation(
      async (_db: unknown, _a: string, _s: Date, _e: Date, o: any) => {
        if (o?.kinds?.includes("external")) {
          locksAtRead.push(m.fake.locks.length);
          return o.includeExternal
            ? { kind: "external", start: new Date(WED_10), end: new Date() }
            : null;
        }
        return null;
      }
    );
    const e = await refusal(
      caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
    );
    expect(e.message).toBe(TIME_TAKEN);
    expect(locksAtRead).toEqual([0]);
    expect(m.busy).toHaveBeenCalledWith(
      expect.anything(),
      "artist",
      new Date(WED_10),
      new Date("2027-01-13T02:00:00.000Z"),
      { kinds: ["external"], includeExternal: true }
    );
    expect(requests()).toHaveLength(0);
  });

  it("refuses a time more than eight weeks out", async () => {
    // two years away
    const far = await refusal(
      caller("client").ask({
        appointmentId: 41,
        startsAt: "2029-01-10T00:00:00Z",
      })
    );
    expect(far.code).toBe("CONFLICT");
    expect(far.message).toBe(TOO_FAR);
    // the last start freeStarts can offer is still fine: Wed 1 Mar, 10:00 am Brisbane
    await caller("client").ask({
      appointmentId: 41,
      startsAt: "2027-03-01T00:00:00Z",
    });
    expect(requests()).toHaveLength(1);
  });

  it("refuses a sitting that has begun when the artist asks for no notice", async () => {
    m.fake = world({
      sitting: {
        startTime: "2027-01-04 00:00:00",
        endTime: "2027-01-04 02:00:00",
      },
      settings: { rescheduleNoticePeriodHours: 0 },
    });
    expect(
      (
        await refusal(
          caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
        )
      ).message
    ).toBe(SITTING_STARTED);
  });

  it("refuses a blocked pair without saying who blocked whom, and writes nothing", async () => {
    for (const block of [
      { blockerId: "artist", blockedId: "client" },
      { blockerId: "client", blockedId: "artist" },
    ]) {
      m.fake = world();
      m.fake.tables.user_blocks.push(block);
      const e = await refusal(
        caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
      );
      expect(e.code).toBe("CONFLICT");
      expect(e.message).toBe(ASK_BLOCKED);
      expect(requests()).toHaveLength(0);
      expect(rows("messages")).toHaveLength(0);
      expect(pushes()).toHaveLength(0);
    }
  });

  it("limits asking again: three asks a day, and an hour's pause after a decline", async () => {
    const times = [WED_10, "2027-01-14T00:00:00Z", "2027-01-15T00:00:00Z"];
    for (const startsAt of times) {
      const { requestId: id } = await caller("client").ask({
        appointmentId: 41,
        startsAt,
      });
      await caller("client").resolve({ id, action: "withdraw" });
    }
    const e = await refusal(
      caller("client").ask({
        appointmentId: 41,
        startsAt: "2027-01-13T02:00:00Z",
      })
    );
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toBe(ASK_LIMIT);
    expect(requests()).toHaveLength(3);
    // a day on, the client may ask again
    vi.setSystemTime(new Date(+NOW + 24 * H + 60000));
    const { requestId: id } = await caller("client").ask({
      appointmentId: 41,
      startsAt: WED_10,
    });
    // the artist declines: no new ask for an hour, so the slot is not held again at once
    await caller("artist").resolve({ id, action: "decline" });
    expect(
      (
        await refusal(
          caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
        )
      ).message
    ).toBe(ASK_LIMIT);
    expect(
      (await caller("client").freeStarts({ appointmentId: 41 })).reason
    ).toBe(ASK_LIMIT);
    vi.setSystemTime(new Date(+NOW + 25 * H + 2 * 60000));
    await caller("client").ask({ appointmentId: 41, startsAt: WED_10 });
    expect(requests()).toHaveLength(5);
  });

  it("refuses a date a discount used on the balance rules out, paid or still open", async () => {
    m.fake.tables.client_offers.push({
      id: 8,
      rulesJson: JSON.stringify({
        name: "January flash",
        kind: "discount",
        valueType: "percentage",
        value: 10,
        currency: "AUD",
        expiresAt: null,
        sittingFrom: "2027-01-01T00:00:00.000Z",
        sittingUntil: "2027-01-31T13:59:00.000Z",
      }),
    });
    // the balance was paid with a January-only discount; the plan carries no application
    m.fake.tables.offer_balance_checkouts = [
      { id: 4, bookingId: 41, offerId: 8, status: "paid" },
      { id: 5, bookingId: 99, offerId: null, status: "reserved" },
    ];
    const march = await refusal(
      caller("client").ask({
        appointmentId: 41,
        startsAt: "2027-02-03T00:00:00Z",
      })
    );
    expect(march.code).toBe("CONFLICT");
    expect(march.message).toBe(OFFER_DATE_REFUSED);
    expect(requests()).toHaveLength(0);
    // within the offer's dates the move is fine
    await caller("client").ask({ appointmentId: 41, startsAt: WED_10 });
    expect(requests()).toHaveLength(1);
  });

  it("refuses any move while a discounted balance checkout is open", async () => {
    m.fake.tables.offer_balance_checkouts = [
      { id: 4, bookingId: 41, offerId: 8, status: "reserved" },
    ];
    const e = await refusal(
      caller("client").ask({ appointmentId: 41, startsAt: WED_10 })
    );
    expect(e.message).toBe(BALANCE_CHECKOUT_OPEN);
    expect(requests()).toHaveLength(0);
    // a balance checkout with no offer has no dates to keep
    m.fake.tables.offer_balance_checkouts[0].offerId = null;
    await caller("client").ask({ appointmentId: 41, startsAt: WED_10 });
    expect(requests()).toHaveLength(1);
  });

  it("does not let the artist, or anyone else, ask", async () => {
    for (const who of ["artist", "other"])
      await expect(
        caller(who).ask({ appointmentId: 41, startsAt: WED_10 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller("client").ask({ appointmentId: 999, startsAt: WED_10 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(requests()).toHaveLength(0);
  });
});

describe("answering a client's ask", () => {
  const ask = async () =>
    (await caller("client").ask({ appointmentId: 41, startsAt: WED_10 }))
      .requestId;

  it("artist agreeing moves the sitting and its plan item, and tells the client", async () => {
    const id = await ask();
    expect(await caller("artist").resolve({ id, action: "accept" })).toEqual({
      status: "accepted",
    });
    expect(m.update).toHaveBeenCalledOnce();
    expect(m.update).toHaveBeenCalledWith(
      41,
      {
        startTime: WED_10,
        endTime: "2027-01-13T02:00:00.000Z",
      },
      "artist"
    );
    expect(rows("appointments")[0]).toMatchObject({
      startTime: "2027-01-13 00:00:00",
      totalExpectedAmountCents: 80000,
      totalPaidAmountCents: 20000,
    });
    expect(rows("sessionPlanItems")[0].startsAt).toBe("2027-01-13 00:00:00");
    expect(requests()[0].status).toBe("accepted");
    const last = rows("messages").at(-1)!;
    expect(last.content).toMatch(/^Move agreed\. Sitting 2 is now Wed 13 Jan/);
    expect(pushes().at(-1)).toMatchObject({ targetUserId: "client" });
    // a second tap changes nothing and tells no one again
    const before = rows("messages").length;
    expect(await caller("artist").resolve({ id, action: "accept" })).toEqual({
      status: "accepted",
    });
    expect(m.update).toHaveBeenCalledOnce();
    expect(rows("messages")).toHaveLength(before);
  });

  it("artist declining keeps the sitting as it is", async () => {
    const id = await ask();
    expect(await caller("artist").resolve({ id, action: "decline" })).toEqual({
      status: "declined",
    });
    expect(m.update).not.toHaveBeenCalled();
    expect(rows("appointments")[0].startTime).toBe("2027-01-12 00:00:00");
    expect(requests()[0].status).toBe("declined");
    expect(pushes().at(-1)).toMatchObject({ targetUserId: "client" });
  });

  it("client withdrawing keeps the sitting and tells the artist", async () => {
    const id = await ask();
    expect(await caller("client").resolve({ id, action: "withdraw" })).toEqual({
      status: "withdrawn",
    });
    expect(m.update).not.toHaveBeenCalled();
    expect(requests()[0].status).toBe("withdrawn");
    expect(pushes().at(-1)).toMatchObject({ targetUserId: "artist" });
    // and may ask again
    await caller("client").ask({
      appointmentId: 41,
      startsAt: "2027-01-14T00:00:00Z",
    });
    expect(requests()).toHaveLength(2);
  });

  it("the client cannot agree to their own ask, nor the artist withdraw it", async () => {
    const id = await ask();
    for (const action of ["accept", "decline"] as const)
      await expect(
        caller("client").resolve({ id, action })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller("artist").resolve({ id, action: "withdraw" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller("other").resolve({ id, action: "accept" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(requests()[0].status).toBe("pending");
  });

  it("refuses to agree once the time is taken, and leaves the ask open", async () => {
    const id = await ask();
    m.overlap.mockResolvedValue(true);
    await expect(
      caller("artist").resolve({ id, action: "accept" })
    ).rejects.toThrow("no longer available");
    m.overlap.mockResolvedValue(false);
    m.checkout.mockResolvedValue(true);
    await expect(
      caller("artist").resolve({ id, action: "accept" })
    ).rejects.toThrow("no longer available");
    expect(requests()[0].status).toBe("pending");
    expect(m.update).not.toHaveBeenCalled();
    // the overlap check leaves out the sitting itself
    expect(m.overlap).toHaveBeenCalledWith(
      "artist",
      new Date(WED_10),
      new Date("2027-01-13T02:00:00.000Z"),
      41
    );
  });

  it("refuses to agree when the sitting's time or status changed since the ask", async () => {
    const id = await ask();
    m.fake.tables.appointments[0].startTime = "2027-01-12 01:00:00";
    await expect(
      caller("artist").resolve({ id, action: "accept" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    m.fake.tables.appointments[0].startTime = "2027-01-12 00:00:00";
    m.fake.tables.appointments[0].status = "cancelled";
    await expect(
      caller("artist").resolve({ id, action: "accept" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.update).not.toHaveBeenCalled();
    expect(requests()[0].status).toBe("pending");
  });

  it("still agrees when a payment lands between the ask and the answer", async () => {
    const id = await ask();
    // the client's balance settles on Tuesday morning; the price is revised too
    m.fake.tables.appointments[0].totalPaidAmountCents = 80000;
    m.fake.tables.appointments[0].totalExpectedAmountCents = 85000;
    expect(await caller("artist").resolve({ id, action: "accept" })).toEqual({
      status: "accepted",
    });
    // only the times move: what was paid and what is owed are left as they now are
    expect(rows("appointments")[0]).toMatchObject({
      startTime: "2027-01-13 00:00:00",
      totalPaidAmountCents: 80000,
      totalExpectedAmountCents: 85000,
    });
  });

  it("refuses to agree once the sitting has begun", async () => {
    // no notice: the client may ask about a sitting that starts in two hours
    m.fake = world({
      sitting: {
        startTime: "2027-01-04 02:00:00",
        endTime: "2027-01-04 04:00:00",
      },
      settings: { rescheduleNoticePeriodHours: 0 },
    });
    const { requestId: id, expiresAt } = await caller("client").ask({
      appointmentId: 41,
      startsAt: WED_10,
    });
    // the hold ends when the sitting itself would begin, not a day later
    expect(expiresAt).toBe("2027-01-04T02:00:00.000Z");
    // the old sitting happens; the request has run out by the time the artist looks
    vi.setSystemTime(new Date("2027-01-04T08:00:00Z"));
    expect(await caller("artist").resolve({ id, action: "accept" })).toEqual({
      status: "expired",
    });
    expect(m.update).not.toHaveBeenCalled();
    // and a request that somehow outlived the sitting's start is still refused
    m.fake.tables.reschedule_requests[0].status = "pending";
    m.fake.tables.reschedule_requests[0].expiresAt = "2027-01-05 00:00:00";
    await expect(
      caller("artist").resolve({ id, action: "accept" })
    ).rejects.toThrow("already started");
    expect(m.update).not.toHaveBeenCalled();
  });

  it("refuses to agree while a discounted balance checkout is open, under the lock", async () => {
    const id = await ask();
    m.fake.tables.offer_balance_checkouts = [
      { id: 4, bookingId: 41, offerId: 8, status: "reserved" },
    ];
    await expect(
      caller("artist").resolve({ id, action: "accept" })
    ).rejects.toThrow("discounted balance payment open");
    expect(m.update).not.toHaveBeenCalled();
    expect(requests()[0].status).toBe("pending");
    // once it has been paid (inside the offer's dates when asked), agreeing goes ahead
    m.fake.tables.offer_balance_checkouts[0].status = "cancelled";
    expect(await caller("artist").resolve({ id, action: "accept" })).toEqual({
      status: "accepted",
    });
  });

  it("reads an ask past its time as expired", async () => {
    const id = await ask();
    vi.setSystemTime(new Date(+NOW + 25 * H));
    expect(await caller("artist").resolve({ id, action: "accept" })).toEqual({
      status: "expired",
    });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("lets one of an agree and a withdraw raced together win", async () => {
    const id = await ask();
    const [agree, withdraw] = await Promise.all([
      caller("artist").resolve({ id, action: "accept" }),
      caller("client").resolve({ id, action: "withdraw" }),
    ]);
    // the first to take the locks decides; the other reads the answer it left
    expect(agree).toEqual({ status: "accepted" });
    expect(withdraw).toEqual({ status: "accepted" });
    expect(m.update).toHaveBeenCalledOnce();
  });

  it("shows each side what it may do", async () => {
    const id = await ask();
    expect(await caller("artist").get({ id })).toMatchObject({
      initiator: "client",
      isClient: false,
      canAnswer: true,
      canWithdraw: false,
      status: "pending",
    });
    expect(await caller("client").get({ id })).toMatchObject({
      initiator: "client",
      isClient: true,
      canAnswer: false,
      canWithdraw: true,
    });
    await expect(caller("other").get({ id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("reschedules.list", () => {
  it("lists live requests to each side, with the other person's name", async () => {
    await caller("client").ask({ appointmentId: 41, startsAt: WED_10 });
    const [mine] = await caller("artist").list();
    expect(mine).toMatchObject({
      appointmentId: 41,
      conversationId: 9,
      initiator: "client",
      startsAt: WED_10,
      endsAt: "2027-01-13T02:00:00.000Z",
      oldStartsAt: "2027-01-12T00:00:00.000Z",
      isClient: false,
      otherName: "Sam Carter",
    });
    expect(await caller("client").list()).toEqual([
      expect.objectContaining({ isClient: true, otherName: "Mia Rossi" }),
    ]);
    expect(await caller("other").list()).toEqual([]);
    vi.setSystemTime(new Date(+NOW + 25 * H));
    expect(await caller("artist").list()).toEqual([]);
  });
});

describe("reschedules.freeStarts", () => {
  beforeEach(() => {
    m.free.mockResolvedValue({
      timeZone: "Australia/Brisbane",
      slots: [
        { start: new Date("2027-01-12T00:00:00Z"), end: new Date() },
        { start: new Date(WED_10), end: new Date() },
      ],
      busy: [{ kind: "sitting", clientName: "Noor Haddad" }],
    });
  });

  it("gives the sitting's client start times only, never what is busy", async () => {
    const out = await caller("client").freeStarts({ appointmentId: 41 });
    expect(out).toEqual({
      timeZone: "Australia/Brisbane",
      canAsk: true,
      reason: null,
      noticeHours: 72,
      // the sitting's own start is not a move
      starts: [WED_10],
    });
    expect(JSON.stringify(out)).not.toMatch(/Noor|busy|sitting/);
    expect(m.free).toHaveBeenCalledWith(
      expect.anything(),
      "artist",
      expect.objectContaining({
        minutes: 120,
        from: new Date(+NOW + H),
        exclude: { excludeAppointmentId: 41 },
      })
    );
  });

  it("is FORBIDDEN to the artist and to other clients", async () => {
    for (const who of ["artist", "other"])
      await expect(
        caller(who).freeStarts({ appointmentId: 41 })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.free).not.toHaveBeenCalled();
  });

  it("says why it cannot be asked, with no starts", async () => {
    m.fake = world({
      sitting: {
        startTime: "2027-01-05 00:00:00",
        endTime: "2027-01-05 02:00:00",
      },
    });
    expect(await caller("client").freeStarts({ appointmentId: 41 })).toEqual(
      expect.objectContaining({
        canAsk: false,
        reason: noticeRefusal(72),
        starts: [],
      })
    );
    m.fake = world({ sitting: { status: "pending" } });
    expect(
      (await caller("client").freeStarts({ appointmentId: 41 })).reason
    ).toBe(NOT_CONFIRMED);
    expect(m.free).not.toHaveBeenCalled();
  });

  it("says a request is already waiting", async () => {
    await caller("client").ask({ appointmentId: 41, startsAt: WED_10 });
    expect(
      (await caller("client").freeStarts({ appointmentId: 41 })).reason
    ).toBe(OWN_REQUEST_PENDING);
  });

  it("says a blocked pair cannot ask, and reads no starts", async () => {
    m.fake.tables.user_blocks.push({
      blockerId: "artist",
      blockedId: "client",
    });
    expect(await caller("client").freeStarts({ appointmentId: 41 })).toEqual(
      expect.objectContaining({
        canAsk: false,
        reason: ASK_BLOCKED,
        starts: [],
      })
    );
    expect(m.free).not.toHaveBeenCalled();
  });

  it("says the artist has no working hours before reading starts", async () => {
    m.fake = world({ settings: { workSchedule: null } });
    expect(await caller("client").freeStarts({ appointmentId: 41 })).toEqual(
      expect.objectContaining({ canAsk: false, reason: NO_HOURS, starts: [] })
    );
    expect(m.free).not.toHaveBeenCalled();
  });

  it("says so calmly when the artist has no working hours", async () => {
    m.free.mockRejectedValue(
      new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Set your working hours first",
      })
    );
    expect(await caller("client").freeStarts({ appointmentId: 41 })).toEqual(
      expect.objectContaining({ canAsk: false, reason: NO_HOURS, starts: [] })
    );
  });

  it("looks at most 56 days ahead", async () => {
    await expect(
      caller("client").freeStarts({ appointmentId: 41, days: 57 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await caller("client").freeStarts({ appointmentId: 41, days: 56 });
    const { from, to } = m.free.mock.calls[0][2];
    expect(+to - +from).toBe(56 * 24 * H);
  });
});
