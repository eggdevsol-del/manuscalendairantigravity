import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  calculateProjectDates,
  findNextAvailableSlot,
  parseTime,
  parseWorkSchedule,
  validateAppointmentForWorkHours,
  workingWindows,
} from "./bookingAvailability";
import { checkBusinessHours } from "./businessHours";
import { daySlots, instantAt } from "./freeTime";

const days = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];
/** Every day the same hours, as the Hours card stores them. */
const week = (start: string, end: string, breaks: object[] = []) =>
  JSON.stringify(
    Object.fromEntries(
      days.map(day => [
        day,
        {
          day,
          enabled: true,
          type: "work",
          start,
          end,
          startTime: start,
          endTime: end,
          breaks,
        },
      ])
    )
  );
/** The clock a start is read on, "yyyy-mm-dd hh:mm". */
const clock = (at: Date | number, timeZone: string) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);

describe("a day that closes at midnight (24:00)", () => {
  it("is read as the end of the day", () => {
    expect(parseTime("24:00")).toEqual({ hour: 24, minute: 0 });
    expect(parseTime("24:00:00")).toEqual({ hour: 24, minute: 0 });
    expect(parseTime("24:30")).toBeNull();
    expect(parseTime("25:00")).toBeNull();
    const [monday] = parseWorkSchedule(week("14:00", "24:00"));
    expect(workingWindows(monday)).toEqual([{ start: 840, end: 1440 }]);
  });

  it.each([
    ["Australia/Sydney", "2027-02-01"],
    // the days those clocks go forward and back
    ["Australia/Sydney", "2026-10-04"],
    ["Australia/Sydney", "2027-04-04"],
    ["Pacific/Auckland", "2027-02-01"],
    ["Pacific/Auckland", "2026-09-27"],
    ["Pacific/Auckland", "2027-04-04"],
    ["Australia/Brisbane", "2027-02-01"],
  ])("has free times to its last hour in %s on %s", (timeZone, day) => {
    const ctx = {
      workSchedule: week("14:00", "24:00"),
      timeZone,
      now: instantAt(day, 0, timeZone),
      busy: [],
    };
    const slots = daySlots(ctx, day, 120);
    expect(clock(slots[0].start, timeZone)).toBe(`${day} 14:00`);
    expect(clock(slots.at(-1)!.start, timeZone)).toBe(`${day} 22:00`);
  });

  it.each(["Australia/Sydney", "Pacific/Auckland"])(
    "does not ask about 10 pm to midnight, and does ask about 2 am, in %s",
    timeZone => {
      const at = (minute: number, day = "2027-02-01") =>
        new Date(instantAt(day, minute, timeZone));
      const judge = (start: Date, end: Date) =>
        checkBusinessHours(week("14:00", "24:00"), timeZone, start, end);
      expect(judge(at(1320), at(0, "2027-02-02"))).toBeNull();
      expect(judge(at(120), at(240))).not.toBeNull();
    }
  );

  it("takes a booking that ends at midnight", () => {
    const zone = "Australia/Sydney";
    expect(
      validateAppointmentForWorkHours(
        new Date(instantAt("2027-02-01", 1320, zone)),
        120,
        parseWorkSchedule(week("14:00", "24:00")),
        zone
      )
    ).toMatchObject({ valid: true });
  });
});

describe("the start times an offer is checked against", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-20T00:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());
  const dates = (
    startMinute: number,
    over: Partial<Parameters<typeof calculateProjectDates>[0]> & {
      day?: string;
    } = {}
  ) => {
    const { day = "2027-02-01", ...rest } = over;
    const timeZone = rest.timeZone ?? "Australia/Sydney";
    return calculateProjectDates({
      serviceDuration: 120,
      sittings: 3,
      frequency: "weekly",
      startDate: new Date(instantAt(day, startMinute, timeZone)),
      workSchedule: parseWorkSchedule(week("09:15", "17:15")),
      existingAppointments: [],
      ...rest,
      timeZone,
    }).map(at => clock(at, timeZone));
  };

  it("keeps 9:15 am when the artist opens at 9:15 am", () => {
    expect(dates(555)).toEqual([
      "2027-02-01 09:15",
      "2027-02-08 09:15",
      "2027-02-15 09:15",
    ]);
  });

  it("keeps a hand-picked start that is on no mark, when it fits", () => {
    expect(dates(620, { sittings: 2 })).toEqual([
      "2027-02-01 10:20",
      "2027-02-08 10:20",
    ]);
  });

  it("moves a start that does not fit to one the calendar offers", () => {
    // booked 9:15 to 10:00 am, so the next mark counted from opening
    const zone = "Australia/Sydney";
    expect(
      dates(555, {
        sittings: 1,
        existingAppointments: [
          {
            startTime: new Date(instantAt("2027-02-01", 555, zone)),
            endTime: new Date(instantAt("2027-02-01", 600, zone)),
          },
        ],
      })
    ).toEqual(["2027-02-01 10:15"]);
  });

  it("offers the moment a break ends, as the calendar does", () => {
    const found = findNextAvailableSlot(
      new Date(instantAt("2027-02-01", 720, "Australia/Sydney")),
      120,
      parseWorkSchedule(
        week("09:00", "17:00", [{ start: "12:00", end: "12:40" }])
      ),
      [],
      "Australia/Sydney"
    );
    expect(clock(found!, "Australia/Sydney")).toBe("2027-02-01 12:40");
  });

  it.each([
    ["Australia/Sydney", "2027-03-29"],
    ["Pacific/Auckland", "2027-03-29"],
  ])("keeps the clock time across the change in %s", (timeZone, day) => {
    expect(dates(555, { timeZone, day, sittings: 2 })).toEqual([
      "2027-03-29 09:15",
      "2027-04-05 09:15",
    ]);
  });

  it("steps a month from the 31st to a shorter month's last day", () => {
    expect(
      dates(555, { day: "2027-01-31", frequency: "monthly", sittings: 2 })
    ).toEqual(["2027-01-31 09:15", "2027-02-28 09:15"]);
  });
});
