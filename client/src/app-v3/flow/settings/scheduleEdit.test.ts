import { describe, expect, it } from "vitest";
import { readSchedule } from "../../data/schedule";
import {
  addBreak,
  clockWords,
  closeMinutes,
  copyHours,
  dayProblem,
  dayType,
  fieldClock,
  mergeSchedule,
  readStoredWeek,
  tattooMinutes,
  toClock,
  trackRange,
  weekProblem,
  withHours,
  withType,
} from "./scheduleEdit";

const stored = JSON.stringify({
  monday: {
    enabled: true,
    start: "09:00",
    end: "17:00",
    type: "work",
    breaks: [
      { start: "12:00", end: "12:30", label: "Lunch" },
      { start: "15:00", end: "15:15" },
    ],
    colour: "teal",
  },
  tuesday: { enabled: true, start: "10:00", end: "16:00", type: "personal" },
  wednesday: {
    enabled: true,
    startTime: "08:00",
    endTime: "14:00",
    type: "design",
  },
  timezoneNote: "kept as it came",
});

describe("scheduleEdit: the stored week goes back whole", () => {
  it("keeps every field, extra breaks, personal days and keys that are not days", () => {
    const days = readStoredWeek(stored)!;
    const { day } = withHours(days[0], 540, 1080);
    const out = JSON.parse(
      mergeSchedule(
        stored,
        days.map((d, i) => (i === 0 ? day : d))
      )
    );
    expect(out.timezoneNote).toBe("kept as it came");
    expect(out.monday).toMatchObject({
      start: "09:00",
      end: "18:00",
      startTime: "09:00",
      endTime: "18:00",
      colour: "teal",
    });
    expect(out.monday.breaks).toEqual([
      { start: "12:00", end: "12:30", label: "Lunch" },
      { start: "15:00", end: "15:15" },
    ]);
    expect(out.tuesday).toMatchObject({ type: "personal", enabled: true });
    expect(out.wednesday).toMatchObject({ start: "08:00", end: "14:00" });
  });

  it("will not read a week it cannot read safely", () => {
    expect(readStoredWeek("not json")).toBeNull();
    expect(readStoredWeek('{"monday": 3}')).toBeNull();
    expect(readStoredWeek('{"monday": {"breaks": "12:00"}}')).toBeNull();
    expect(readStoredWeek(null)).toHaveLength(7);
  });

  it("takes a break that no longer fits off the day and puts it back when there is room", () => {
    const [monday] = readStoredWeek(stored)!;
    const short = withHours(monday, 540, 720);
    expect(short.day.breaks).toEqual([]);
    expect(short.lost).toHaveLength(2);
    const back = withHours(short.day, 540, 1020, short.lost);
    expect(back.day.breaks).toHaveLength(2);
    expect(back.lost).toEqual([]);
  });

  it("copies hours and breaks to tattoo days only, each keeping its own fields", () => {
    const days = readSchedule(stored);
    days[3] = { ...days[3], enabled: true, type: "work", note: "own" };
    const next = copyHours(days, 0);
    expect(next[3]).toMatchObject({
      start: "09:00",
      end: "17:00",
      note: "own",
    });
    expect(next[3].breaks).toHaveLength(2);
    expect(next[1]).toBe(days[1]);
    expect(next[2]).toBe(days[2]);
  });

  it("turns a day off without losing its hours or what it was for", () => {
    const days = readSchedule(stored);
    const off = withType(days[1], "off");
    expect(dayType(off)).toBe("off");
    expect(off).toMatchObject({ type: "personal", start: "10:00" });
    expect(dayType(withType(off, "work"))).toBe("work");
  });

  it("counts tattooing time less breaks, and finds a place for a new break", () => {
    const [monday] = readSchedule(stored);
    expect(tattooMinutes(monday)).toBe(8 * 60 - 45);
    const plain = { ...monday, breaks: [] };
    expect(addBreak(plain)?.breaks).toEqual([{ start: "13:00", end: "13:30" }]);
    expect(addBreak({ ...plain, start: "09:00", end: "09:45" })).toBeNull();
  });

  it("refuses hours that end before they start, and overlapping breaks", () => {
    const [monday] = readSchedule(stored);
    expect(dayProblem({ ...monday, end: "08:00" })).toMatch(/end time/);
    expect(
      dayProblem({
        ...monday,
        breaks: [
          { start: "12:00", end: "13:00" },
          { start: "12:30", end: "13:30" },
        ],
      })
    ).toMatch(/non-overlapping/);
    expect(dayProblem(monday)).toBeNull();
  });

  it("widens the track for hours saved outside 6 am to 10 pm, without changing them", () => {
    const days = readSchedule(
      JSON.stringify({
        friday: { enabled: true, start: "05:30", end: "23:15", type: "work" },
      })
    );
    expect(trackRange(days)).toEqual({ from: 300, to: 1440 });
    expect(days[4]).toMatchObject({ start: "05:30", end: "23:15" });
  });
});

describe("times as saved", () => {
  it("reads midnight typed as a close as the end of the day, and shows it back", () => {
    expect(closeMinutes("00:00")).toBe(1440);
    expect(closeMinutes("23:30")).toBe(1410);
    expect(closeMinutes("")).toBeNull();
    expect(fieldClock(1440)).toBe("00:00");
    expect(fieldClock(555)).toBe("09:15");
    expect(fieldClock(null)).toBe("");
    expect(clockWords(1440)).toBe("midnight");
    expect(clockWords(0)).toBe("12:00 am");
  });

  it("writes the end of the day as 24:00, as it is read", () => {
    expect(toClock(1440)).toBe("24:00");
    expect(toClock(1439)).toBe("23:59");
  });

  it("leaves a time that did not move exactly as it was saved", () => {
    const day = {
      day: "friday",
      enabled: true,
      start: "9:00",
      end: "24:00",
      type: "work",
    } as Parameters<typeof withHours>[0];
    const moved = withHours(day, 600, 1440).day;
    expect(moved.start).toBe("10:00");
    expect(moved.end).toBe("24:00");
    expect(withHours(day, 540, 1380).day).toMatchObject({
      start: "9:00",
      end: "23:00",
    });
  });
});

describe("scheduleEdit: the server's checks", () => {
  it("passes the weeks the card saves, overnight and to the end of the day", () => {
    const days = readStoredWeek(stored)!;
    const next = mergeSchedule(stored, [
      withHours(days[0], 600, 1440).day,
      ...days.slice(1),
    ]);
    expect(weekProblem(stored, next)).toBe(null);
    const night = JSON.stringify({
      friday: { enabled: true, start: "18:00", end: "02:00", type: "work" },
    });
    expect(weekProblem("{}", night)).toBe(null);
  });

  it("says what the server would refuse, in its words", () => {
    const days = readStoredWeek(stored)!;
    const clash = mergeSchedule(stored, [
      {
        ...days[0],
        breaks: [
          { start: "12:00", end: "13:00" },
          { start: "12:30", end: "13:30" },
        ],
      },
      ...days.slice(1),
    ]);
    expect(weekProblem(stored, clash)).toBe(
      "Two breaks on Monday overlap. Move one."
    );
  });

  it("never blames a change for a problem the saved week already had", () => {
    const old = JSON.stringify({
      monday: {
        enabled: true,
        start: "09:00",
        end: "17:00",
        type: "work",
        breaks: [{ start: "08:00", end: "08:30" }],
      },
      tuesday: { enabled: true, start: "09:00", end: "17:00", type: "work" },
    });
    const next = JSON.stringify({
      ...JSON.parse(old),
      tuesday: { enabled: true, start: "10:00", end: "17:00", type: "work" },
    });
    expect(weekProblem(old, next)).toBe(null);
    expect(weekProblem(old, old)).toBe(null);
  });
});
