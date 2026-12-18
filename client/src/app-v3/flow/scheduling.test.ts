import { describe, expect, it } from "vitest";
import { formatInTimeZone } from "date-fns-tz";
import { checkBusinessHours } from "@shared/businessHours";
import {
  addDays,
  autoRhythm,
  bookedMinutes,
  busyFromServer,
  busyFromSittings,
  busyLabel,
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

describe("busy time from the calendar", () => {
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
    const holds = busyFromServer([
      {
        kind: "hold",
        appointmentId: 30,
        start: at(MON, "15:00"),
        end: at(MON, "16:00"),
        expiresAt: at(MON, "20:00"),
      },
    ]);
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
});

describe("daylight saving in a rhythm", () => {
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

  it("holds the time the server says is held, and frees only the moving sitting's own", () => {
    const now = at(MON, "08:00");
    const busy = busyFromServer([
      {
        kind: "hold",
        appointmentId: 41,
        start: new Date(at(MON, "10:00")).toISOString(),
        end: new Date(at(MON, "12:00")).toISOString(),
        expiresAt: new Date(at(MON, "20:00")).toISOString(),
      },
      // an offer carries no appointment, so moving appointment 41 never frees it
      {
        kind: "offer",
        entryId: 41,
        start: at(TUE, "09:00"),
        end: at(TUE, "11:00"),
        expiresAt: at(MON, "20:00"),
      },
      // unreadable or empty ranges hold nothing
      { kind: "external", start: "soon", end: at(MON, "17:00") },
      { kind: "external", start: at(MON, "16:00"), end: at(MON, "16:00") },
    ]);
    expect(busy).toHaveLength(2);
    expect(busy[0].appointmentId).toBe(41);
    expect(busy[1].appointmentId).toBeUndefined();
    const c = ctx({ now, busy });
    expect(slotFits(c, at(MON, "11:00"), 60)).toBe(false);
    expect(slotFits(c, at(MON, "13:00"), 120)).toBe(true);
    expect(
      freeSlots(c, { minutes: 120, perDay: 3, limit: 3 }).map(s =>
        wall(s.start)
      )
    ).toEqual([
      "Mon 2026-03-02 12:00",
      "Mon 2026-03-02 14:00",
      "Tue 2026-03-03 13:00",
    ]);
    // Moving sitting 41: its own hold does not block it, as on the server.
    const moved = { ...c, excludeAppointmentId: "41" };
    expect(slotFits(moved, at(MON, "11:00"), 60)).toBe(true);
    expect(slotFits(moved, at(TUE, "09:00"), 60)).toBe(false);
  });

  it("says what holds a time, on the artist's clock", () => {
    const now = at(MON, "08:00");
    expect(
      busyLabel(
        { kind: "sitting", start: 0, end: 1, clientName: "Olivia Hart" },
        SYDNEY,
        now
      )
    ).toBe("Taken: Olivia");
    expect(busyLabel({ kind: "sitting", start: 0, end: 1 }, SYDNEY, now)).toBe(
      "Taken"
    );
    expect(
      busyLabel(
        { kind: "hold", start: 0, end: 1, expiresAt: at(MON, "15:00") },
        SYDNEY,
        now
      )
    ).toBe("Held until Today 3:00 pm");
    expect(
      busyLabel(
        { kind: "hold", start: 0, end: 1, expiresAt: at(MON, "15:00") },
        BRISBANE,
        now
      )
    ).toBe("Held until Today 2:00 pm");
    expect(busyLabel({ kind: "external", start: 0, end: 1 }, SYDNEY, now)).toBe(
      "Taken"
    );
  });

  it("re-exports the shared engine itself, so the screens and the server judge alike", async () => {
    const shared = await import("@shared/freeTime");
    expect(freeSlots).toBe(shared.freeSlots);
    expect(daySlots).toBe(shared.daySlots);
    expect(checkSlot).toBe(shared.checkSlot);
  });
});

describe("zones and words", () => {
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
