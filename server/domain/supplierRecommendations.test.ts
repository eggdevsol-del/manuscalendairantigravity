import { describe, it, expect } from "vitest";
import { supplierRecommendations } from "./supplierRecommendations";
const order = (id: number, date: string, status = "paid", supplierId = 1) => ({
  id,
  supplierId,
  status,
  createdAt: date,
  supplier: { name: "Studio Supply" },
  items: [
    {
      supplierProductId: 1,
      variantId: 1,
      productTitle: "Cartridges",
      variantTitle: "Liner",
      quantity: 3,
    },
  ],
});
describe("supplier reorder cadence", () => {
  it("requires repeat paid purchases, not a guessed fixed interval", () => {
    expect(
      supplierRecommendations([order(1, "2026-01-01")], new Date("2026-05-01"))
    ).toEqual([]);
  });
  it("learns median intervals and preserves the last ordered quantities", () => {
    const history = [
      order(1, "2026-01-01"),
      order(2, "2026-01-15"),
      order(3, "2026-01-29"),
      order(4, "2026-02-01", "failed"),
    ];
    const [r] = supplierRecommendations(history, new Date("2026-02-13"));
    expect(r).toMatchObject({
      intervalDays: 14,
      orderId: 3,
      due: true,
      sampleOrders: 3,
    });
    expect(r.items[0].quantity).toBe(3);
    expect(
      supplierRecommendations(history, new Date("2026-02-01"))[0].due
    ).toBe(false);
  });
  it("suppresses suggestions while a newer order awaits payment", () => {
    expect(
      supplierRecommendations(
        [
          order(1, "2026-01-01"),
          order(2, "2026-01-15"),
          order(3, "2026-02-28", "pending"),
        ],
        new Date("2026-03-01")
      )
    ).toEqual([]);
  });
  it("does not suppress reminders forever after an abandoned checkout", () => {
    expect(supplierRecommendations([order(1,"2026-01-01"),order(2,"2026-01-15"),order(3,"2026-01-30","pending")],new Date("2026-03-01"))[0].due).toBe(true);
  });
  it("ignores abandoned checkouts: they neither teach the cadence nor suppress the reminder", () => {
    const [r] = supplierRecommendations(
      [
        order(1, "2026-01-01"),
        order(2, "2026-01-15"),
        order(3, "2026-01-20", "abandoned"),
        order(4, "2026-02-28", "abandoned"),
      ],
      new Date("2026-03-01")
    );
    expect(r).toMatchObject({ intervalDays: 14, orderId: 2, due: true });
  });
  it("ignores same-day repeat checkouts and keeps suppliers separate", () => {
    const result = supplierRecommendations(
      [
        order(1, "2026-01-01"),
        order(2, "2026-01-15"),
        order(3, "2026-01-15T12:00:00Z"),
        order(4, "2026-01-01", "paid", 2),
      ],
      new Date("2026-03-01")
    );
    expect(result).toHaveLength(1);
    expect(result[0].intervalDays).toBe(15);
  });
});

// lane b10-supplies-usual: due dates from chair hours
describe("supplier reorder due from chair hours", () => {
  const DAY = 86400000;
  const now = new Date("2026-03-10T00:00:00Z");
  const day = (n: number, hour = 0) =>
    new Date(+now + n * DAY + hour * 3600000).toISOString();
  const sitting = (n: number, minutes = 240, status = "confirmed") => ({
    start: day(n, 9),
    minutes,
    status,
  });

  it("keeps the interval cases on the interval basis when no hours are known", () => {
    const history = [order(1, "2026-01-01"), order(2, "2026-01-15")];
    const [r] = supplierRecommendations(history, new Date("2026-03-01"), {
      sittings: [],
    });
    expect(r).toMatchObject({
      basis: "interval",
      intervalDays: 14,
      coverHours: null,
      usedHours: null,
      bookedHours14: 0,
    });
    // without extras the answer is as before, with nothing about the chair
    const [plain] = supplierRecommendations(history, new Date("2026-03-01"));
    expect(plain).toMatchObject({
      basis: "interval",
      intervalDays: 14,
      bookedHours14: null,
    });
  });

  it("gives a date from one paid order when the usual order says how many hours it covers", () => {
    const history = [order(7, day(-10))];
    const sittings = [sitting(-8), sitting(-4), sitting(2), sitting(5)];
    const [r] = supplierRecommendations(history, now, {
      coverHoursBySupplier: { 1: 16 },
      sittings,
    });
    expect(r).toMatchObject({
      basis: "chair_hours",
      coverHours: 16,
      coverFrom: "usual",
      orderId: 7,
      sampleOrders: 1,
      usedHours: 8,
      bookedHours14: 8,
      due: false,
      dueAt: day(5, 9),
      intervalDays: 15,
    });
    // one order and no cover hours: still nothing, as before
    expect(supplierRecommendations(history, now, { sittings })).toEqual([]);
  });

  it("ignores cancelled, pending and no-show sittings", () => {
    const history = [order(7, day(-10))];
    const [r] = supplierRecommendations(history, now, {
      coverHoursBySupplier: { 1: 8 },
      sittings: [
        sitting(-6, 240, "cancelled"),
        sitting(-5, 240, "no-show"),
        sitting(1, 240, "pending"),
        sitting(2, 240, "completed"),
        sitting(3, 240, "confirmed"),
      ],
    });
    expect(r).toMatchObject({
      dueAt: day(3, 9),
      usedHours: 0,
      bookedHours14: 8,
    });
  });

  it("extrapolates when the booked hours run out before the order does", () => {
    const history = [order(7, day(-10, 9))];
    // 20 hours booked over the 10 days to the last sitting: 2 a day, so 20 more hours is 10 days on
    const [r] = supplierRecommendations(history, now, {
      coverHoursBySupplier: { 1: 40 },
      sittings: [sitting(-5, 600), sitting(0, 600)],
    });
    expect(+new Date(r.dueAt)).toBe(+new Date(day(0, 9)) + 10 * DAY);
    expect(r.due).toBe(false);
  });

  it("is due now once the hours are used up", () => {
    const [r] = supplierRecommendations([order(7, day(-10))], now, {
      coverHoursBySupplier: { 1: 4 },
      sittings: [sitting(-3)],
    });
    expect(r).toMatchObject({ due: true, dueAt: day(-3, 9) });
  });

  it("learns the hours from two or more paid orders when there is no usual order", () => {
    const history = [order(1, day(-40)), order(2, day(-20))];
    const sittings = [
      ...[-38, -34, -30, -26, -22].map(n => sitting(n)), // 20 hours between the orders
      sitting(-15),
      sitting(-5),
      sitting(4),
      sitting(8),
      sitting(12),
    ];
    const [r] = supplierRecommendations(history, now, { sittings });
    expect(r).toMatchObject({
      basis: "chair_hours",
      coverHours: 20,
      coverFrom: "learned",
      orderId: 2,
      sampleOrders: 2,
      dueAt: day(12, 9),
      bookedHours14: 12,
    });
  });

  it("keeps the interval when the calendar shows no hours between the orders", () => {
    const history = [order(1, day(-40)), order(2, day(-20))];
    const [r] = supplierRecommendations(history, now, {
      sittings: [sitting(3)],
    });
    expect(r).toMatchObject({ basis: "interval", intervalDays: 20 });
  });

  it("prefers the usual order's hours to learned ones and keeps suppliers apart", () => {
    const history = [
      order(1, day(-40)),
      order(2, day(-20)),
      order(3, day(-5), "paid", 2),
    ];
    const sittings = [...[-38, -30].map(n => sitting(n)), sitting(2)];
    const result = supplierRecommendations(history, now, {
      coverHoursBySupplier: { 1: 4, 2: null },
      sittings,
    });
    expect(result.find(r => r.supplierId === 1)).toMatchObject({
      basis: "chair_hours",
      coverFrom: "usual",
      coverHours: 4,
      dueAt: day(2, 9),
    });
    // supplier 2: one order, no cover hours
    expect(result.find(r => r.supplierId === 2)).toBeUndefined();
  });

  it("still holds a suggestion back while a newer checkout awaits payment", () => {
    expect(
      supplierRecommendations(
        [order(1, day(-10)), order(2, day(-0.5), "pending")],
        now,
        { coverHoursBySupplier: { 1: 4 }, sittings: [sitting(-3)] }
      )
    ).toEqual([]);
  });
});
