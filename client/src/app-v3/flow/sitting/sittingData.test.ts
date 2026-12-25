import { describe, expect, it } from "vitest";
import * as scheduling from "../scheduling";
import {
  balanceWords,
  clashes,
  depositPayment,
  fillHref,
  groupSlots,
  isTakenError,
  laterSittings,
  linkTracker,
  rowRequest,
  proposedStart,
  readSitting,
  readiness,
  timeIsFree,
  whenLine,
  type SummaryLike,
} from "./sittingData";

const zone = "Australia/Brisbane";
// Brisbane is UTC+10 all year
const bne = (day: number, h: number, m = 0) =>
  Date.UTC(2027, 1, day, h - 10, m);
const db = (t: number) =>
  new Date(t).toISOString().slice(0, 19).replace("T", " ");

const row = (o: Record<string, unknown> = {}) => ({
  id: 1,
  conversationId: 11,
  clientName: "Hana Sato",
  projectName: "Half sleeve",
  sessionIndex: 2,
  sessionTotal: 4,
  sessionPlanId: 5,
  startTime: db(bne(4, 10)),
  endTime: db(bne(4, 14)),
  status: "confirmed",
  clientArrived: 0,
  totalExpectedAmountCents: 80000,
  totalPaidAmountCents: 20000,
  remainingBalanceCents: 60000,
  imageUrl: "/img/hana.jpg",
  ...o,
});
const session = (o: Record<string, unknown> = {}) => ({
  id: 1,
  timeZone: zone,
  title: "Half sleeve",
  projectName: "Half sleeve",
  startsAt: new Date(bne(4, 10)).toISOString(),
  endsAt: new Date(bne(4, 14)).toISOString(),
  status: "confirmed",
  sessionPlanId: 5,
  sessionIndex: 2,
  sessionTotal: 4,
  estimateCents: 80000,
  paidCents: 20000,
  remainingCents: 60000,
  pendingRequest: null,
  ...o,
});
const summary = (o: Partial<SummaryLike> = {}): SummaryLike => ({
  conversationId: 11,
  client: { id: "hana", name: "Hana Sato", avatar: null },
  sessions: [
    session({
      id: 6,
      sessionIndex: 1,
      status: "completed",
      startsAt: new Date(bne(1, 10)).toISOString(),
    }),
    session(),
    session({
      id: 7,
      sessionIndex: 3,
      startsAt: new Date(bne(18, 10)).toISOString(),
    }),
    session({
      id: 8,
      sessionIndex: 4,
      status: "cancelled",
      startsAt: new Date(bne(25, 10)).toISOString(),
    }),
  ],
  forms: [
    { id: 1, appointmentId: 1, status: "signed" },
    { id: 2, appointmentId: 1, status: "pending" },
  ],
  history: [
    { id: 41, type: "deposit", amountCents: 20000, sittingIds: [1, 7] },
    { id: 42, type: "balance", amountCents: 80000, sittingIds: [6] },
  ],
  ...o,
});

describe("reading one sitting", () => {
  it("joins the calendar row and the project: photo and arrival from one, forms and statuses from the other", () => {
    const v = readSitting({
      id: 1,
      row: row(),
      summary: summary(),
      now: bne(4, 8),
    })!;
    expect(v.home.imageUrl).toBe("/img/hana.jpg");
    expect(v.forms).toEqual({ total: 2, unsigned: 1 });
    expect(v.pendingRequest).toBeNull();
    expect(v.done).toBe(1);
    expect(v.total).toBe(4);
    expect(v.timeZone).toBe(zone);
    expect(v.phase).toBe("today");
  });

  it("reads a sitting the calendar leaves out (pending, cancelled) from the project alone", () => {
    const v = readSitting({
      id: 1,
      summary: summary({ sessions: [session({ status: "cancelled" })] }),
      now: bne(3, 8),
    })!;
    expect(v.phase).toBe("cancelled");
    expect(v.conversationId).toBe(11);
    expect(v.home.name).toBe("Hana Sato");
    expect(v.home.paidCents).toBe(20000);
  });

  it("reads an older sitting on the artist's saved zone, like Home, and its own only until that is known", () => {
    // booked while the zone was still Brisbane, then Business details was corrected to Sydney
    const now = bne(3, 23, 30);
    const input = { id: 1, row: row(), summary: summary(), now };
    const v = readSitting({ ...input, artistZone: "Australia/Sydney" })!;
    expect(v.timeZone).toBe("Australia/Sydney");
    // half past midnight in Sydney: the sitting is today there, still tomorrow in Brisbane
    expect(whenLine(v, now)).toBe("Today, 11:00 am to 3:00 pm");
    expect(v.phase).toBe("today");
    expect(v.home.start).toBe(bne(4, 10));
    const waiting = readSitting(input)!;
    expect(waiting.timeZone).toBe(zone);
    expect(whenLine(waiting, now)).toBe("Tomorrow, 10:00 am to 2:00 pm");
    expect(waiting.phase).toBe("ahead");
  });

  it("says nothing about forms when no query does", () => {
    const v = readSitting({
      id: 1,
      row: row({ conversationId: null }),
      now: bne(4, 8),
    })!;
    expect(v.forms).toBeNull();
    expect(v.pendingRequest).toBeUndefined();
    expect(readiness(v).map(c => c.label)).toEqual(["Deposit", "Arrived"]);
  });

  it("is null when nothing knows the sitting", () => {
    expect(readSitting({ id: 9, summary: summary(), now: 0 })).toBeNull();
  });

  it("knows a blocked time from another calendar", () => {
    const v = readSitting({ id: -4, row: row({ id: -4 }), now: 0 })!;
    expect(v.external).toBe(true);
  });
});

describe("what the sheet says", () => {
  it("names the deposit, the forms and the arrival", () => {
    const v = readSitting({
      id: 1,
      row: row(),
      summary: summary(),
      now: bne(4, 9, 55),
    })!;
    expect(readiness(v)).toEqual([
      { label: "Deposit", value: "A$200 paid", tone: "paid" },
      { label: "Forms", value: "1 of 2 to sign", tone: "waiting" },
      { label: "Arrived", value: "Not yet" },
    ]);
  });

  it("says when someone arrived and finished, on the sitting's own clock", () => {
    const v = readSitting({
      id: 1,
      row: row({
        clientArrived: 1,
        actualStartTime: new Date(bne(4, 10, 4)).toISOString(),
      }),
      summary: summary(),
      now: bne(4, 11),
    })!;
    expect(readiness(v)[2]).toEqual({
      label: "Arrived",
      value: "10:04 am",
      tone: "paid",
    });
  });

  it("shows the balance to collect on the day, with the paid and left split", () => {
    const v = readSitting({
      id: 1,
      row: row(),
      summary: summary(),
      now: bne(2, 9),
    })!;
    expect(balanceWords(v, bne(2, 9))).toEqual({
      figure: null,
      cents: 60000,
      caption: "to collect on Thu 4 Feb",
      split: { paid: 20000, left: 60000, leftLabel: "To pay on the day" },
    });
  });

  it("says a finished sitting's balance is requested only when a request is out", () => {
    const done = summary({
      sessions: [
        session({
          status: "completed",
          pendingRequest: { id: 3, amountCents: 60000, expiresAt: null },
        }),
      ],
    });
    const v = readSitting({
      id: 1,
      row: row({ status: "completed" }),
      summary: done,
      now: bne(4, 15),
    })!;
    expect(v.phase).toBe("owing");
    expect(balanceWords(v, bne(4, 15)).caption).toBe("requested from Hana");
    const none = readSitting({
      id: 1,
      row: row({ status: "completed" }),
      summary: summary({ sessions: [session({ status: "completed" })] }),
      now: bne(4, 15),
    })!;
    expect(balanceWords(none, bne(4, 15)).caption).toBe(
      "still to collect from Hana"
    );
  });

  it("does not offer a split for a cancelled sitting", () => {
    const v = readSitting({
      id: 1,
      summary: summary({ sessions: [session({ status: "cancelled" })] }),
      now: bne(3, 8),
    })!;
    expect(balanceWords(v, bne(3, 8))).toMatchObject({
      figure: "Cancelled",
      caption: "A$200 was paid on this sitting",
      split: null,
    });
  });

  it("sends Fill this time to the calendar's own day", () => {
    const v = readSitting({ id: 1, row: row(), summary: summary(), now: 0 })!;
    expect(fillHref(v)).toBe("/calendar?date=2027-02-04T12:00&fill=1");
  });
});

describe("cancel and refund", () => {
  it("counts only later sittings of the project still going ahead", () => {
    const s = summary();
    const v = readSitting({ id: 1, row: row(), summary: s, now: bne(2, 9) })!;
    expect(laterSittings(v, s, bne(2, 9)).map(x => x.id)).toEqual([7]);
  });

  it("finds the deposit payment the history links to this sitting", () => {
    const s = summary();
    const v = readSitting({ id: 1, row: row(), summary: s, now: 0 })!;
    expect(depositPayment(v, s)?.id).toBe(41);
    expect(depositPayment(v, summary({ history: [] }))).toBeNull();
  });
});

describe("Move", () => {
  const hours = JSON.stringify(
    Object.fromEntries(
      ["monday", "tuesday", "wednesday", "thursday", "friday"].map(d => [
        d,
        { enabled: true, start: "09:00", end: "17:00", type: "work" },
      ])
    )
  );
  const ctx: scheduling.ScheduleContext = {
    workSchedule: hours,
    timeZone: zone,
    now: bne(2, 9),
    busy: scheduling.busyFromSittings([
      {
        id: 1,
        startTime: db(bne(4, 10)),
        endTime: db(bne(4, 14)),
        status: "confirmed",
      },
      {
        id: 2,
        startTime: db(bne(5, 9)),
        endTime: db(bne(5, 17)),
        status: "confirmed",
      },
    ]),
    excludeAppointmentId: 1,
  };

  it("groups free times by day and puts a hand-picked time on its own day in order", () => {
    const slots = [
      { dayKey: "2027-02-04", start: bne(4, 9) },
      { dayKey: "2027-02-04", start: bne(4, 13) },
      { dayKey: "2027-02-08", start: bne(8, 9) },
    ];
    const days = groupSlots(slots, zone, bne(2, 9), bne(4, 11));
    expect(days.map(d => d.label)).toEqual(["Thu 4 Feb", "Mon 8 Feb"]);
    expect(days[0].starts).toEqual([bne(4, 9), bne(4, 11), bne(4, 13)]);
    const own = groupSlots(slots, zone, bne(2, 9), bne(6, 10));
    expect(own.map(d => [d.label, !!d.picked])).toEqual([
      ["Thu 4 Feb", false],
      ["Sat 6 Feb", true],
      ["Mon 8 Feb", false],
    ]);
  });

  it("offers first the first free time at least a day away", () => {
    expect(
      proposedStart([{ start: bne(2, 13) }, { start: bne(3, 10) }], bne(2, 9))
    ).toBe(bne(3, 10));
    expect(proposedStart([{ start: bne(2, 13) }], bne(2, 9))).toBe(bne(2, 13));
    expect(proposedStart([], bne(2, 9))).toBeNull();
  });

  it("finds a clash with another booking, never with the sitting being moved", () => {
    expect(clashes(ctx, bne(5, 16), 120)).toBe(true);
    expect(clashes(ctx, bne(4, 10), 240)).toBe(false);
    expect(clashes(ctx, bne(8, 9), 240)).toBe(false);
  });

  it("knows a cancelled sitting's time has been filled", () => {
    const v = readSitting({
      id: 1,
      summary: summary({ sessions: [session({ status: "cancelled" })] }),
      now: 0,
    })!;
    expect(timeIsFree(v, null)).toBeNull();
    expect(timeIsFree(v, [])).toBe(true);
    expect(
      timeIsFree(v, [
        {
          id: 3,
          startTime: db(bne(4, 12)),
          endTime: db(bne(4, 15)),
          status: "confirmed",
        },
      ])
    ).toBe(false);
  });

  it("reads the server's taken-time refusals", () => {
    expect(isTakenError(new Error("This time is already booked."))).toBe(true);
    expect(
      isTakenError(
        new Error("This time is already booked or held for another client.")
      )
    ).toBe(true);
    expect(
      isTakenError(
        new Error(
          "Another client is checking out for this time. Choose a different time."
        )
      )
    ).toBe(true);
    expect(
      isTakenError(
        new Error("This time is held for a move request until 3:00 pm.")
      )
    ).toBe(true);
    expect(
      isTakenError(
        new Error("This time has been offered to someone on your waitlist.")
      )
    ).toBe(true);
    expect(
      isTakenError(new Error("Only confirmed sittings can be rescheduled."))
    ).toBe(false);
  });
});

describe("the calendar row's payment link and zone", () => {
  const link = (o: Record<string, unknown> = {}) => ({
    id: 9,
    amountCents: 60000,
    createdAt: "2027-02-03T23:00:00Z",
    lastSentAt: "2027-02-03T23:00:00Z",
    sendCount: 2,
    seenAt: null,
    expiresAt: "2027-02-05T23:00:00Z",
    expired: false,
    ...o,
  });

  it("reads the open link the row carries, and none once it has lapsed", () => {
    expect(rowRequest(row({ pendingRequest: link() }))).toEqual({
      id: 9,
      amountCents: 60000,
      createdAt: "2027-02-03T23:00:00Z",
      lastSentAt: "2027-02-03T23:00:00Z",
      sendCount: 2,
      seenAt: null,
      expiresAt: "2027-02-05T23:00:00Z",
    });
    expect(rowRequest(row({ pendingRequest: link({ expired: true }) }))).toBe(
      null
    );
    expect(rowRequest(row({ pendingRequest: null }))).toBeNull();
    // a row from before rows carried the link: unknown
    expect(rowRequest(row())).toBeUndefined();
  });

  it("uses the row's link until the project summary has loaded, and the summary's after", () => {
    const now = bne(4, 15);
    const early = readSitting({
      id: 1,
      row: row({ status: "completed", pendingRequest: link() }),
      now,
    })!;
    expect(early.pendingRequest).toMatchObject({ id: 9, sendCount: 2 });
    const later = readSitting({
      id: 1,
      row: row({ status: "completed", pendingRequest: link() }),
      summary: {
        conversationId: 11,
        sessions: [
          {
            id: 1,
            startsAt: new Date(bne(4, 10)).toISOString(),
            endsAt: new Date(bne(4, 14)).toISOString(),
            status: "completed",
            estimateCents: 80000,
            paidCents: 20000,
            remainingCents: 60000,
            pendingRequest: null,
          },
        ],
      },
      now,
    })!;
    expect(later.pendingRequest).toBeNull();
  });

  it("reads times on the artist's saved zone, and the tracker counts days on it", () => {
    // 4 Feb 10:00 am in Brisbane is 8:00 am in Perth
    const v = readSitting({
      id: 1,
      row: row({
        status: "completed",
        pendingRequest: link({ seenAt: "2027-02-04T15:30:00Z" }),
      }),
      artistZone: "Australia/Perth",
      now: bne(5, 9),
    })!;
    expect(v.timeZone).toBe("Australia/Perth");
    // seen at 11:30 pm on 4 Feb in Perth (already 5 Feb in Brisbane): yesterday on the artist's clock
    expect(linkTracker(v, Date.UTC(2027, 1, 5, 2, 0))).toMatchObject({
      state: "seen",
      step: 2,
      label: "Seen yesterday",
    });
  });
});
