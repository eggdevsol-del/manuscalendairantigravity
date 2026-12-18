// @vitest-environment node
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_HOURS_PER_DAY,
  bookedHoursAhead,
  dayDiff,
  learnCoverHours,
  oldestRelevantOrderAt,
  reorderDue,
} from "./reorderDue";

// The Flow prototype's own rule, to check the port against it.
const require = createRequire(import.meta.url);
const R = require(
  path.join(__dirname, "../prototype/tattoi-flow/js/core/rules.js")
);

const DAY = 86400000;
const TUE = new Date(2026, 0, 13); // Tue 13 Jan 2026
const addDays = (d: Date, n: number) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const at = (d: Date, h: number, m = 0) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime();

describe("reorderDue, as the prototype works it out", () => {
  it("walks the chair hours (the prototype's own case)", () => {
    const now = at(TUE, 9);
    const last = at(addDays(TUE, -20), 9);
    const sittings = [-14, -7, -1]
      .map(n => ({ start: at(addDays(TUE, n), 10), minutes: 240 }))
      .concat(
        [0, 1, 2, 3, 4].map(n => ({
          start: at(addDays(TUE, n), 10),
          minutes: 240,
        }))
      );
    const r = reorderDue({ lastOrderAt: last, coverHours: 30, sittings, now });
    expect(r.usedHours).toBe(12);
    expect(r.bookedHours14).toBe(20);
    expect(r.days).toBe(4);
    expect(R.fmtDate(r.dueAt)).toBe("Sat 17 Jan");
  });

  it("gives the prototype's answer across mixed cases", () => {
    const now = at(TUE, 9);
    const cases = [
      { last: -30, cover: 10, days: [-25, -10, 2, 9, 20], minutes: 180 },
      { last: -5, cover: 60, days: [-3, 1, 4], minutes: 300 },
      { last: -5, cover: 8, days: [], minutes: 0 },
      { last: -2, cover: 4, days: [-1], minutes: 240 },
      { last: -40, cover: 100, days: [-39, -20, 0, 13, 14, 15], minutes: 420 },
    ];
    for (const c of cases) {
      const input = {
        lastOrderAt: at(addDays(TUE, c.last), 9),
        coverHours: c.cover,
        sittings: c.days.map(n => ({
          start: at(addDays(TUE, n), 10),
          minutes: c.minutes,
        })),
        now,
      };
      const ours = reorderDue(input);
      const theirs = R.reorderDue(input);
      expect(ours.dueAt).toBeCloseTo(theirs.dueAt, 0);
      expect(ours).toMatchObject({
        days: theirs.days,
        usedHours: theirs.usedHours,
        bookedHours14: theirs.bookedHours14,
      });
    }
  });

  it("is due the day the sitting that uses the hours up starts, and never counts days below 0", () => {
    const now = at(TUE, 9);
    const r = reorderDue({
      lastOrderAt: at(addDays(TUE, -10), 9),
      coverHours: 4,
      sittings: [{ start: at(addDays(TUE, -8), 10), minutes: 300 }],
      now,
    });
    expect(r.dueAt).toBe(at(addDays(TUE, -8), 10));
    expect(r.days).toBe(0);
  });

  it("ignores sittings before the last order", () => {
    const now = at(TUE, 9);
    const r = reorderDue({
      lastOrderAt: now,
      coverHours: 6,
      sittings: [
        { start: at(addDays(TUE, -3), 10), minutes: 600 },
        { start: at(addDays(TUE, 2), 10), minutes: 360 },
      ],
      now,
    });
    expect(r.usedHours).toBe(0);
    expect(r.dueAt).toBe(at(addDays(TUE, 2), 10));
  });

  it("extrapolates at the booked pace once the booked hours run out", () => {
    const now = at(TUE, 9);
    const last = at(addDays(TUE, -10), 9);
    // 20 hours over the 10 days to the last sitting: 2 a day; 10 more hours is 5 more days
    const r = reorderDue({
      lastOrderAt: last,
      coverHours: 30,
      sittings: [
        { start: at(addDays(TUE, -5), 9), minutes: 600 },
        { start: at(TUE, 9), minutes: 600 },
      ],
      now,
    });
    expect(r.dueAt).toBe(at(TUE, 9) + 5 * DAY);
    expect(r.days).toBe(5);
  });

  it("assumes three chair hours a day with nothing booked", () => {
    const now = at(TUE, 9);
    const r = reorderDue({
      lastOrderAt: at(addDays(TUE, -2), 9),
      coverHours: 30,
      sittings: [],
      now,
    });
    expect(DEFAULT_HOURS_PER_DAY).toBe(3);
    expect(r.dueAt).toBe(now + 10 * DAY);
    expect(r).toMatchObject({ days: 10, usedHours: 0, bookedHours14: 0 });
  });

  it("counts only confirmed and completed sittings when a status is given", () => {
    const now = at(TUE, 9);
    const sittings = [
      { start: at(addDays(TUE, 1), 10), minutes: 240, status: "cancelled" },
      { start: at(addDays(TUE, 2), 10), minutes: 240, status: "pending" },
      { start: at(addDays(TUE, 3), 10), minutes: 240, status: "no-show" },
      { start: at(addDays(TUE, 4), 10), minutes: 240, status: "confirmed" },
      { start: at(addDays(TUE, -1), 10), minutes: 120, status: "completed" },
    ];
    const r = reorderDue({
      lastOrderAt: at(addDays(TUE, -2), 9),
      coverHours: 6,
      sittings,
      now,
    });
    expect(r.usedHours).toBe(2);
    expect(r.bookedHours14).toBe(4);
    expect(r.dueAt).toBe(at(addDays(TUE, 4), 10));
    expect(bookedHoursAhead(sittings, now)).toBe(4);
  });

  it("takes dates, ISO text or ms alike", () => {
    const now = at(TUE, 9);
    const start = at(addDays(TUE, 1), 10);
    const base = { coverHours: 4, now };
    const a = reorderDue({
      ...base,
      lastOrderAt: now,
      sittings: [{ start, minutes: 240 }],
    });
    const b = reorderDue({
      ...base,
      lastOrderAt: new Date(now),
      sittings: [{ start: new Date(start).toISOString(), minutes: 240 }],
    });
    expect(b).toEqual(a);
    expect(dayDiff(start, now)).toBe(1);
  });
});

describe("learning the chair hours an order lasts", () => {
  const orders = [-60, -30, 0].map(n => at(addDays(TUE, n), 8));
  it("is the median of the hours booked between consecutive orders", () => {
    const sittings = [
      // 20 hours between the first two orders
      ...[-55, -50, -45, -40, -35].map(n => ({
        start: at(addDays(TUE, n), 10),
        minutes: 240,
      })),
      // 30 hours between the next two
      ...[-25, -20, -15].map(n => ({
        start: at(addDays(TUE, n), 10),
        minutes: 600,
      })),
      // after the last order: not part of any gap
      { start: at(addDays(TUE, 3), 10), minutes: 600 },
    ];
    expect(learnCoverHours(orders, sittings)).toBe(25);
  });
  it("needs two orders and at least an hour booked between them", () => {
    expect(learnCoverHours(orders.slice(0, 1), [])).toBeNull();
    expect(learnCoverHours(orders, [])).toBeNull();
  });
  it("leaves out cancelled sittings", () => {
    const sittings = [
      { start: at(addDays(TUE, -50), 10), minutes: 600, status: "cancelled" },
      { start: at(addDays(TUE, -20), 10), minutes: 600, status: "cancelled" },
    ];
    expect(learnCoverHours(orders, sittings)).toBeNull();
  });
});

describe("the oldest order the recommendations read", () => {
  const order = (supplierId: number, daysAgo: number, status = "paid") => ({
    id: daysAgo,
    supplierId,
    status,
    createdAt: new Date(Date.UTC(2026, 5, 1) - daysAgo * DAY).toISOString(),
    items: [],
  });
  const now = new Date(Date.UTC(2026, 5, 1, 12));
  it("is the oldest of each supplier's last seven paid visits", () => {
    const orders = [
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => order(1, n * 10)),
      order(2, 200, "abandoned"),
      order(2, 20),
    ];
    expect(oldestRelevantOrderAt(orders, now)?.toISOString()).toBe(
      order(1, 70).createdAt
    );
  });
  it("is null without paid orders", () => {
    expect(oldestRelevantOrderAt([order(1, 3, "pending")], now)).toBeNull();
  });
});
