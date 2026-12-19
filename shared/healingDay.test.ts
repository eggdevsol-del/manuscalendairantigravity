import { describe, expect, it } from "vitest";
import {
  STANDARD_PLAN_DAYS,
  STANDARD_PLAN_PHASES,
  finishedAt,
  healingDay,
  utcInstant,
} from "./healingDay";

const sydney = "Australia/Sydney";

describe("utcInstant", () => {
  it("reads a database time without a zone as UTC", () => {
    expect(utcInstant("2026-12-10 23:30:00")?.toISOString()).toBe(
      "2026-12-10T23:30:00.000Z"
    );
  });
  it("keeps a time that names its zone", () => {
    expect(utcInstant("2026-12-10T23:30:00+10:00")?.toISOString()).toBe(
      "2026-12-10T13:30:00.000Z"
    );
  });
  it("is null for nothing or nonsense", () => {
    expect(utcInstant(null)).toBeNull();
    expect(utcInstant("")).toBeNull();
    expect(utcInstant("not a time")).toBeNull();
    expect(utcInstant(new Date(Number.NaN))).toBeNull();
  });
});

describe("finishedAt", () => {
  it("prefers completedAt, then the actual end, then the booked end", () => {
    const at = (o: object) => finishedAt(o)?.toISOString();
    expect(
      at({
        completedAt: "2026-12-10 05:00:00",
        actualEndTime: "2026-12-10 04:00:00",
        endTime: "2026-12-10 03:00:00",
      })
    ).toBe("2026-12-10T05:00:00.000Z");
    expect(
      at({
        actualEndTime: "2026-12-10 04:00:00",
        endTime: "2026-12-10 03:00:00",
      })
    ).toBe("2026-12-10T04:00:00.000Z");
    expect(at({ endTime: "2026-12-10 03:00:00" })).toBe(
      "2026-12-10T03:00:00.000Z"
    );
  });
});

describe("healingDay", () => {
  it("is day 1 all through the day of the sitting, on the sitting's clock", () => {
    // finished 14:00 in Sydney (03:00 UTC); 23:59 in Sydney is still day 1
    const sitting = { completedAt: "2026-12-10 03:00:00", timeZone: sydney };
    expect(healingDay(sitting, 42, new Date("2026-12-10T12:59:00Z"))?.day).toBe(
      1
    );
    // a minute later it is the next day in Sydney
    expect(healingDay(sitting, 42, new Date("2026-12-10T13:00:00Z"))?.day).toBe(
      2
    );
  });
  it("makes a sitting finished at 23:30 day 2 the next morning", () => {
    // 23:30 on 10 Dec in Sydney is 12:30 UTC
    const sitting = { completedAt: "2026-12-10 12:30:00", timeZone: sydney };
    expect(healingDay(sitting, 42, new Date("2026-12-10T21:00:00Z"))?.day).toBe(
      2
    );
  });
  it("counts calendar days across a daylight saving change", () => {
    // Sydney moves to AEST on 5 April 2026; still one day per calendar day
    const sitting = { completedAt: "2026-04-03 02:00:00", timeZone: sydney };
    expect(healingDay(sitting, 42, new Date("2026-04-06T02:00:00Z"))?.day).toBe(
      4
    );
  });
  it("is healed only after the last day of the plan", () => {
    const sitting = { completedAt: "2026-12-01 01:00:00", timeZone: sydney };
    const last = healingDay(sitting, 3, new Date("2026-12-03T01:00:00Z"));
    expect(last).toMatchObject({ day: 3, isHealed: false });
    const after = healingDay(sitting, 3, new Date("2026-12-04T01:00:00Z"));
    expect(after).toMatchObject({ day: 4, isHealed: true });
  });
  it("never goes below day 1 when the finishing time is a little ahead", () => {
    const sitting = { completedAt: "2026-12-11 01:00:00", timeZone: sydney };
    expect(healingDay(sitting, 42, new Date("2026-12-10T01:00:00Z"))?.day).toBe(
      1
    );
  });
  it("uses the studio's default zone for a missing or unknown zone", () => {
    const at = new Date("2026-12-10T15:00:00Z"); // 01:00 on 11 Dec in Brisbane
    const done = "2026-12-10 05:00:00"; // 15:00 on 10 Dec in Brisbane
    expect(healingDay({ completedAt: done }, 42, at)?.day).toBe(2);
    expect(
      healingDay({ completedAt: done, timeZone: "Not/AZone" }, 42, at)?.day
    ).toBe(2);
  });
  it("is null when the sitting has no finishing time", () => {
    expect(healingDay({}, 42, new Date())).toBeNull();
  });
});

describe("the standard plan", () => {
  it("covers every day of its 42 days, phase after phase, with no gap", () => {
    expect(STANDARD_PLAN_DAYS).toBe(42);
    expect(STANDARD_PLAN_PHASES).toHaveLength(5);
    let next = 1;
    for (const phase of STANDARD_PLAN_PHASES) {
      expect(phase.fromDay).toBe(next);
      expect(phase.toDay).toBeGreaterThanOrEqual(phase.fromDay);
      next = phase.toDay + 1;
    }
    expect(next - 1).toBe(STANDARD_PLAN_DAYS);
  });
  it("names each phase once, so the client's phase chips never repeat", () => {
    const labels = STANDARD_PLAN_PHASES.map(p => p.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toEqual(["Fresh", "Settling", "Peeling", "Healing", "Healed"]);
  });
  it("has phase ids no stored phase can have, so a reminder claims each once", () => {
    const ids = STANDARD_PLAN_PHASES.map(p => p.id);
    expect(ids).toEqual([-1, -2, -3, -4, -5]);
    expect(STANDARD_PLAN_PHASES.every(p => p.templateId === 0)).toBe(true);
    expect(STANDARD_PLAN_PHASES.map(p => p.sortOrder)).toEqual([0, 1, 2, 3, 4]);
  });
});
