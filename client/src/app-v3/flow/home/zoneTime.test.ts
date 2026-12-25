import { describe, expect, it } from "vitest";
import {
  dayDiff,
  dayStart,
  fmtDate,
  fmtDay,
  fmtDayTime,
  fmtRange,
  fmtTime,
  longDate,
} from "./zoneTime";
import { OWED_DAYS, owedSince } from "./homeData";

const H = 3600000;
// 10 am on Saturday 9 January 2027 in Sydney, daylight saving time (9 am in Brisbane)
const JANUARY = Date.UTC(2027, 0, 8, 23);

describe("times on the artist's clock, whatever the process zone is", () => {
  it.each([
    ["Australia/Sydney", "Sat 9 Jan", "10:00 am", "10:00 am to 2:00 pm"],
    ["Australia/Brisbane", "Sat 9 Jan", "9:00 am", "9:00 am to 1:00 pm"],
    ["Australia/Perth", "Sat 9 Jan", "7:00 am", "7:00 am to 11:00 am"],
    ["Pacific/Auckland", "Sat 9 Jan", "12:00 pm", "12:00 pm to 4:00 pm"],
  ])("writes a January sitting in %s", (zone, date, time, range) => {
    expect(fmtDate(JANUARY, zone)).toBe(date);
    expect(fmtTime(JANUARY, zone)).toBe(time);
    expect(fmtRange(JANUARY, JANUARY + 4 * H, zone)).toBe(range);
  });

  it("counts today by the artist's day", () => {
    // 11:30 pm on the 8th in Perth is 2:30 am on the 9th in Sydney and 4:30 am in Auckland
    const now = Date.UTC(2027, 0, 8, 15, 30);
    expect(fmtDay(JANUARY, now, "Australia/Perth")).toBe("Tomorrow");
    expect(fmtDay(JANUARY, now, "Australia/Sydney")).toBe("Today");
    expect(fmtDayTime(JANUARY, now, "Pacific/Auckland")).toBe("Today 12:00 pm");
    expect(longDate(now, "Australia/Perth")).toMatch(/Friday,? 8 January/);
    expect(longDate(now, "Pacific/Auckland")).toMatch(/Saturday,? 9 January/);
  });

  it("keeps whole days across daylight saving", () => {
    // Sydney's clocks go back on Sunday 4 April 2027: that day is 25 hours long
    const zone = "Australia/Sydney";
    const saturday = dayStart(Date.UTC(2027, 3, 3, 2), zone);
    expect(new Date(saturday).toISOString()).toBe("2027-04-02T13:00:00.000Z");
    const monday = dayStart(saturday, zone, 2);
    expect(new Date(monday).toISOString()).toBe("2027-04-04T14:00:00.000Z");
    expect(dayDiff(monday, saturday, zone)).toBe(2);
    expect(monday - saturday).toBe(49 * H);
  });

  it("looks back 180 of the artist's days for money still owed", () => {
    expect(OWED_DAYS).toBe(180);
    for (const zone of [
      "Australia/Sydney",
      "Australia/Perth",
      "Pacific/Auckland",
    ]) {
      const since = owedSince(JANUARY, zone);
      expect(dayDiff(since, JANUARY, zone)).toBe(-180);
      expect(fmtTime(since, zone)).toBe("12:00 am");
    }
  });
});
