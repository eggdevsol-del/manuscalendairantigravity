import { describe, expect, it } from "vitest";
import { formatInTimeZone } from "date-fns-tz";
import { checkBusinessHours } from "@shared/businessHours";
import {
  addDays,
  autoRhythm,
  bookedMinutes,
  busyFromHolds,
  busyFromSittings,
  checkSlot,
  checkStarts,
  dayHours,
  dayKeyOf,
  dayLabel,
  durationLabel,
  daySlots,
  fillDay,
  fillWorth,
  freeBlocks,
  freeMinutes,
  freeSlots,
  hourlyRateCents,
  instantAt,
  instantFromLocalInput,
  mayPick,
  minuteOfDay,
  outOfHours,
  outOfHoursIssue,
  readServices,
  rhythmLabel,
  rhythmStarts,
  scheduleZone,
  slotFits,
  timeLabel,
  whenLabel,
  workMinutes,
  type BusyRange,
  type ScheduleContext,
  type Slot,
} from "./scheduling";

const SYDNEY = "Australia/Sydney";
const BRISBANE = "Australia/Brisbane";
const AUCKLAND = "Pacific/Auckland";
const ZONES = [
  SYDNEY,
  BRISBANE,
  AUCKLAND,
  "Australia/Adelaide",
  "Australia/Perth",
];
const MIN = 60000;

/* Monday and Friday 9 to 5; Tuesday 9 to 5 with a 12 to 1 break; Wednesday a design day; Thursday a
   personal day; Saturday switched off; Sunday 10 to 4 (daylight saving changes on Sundays). */
const WEEK = {
  monday: { enabled: true, start: "09:00", end: "17:00" },
  tuesday: {
    enabled: true,
    type: "work",
    start: "09:00",
    end: "17:00",
    breaks: [{ start: "12:00", end: "13:00" }],
  },
  wednesday: { enabled: true, type: "design", start: "09:00", end: "17:00" },
  thursday: { enabled: true, type: "personal", start: "09:00", end: "17:00" },
  friday: { enabled: true, start: "09:00", end: "17:00" },
  saturday: { enabled: false, start: "09:00", end: "17:00" },
  sunday: { enabled: true, start: "10:00", end: "16:00" },
};

// Week of Monday 2 March 2026: no daylight-saving change in any zone used here.
const MON = "2026-03-02";
const TUE = "2026-03-03";
const WED = "2026-03-04";
const THU = "2026-03-05";
const FRI = "2026-03-06";
const SAT = "2026-03-07";
const SUN = "2026-03-08";

const at = (dayKey: string, clock: string, timeZone = SYDNEY) => {
  const [h, m] = clock.split(":").map(Number);
  return instantAt(dayKey, h * 60 + m, timeZone);
};
const ctx = (over: Partial<ScheduleContext> = {}): ScheduleContext => ({
  workSchedule: WEEK,
  timeZone: SYDNEY,
  now: at("2026-03-01", "08:00", over.timeZone ?? SYDNEY),
  ...over,
});
const wall = (instant: number, timeZone = SYDNEY) =>
  formatInTimeZone(new Date(instant), timeZone, "EEE yyyy-MM-dd HH:mm");
const clocks = (slots: Slot[], timeZone = SYDNEY) =>
  slots.map(s => formatInTimeZone(new Date(s.start), timeZone, "HH:mm"));
const sitting = (
  dayKey: string,
  from: string,
  to: string,
  id: string | number = `${dayKey} ${from}`,
  timeZone = SYDNEY
): BusyRange => ({
  id,
  appointmentId: id,
  start: at(dayKey, from, timeZone),
  end: at(dayKey, to, timeZone),
});

// The appointment being moved: matched on appointmentId only, never on a display id.
const moving = (c: ScheduleContext, range: BusyRange) =>
  c.excludeAppointmentId != null &&
  range.appointmentId != null &&
  String(range.appointmentId) === String(c.excludeAppointmentId);

/** The owner's rule, checked from first principles on the artist's wall clock, not with the module's own helpers. */
function expectInsideHours(slot: Slot, c: ScheduleContext) {
  const read = (instant: number) =>
    formatInTimeZone(
      new Date(instant),
      c.timeZone,
      "EEE yyyy-MM-dd HH:mm EEEE"
    ).split(" ");
  const [short, startDay, startClock, weekday] = read(slot.start);
  const [, endDay, endClock] = read(slot.end);
  const label = `${short} ${startDay} ${startClock} for ${slot.minutes} min in ${c.timeZone}`;
  const day = weekday.toLowerCase() as keyof typeof WEEK;
  const row = (c.workSchedule as typeof WEEK)[day] as {
    enabled: boolean;
    type?: string;
    start: string;
    end: string;
    breaks?: { start: string; end: string }[];
  };
  const mins = (clock: string) =>
    Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
  const startMin = mins(startClock);
  const endMin = mins(endClock);
  expect(row.enabled, label).toBe(true);
  expect(row.type ?? "work", label).toBe("work");
  expect(endDay, label).toBe(startDay);
  expect(startMin, label).toBeGreaterThanOrEqual(mins(row.start));
  expect(endMin, label).toBeLessThanOrEqual(mins(row.end));
  expect(endMin, label).toBeGreaterThan(startMin);
  for (const pause of row.breaks ?? [])
    expect(
      startMin < mins(pause.end) && endMin > mins(pause.start),
      `${label} touches the break`
    ).toBe(false);
  // The server's own judge agrees.
  expect(
    checkBusinessHours(
      c.workSchedule,
      c.timeZone,
      new Date(slot.start),
      new Date(slot.end)
    ),
    label
  ).toBeNull();
  expect(slot.start, label).toBeGreaterThanOrEqual(+new Date(c.now));
  expect(slot.end - slot.start, label).toBe(slot.minutes * MIN);
  const clash = (c.busy ?? []).find(
    range =>
      !moving(c, range) &&
      slot.start < +new Date(range.end) &&
      slot.end > +new Date(range.start)
  );
  expect(clash, `${label} overlaps a sitting`).toBeUndefined();
}

describe("days and clocks in the artist's zone", () => {
  it("reads the day and the clock in the artist's zone, not the device's", () => {
    // 11 pm Sunday in Brisbane is already Monday in Sydney and Auckland (summer time).
    const instant = Date.UTC(2026, 0, 4, 13, 0);
    expect(dayKeyOf(instant, BRISBANE)).toBe("2026-01-04");
    expect(minuteOfDay(instant, BRISBANE)).toBe(23 * 60);
    expect(dayKeyOf(instant, SYDNEY)).toBe("2026-01-05");
    expect(minuteOfDay(instant, SYDNEY)).toBe(0);
    expect(dayKeyOf(instant, AUCKLAND)).toBe("2026-01-05");
    expect(minuteOfDay(instant, AUCKLAND)).toBe(120);
  });

  it("steps calendar days across months, years and daylight-saving days", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-10-03", 1)).toBe("2026-10-04");
    expect(addDays("2026-10-04", 1)).toBe("2026-10-05");
    expect(addDays("2026-10-01", 28)).toBe("2026-10-29");
  });

  it("turns a wall-clock minute into the right instant in each zone", () => {
    expect(new Date(instantAt("2026-01-15", 540, SYDNEY)).toISOString()).toBe(
      "2026-01-14T22:00:00.000Z"
    );
    expect(new Date(instantAt("2026-07-15", 540, SYDNEY)).toISOString()).toBe(
      "2026-07-14T23:00:00.000Z"
    );
    expect(new Date(instantAt("2026-01-15", 540, BRISBANE)).toISOString()).toBe(
      "2026-01-14T23:00:00.000Z"
    );
    expect(new Date(instantAt("2026-01-15", 540, AUCKLAND)).toISOString()).toBe(
      "2026-01-14T20:00:00.000Z"
    );
    expect(instantAt(MON, 1440, SYDNEY)).toBe(instantAt(TUE, 0, SYDNEY));
  });
});

describe("working hours of a day", () => {
  it("reads an open day, its break and its bookable minutes", () => {
    const tuesday = dayHours(WEEK, SYDNEY, TUE);
    expect(tuesday).toMatchObject({
      kind: "work",
      open: true,
      opensAt: 540,
      closesAt: 1020,
      breaks: [{ startMin: 720, endMin: 780 }],
      workMinutes: 420,
    });
    expect(tuesday.windows.map(w => [w.startMin, w.endMin])).toEqual([
      [540, 720],
      [780, 1020],
    ]);
    expect(workMinutes(WEEK, SYDNEY, MON)).toBe(480);
    expect(workMinutes(WEEK, SYDNEY, SUN)).toBe(360);
  });

  it("gives no bookable time on a day off, a design day or a personal day", () => {
    expect(dayHours(WEEK, SYDNEY, SAT)).toMatchObject({
      kind: "off",
      open: false,
      opensAt: null,
      closesAt: null,
      windows: [],
      workMinutes: 0,
    });
    expect(dayHours(WEEK, SYDNEY, WED)).toMatchObject({
      kind: "design",
      open: false,
      workMinutes: 0,
    });
    expect(dayHours(WEEK, SYDNEY, THU)).toMatchObject({
      kind: "personal",
      open: false,
      workMinutes: 0,
    });
  });

  it("reads every stored shape: JSON text, an array, short names, startTime and endTime, am and pm", () => {
    const array = [
      {
        day: "Monday",
        enabled: true,
        startTime: "9:00 AM",
        endTime: "5:00 PM",
      },
      { day: "Tue", enabled: true, start: "10:00", end: "14:00" },
      { day: "Friday", enabled: "false", start: "09:00", end: "17:00" },
    ];
    for (const schedule of [array, JSON.stringify(array)]) {
      expect(dayHours(schedule, SYDNEY, MON)).toMatchObject({
        open: true,
        opensAt: 540,
        closesAt: 1020,
      });
      expect(dayHours(schedule, SYDNEY, TUE)).toMatchObject({
        open: true,
        opensAt: 600,
        closesAt: 840,
      });
      // A day missing from the schedule, and one switched off as text, are closed.
      expect(dayHours(schedule, SYDNEY, SUN).open).toBe(false);
      expect(dayHours(schedule, SYDNEY, FRI).open).toBe(false);
    }
    expect(dayHours(JSON.stringify(WEEK), SYDNEY, TUE).workMinutes).toBe(420);
  });

  it("offers nothing when hours are missing, unreadable or run past midnight", () => {
    const now = at("2026-03-01", "08:00");
    for (const workSchedule of [
      null,
      undefined,
      "",
      "not json",
      [],
      { monday: { enabled: true, start: "soon", end: "later" } },
      { monday: { enabled: true, start: "18:00", end: "02:00" } },
      { monday: { enabled: true, start: "09:00", end: "09:00" } },
      {
        monday: {
          enabled: true,
          start: "09:00",
          end: "17:00",
          breaks: [{ start: "13:00", end: "12:00" }],
        },
      },
    ]) {
      const c = { workSchedule, timeZone: SYDNEY, now };
      expect(dayHours(workSchedule, SYDNEY, MON).open).toBe(false);
      expect(freeBlocks(c, MON)).toEqual([]);
      expect(daySlots(c, MON, 60)).toEqual([]);
      expect(freeSlots(c, { minutes: 60 })).toEqual([]);
      expect(slotFits(c, at(MON, "10:00"), 60)).toBe(false);
    }
  });

  it("keeps several breaks apart", () => {
    const workSchedule = {
      monday: {
        enabled: true,
        start: "09:00",
        end: "18:00",
        breaks: [
          { start: "15:00", end: "15:30" },
          { startTime: "12:00", endTime: "13:00" },
        ],
      },
    };
    const hours = dayHours(workSchedule, SYDNEY, MON);
    expect(hours.windows.map(w => [w.startMin, w.endMin])).toEqual([
      [540, 720],
      [780, 900],
      [930, 1080],
    ]);
    expect(hours.workMinutes).toBe(450);
    expect(
      clocks(daySlots({ workSchedule, timeZone: SYDNEY, now: 0 }, MON, 120))
    ).toEqual(["09:00", "09:30", "10:00", "13:00", "15:30", "16:00"]);
  });
});

describe("free blocks", () => {
  it("is the whole working day when nothing is booked", () => {
    expect(freeBlocks(ctx(), MON)).toEqual([
      {
        dayKey: MON,
        start: at(MON, "09:00"),
        end: at(MON, "17:00"),
        startMin: 540,
        endMin: 1020,
        minutes: 480,
      },
    ]);
    expect(freeMinutes(ctx(), MON)).toBe(480);
  });

  it("is empty on closed, design and personal days, even with nothing booked", () => {
    for (const day of [SAT, WED, THU]) {
      expect(freeBlocks(ctx(), day)).toEqual([]);
      expect(freeMinutes(ctx(), day)).toBe(0);
    }
  });

  it("splits around sittings and the break, and never reaches outside hours", () => {
    const c = ctx({
      busy: [sitting(TUE, "10:00", "11:00"), sitting(TUE, "15:00", "16:30")],
    });
    expect(
      freeBlocks(c, TUE).map(b => [b.startMin, b.endMin, b.minutes])
    ).toEqual([
      [540, 600, 60],
      [660, 720, 60],
      [780, 900, 120],
      [990, 1020, 30],
    ]);
    expect(freeMinutes(c, TUE)).toBe(270);
  });

  it("clips sittings that start before opening or run past closing", () => {
    const c = ctx({
      busy: [sitting(MON, "07:00", "10:00"), sitting(MON, "16:00", "19:00")],
    });
    expect(freeBlocks(c, MON).map(b => [b.startMin, b.endMin])).toEqual([
      [600, 960],
    ]);
  });

  it("treats a sitting that covers the break as taking both sides of it", () => {
    const c = ctx({ busy: [sitting(TUE, "11:00", "14:00")] });
    expect(freeBlocks(c, TUE).map(b => [b.startMin, b.endMin])).toEqual([
      [540, 660],
      [840, 1020],
    ]);
  });

  it("drops slivers shorter than half an hour and merges overlapping sittings", () => {
    const c = ctx({
      busy: [
        sitting(MON, "09:20", "12:00", 1),
        sitting(MON, "11:00", "13:00", 2),
        sitting(MON, "13:15", "16:45", 3),
      ],
    });
    expect(freeBlocks(c, MON)).toEqual([]);
    expect(freeMinutes(c, MON)).toBe(0);
  });

  it("ignores cancelled rows and the sitting being moved", () => {
    const busy = busyFromSittings([
      {
        id: 1,
        startTime: new Date(at(MON, "09:00")).toISOString(),
        endTime: new Date(at(MON, "13:00")).toISOString(),
        status: "confirmed",
      },
      {
        id: 2,
        startTime: new Date(at(MON, "13:00")),
        endTime: new Date(at(MON, "17:00")),
        status: "cancelled",
      },
      { id: 3, startTime: at(FRI, "09:00"), endTime: null },
    ]);
    expect(busy.map(b => b.id)).toEqual([1, 3]);
    expect(+new Date(busy[1].end)).toBe(at(FRI, "11:00"));
    expect(freeBlocks(ctx({ busy }), MON).map(b => b.startMin)).toEqual([780]);
    expect(freeMinutes(ctx({ busy, excludeAppointmentId: 1 }), MON)).toBe(480);
  });

  it("excludes the moved appointment by appointment, never by a bare id from another source", () => {
    const sittings = busyFromSittings([
      { id: 12, startTime: at(MON, "09:00"), endTime: at(MON, "11:00") },
    ]);
    const offer: BusyRange = {
      id: 12,
      start: at(MON, "13:00"),
      end: at(MON, "15:00"),
    };
    const holds = busyFromHolds(
      [
        {
          appointmentId: 30,
          startsAt: at(MON, "15:00"),
          endsAt: at(MON, "16:00"),
          expiresAt: at(MON, "20:00"),
        },
      ],
      at(MON, "08:00")
    );
    expect(sittings[0].appointmentId).toBe(12);
    expect(holds[0].appointmentId).toBe(30);
    const c = ctx({
      busy: [...sittings, offer, ...holds],
      excludeAppointmentId: "12",
    });
    // Appointment 12's own time is free to move into.
    expect(slotFits(c, at(MON, "09:00"), 120)).toBe(true);
    // An open offer that happens to carry id 12 still blocks, as on the server.
    expect(checkSlot(c, at(MON, "13:30"), 60)).toMatchObject({
      reason: "taken",
    });
    expect(slotFits(c, at(MON, "15:00"), 60)).toBe(false);
    expect(freeBlocks(c, MON).map(b => [b.startMin, b.endMin])).toEqual([
      [540, 780],
      [960, 1020],
    ]);
    expect(
      daySlots(c, MON, 60).some(
        s => s.start < at(MON, "16:00") && s.end > at(MON, "13:00")
      )
    ).toBe(false);
    expect(bookedMinutes(c, MON)).toBe(180);
  });

  it("is empty for days before today and cut at the next half hour today", () => {
    const busy = [sitting(MON, "15:00", "16:00")];
    const midMorning = ctx({ now: at(MON, "10:10"), busy });
    expect(freeBlocks(midMorning, "2026-03-01")).toEqual([]);
    expect(
      freeBlocks(midMorning, MON).map(b => [b.startMin, b.endMin])
    ).toEqual([
      [630, 900],
      [960, 1020],
    ]);
    expect(freeBlocks(ctx({ now: at(MON, "10:30") }), MON)[0].startMin).toBe(
      630
    );
    expect(
      freeBlocks(ctx({ now: at(MON, "10:30") + 1000 }), MON)[0].startMin
    ).toBe(660);
    // Before opening the whole day is still free; after closing nothing is.
    expect(freeMinutes(ctx({ now: at(MON, "06:00") }), MON)).toBe(480);
    expect(freeBlocks(ctx({ now: at(MON, "16:45") }), MON)).toEqual([]);
    expect(freeBlocks(ctx({ now: at(MON, "17:00") }), MON)).toEqual([]);
    expect(freeBlocks(ctx({ now: at(MON, "23:50") }), MON)).toEqual([]);
  });

  it("starts today's free time at the first start daySlots offers when hours open off the half hour", () => {
    const workSchedule = {
      monday: {
        enabled: true,
        start: "09:15",
        end: "17:15",
        breaks: [{ start: "12:40", end: "13:20" }],
      },
    };
    for (const timeZone of [SYDNEY, BRISBANE, AUCKLAND])
      for (const [clock, first] of [
        ["06:00", 555],
        ["09:15", 555],
        ["09:40", 585],
        ["09:45", 585],
        ["10:16", 645],
        ["12:50", 800],
        ["13:30", 825],
      ] as const) {
        const c: ScheduleContext = {
          workSchedule,
          timeZone,
          now: at(MON, clock, timeZone),
        };
        const blocks = freeBlocks(c, MON);
        const slots = daySlots(c, MON, 30);
        expect(blocks[0].startMin, `${clock} ${timeZone}`).toBe(first);
        expect(slots[0].startMin, `${clock} ${timeZone}`).toBe(first);
        expect(slots[0].start).toBe(blocks[0].start);
        expect(blocks[0].start).toBeGreaterThanOrEqual(+c.now);
      }
    // A second past the mark moves both on to the next one.
    const late: ScheduleContext = {
      workSchedule,
      timeZone: SYDNEY,
      now: at(MON, "09:45") + 1000,
    };
    expect(freeBlocks(late, MON)[0].startMin).toBe(615);
    expect(daySlots(late, MON, 30)[0].startMin).toBe(615);
    // Every start offered today lies inside a free block.
    const c = { workSchedule, timeZone: SYDNEY, now: at(MON, "09:40") };
    const blocks = freeBlocks(c, MON);
    for (const slot of daySlots(c, MON, 30))
      expect(blocks.some(b => slot.start >= b.start && slot.end <= b.end)).toBe(
        true
      );
  });

  it("decides 'today' in the artist's zone", () => {
    // 6 am Monday in Auckland is still Sunday evening in UTC and 3 am Monday in Brisbane.
    const now = at(MON, "06:00", AUCKLAND);
    expect(freeMinutes(ctx({ timeZone: AUCKLAND, now }), MON)).toBe(480);
    expect(freeMinutes(ctx({ timeZone: AUCKLAND, now }), "2026-03-01")).toBe(0);
    // 4:30 pm Sunday in Brisbane is 7:30 pm in Auckland: Sunday's hours are over there, not in Brisbane.
    const sundayAfternoon = at("2026-03-01", "15:00", BRISBANE);
    expect(
      freeBlocks(
        ctx({ timeZone: BRISBANE, now: sundayAfternoon }),
        "2026-03-01"
      ).map(b => [b.startMin, b.endMin])
    ).toEqual([[900, 960]]);
    expect(
      freeBlocks(
        ctx({ timeZone: AUCKLAND, now: sundayAfternoon }),
        "2026-03-01"
      )
    ).toEqual([]);
  });

  it("counts booked working minutes without time outside hours or over the break", () => {
    const c = ctx({
      busy: [
        sitting(TUE, "08:00", "10:00", 1),
        sitting(TUE, "11:00", "14:00", 2),
        sitting(TUE, "13:30", "14:30", 3),
        sitting(TUE, "16:30", "18:00", 4),
      ],
    });
    // 9-10, 11-12, 1-2:30 and 4:30-5.
    expect(bookedMinutes(c, TUE)).toBe(60 + 60 + 90 + 30);
    expect(bookedMinutes(c, TUE) + freeMinutes(c, TUE)).toBe(
      workMinutes(WEEK, SYDNEY, TUE)
    );
    expect(
      bookedMinutes(ctx({ busy: [sitting(WED, "10:00", "12:00")] }), WED)
    ).toBe(0);
    expect(bookedMinutes({ ...c, excludeAppointmentId: 2 }, TUE)).toBe(
      60 + 60 + 30
    );
  });
});

describe("does a time fit", () => {
  it("accepts a time inside hours and refuses the edges", () => {
    const c = ctx();
    expect(slotFits(c, at(MON, "09:00"), 480)).toBe(true);
    expect(slotFits(c, at(MON, "13:00"), 240)).toBe(true);
    expect(slotFits(c, at(MON, "08:59"), 60)).toBe(false);
    expect(slotFits(c, at(MON, "13:01"), 240)).toBe(false);
    expect(slotFits(c, at(MON, "16:30"), 31)).toBe(false);
    expect(slotFits(c, at(MON, "17:00"), 30)).toBe(false);
    expect(slotFits(c, at(MON, "23:00"), 120)).toBe(false);
  });

  it("says why in the server's words", () => {
    const c = ctx({ busy: [sitting(MON, "10:00", "12:00")] });
    expect(checkSlot(c, at(MON, "13:00"), 120)).toEqual({ ok: true });
    expect(checkSlot(c, at(MON, "08:00"), 120)).toEqual({
      ok: false,
      reason: "hours",
      message: "Starts 1 h before you open at 9:00 am",
    });
    expect(checkSlot(c, at(MON, "16:00"), 180)).toEqual({
      ok: false,
      reason: "hours",
      message: "Ends 2 h after you close at 5:00 pm",
    });
    expect(checkSlot(c, at(SAT, "10:00"), 60)).toEqual({
      ok: false,
      reason: "closed",
      message: "You’re closed on Saturdays",
    });
    expect(checkSlot(c, at(WED, "10:00"), 60)).toMatchObject({
      reason: "closed",
      message: "Wednesday is a design day, not a tattooing day",
    });
    expect(checkSlot(c, at(THU, "10:00"), 60)).toMatchObject({
      reason: "closed",
      message: "Thursday is a personal day, not a tattooing day",
    });
    expect(checkSlot(c, at(TUE, "11:30"), 60)).toEqual({
      ok: false,
      reason: "break",
      message: "Overlaps your break from 12:00 pm to 1:00 pm",
    });
    expect(checkSlot(c, at(MON, "11:00"), 120)).toEqual({
      ok: false,
      reason: "taken",
      message: "This time is already booked",
    });
    expect(
      checkSlot(ctx({ now: at(MON, "10:01") }), at(MON, "10:00"), 60)
    ).toEqual({
      ok: false,
      reason: "past",
      message: "That time has passed",
    });
    expect(checkSlot(c, NaN, 60)).toMatchObject({
      ok: false,
      reason: "invalid",
    });
    expect(checkSlot(c, at(MON, "13:00"), 0)).toMatchObject({
      reason: "invalid",
    });
  });

  it("lets a hand-picked time go ahead on hours never set up, as the server does, but suggests none", () => {
    for (const workSchedule of [null, undefined, "", "not json", {}, []]) {
      const c: ScheduleContext = { workSchedule, timeZone: SYDNEY, now: 0 };
      // The server's judge has nothing to measure against and takes any time without asking.
      expect(
        checkBusinessHours(
          workSchedule,
          SYDNEY,
          new Date(at(MON, "10:00")),
          new Date(at(MON, "11:00"))
        )
      ).toBeNull();
      const check = checkSlot(c, at(MON, "10:00"), 60);
      expect(check).toEqual({
        ok: false,
        reason: "unset",
        message: "Set your working hours to see suggested times",
      });
      expect(mayPick(check)).toBe(true);
      expect(slotFits(c, at(MON, "10:00"), 60)).toBe(false);
      expect(freeSlots(c, { minutes: 60, days: 14 })).toEqual([]);
      expect(daySlots(c, MON, 60)).toEqual([]);
      expect(freeMinutes(c, MON)).toBe(0);
      // Still never in the past, and never over a sitting.
      expect(
        checkSlot({ ...c, now: at(MON, "12:00") }, at(MON, "10:00"), 60)
      ).toMatchObject({ reason: "past" });
      const taken = checkSlot(
        { ...c, busy: [sitting(MON, "10:30", "11:30")] },
        at(MON, "10:00"),
        60
      );
      expect(taken).toMatchObject({ reason: "taken" });
      expect(mayPick(taken)).toBe(false);
    }
    // Refusals the server does make are never waved through.
    expect(mayPick(checkSlot(ctx(), at(SAT, "10:00"), 60))).toBe(false);
    expect(mayPick(checkSlot(ctx(), at(TUE, "11:30"), 60))).toBe(false);
    expect(mayPick(checkSlot(ctx(), at(MON, "16:00"), 120))).toBe(false);
    expect(mayPick(checkSlot(ctx(), at(MON, "10:00"), 60))).toBe(true);
  });

  it("never lets a sitting touch the break, however long it is", () => {
    const c = ctx();
    // Ends as the break starts, and starts as it ends: fine.
    expect(slotFits(c, at(TUE, "09:00"), 180)).toBe(true);
    expect(slotFits(c, at(TUE, "13:00"), 240)).toBe(true);
    // Into, out of, inside and right across the break: never.
    expect(slotFits(c, at(TUE, "11:00"), 90)).toBe(false);
    expect(slotFits(c, at(TUE, "12:30"), 90)).toBe(false);
    expect(slotFits(c, at(TUE, "12:00"), 60)).toBe(false);
    expect(slotFits(c, at(TUE, "12:15"), 30)).toBe(false);
    expect(slotFits(c, at(TUE, "11:00"), 180)).toBe(false);
    expect(slotFits(c, at(TUE, "09:00"), 480)).toBe(false);
  });

  it("treats back-to-back sittings as clear and any shared minute as a clash", () => {
    const c = ctx({ busy: [sitting(MON, "11:00", "13:00", "a")] });
    expect(slotFits(c, at(MON, "09:00"), 120)).toBe(true);
    expect(slotFits(c, at(MON, "13:00"), 120)).toBe(true);
    expect(slotFits(c, at(MON, "09:30"), 120)).toBe(false);
    expect(slotFits(c, at(MON, "12:59"), 60)).toBe(false);
    expect(slotFits(c, at(MON, "10:00"), 240)).toBe(false);
    expect(slotFits(c, at(MON, "11:30"), 30)).toBe(false);
    expect(
      slotFits({ ...c, excludeAppointmentId: "a" }, at(MON, "11:30"), 30)
    ).toBe(true);
    // A range with no usable times holds nothing.
    expect(
      slotFits(
        ctx({
          busy: [
            { start: "nonsense", end: "nonsense" },
            { start: at(MON, "12:00"), end: at(MON, "10:00") },
          ],
        }),
        at(MON, "10:00"),
        120
      )
    ).toBe(true);
  });

  it("describes a hand-picked time outside hours, and stays quiet inside them", () => {
    expect(outOfHours(WEEK, SYDNEY, at(MON, "10:00"), 120)).toBeNull();
    expect(outOfHours(WEEK, SYDNEY, at(MON, "15:30"), 180)).toBe(
      "Ends 1 h 30 min after you close at 5:00 pm"
    );
    expect(outOfHours(WEEK, SYDNEY, at(SUN, "08:00"), 600)).toBe(
      "Starts 2 h before you open at 10:00 am and ends 2 h after you close at 4:00 pm"
    );
    expect(outOfHours(WEEK, SYDNEY, at(TUE, "10:00"), 240)).toBe(
      "Overlaps your break from 12:00 pm to 1:00 pm"
    );
    expect(outOfHours(WEEK, SYDNEY, at(WED, "10:00"), 60)).toBe(
      "Wednesday is a design day, not a tattooing day"
    );
    // The same instant is judged on the artist's clock: 10 am Monday in Brisbane is 11 am in Sydney.
    expect(outOfHours(WEEK, BRISBANE, at(MON, "16:30", SYDNEY), 60)).toBeNull();
    expect(outOfHours(WEEK, SYDNEY, at(MON, "16:30", SYDNEY), 60)).toBe(
      "Ends 30 min after you close at 5:00 pm"
    );
    const issue = outOfHoursIssue(WEEK, SYDNEY, at(SAT, "10:00"), 60);
    expect(issue).toMatchObject({ reason: "closed", dayType: "off" });
    expect(issue?.key).toBe(
      `${new Date(at(SAT, "10:00")).toISOString()}/${new Date(at(SAT, "11:00")).toISOString()}`
    );
  });
});

describe("start times on one day", () => {
  it("offers every half hour that fits between opening and closing", () => {
    expect(clocks(daySlots(ctx(), MON, 240))).toEqual([
      "09:00",
      "09:30",
      "10:00",
      "10:30",
      "11:00",
      "11:30",
      "12:00",
      "12:30",
      "13:00",
    ]);
    expect(clocks(daySlots(ctx(), MON, 480))).toEqual(["09:00"]);
    expect(daySlots(ctx(), MON, 481)).toEqual([]);
    expect(clocks(daySlots(ctx(), MON, 420, { step: 60 }))).toEqual([
      "09:00",
      "10:00",
    ]);
    expect(daySlots(ctx(), MON, 0)).toEqual([]);
  });

  it("offers nothing on closed, design and personal days", () => {
    for (const day of [SAT, WED, THU])
      expect(daySlots(ctx(), day, 30)).toEqual([]);
  });

  it("keeps each sitting on one side of the break", () => {
    expect(clocks(daySlots(ctx(), TUE, 180))).toEqual([
      "09:00",
      "13:00",
      "13:30",
      "14:00",
    ]);
    expect(clocks(daySlots(ctx(), TUE, 240))).toEqual(["13:00"]);
    // Longer than either side: nothing, rather than a sitting run through the break.
    expect(daySlots(ctx(), TUE, 300)).toEqual([]);
  });

  it("offers the end of an off-grid break as a start", () => {
    const workSchedule = {
      monday: {
        enabled: true,
        start: "09:00",
        end: "17:00",
        breaks: [{ start: "12:10", end: "12:50" }],
      },
    };
    expect(
      clocks(daySlots({ workSchedule, timeZone: SYDNEY, now: 0 }, MON, 180))
    ).toEqual(["09:00", "12:50", "13:00", "13:30", "14:00"]);
  });

  it("works around sittings and returns full slot details", () => {
    const c = ctx({
      busy: [
        sitting(MON, "11:00", "13:10", "x"),
        sitting(MON, "15:30", "16:00"),
      ],
    });
    const slots = daySlots(c, MON, 120);
    expect(clocks(slots)).toEqual(["09:00", "13:30"]);
    expect(slots[1]).toEqual({
      dayKey: MON,
      start: at(MON, "13:30"),
      end: at(MON, "15:30"),
      startMin: 810,
      minutes: 120,
    });
    expect(
      clocks(daySlots({ ...c, excludeAppointmentId: "x" }, MON, 120))
    ).toEqual([
      "09:00",
      "09:30",
      "10:00",
      "10:30",
      "11:00",
      "11:30",
      "12:00",
      "12:30",
      "13:00",
      "13:30",
    ]);
  });

  it("never offers a start in the past, and honours notice", () => {
    const c = ctx({ now: at(MON, "11:10") });
    expect(clocks(daySlots(c, MON, 120))).toEqual([
      "11:30",
      "12:00",
      "12:30",
      "13:00",
      "13:30",
      "14:00",
      "14:30",
      "15:00",
    ]);
    expect(clocks(daySlots(c, MON, 120, { leadMinutes: 60 }))[0]).toBe("12:30");
    expect(clocks(daySlots(ctx({ now: at(MON, "11:30") }), MON, 120))[0]).toBe(
      "11:30"
    );
    expect(daySlots(ctx({ now: at(MON, "15:01") }), MON, 120)).toEqual([]);
    expect(daySlots(c, "2026-03-01", 60)).toEqual([]);
    expect(daySlots(ctx({ now: at(TUE, "00:00") }), MON, 60)).toEqual([]);
  });

  it("keeps the grid on the opening time when hours start off the half hour", () => {
    const workSchedule = {
      monday: { enabled: true, start: "09:15", end: "12:00" },
    };
    expect(
      clocks(daySlots({ workSchedule, timeZone: SYDNEY, now: 0 }, MON, 60))
    ).toEqual(["09:15", "09:45", "10:15", "10:45"]);
  });
});

describe("next free start times", () => {
  it("looks forward from now with an hour's notice, one per day, three by default", () => {
    // Sunday 1 March, 8 am: Sunday opens at 10.
    expect(freeSlots(ctx(), { minutes: 180 }).map(s => wall(s.start))).toEqual([
      "Sun 2026-03-01 10:00",
      "Mon 2026-03-02 09:00",
      "Tue 2026-03-03 09:00",
    ]);
    // Notice pushes the first one on.
    expect(
      wall(
        freeSlots(ctx({ now: at("2026-03-01", "09:40") }), { minutes: 180 })[0]
          .start
      )
    ).toBe("Sun 2026-03-01 11:00");
    expect(
      wall(
        freeSlots(ctx({ now: at("2026-03-01", "09:40") }), {
          minutes: 180,
          leadMinutes: 0,
        })[0].start
      )
    ).toBe("Sun 2026-03-01 10:00");
  });

  it("skips closed, design and personal days and full days", () => {
    const c = ctx({
      now: at(TUE, "18:00"),
      busy: [sitting(FRI, "09:00", "17:00")],
    });
    expect(
      freeSlots(c, { minutes: 240, limit: 4 }).map(s => wall(s.start))
    ).toEqual([
      "Sun 2026-03-08 10:00",
      "Mon 2026-03-09 09:00",
      "Tue 2026-03-10 13:00",
      "Fri 2026-03-13 09:00",
    ]);
  });

  it("spreads several slots across a day and respects limit, from and days", () => {
    const c = ctx({ now: at(MON, "06:00") });
    expect(
      freeSlots(c, { minutes: 120, perDay: 2, limit: 7 }).map(s =>
        wall(s.start)
      )
    ).toEqual([
      "Mon 2026-03-02 09:00",
      "Mon 2026-03-02 11:00",
      "Tue 2026-03-03 09:00",
      "Tue 2026-03-03 13:00",
      "Fri 2026-03-06 09:00",
      "Fri 2026-03-06 11:00",
      "Sun 2026-03-08 10:00",
    ]);
    expect(
      freeSlots(c, { minutes: 120, perDay: 2, limit: 2, spread: false }).map(
        s => wall(s.start)
      )
    ).toEqual(["Mon 2026-03-02 09:00", "Mon 2026-03-02 09:30"]);
    expect(
      freeSlots(c, { minutes: 120, from: at(FRI, "14:10"), limit: 2 }).map(s =>
        wall(s.start)
      )
    ).toEqual(["Fri 2026-03-06 14:30", "Sun 2026-03-08 10:00"]);
    // A `from` already behind us never drags suggestions into the past.
    expect(
      wall(
        freeSlots(c, { minutes: 120, from: at("2026-02-01", "09:00") })[0].start
      )
    ).toBe("Mon 2026-03-02 09:00");
    expect(
      freeSlots(ctx({ now: at(TUE, "18:00") }), { minutes: 60, days: 3 })
    ).toEqual([]);
    expect(freeSlots(c, { minutes: 600 })).toEqual([]);
  });

  it("every suggestion, through a whole year in Sydney, Brisbane and Auckland, is inside the selected days and hours", () => {
    const lengths = [45, 240, 480];
    for (const timeZone of [SYDNEY, BRISBANE, AUCKLAND]) {
      // Start mid-afternoon on a Thursday so 'today' is partly gone; the year covers both changeovers.
      const now = instantAt("2026-01-01", 14 * 60 + 20, timeZone);
      const busy: BusyRange[] = [];
      for (let i = 0; i < 366; i += 3) {
        const day = addDays("2026-01-01", i);
        busy.push({
          id: i,
          start: instantAt(day, 10 * 60 + (i % 4) * 15, timeZone),
          end: instantAt(day, 12 * 60 + (i % 7) * 20, timeZone),
        });
      }
      const c: ScheduleContext = { workSchedule: WEEK, timeZone, now, busy };
      // One sample day a week, moved on a weekday each time so every weekday comes up, plus the
      // changeover Sundays of Sydney and Auckland (Brisbane's hours are the same on them).
      const days = Array.from({ length: 53 }, (_, i) =>
        addDays("2026-01-01", i * 7 + (i % 7))
      );
      for (const sunday of ["2026-04-05", "2026-09-27", "2026-10-04"])
        if (!days.includes(sunday)) days.push(sunday);
      for (const minutes of lengths) {
        let offered = 0;
        for (const dayKey of days) {
          const found = freeSlots(c, {
            minutes,
            from: instantAt(dayKey, 0, timeZone),
            days: 1,
            perDay: 3,
            limit: 3,
            spread: false,
          });
          for (let j = 0; j < found.length; j++) {
            expectInsideHours(found[j], c);
            expect(found[j].dayKey).toBe(dayKey);
            expect(found[j].start).toBeGreaterThanOrEqual(now + 60 * MIN);
            if (j) expect(found[j].start).toBeGreaterThan(found[j - 1].start);
          }
          offered += found.length;
        }
        expect(offered).toBeGreaterThan(minutes <= 240 ? 40 : 0);
      }
    }
  });

  it("every start a day offers, and every free block, stays inside hours through the changeover weeks", () => {
    const weeks = ["2026-03-30", "2026-09-21", "2026-09-28", "2027-03-29"];
    for (const timeZone of [SYDNEY, BRISBANE, AUCKLAND])
      for (const monday of weeks) {
        const now = instantAt(monday, 0, timeZone);
        for (let d = 0; d < 9; d++) {
          const dayKey = addDays(monday, d);
          const c: ScheduleContext = {
            workSchedule: WEEK,
            timeZone,
            now,
            busy: [
              // Off the half-hour grid, and leaving no sliver under 30 minutes beside the break.
              {
                start: instantAt(dayKey, 10 * 60 + 30, timeZone),
                end: instantAt(dayKey, 11 * 60 + 15, timeZone),
              },
            ],
          };
          const hours = dayHours(WEEK, timeZone, dayKey);
          // One length a day, turning through short, middling and long.
          const minutes = [45, 120, 300][d % 3];
          for (const slot of daySlots(c, dayKey, minutes)) {
            expectInsideHours(slot, c);
            expect(slotFits(c, slot.start, minutes)).toBe(true);
          }
          for (const block of freeBlocks(c, dayKey)) {
            expect(block.startMin).toBeGreaterThanOrEqual(
              hours.opensAt ?? Infinity
            );
            expect(block.endMin).toBeLessThanOrEqual(
              hours.closesAt ?? -Infinity
            );
            expect(dayKeyOf(block.start, timeZone)).toBe(dayKey);
            expect(minuteOfDay(block.start, timeZone)).toBe(block.startMin);
            expect(block.minutes).toBe((block.end - block.start) / MIN);
            expect(slotFits(c, block.start, block.minutes)).toBe(true);
          }
          expect(freeMinutes(c, dayKey) + bookedMinutes(c, dayKey)).toBe(
            hours.workMinutes
          );
        }
      }
  });
});

describe("daylight saving", () => {
  // Sydney: clocks go forward Sunday 4 October 2026 (2 am -> 3 am), back Sunday 5 April 2026 (3 am -> 2 am).
  // Auckland: forward Sunday 27 September 2026 (2 am -> 3 am), back Sunday 5 April 2026 (3 am -> 2 am).
  // Brisbane never changes.
  const CHANGES = [
    { timeZone: SYDNEY, forward: "2026-10-04", back: "2026-04-05" },
    { timeZone: AUCKLAND, forward: "2026-09-27", back: "2026-04-05" },
  ];

  it("keeps Sunday's hours on the wall clock on both changeover days", () => {
    for (const { timeZone, forward, back } of CHANGES)
      for (const day of [forward, back]) {
        const c = ctx({
          timeZone,
          now: instantAt(addDays(day, -1), 600, timeZone),
        });
        const slots = daySlots(c, day, 180);
        expect(clocks(slots, timeZone)).toEqual([
          "10:00",
          "10:30",
          "11:00",
          "11:30",
          "12:00",
          "12:30",
          "13:00",
        ]);
        expect(
          freeBlocks(c, day).map(b => [b.startMin, b.endMin, b.minutes])
        ).toEqual([[600, 960, 360]]);
        expect(workMinutes(WEEK, timeZone, day)).toBe(360);
      }
  });

  it("puts the same wall-clock start at a different instant either side of the change", () => {
    // Sydney 10 am: UTC+11 the Sunday before the change back, UTC+10 on the day.
    expect(
      new Date(
        daySlots(ctx({ now: 0 }), "2026-03-29", 60)[0].start
      ).toISOString()
    ).toBe("2026-03-28T23:00:00.000Z");
    expect(
      new Date(
        daySlots(ctx({ now: 0 }), "2026-04-05", 60)[0].start
      ).toISOString()
    ).toBe("2026-04-05T00:00:00.000Z");
    // Auckland 10 am: UTC+12 before clocks go forward, UTC+13 on the day.
    const nz = ctx({ timeZone: AUCKLAND, now: 0 });
    expect(
      new Date(daySlots(nz, "2026-09-20", 60)[0].start).toISOString()
    ).toBe("2026-09-19T22:00:00.000Z");
    expect(
      new Date(daySlots(nz, "2026-09-27", 60)[0].start).toISOString()
    ).toBe("2026-09-26T21:00:00.000Z");
    // Brisbane 10 am is always UTC+10.
    const qld = ctx({ timeZone: BRISBANE, now: 0 });
    for (const day of ["2026-03-29", "2026-04-05", "2026-09-27", "2026-10-04"])
      expect(new Date(daySlots(qld, day, 60)[0].start).toISOString()).toBe(
        `${addDays(day, 0)}T00:00:00.000Z`
      );
  });

  it("measures hours that span the change in real minutes and skips clock times that do not exist", () => {
    const workSchedule = {
      sunday: { enabled: true, start: "00:00", end: "08:00" },
    };
    const now = 0;
    // Clocks forward: 2:00 to 2:59 does not exist, the day is 7 hours long.
    for (const { timeZone, forward } of CHANGES) {
      const c = { workSchedule, timeZone, now };
      expect(workMinutes(workSchedule, timeZone, forward)).toBe(420);
      expect(freeMinutes(c, forward)).toBe(420);
      const offered = clocks(daySlots(c, forward, 60), timeZone);
      expect(offered).not.toContain("02:00");
      expect(offered).not.toContain("02:30");
      expect(offered).toContain("01:30");
      expect(offered).toContain("03:00");
      expect(offered[offered.length - 1]).toBe("07:00");
      // A 7-hour sitting fits the shortened day exactly; 7 h 1 min does not.
      expect(clocks(daySlots(c, forward, 420), timeZone)).toEqual(["00:00"]);
      expect(daySlots(c, forward, 421)).toEqual([]);
      for (const slot of daySlots(c, forward, 90)) {
        expect(dayKeyOf(slot.end, timeZone)).toBe(forward);
        expect(minuteOfDay(slot.end - 1, timeZone)).toBeLessThan(480);
        expect(
          checkBusinessHours(
            workSchedule,
            timeZone,
            new Date(slot.start),
            new Date(slot.end)
          )
        ).toBeNull();
      }
    }
    // Clocks back: the day is 9 hours long.
    for (const { timeZone, back } of CHANGES) {
      const c = { workSchedule, timeZone, now };
      expect(workMinutes(workSchedule, timeZone, back)).toBe(540);
      expect(freeMinutes(c, back)).toBe(540);
      expect(daySlots(c, back, 540)).toHaveLength(1);
      expect(daySlots(c, back, 541)).toEqual([]);
      for (const slot of daySlots(c, back, 90)) {
        expect(slot.end).toBeLessThanOrEqual(instantAt(back, 480, timeZone));
        expect(
          checkBusinessHours(
            workSchedule,
            timeZone,
            new Date(slot.start),
            new Date(slot.end)
          )
        ).toBeNull();
      }
    }
    // Brisbane: always 8 hours.
    for (const day of ["2026-04-05", "2026-10-04"]) {
      expect(workMinutes(workSchedule, BRISBANE, day)).toBe(480);
      expect(
        daySlots({ workSchedule, timeZone: BRISBANE, now }, day, 60)
      ).toHaveLength(15);
    }
  });

  it("cuts today at the right moment on a changeover day", () => {
    // Sydney, clocks went forward at 2 am; it is now 12:10 pm on the wall.
    const c = ctx({ now: at("2026-10-04", "12:10") });
    expect(
      freeBlocks(c, "2026-10-04").map(b => [b.startMin, b.endMin, b.minutes])
    ).toEqual([[750, 960, 210]]);
    expect(clocks(daySlots(c, "2026-10-04", 120))).toEqual([
      "12:30",
      "13:00",
      "13:30",
      "14:00",
    ]);
  });

  it("holds a weekly rhythm at the same clock time across the change, in real time 167 or 169 hours apart", () => {
    const first = at("2026-09-28", "10:00");
    const sydney = rhythmStarts(first, 3, "weekly", SYDNEY);
    expect(sydney.map(s => wall(s))).toEqual([
      "Mon 2026-09-28 10:00",
      "Mon 2026-10-05 10:00",
      "Mon 2026-10-12 10:00",
    ]);
    expect((sydney[1] - sydney[0]) / 3600000).toBe(167);
    expect((sydney[2] - sydney[1]) / 3600000).toBe(168);
    const back = rhythmStarts(at("2026-03-30", "10:00"), 2, "weekly", SYDNEY);
    expect((back[1] - back[0]) / 3600000).toBe(169);
    expect(wall(back[1])).toBe("Mon 2026-04-06 10:00");
    const nzFirst = at("2026-09-21", "10:00", AUCKLAND);
    const nz = rhythmStarts(nzFirst, 2, "biweekly", AUCKLAND);
    expect(wall(nz[1], AUCKLAND)).toBe("Mon 2026-10-05 10:00");
    expect((nz[1] - nz[0]) / 3600000).toBe(14 * 24 - 1);
    const qld = rhythmStarts(
      at("2026-09-28", "10:00", BRISBANE),
      2,
      "weekly",
      BRISBANE
    );
    expect((qld[1] - qld[0]) / 3600000).toBe(168);
  });

  it("gives a Brisbane artist Brisbane hours even when the same instants are odd hours in Sydney", () => {
    const now = at("2026-12-06", "20:00", BRISBANE);
    const c = ctx({ timeZone: BRISBANE, now });
    const [slot] = freeSlots(c, { minutes: 480 });
    expect(wall(slot.start, BRISBANE)).toBe("Mon 2026-12-07 09:00");
    // In summer that is 10 am to 6 pm in Sydney: outside a Sydney artist's 9 to 5.
    expect(slotFits(ctx({ now }), slot.start, 480)).toBe(false);
    expect(slotFits(c, slot.start, 480)).toBe(true);
  });
});

describe("rhythm for several sittings", () => {
  const first = at(MON, "10:00");

  it("spaces sittings on the same weekday at the same time", () => {
    expect(rhythmStarts(first, 3, "weekly", SYDNEY).map(s => wall(s))).toEqual([
      "Mon 2026-03-02 10:00",
      "Mon 2026-03-09 10:00",
      "Mon 2026-03-16 10:00",
    ]);
    expect(wall(rhythmStarts(first, 2, "biweekly", SYDNEY)[1])).toBe(
      "Mon 2026-03-16 10:00"
    );
    // Monthly is the same day of each calendar month, as the server and the offer screens read it.
    expect(rhythmStarts(first, 3, "monthly", SYDNEY).map(s => wall(s))).toEqual(
      ["Mon 2026-03-02 10:00", "Thu 2026-04-02 10:00", "Sat 2026-05-02 10:00"]
    );
    expect(rhythmStarts(first, 0, "weekly", SYDNEY)).toEqual([]);
  });

  it("chooses weekly when every week is free", () => {
    const plan = autoRhythm(ctx(), first, 4, 180);
    expect(plan).toMatchObject({ rhythm: "weekly", adjusted: [], clashes: [] });
    expect(plan.starts.map(s => wall(s))).toEqual([
      "Mon 2026-03-02 10:00",
      "Mon 2026-03-09 10:00",
      "Mon 2026-03-16 10:00",
      "Mon 2026-03-23 10:00",
    ]);
  });

  it("holds monthly to the last day of a shorter month, at the same wall-clock time", () => {
    const end = at("2026-01-31", "10:00");
    expect(rhythmStarts(end, 4, "monthly", SYDNEY).map(s => wall(s))).toEqual([
      "Sat 2026-01-31 10:00",
      "Sat 2026-02-28 10:00",
      "Tue 2026-03-31 10:00",
      "Thu 2026-04-30 10:00",
    ]);
    // A leap year, a year's turn, and the clock held across Sydney's April change.
    expect(
      rhythmStarts(at("2027-12-31", "09:30"), 3, "monthly", SYDNEY).map(s =>
        wall(s)
      )
    ).toEqual([
      "Fri 2027-12-31 09:30",
      "Mon 2028-01-31 09:30",
      "Tue 2028-02-29 09:30",
    ]);
    const [march, april] = rhythmStarts(
      at("2026-03-15", "10:00"),
      2,
      "monthly",
      SYDNEY
    );
    expect(wall(april)).toBe("Wed 2026-04-15 10:00");
    expect((april - march) / MIN).toBe(31 * 1440 + 60);
  });

  it("words each rhythm as the offer screens do", () => {
    expect(rhythmLabel("weekly")).toBe("Weekly");
    expect(rhythmLabel("biweekly")).toBe("Every two weeks");
    expect(rhythmLabel("monthly")).toBe("Monthly");
  });

  it("falls to every two weeks, then monthly, when the closer rhythm clashes", () => {
    // Every day open 9 to 5, so a monthly date is open whatever weekday it lands on.
    const everyDay = Object.fromEntries(
      Object.keys(WEEK).map(day => [
        day,
        { enabled: true, start: "09:00", end: "17:00" },
      ])
    );
    const secondWeek = ctx({
      workSchedule: everyDay,
      busy: [sitting("2026-03-09", "09:00", "12:00")],
    });
    expect(autoRhythm(secondWeek, first, 3, 180).rhythm).toBe("biweekly");
    const both = ctx({
      workSchedule: everyDay,
      busy: [
        sitting("2026-03-09", "09:00", "12:00"),
        sitting("2026-03-16", "12:00", "14:00"),
      ],
    });
    const plan = autoRhythm(both, first, 3, 180);
    expect(plan.rhythm).toBe("monthly");
    expect(plan.starts.map(s => wall(s))).toEqual([
      "Mon 2026-03-02 10:00",
      "Thu 2026-04-02 10:00",
      "Sat 2026-05-02 10:00",
    ]);
    expect(checkStarts(both, plan.starts, 180)).toEqual([]);
    // With the artist's real week a monthly date lands on Thursday's personal day: never offered whole.
    const real = autoRhythm(ctx({ busy: both.busy }), first, 3, 180);
    expect(real.rhythm).toBe("weekly");
    expect(checkStarts(ctx({ busy: both.busy }), real.starts, 180)).toEqual([]);
  });

  it("moves a clashing date to the next free time inside hours when no rhythm is clear", () => {
    const busy = [
      sitting("2026-03-09", "09:00", "17:00", "w2"),
      sitting("2026-03-16", "09:00", "17:00", "w3"),
      sitting("2026-03-30", "09:00", "17:00", "w5"),
    ];
    const c = ctx({ busy });
    const plan = autoRhythm(c, first, 3, 180);
    expect(plan).toMatchObject({
      rhythm: "weekly",
      adjusted: [1, 2],
      clashes: [],
    });
    // Monday full -> Tuesday (around the break); the next Monday full -> that Tuesday.
    expect(plan.starts.map(s => wall(s))).toEqual([
      "Mon 2026-03-02 10:00",
      "Tue 2026-03-10 09:00",
      "Tue 2026-03-17 09:00",
    ]);
    plan.starts.forEach(start =>
      expectInsideHours(
        {
          dayKey: dayKeyOf(start, SYDNEY),
          start,
          end: start + 180 * MIN,
          startMin: minuteOfDay(start, SYDNEY),
          minutes: 180,
        },
        c
      )
    );
    expect(checkStarts(c, plan.starts, 180)).toEqual([]);
  });

  it("never leaves two sittings of one plan on top of each other, and keeps them in order", () => {
    // Only Mondays are open; the three after the first are full, and so is the fourth week's, so no
    // rhythm fits whole.
    const workSchedule = {
      monday: { enabled: true, start: "09:00", end: "13:00" },
    };
    const busy = ["2026-03-09", "2026-03-16", "2026-03-23", "2026-04-27"].map(
      day => sitting(day, "09:00", "13:00")
    );
    const c = {
      workSchedule,
      timeZone: SYDNEY,
      now: at("2026-03-01", "08:00"),
      busy,
    };
    const plan = autoRhythm(c, at(MON, "09:00"), 4, 240);
    expect(plan.starts.map(s => wall(s))).toEqual([
      "Mon 2026-03-02 09:00",
      "Mon 2026-03-30 09:00",
      "Mon 2026-04-06 09:00",
      "Mon 2026-04-13 09:00",
    ]);
    expect(plan.adjusted).toEqual([1, 2, 3]);
    expect(new Set(plan.starts).size).toBe(4);
    expect(checkStarts(c, plan.starts, 240)).toEqual([]);
  });

  it("moves a first date that is closed or past, and reports what it cannot place", () => {
    const c = ctx();
    const closed = autoRhythm(c, at(SAT, "10:00"), 1, 120);
    expect(closed.adjusted).toEqual([0]);
    expect(wall(closed.starts[0])).toBe("Sun 2026-03-08 10:00");
    const past = autoRhythm(
      ctx({ now: at(MON, "12:10") }),
      at(MON, "10:00"),
      1,
      120
    );
    expect(wall(past.starts[0])).toBe("Mon 2026-03-02 12:30");
    // Nothing is ever long enough: the dates are reported as clashes, not passed off as free.
    const never = autoRhythm(c, first, 2, 600);
    expect(never.clashes).toEqual([0, 1]);
    expect(never.adjusted).toEqual([]);
  });

  it("holds the count between 1 and 52", () => {
    expect(autoRhythm(ctx(), first, 0, 60).starts).toHaveLength(1);
    expect(autoRhythm(ctx(), first, 99, 60).starts).toHaveLength(52);
  });

  it("counts the plan's own sittings as taken when checking", () => {
    const starts = [at(MON, "10:00"), at(MON, "11:00"), at(SAT, "10:00")];
    expect(checkStarts(ctx(), starts, 120)).toEqual([0, 1, 2]);
    expect(
      checkStarts(ctx(), [at(MON, "10:00"), at(MON, "12:00")], 120)
    ).toEqual([]);
  });
});

describe("what free time is worth", () => {
  const services = [
    { name: "Consult", duration: 30, price: 0 },
    { name: "Half day", duration: 240, price: 800 },
    { name: "Full day", duration: 480, price: 2000 },
  ];

  it("uses the hourly rate of the first priced service", () => {
    expect(hourlyRateCents(services)).toBe(20000);
    expect(hourlyRateCents([])).toBe(0);
    expect(hourlyRateCents([{ duration: 0, price: 500 }])).toBe(0);
  });

  it("rounds to the nearest $50 and is zero without a rate or free time", () => {
    expect(fillWorth(480, services)).toBe(160000);
    expect(fillWorth(100, services)).toBe(35000);
    expect(fillWorth(7, services)).toBe(0);
    expect(fillWorth(0, services)).toBe(0);
    expect(fillWorth(-60, services)).toBe(0);
    expect(fillWorth(240, [])).toBe(0);
    // The same figure the Fill sheet has always shown.
    const legacy = (free: number) =>
      Math.round((((800 * 100) / 240) * free) / 5000) * 5000;
    for (const free of [30, 90, 135, 150, 270, 480])
      expect(fillWorth(free, services)).toBe(legacy(free));
  });

  it("values only time inside working hours", () => {
    const c = ctx({ busy: [sitting(TUE, "09:00", "12:00")] });
    // Tuesday: 7 working hours, 3 booked, the break is not counted.
    expect(fillDay(c, TUE, services)).toEqual({
      freeMinutes: 240,
      worthCents: 80000,
      show: true,
    });
    expect(fillDay(c, MON, services)).toEqual({
      freeMinutes: 480,
      worthCents: 160000,
      show: true,
    });
    for (const day of [SAT, WED, THU])
      expect(fillDay(c, day, services)).toEqual({
        freeMinutes: 0,
        worthCents: 0,
        show: false,
      });
  });

  it("is not shown with under two free hours, on past days, or once today has run out", () => {
    const nearlyFull = ctx({ busy: [sitting(MON, "09:00", "15:30")] });
    expect(fillDay(nearlyFull, MON, services)).toEqual({
      freeMinutes: 90,
      worthCents: 30000,
      show: false,
    });
    expect(fillDay(ctx({ now: at(TUE, "08:00") }), MON, services).show).toBe(
      false
    );
    expect(fillDay(ctx({ now: at(MON, "13:00") }), MON, services)).toEqual({
      freeMinutes: 240,
      worthCents: 80000,
      show: true,
    });
    expect(
      fillDay(ctx({ now: at(MON, "15:10") }), MON, services)
    ).toMatchObject({
      freeMinutes: 90,
      show: false,
    });
  });
});

/** Whether a sitting fits, worked out by hand on the artist's wall clock: the oracle for slotFits. */
function fitsByHand(c: ScheduleContext, start: number, minutes: number) {
  const end = start + minutes * MIN;
  const read = (instant: number) =>
    formatInTimeZone(new Date(instant), c.timeZone, "yyyy-MM-dd EEEE HH:mm");
  const [day, weekday, clock] = read(start).split(" ");
  const mins = (text: string) =>
    Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
  const row = (WEEK as Record<string, (typeof WEEK)["tuesday"] | undefined>)[
    weekday.toLowerCase()
  ];
  if (!row || !row.enabled || (row.type ?? "work") !== "work") return false;
  if (mins(clock) < mins(row.start)) return false;
  const [endDay, , endClock] = read(end).split(" ");
  if (endDay !== day && !(endClock === "00:00" && mins(row.end) === 1440))
    return false;
  const from = mins(clock),
    to = mins(endClock);
  if (from < mins(row.start) || to > mins(row.end) || to <= from) return false;
  for (const pause of row.breaks ?? [])
    if (from < mins(pause.end) && to > mins(pause.start)) return false;
  if (start < +new Date(c.now)) return false;
  return !(c.busy ?? []).some(
    range =>
      !moving(c, range) &&
      start < +new Date(range.end) &&
      end > +new Date(range.start)
  );
}

describe("every time judged, exhaustively", () => {
  // Each zone's changeover weeks plus one ordinary week, at one length per zone. Brisbane never
  // changes: it is checked on Sydney's changeover weeks, where Sydney's clocks would mislead it.
  const PLAN = [
    {
      timeZone: SYDNEY,
      minutes: 135,
      weeks: ["2026-03-30", "2026-09-28", MON],
    },
    {
      timeZone: BRISBANE,
      minutes: 300,
      weeks: ["2026-03-30", "2026-09-28", MON],
    },
    {
      timeZone: AUCKLAND,
      minutes: 30,
      weeks: ["2026-03-30", "2026-09-21", MON],
    },
  ];
  // Monday cut at now, Tuesday's break, the design day, Friday's moved sitting, the closed Saturday,
  // the changeover Sunday and the next Monday's early sitting.
  const DAYS = [0, 1, 2, 4, 5, 6, 7];

  it("agrees with a by-hand reading of the hours for every quarter hour of changeover weeks and an ordinary one", () => {
    for (const { timeZone, minutes, weeks } of PLAN)
      for (const monday of weeks) {
        const now = instantAt(monday, 13 * 60 + 5, timeZone);
        const busy: BusyRange[] = [
          // Spans Tuesday's break, starts before Monday's opening, sits on Sunday the changeover day.
          sitting(addDays(monday, 1), "11:30", "13:30", "across", timeZone),
          sitting(addDays(monday, 7), "08:00", "10:00", "early", timeZone),
          sitting(addDays(monday, 6), "13:00", "14:15", "sunday", timeZone),
          sitting(addDays(monday, 4), "15:00", "16:00", "moving", timeZone),
        ];
        for (const excludeAppointmentId of [undefined, "moving"]) {
          const c: ScheduleContext = {
            workSchedule: WEEK,
            timeZone,
            now,
            busy,
            excludeAppointmentId,
          };
          for (const d of excludeAppointmentId ? [4] : DAYS) {
            const dayKey = addDays(monday, d);
            const midnight = instantAt(dayKey, 0, timeZone);
            const next = instantAt(addDays(dayKey, 1), 0, timeZone);
            const fits: number[] = [];
            for (let t = midnight; t < next; t += 15 * MIN) {
              const ok = slotFits(c, t, minutes);
              const byHand = fitsByHand(c, t, minutes);
              // The label is read only on a disagreement: reading clocks is the slow part.
              if (ok !== byHand)
                expect(ok, `${wall(t, timeZone)} ${minutes} ${timeZone}`).toBe(
                  byHand
                );
              if (ok) {
                // Whatever we accept, the server's judge accepts too.
                expect(
                  checkBusinessHours(
                    WEEK,
                    timeZone,
                    new Date(t),
                    new Date(t + minutes * MIN)
                  )
                ).toBeNull();
                if (minuteOfDay(t, timeZone) % 30 === 0) fits.push(t);
              }
            }
            // The day's offered starts are exactly the half hours that fit.
            expect(
              daySlots(c, dayKey, minutes).map(s => s.start),
              `${dayKey} ${minutes} ${timeZone}`
            ).toEqual(fits);
          }
        }
      }
  });

  it("finds no time at all in a week of closed, design and personal days", () => {
    const workSchedule = {
      monday: { enabled: false, start: "09:00", end: "17:00" },
      tuesday: { enabled: true, type: "design", start: "09:00", end: "17:00" },
      wednesday: {
        enabled: true,
        type: "personal",
        start: "09:00",
        end: "17:00",
      },
      thursday: { enabled: "false", start: "09:00", end: "17:00" },
    };
    for (const timeZone of ZONES) {
      const c = { workSchedule, timeZone, now: 0 };
      expect(freeSlots(c, { minutes: 30, days: 30 })).toEqual([]);
      for (let d = 0; d < 7; d++) {
        expect(freeMinutes(c, addDays(MON, d))).toBe(0);
        expect(daySlots(c, addDays(MON, d), 30)).toEqual([]);
      }
      expect(fillDay(c, MON, [{ duration: 60, price: 100 }]).show).toBe(false);
    }
  });
});

describe("busy time from the server", () => {
  it("reads database times with no offset as UTC, as the server does", () => {
    const busy = busyFromSittings([
      { id: 7, startTime: "2026-03-01 22:00:00", endTime: "2026-03-02 01:00" },
    ]);
    // 22:00 UTC Sunday is 9 am Monday in Sydney summer time.
    const c = ctx({ busy });
    expect(freeBlocks(c, MON).map(b => [b.startMin, b.endMin])).toEqual([
      [720, 1020],
    ]);
    expect(slotFits(c, "2026-03-02T01:00:00Z", 60)).toBe(true);
    expect(slotFits(c, "2026-03-02 00:30:00", 60)).toBe(false);
  });

  it("reads a datetime-local value on the artist's clock, never as UTC", () => {
    expect(instantFromLocalInput("2026-03-02T10:00", SYDNEY)).toBe(
      at(MON, "10:00")
    );
    expect(instantFromLocalInput("2026-03-02T10:00:00", BRISBANE)).toBe(
      at(MON, "10:00", BRISBANE)
    );
    expect(instantFromLocalInput("2026-03-02T10:00", AUCKLAND)).toBe(
      at(MON, "10:00", AUCKLAND)
    );
    // Either side of Sydney's April change the same clock time is an hour apart in UTC offset.
    expect(
      new Date(instantFromLocalInput("2026-04-04T10:00", SYDNEY)).toISOString()
    ).toBe("2026-04-03T23:00:00.000Z");
    expect(
      new Date(instantFromLocalInput("2026-04-05T10:00", SYDNEY)).toISOString()
    ).toBe("2026-04-05T00:00:00.000Z");
    // A missing zone is the business zone, as the server reads it.
    expect(instantFromLocalInput("2026-03-02T10:00", "")).toBe(
      at(MON, "10:00", BRISBANE)
    );
    for (const bad of ["", "2026-03-02", "10:00", "2026-03-02T10:00Z", "soon"])
      expect(instantFromLocalInput(bad, SYDNEY)).toBeNaN();
    // Passed straight in, the input would be read as UTC: 9 pm, after closing.
    const c = ctx();
    expect(slotFits(c, "2026-03-02T10:00", 60)).toBe(false);
    expect(
      slotFits(c, instantFromLocalInput("2026-03-02T10:00", SYDNEY), 60)
    ).toBe(true);
  });

  it("holds the time of a pending, unexpired reschedule request", () => {
    const now = at(MON, "08:00");
    const holds = busyFromHolds(
      [
        {
          appointmentId: 41,
          startsAt: new Date(at(MON, "10:00")).toISOString(),
          endsAt: new Date(at(MON, "12:00")).toISOString(),
          expiresAt: new Date(at(MON, "20:00")).toISOString(),
          status: "pending",
        },
        {
          appointmentId: 42,
          startsAt: at(MON, "13:00"),
          endsAt: at(MON, "15:00"),
          expiresAt: at(MON, "07:59"),
        },
        {
          appointmentId: 43,
          startsAt: at(MON, "15:00"),
          endsAt: at(MON, "17:00"),
          expiresAt: at(MON, "20:00"),
          status: "declined",
        },
      ],
      now
    );
    expect(holds.map(h => h.id)).toEqual([41]);
    const c = ctx({ now, busy: holds });
    expect(slotFits(c, at(MON, "11:00"), 60)).toBe(false);
    expect(slotFits(c, at(MON, "13:00"), 120)).toBe(true);
    expect(
      freeSlots(c, { minutes: 120, perDay: 3, limit: 3 }).map(s =>
        wall(s.start)
      )
    ).toEqual([
      "Mon 2026-03-02 12:00",
      "Mon 2026-03-02 14:00",
      "Tue 2026-03-03 09:00",
    ]);
    // Moving sitting 41: its own hold does not block it, as on the server.
    expect(
      slotFits({ ...c, excludeAppointmentId: "41" }, at(MON, "11:00"), 60)
    ).toBe(true);
  });
});

describe("zones and words", () => {
  it("falls back to the business zone, never the device's, when the zone is missing or unknown", () => {
    expect(scheduleZone(SYDNEY)).toBe(SYDNEY);
    expect(scheduleZone(undefined)).toBe(BRISBANE);
    expect(scheduleZone("")).toBe(BRISBANE);
    expect(scheduleZone("Mars/Olympus")).toBe(BRISBANE);
    const brisbane = daySlots(ctx({ timeZone: BRISBANE, now: 0 }), MON, 60);
    expect(
      daySlots(ctx({ timeZone: "Mars/Olympus", now: 0 }), MON, 60)
    ).toEqual(brisbane);
  });

  it("explains hours it cannot read, without refusing what the server takes", () => {
    const message =
      "Your Monday hours can’t be read. Set an opening and closing time on the same day to see suggested times";
    for (const monday of [
      // Closing after midnight: the server measures it, so 7 pm is inside its hours.
      { enabled: true, start: "18:00", end: "02:00" },
      // No readable times at all on an open day: the server has nothing to measure.
      { enabled: true, start: "", end: "" },
      { enabled: true, start: "soon", end: "later" },
    ]) {
      const workSchedule = { monday, friday: WEEK.friday };
      const c = { workSchedule, timeZone: SYDNEY, now: 0 };
      expect(
        checkBusinessHours(
          workSchedule,
          SYDNEY,
          new Date(at(MON, "19:00")),
          new Date(at(MON, "20:00"))
        )
      ).toBeNull();
      const check = checkSlot(c, at(MON, "19:00"), 60);
      expect(check).toEqual({ ok: false, reason: "unset", message });
      expect(mayPick(check)).toBe(true);
      expect(daySlots(c, MON, 60)).toEqual([]);
      // Friday's readable hours still judge Friday strictly.
      expect(checkSlot(c, at(FRI, "19:00"), 60)).toMatchObject({
        reason: "hours",
      });
    }
  });

  it("writes times on the artist's clock", () => {
    const now = at(MON, "08:00");
    expect(timeLabel(at(MON, "13:30"), SYDNEY)).toBe("1:30 pm");
    expect(timeLabel(at(MON, "13:30"), BRISBANE)).toBe("12:30 pm");
    expect(whenLabel(at(MON, "10:00"), SYDNEY, now)).toBe("Today 10:00 am");
    expect(whenLabel(at(TUE, "09:00"), SYDNEY, now)).toBe("Tomorrow 9:00 am");
    expect(whenLabel(at("2026-03-01", "15:00"), SYDNEY, now)).toBe(
      "Yesterday 3:00 pm"
    );
    expect(whenLabel(at(FRI, "12:00"), SYDNEY, now)).toBe(
      "Fri 6 Mar, 12:00 pm"
    );
    // Late Monday night in Sydney is still Monday evening in Perth.
    expect(dayLabel(at(MON, "23:30"), "Australia/Perth", now)).toBe("Today");
    expect(durationLabel(90)).toBe("1 h 30 min");
  });

  it("reads saved services as stored, prices in dollars", () => {
    const services = readServices(
      JSON.stringify([
        { name: "Consult", duration: "30", price: "0" },
        { name: "Half day", duration: "240", price: "800" },
        null,
      ])
    );
    expect(services).toEqual([
      { duration: 30, price: 0 },
      { duration: 240, price: 800 },
    ]);
    expect(fillWorth(240, services)).toBe(80000);
    expect(readServices("not json")).toEqual([]);
    expect(readServices({})).toEqual([]);
  });
});

describe("the kit's scheduling export", () => {
  it("is one namespace, so its day-key addDays never meets calendarDays' addDays", async () => {
    const kit = await import("./index");
    expect(kit.scheduling.freeSlots).toBe(freeSlots);
    expect(kit.scheduling.checkSlot).toBe(checkSlot);
    expect(kit.scheduling.addDays).toBe(addDays);
    expect(kit.scheduling.addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect("addDays" in kit).toBe(false);
  });
});
