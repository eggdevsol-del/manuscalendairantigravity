import { describe, expect, it } from "vitest";
import * as scheduling from "../scheduling";
import {
  afterComma,
  buildDay,
  chunkBase,
  chunkOf,
  chunksOfDay,
  horizonOf,
  monthCaption,
  monthInRange,
  pickDay,
  readBoard,
  readHolds,
  readCancelled,
  readOffers,
  readRows,
  shortRange,
  thinSlots,
  type DayInput,
} from "./riverDays";

// The artist works in Perth; the tests run on whatever clock the machine has, so every time is made
// on the artist's clock and nothing depends on the device's zone.
const ZONE = "Australia/Perth";
const at = (day: string, h: number, m = 0) =>
  scheduling.instantAt(day, h * 60 + m, ZONE);
const iso = (day: string, h: number, m = 0) =>
  new Date(at(day, h, m)).toISOString();
const WED = "2026-12-16";
const THU = "2026-12-17";
const schedule = {
  wednesday: { enabled: true, type: "work", start: "10:00", end: "18:00" },
  thursday: {
    enabled: true,
    type: "work",
    start: "10:00",
    end: "18:00",
    breaks: [{ start: "13:00", end: "13:30" }],
  },
  friday: { enabled: true, type: "design", start: "10:00", end: "18:00" },
};
const services = [{ duration: 240, price: 800 }]; // A$200 an hour

const sitting = (o: Record<string, unknown>) =>
  readRows([
    {
      id: 1,
      clientName: "Hana Sato",
      status: "confirmed",
      totalExpectedAmountCents: 80000,
      totalPaidAmountCents: 20000,
      ...o,
    },
  ]).sittings;

const input = (over: Partial<DayInput>): DayInput => ({
  key: THU,
  zone: ZONE,
  now: at(WED, 8, 40),
  workSchedule: schedule,
  services,
  sittings: [],
  busy: [],
  offers: [],
  own: true,
  horizon: "2027-03-01",
  ...over,
});

describe("reading the calendar's rows", () => {
  it("keeps one copy of each booking and of each connected-calendar event", () => {
    const rows = [
      {
        id: 1,
        clientName: "Hana",
        startTime: iso(WED, 10),
        endTime: iso(WED, 14),
        status: "confirmed",
      },
      {
        id: 1,
        clientName: "Hana",
        startTime: iso(WED, 10),
        endTime: iso(WED, 14),
        status: "confirmed",
      },
      // an external event comes with a new made-up id on every fetch
      {
        id: -4,
        title: "Dentist",
        startTime: iso(WED, 15),
        endTime: iso(WED, 16),
        status: "confirmed",
      },
      {
        id: -9,
        title: "Dentist",
        startTime: iso(WED, 15),
        endTime: iso(WED, 16),
        status: "confirmed",
      },
      {
        id: 2,
        clientName: "Gone",
        startTime: iso(WED, 16),
        status: "cancelled",
      },
    ];
    const read = readRows(rows);
    expect(read.sittings.map(s => s.id)).toEqual([1]);
    expect(read.busy).toHaveLength(1);
    expect(read.sittings[0]).toMatchObject({ first: "Hana", minutes: 240 });
  });

  it("reads the money state of a sitting from the server's figures", () => {
    expect(sitting({ startTime: iso(WED, 10) })[0].pay).toBe("deposit_paid");
    expect(
      sitting({
        startTime: iso(WED, 10),
        totalPaidAmountCents: 80000,
        remainingBalanceCents: 0,
      })[0].pay
    ).toBe("fully_paid");
    expect(
      sitting({
        startTime: iso(WED, 10),
        totalPaidAmountCents: 0,
        depositPaid: 0,
      })[0].pay
    ).toBe("pending_deposit");
  });
});

describe("waitlist offers", () => {
  const now = at(WED, 9);
  it("groups live offers by start, and drops lapsed ones and paid ones", () => {
    const offers = readOffers(
      [
        {
          id: 1,
          conversationId: 1,
          name: "Olivia Park",
          status: "offered",
          startsAt: iso(THU, 14),
          durationMinutes: 120,
          expiresAt: iso(THU, 12),
          expired: false,
        },
        {
          id: 2,
          conversationId: 2,
          name: "Ben Hughes",
          status: "offered",
          startsAt: iso(THU, 14),
          durationMinutes: 120,
          expiresAt: iso(THU, 10),
          expired: false,
        },
        {
          id: 3,
          conversationId: 3,
          name: "Late",
          status: "offered",
          startsAt: iso(THU, 16),
          durationMinutes: 60,
          expiresAt: iso(WED, 8),
          expired: true,
        },
        {
          id: 4,
          conversationId: 4,
          name: "Paid",
          status: "accepted",
          planStatus: "accepted",
          startsAt: iso(THU, 10),
          durationMinutes: 60,
        },
        { id: 5, conversationId: 5, name: "Waiting", status: "waiting" },
      ],
      now
    );
    expect(offers).toHaveLength(1);
    expect(offers[0].people.map(p => p.first)).toEqual(["Olivia", "Ben"]);
    expect(offers[0].expiresAt).toBe(at(THU, 10));
  });

  it("keeps an accepted offer while its deposit is unpaid", () => {
    const [o] = readOffers(
      [
        {
          id: 4,
          conversationId: 4,
          name: "Theo",
          status: "accepted",
          planStatus: "pending",
          startsAt: iso(THU, 10),
          durationMinutes: 60,
        },
      ],
      now
    );
    expect(o.people[0]).toMatchObject({ first: "Theo", accepted: true });
    expect(o.expiresAt).toBeNull();
  });
});

describe("a line carried on after the time", () => {
  it("lowers a leading word but keeps an amount's capital", () => {
    expect(afterComma("Open until Tue 22 Dec")).toBe("open until Tue 22 Dec");
    expect(afterComma("A$200 off. Open until Tue")).toBe(
      "A$200 off. Open until Tue"
    );
  });
});

describe("a day of the river", () => {
  it("puts sittings, free time, short gaps and the break in time order, on the artist's clock", () => {
    const day = buildDay(
      input({
        sittings: sitting({ startTime: iso(THU, 10), endTime: iso(THU, 12) }),
      })
    );
    expect(day.segments.map(g => [g.kind, g.s, g.e])).toEqual([
      ["sit", 600, 720],
      ["gap", 720, 780],
      ["break", 780, 810],
      ["free", 810, 1080],
    ]);
    const gap = day.segments[1];
    expect(gap.kind === "gap" && gap.fill && gap.worthCents).toBe(20000);
    expect(day.cents).toBe(80000);
    expect(day.freeMinutes).toBe(330);
    expect(day.blocks.map(b => b.minutes)).toEqual([60, 270]);
    expect(day.bookedMinutes).toBe(120);
    expect(day.workMinutes).toBe(450);
  });

  it("frees the rest of today's no-show, as the server does, and draws it up to now", () => {
    const day = buildDay(
      input({
        now: at(THU, 11, 5),
        sittings: sitting({
          status: "no-show",
          startTime: iso(THU, 10),
          endTime: iso(THU, 15),
        }),
      })
    );
    expect(day.segments.map(g => [g.kind, g.s, g.e])).toEqual([
      ["sit", 600, 665],
      ["gap", 690, 780],
      ["break", 780, 810],
      ["free", 810, 1080],
    ]);
    // it says No-show, and is worth only what was kept: the rest of its price is not coming
    const ns = (
      day.segments[0] as { sitting: { state: string; estimateCents: number } }
    ).sitting;
    expect(ns.state).toBe("no-show");
    expect(ns.estimateCents).toBe(20000);
    expect(day.cents).toBe(20000);
    // a confirmed sitting at the same time keeps all of it
    const kept = buildDay(
      input({
        now: at(THU, 11, 5),
        sittings: sitting({ startTime: iso(THU, 10), endTime: iso(THU, 15) }),
      })
    );
    expect(kept.segments.map(g => [g.kind, g.s, g.e])).toEqual([
      ["sit", 600, 900],
      ["free", 900, 1080],
    ]);
  });

  it("draws an empty working day as one free block with its worth", () => {
    const day = buildDay(input({}));
    expect(day.segments).toEqual([
      expect.objectContaining({
        kind: "free",
        whole: true,
        minutes: 450,
        worthCents: 150000,
        start: at(THU, 10),
      }),
    ]);
  });

  it("keeps an offered time from showing as free", () => {
    const offers = readOffers(
      [
        {
          id: 1,
          conversationId: 1,
          name: "Olivia",
          status: "offered",
          startsAt: iso(THU, 14),
          durationMinutes: 120,
          expiresAt: iso(THU, 12),
          expired: false,
        },
      ],
      at(WED, 9)
    );
    const day = buildDay(input({ offers }));
    expect(day.segments.map(g => g.kind)).toEqual([
      "free",
      "break",
      "gap",
      "offer",
      "free",
    ]);
    expect(day.freeMinutes).toBe(330);
  });

  it("makes thin rows of closed, past, full and far days", () => {
    expect(buildDay(input({ key: "2026-12-18" })).thin).toEqual({
      why: "Design day",
    });
    expect(buildDay(input({ key: "2026-12-19" })).thin).toEqual({
      why: "Day off",
    });
    expect(buildDay(input({ key: "2026-12-09" })).thin).toEqual({
      why: "Nothing booked",
    });
    const far = buildDay(input({ horizon: THU }));
    expect(far.thin).toEqual({
      why: "Open, 7 h 30 m",
      open: { minutes: 450, start: at(THU, 10) },
    });
    const busy = readRows([
      {
        id: -1,
        title: "Away",
        startTime: iso(THU, 9),
        endTime: iso(THU, 19),
        status: "confirmed",
      },
    ]).busy;
    // a day filled by blocked time is drawn, so the artist sees why it is not free
    expect(buildDay(input({ busy })).segments.map(g => g.kind)).toEqual([
      "busy",
    ]);
    // on another artist's calendar there is no free time to show
    expect(buildDay(input({ own: false })).thin).toEqual({
      why: "Nothing booked",
    });
  });

  it("shows today in full, from the next start mark", () => {
    const today = buildDay(input({ key: WED, now: at(WED, 11, 10) }));
    expect(today.thin).toBeNull();
    expect(today.segments[0]).toMatchObject({
      kind: "free",
      whole: true,
      start: at(WED, 11, 30),
    });
  });

  it("sets the horizon ten weeks out, or the week after the last booking", () => {
    expect(horizonOf(WED, [], ZONE)).toBe("2027-02-22");
    const late = sitting({ startTime: iso("2027-04-07", 10) });
    expect(horizonOf(WED, late, ZONE)).toBe("2027-04-12");
  });

  it("captions the month from what has loaded", () => {
    const list = sitting({ startTime: iso(THU, 10), endTime: iso(THU, 12) });
    expect(monthCaption("2026-12", list, ZONE, WED, true)).toBe(
      "2026, A$800 across 1 sitting"
    );
    expect(monthCaption("2026-12", list, ZONE, WED, false)).toBe("2026");
    expect(monthCaption("2027-01", list, ZONE, WED, true)).toBe(
      "2027, nothing booked yet"
    );
    expect(monthCaption("2026-11", list, ZONE, WED, true)).toBe(
      "2026, nothing booked"
    );
  });

  it("counts a month only when the days drawn cover all of it", () => {
    expect(monthInRange("2026-11", "2026-10-14", "2027-01-06")).toBe(true);
    expect(monthInRange("2026-11", "2026-11-25", "2027-01-06")).toBe(false);
    expect(monthInRange("2027-02", "2026-12-01", "2027-02-27")).toBe(false);
    expect(monthInRange("2027-02", "2026-12-01", "2027-02-28")).toBe(true);
  });

  it("says am or pm once when both ends share it", () => {
    expect(shortRange(at(THU, 15), at(THU, 17), ZONE)).toBe("3:00 to 5:00 pm");
    expect(shortRange(at(THU, 10), at(THU, 14), ZONE)).toBe(
      "10:00 am to 2:00 pm"
    );
  });
});

describe("pick mode", () => {
  const base = {
    zone: ZONE,
    now: at(WED, 8, 40),
    workSchedule: schedule,
    busy: [],
    offers: [],
  };
  const times = (d: ReturnType<typeof pickDay>) =>
    d.items
      .flatMap(it => (it.kind === "slots" ? it.slots : []))
      .map(t => scheduling.timeLabel(t, ZONE));

  it("offers only starts inside working hours, clear of the break and of bookings", () => {
    const sittings = sitting({
      startTime: iso(THU, 15),
      endTime: iso(THU, 17),
    });
    const day = pickDay({ ...base, key: THU, minutes: 120, sittings });
    // two hours before the break; after it, 1:30 pm would run into the 3:00 pm sitting
    expect(times(day)).toEqual(["10:00 am", "10:30 am", "11:00 am"]);
    expect(day.items.map(it => it.kind)).toEqual(["slots", "sit"]);
    for (const it of day.items)
      if (it.kind === "slots")
        for (const t of it.slots)
          expect(
            scheduling.slotFits({ ...base, timeZone: ZONE, busy: [] }, t, 120)
          ).toBe(true);
  });

  it("does not let the sitting being moved block itself, and does not offer where it already is", () => {
    const sittings = sitting({
      id: 7,
      startTime: iso(THU, 10),
      endTime: iso(THU, 12),
    });
    const day = pickDay({
      ...base,
      key: THU,
      minutes: 120,
      sittings,
      excludeAppointmentId: 7,
    });
    expect(times(day)).not.toContain("10:00 am");
    expect(times(day)).toContain("10:30 am");
    expect(day.items.find(it => it.kind === "sit")).toMatchObject({
      moving: true,
    });
  });

  it("keeps an hour's notice today, and says why other days have no times", () => {
    expect(
      times(pickDay({ ...base, key: WED, minutes: 120, sittings: [] }))[0]
    ).toBe("10:00 am");
    const later = pickDay({
      ...base,
      now: at(WED, 13, 10),
      key: WED,
      minutes: 120,
      sittings: [],
    });
    expect(times(later)[0]).toBe("2:30 pm");
    expect(
      pickDay({ ...base, key: "2026-12-18", minutes: 120, sittings: [] }).thin
    ).toBe("Design day");
    expect(
      pickDay({ ...base, key: THU, minutes: 600, sittings: [] }).thin
    ).toBe("Nothing free");
    const full = sitting({ startTime: iso(THU, 10), endTime: iso(THU, 17) });
    expect(
      pickDay({ ...base, key: THU, minutes: 120, sittings: full }).thin
    ).toBe("No room for 2 h");
  });

  it("keeps the moving sitting in view on its own day, even with no other room there", () => {
    const sittings = [
      ...sitting({ id: 7, startTime: iso(THU, 10), endTime: iso(THU, 13) }),
      ...sitting({ id: 8, startTime: iso(THU, 14), endTime: iso(THU, 17) }),
    ];
    const day = pickDay({
      ...base,
      key: THU,
      minutes: 180,
      sittings,
      excludeAppointmentId: 7,
    });
    expect(day.thin).toBeNull();
    expect(day.count).toBe(0);
    expect(day.items.find(it => it.kind === "sit" && it.moving)).toBeTruthy();
    expect(day.note).toBe("No other room for 3 h this day");
    // without a sitting being moved, the same day is one thin row
    expect(pickDay({ ...base, key: THU, minutes: 180, sittings }).thin).toBe(
      "No room for 3 h"
    );
  });

  it("keeps a long run of starts to a glance", () => {
    const day = pickDay({ ...base, key: WED, minutes: 60, sittings: [] });
    const slots = day.items[0].kind === "slots" ? day.items[0].slots : [];
    expect(slots.length).toBeGreaterThan(8);
    expect(
      thinSlots(slots, ZONE).map(t => scheduling.timeLabel(t, ZONE))
    ).toEqual([
      "10:00 am",
      "11:00 am",
      "12:00 pm",
      "1:00 pm",
      "2:00 pm",
      "3:00 pm",
      "4:00 pm",
      "5:00 pm",
    ]);
  });
});

describe("loading in chunks", () => {
  it("covers every hour of a day in some chunk, wherever the artist is", () => {
    const b = chunkBase(WED);
    for (const zone of [
      "Pacific/Kiritimati",
      "Australia/Perth",
      "Pacific/Pago_Pago",
    ]) {
      const start = scheduling.instantAt(WED, 0, zone);
      expect(chunkOf(b, start)).toBe(0);
      expect(chunksOfDay(b, WED, zone)).toEqual([0]);
    }
    expect(chunksOfDay(b, "2027-01-11", "Pacific/Pago_Pago")).toEqual([0, 1]);
  });
});

describe("held quotes waiting for a deposit and held moves", () => {
  const board = readBoard([
    {
      planId: 4,
      conversationId: 9,
      clientName: "Olivia Hart",
      sessionIndex: 1,
      startsAt: iso(THU, 14),
      durationMinutes: 120,
      holdsTime: true,
    },
    // the same sitting from an overlapping query is drawn once
    {
      planId: 4,
      conversationId: 9,
      clientName: "Olivia Hart",
      sessionIndex: 1,
      startsAt: iso(THU, 14),
      durationMinutes: 120,
      holdsTime: true,
    },
    {
      planId: 4,
      clientName: "Olivia Hart",
      sessionIndex: 2,
      startsAt: iso("2027-01-07", 14),
      durationMinutes: 120,
      holdsTime: true,
    },
    { planId: 5, sessionIndex: 1, startsAt: "soon", durationMinutes: 60 },
  ]);

  it("reads one block per proposed sitting, known by plan and sitting", () => {
    expect(board).toEqual([
      {
        key: "plan:4:1",
        kind: "pending",
        title: "Waiting for a deposit",
        who: "Olivia",
        planId: 4,
        conversationId: 9,
        start: at(THU, 14),
        end: at(THU, 16),
      },
      expect.objectContaining({ key: "plan:4:2", conversationId: null }),
    ]);
  });

  it("draws a waiting quote in the day and keeps free time from under it", () => {
    const day = buildDay(
      input({ busy: board.filter(b => b.key === "plan:4:1") })
    );
    expect(day.segments.map(g => [g.kind, g.s, g.e])).toEqual([
      ["free", 600, 780],
      ["break", 780, 810],
      ["gap", 810, 840],
      ["busy", 840, 960],
      ["free", 960, 1080],
    ]);
    expect(day.freeMinutes).toBe(330);
  });

  it("leaves the time under a quote that holds nothing free, with only a light marker", () => {
    const [quote] = readBoard([
      {
        planId: 4,
        clientName: "Olivia Hart",
        sessionIndex: 1,
        startsAt: iso(THU, 14),
        durationMinutes: 120,
        expiresAt: null,
        holdsTime: false,
      },
    ]);
    expect(quote.unheld).toBe(true);
    const day = buildDay(input({ busy: [quote] }));
    const without = buildDay(input({}));
    // the whole day is still free, worth what it was, and none of it counts as booked
    expect(day.segments.map(g => [g.kind, g.s, g.e])).toEqual([
      ["free", 600, 1080],
      ["busy", 840, 960],
    ]);
    expect(day.freeMinutes).toBe(without.freeMinutes);
    expect(day.blocks).toEqual(without.blocks);
    expect(day.bookedMinutes).toBe(0);
    // its starts are offered in pick mode too, as the server takes them
    const pick = {
      key: THU,
      zone: ZONE,
      now: at(WED, 8, 40),
      workSchedule: schedule,
      minutes: 60,
      sittings: [],
      offers: [],
    };
    expect(pickDay({ ...pick, busy: [quote] })).toEqual(
      pickDay({ ...pick, busy: [] })
    );
  });

  it("keeps a day past the horizon in view when a quote is marked on it", () => {
    const [quote] = readBoard([
      {
        planId: 4,
        sessionIndex: 1,
        startsAt: iso(THU, 14),
        durationMinutes: 120,
        holdsTime: false,
      },
    ]);
    const day = buildDay(input({ busy: [quote], horizon: THU }));
    expect(day.thin).toBeNull();
    expect(day.segments.some(g => g.kind === "busy")).toBe(true);
  });

  it("keeps a time a client is booking now as busy, whatever its hold says", () => {
    const row = {
      planId: 8,
      clientName: "Ben Hughes",
      sessionIndex: 1,
      startsAt: iso(THU, 14),
      durationMinutes: 120,
      expiresAt: null,
      bookNow: true,
    };
    const [held] = readBoard([{ ...row, holdsTime: true }]);
    expect(held).toMatchObject({ title: "Being booked now", bookNow: true });
    expect(held.unheld).toBeUndefined();
    expect(buildDay(input({ busy: [held] })).freeMinutes).toBe(330);
    // its hold ran out with no checkout open: the server has let the time go
    expect(readBoard([{ ...row, holdsTime: false }])).toEqual([]);
  });

  it("counts waiting quotes in the month's caption, never as money", () => {
    const list = sitting({ startTime: iso(THU, 10), endTime: iso(THU, 12) });
    expect(monthCaption("2026-12", list, ZONE, WED, true, board)).toBe(
      "2026, A$800 across 1 sitting, 1 waiting on a deposit"
    );
    expect(monthCaption("2027-01", [], ZONE, WED, true, board)).toBe(
      "2027, nothing booked yet, 1 waiting on a deposit"
    );
    expect(monthCaption("2027-02", [], ZONE, WED, true, board)).toBe(
      "2027, nothing booked yet"
    );
    // a connected-calendar event is not a quote
    expect(
      monthCaption("2026-12", [], ZONE, WED, true, [
        { key: "x", title: "Busy", start: at(THU, 10), end: at(THU, 11) },
      ])
    ).toBe("2026, nothing booked yet");
  });

  it("reads only held move requests from the server's busy time, in the artist's words", () => {
    const held = readHolds(
      [
        {
          kind: "hold",
          appointmentId: 3,
          start: iso(THU, 11),
          end: iso(THU, 12),
          expiresAt: iso(WED, 18),
        },
        { kind: "sitting", start: iso(THU, 10), end: iso(THU, 11) },
        { kind: "offer", start: iso(THU, 15), end: iso(THU, 16) },
        { kind: "hold", start: iso(THU, 16), end: iso(THU, 16) },
      ],
      ZONE,
      at(WED, 8, 40)
    );
    expect(held).toEqual([
      {
        key: `hold:3:${at(THU, 11)}`,
        kind: "hold",
        title: "Held until Today 6:00 pm",
        start: at(THU, 11),
        end: at(THU, 12),
      },
    ]);
  });

  it("draws an older unpaid proposed time as waiting for a deposit, never as a sitting or money", () => {
    const read = readRows([
      {
        id: 1,
        clientName: "Hana Sato",
        startTime: iso(THU, 10),
        endTime: iso(THU, 12),
        status: "confirmed",
        totalExpectedAmountCents: 80000,
      },
      // proposed from the old chat months ago; the client never paid
      {
        id: 7,
        clientName: "Mia Chen",
        conversationId: 3,
        startTime: iso(THU, 14),
        endTime: iso(THU, 16),
        status: "pending",
        totalExpectedAmountCents: 80000,
      },
      {
        id: 8,
        clientName: "Mia Chen",
        startTime: iso("2027-01-07", 14),
        endTime: iso("2027-01-07", 16),
        status: "pending",
        totalExpectedAmountCents: 80000,
      },
    ]);
    expect(read.sittings.map(s => s.id)).toEqual([1]);
    expect(read.busy[0]).toEqual({
      key: "appt:7",
      kind: "pending",
      title: "Waiting for a deposit",
      who: "Mia",
      conversationId: 3,
      start: at(THU, 14),
      end: at(THU, 16),
    });
    expect(
      monthCaption("2026-12", read.sittings, ZONE, WED, true, read.busy)
    ).toBe("2026, A$800 across 1 sitting, 1 waiting on a deposit");
    expect(monthCaption("2026-12", read.sittings, ZONE, WED, true)).toBe(
      "2026, A$800 across 1 sitting"
    );
    // it still holds the time: no free time is drawn under it
    const day = buildDay(
      input({ sittings: read.sittings, busy: read.busy.slice(0, 1) })
    );
    expect(day.cents).toBe(80000);
    expect(day.segments.map(g => [g.kind, g.s, g.e])).toContainEqual([
      "busy",
      840,
      960,
    ]);
  });

  it("draws an accepted waitlist offer once, not again as its quote", () => {
    const offers = readOffers(
      [
        {
          id: 4,
          conversationId: 9,
          name: "Olivia Hart",
          status: "accepted",
          planStatus: "pending",
          sessionPlanId: 4,
          startsAt: iso(THU, 14),
          durationMinutes: 120,
        },
      ],
      at(WED, 9)
    );
    expect(offers[0].people[0]).toMatchObject({ accepted: true, planId: 4 });
    const quote = board.filter(b => b.key === "plan:4:1");
    const day = buildDay(input({ busy: quote, offers }));
    expect(day.segments.map(g => g.kind)).toEqual([
      "free",
      "break",
      "gap",
      "offer",
      "free",
    ]);
    // another client's quote at another time is still drawn
    const other = [{ ...quote[0], key: "plan:6:1", planId: 6 }];
    expect(
      buildDay(input({ busy: other, offers })).segments.filter(
        g => g.kind === "busy"
      )
    ).toHaveLength(1);
    // and pick mode keeps one landmark for it, not two
    const pick = pickDay({
      key: THU,
      zone: ZONE,
      now: at(WED, 8, 40),
      workSchedule: schedule,
      minutes: 60,
      sittings: [],
      busy: quote,
      offers,
    });
    expect(pick.items.filter(it => it.kind === "busy")).toHaveLength(0);
  });

  it("lights only the starts the server returned, and shows held time as a landmark between them", () => {
    const held = readHolds(
      [
        {
          kind: "hold",
          appointmentId: 3,
          start: iso(THU, 11),
          end: iso(THU, 12),
          expiresAt: iso(WED, 18),
        },
      ],
      ZONE,
      at(WED, 8, 40)
    );
    const base = {
      key: THU,
      zone: ZONE,
      now: at(WED, 8, 40),
      workSchedule: schedule,
      minutes: 60,
      sittings: [],
      busy: held,
      offers: [],
    };
    const all = pickDay(base);
    expect(all.items.map(it => it.kind)).toEqual(["slots", "busy", "slots"]);
    const starts = all.items.flatMap(it =>
      it.kind === "slots" ? it.slots : []
    );
    expect(starts.map(t => scheduling.timeLabel(t, ZONE))).not.toContain(
      "11:00 am"
    );
    const some = pickDay({
      ...base,
      allowed: new Set([at(THU, 10), at(THU, 15), at(THU, 11)]),
    });
    expect(
      some.items
        .flatMap(it => (it.kind === "slots" ? it.slots : []))
        .map(t => scheduling.timeLabel(t, ZONE))
    ).toEqual(["10:00 am", "3:00 pm"]);
    expect(
      pickDay({ ...base, busy: [], allowed: new Set<number>() }).thin
    ).toBe("Nothing free");
  });
});

describe("today's cancellations", () => {
  const since = at(WED, 0);
  const cancelled = (o: Record<string, unknown> = {}) => ({
    id: 5,
    status: "cancelled",
    clientName: "Hana Sato",
    projectName: "Half sleeve",
    startTime: iso(WED, 10),
    endTime: iso(WED, 14),
    updatedAt: iso(WED, 8),
    ...o,
  });

  it("names each sitting of the day cancelled since midnight, in time order, once", () => {
    const list = readCancelled(
      [
        cancelled({ id: 6, startTime: iso(WED, 15), endTime: iso(WED, 16) }),
        cancelled(),
        // the same row from a second query
        cancelled(),
      ],
      WED,
      ZONE,
      since
    );
    expect(list.map(c => c.id)).toEqual([5, 6]);
    expect(list[0]).toMatchObject({
      first: "Hana",
      service: "Half sleeve",
      start: at(WED, 10),
      end: at(WED, 14),
    });
  });

  it("leaves out sittings going ahead, cancelled before today, on another day, and blocked time", () => {
    expect(
      readCancelled(
        [
          cancelled({ status: "confirmed" }),
          cancelled({ id: 7, updatedAt: iso("2026-12-15", 18) }),
          cancelled({ id: 8, startTime: iso(THU, 10), endTime: iso(THU, 12) }),
          cancelled({ id: -3 }),
          cancelled({ id: 9, updatedAt: null }),
          null as never,
        ],
        WED,
        ZONE,
        since
      )
    ).toEqual([]);
    expect(readCancelled(undefined, WED, ZONE, since)).toEqual([]);
  });

  it("judges the day on the artist's clock: late evening in Perth is the next day in Brisbane", () => {
    const late = cancelled({
      startTime: iso(WED, 23),
      endTime: iso(WED, 23, 30),
    });
    expect(readCancelled([late], WED, ZONE, since)).toHaveLength(1);
    expect(
      readCancelled([late], WED, "Australia/Brisbane", since)
    ).toHaveLength(0);
  });
});
