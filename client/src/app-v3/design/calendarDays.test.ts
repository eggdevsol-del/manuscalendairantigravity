import { beforeEach, describe, expect, it } from "vitest";
import {
  addDays,
  duration,
  chairHours,
  hoursFor,
  parseSchedule,
  savedDayIn,
  takeLocalSavedDays,
  savedKeys,
} from "./calendarDays";

// Wednesday 4 November 2026, local time.
const day = new Date(2026, 10, 4).getTime();
const at = (h: number, m = 0) => new Date(2026, 10, 4, h, m).getTime();
const schedule = parseSchedule(
  JSON.stringify([
    {
      day: "Wednesday",
      enabled: true,
      start: "10:00",
      end: "18:00",
      breaks: [{ start: "13:00", end: "13:30" }],
    },
    { day: "Thursday", enabled: false, start: "10:00", end: "18:00" },
  ])
);

describe("calendar days", () => {
  it("reads opening hours from array or keyed schedules", () => {
    expect(hoursFor(schedule, day)).toEqual({
      open: true,
      start: 600,
      end: 1080,
      breaks: 30,
      kind: "work",
    });
    const keyed = parseSchedule({
      wed: {
        day: "Wednesday",
        enabled: true,
        startTime: "09:00",
        endTime: "17:00",
      },
    });
    expect(hoursFor(keyed, day)).toMatchObject({
      open: true,
      start: 540,
      end: 1020,
    });
    // The format production stores: keyed by day name, with no day field inside.
    const byName = parseSchedule(
      '{"wednesday":{"enabled":true,"start":"09:00","end":"17:00","type":"work"}}'
    );
    expect(hoursFor(byName, day)).toMatchObject({
      open: true,
      start: 540,
      end: 1020,
    });
    // Design and personal days are not tattooing availability.
    const design = parseSchedule(
      '{"wednesday":{"enabled":true,"start":"09:00","end":"17:00","type":"design"}}'
    );
    expect(hoursFor(design, day)).toMatchObject({
      open: false,
      start: null,
      kind: "design",
    });
    // A day off has no hours, so nothing to fill.
    expect(hoursFor(schedule, addDays(day, 1))).toMatchObject({
      open: false,
      start: null,
      end: null,
    });
  });

  it("writes lengths in hours and minutes", () => {
    expect(duration(270)).toBe("4h 30m");
    expect(duration(120)).toBe("2h");
    expect(duration(45)).toBe("45m");
  });

  describe("saved days", () => {
    it("finds a day saved under either the client or the conversation", () => {
      const days = {
        "client:client-1": "2026-11-04",
        "conversation:7": "2026-11-04",
      };
      expect(savedDayIn(days, savedKeys(null, 7), at(9))).toBe("2026-11-04");
      expect(savedDayIn(days, savedKeys("client-1"), at(9))).toBe("2026-11-04");
      expect(
        savedDayIn(days, savedKeys("client-1"), addDays(day, 1))
      ).toBeNull();
      expect(savedDayIn(undefined, savedKeys("client-1", 7), at(9))).toBeNull();
    });
    it("hands over days saved on this device once, then forgets them", () => {
      localStorage.setItem(
        "tattoi:saved-days:v1",
        JSON.stringify({ "client:a": "2026-11-05" })
      );
      expect(takeLocalSavedDays()).toEqual({ "client:a": "2026-11-05" });
      expect(takeLocalSavedDays()).toEqual({});
    });
  });
});

describe("chair hours", () => {
  // Wednesday 4 November 2026.
  const wed = new Date(2026, 10, 4, 9).getTime();
  const week = {
    wednesday: {
      enabled: true,
      type: "work",
      start: "09:00",
      end: "17:00",
      breaks: [{ start: "12:00", end: "12:30" }],
    },
    thursday: { enabled: true, type: "design", start: "09:00", end: "17:00" },
    friday: { enabled: true, type: "work", start: "10:00", end: "20:00" },
  };

  it("measures today's tattooing hours less breaks", () => {
    expect(chairHours(parseSchedule(week), wed)).toBe(7.5);
  });

  it("uses the week's longest tattooing day on a day off or a design day", () => {
    expect(chairHours(parseSchedule(week), wed + 86400000)).toBe(10);
  });

  it("is zero with no tattooing days", () => {
    expect(chairHours([], wed)).toBe(0);
  });
});
