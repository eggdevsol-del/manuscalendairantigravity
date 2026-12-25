// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ settings: undefined as any }));
vi.mock("../db", () => ({
  getDb: async () => ({}),
  getArtistSettings: async () => m.settings,
}));
vi.mock("../services/busyTime", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/busyTime")>()),
  busyRanges: async () => [],
}));
import { bookingRouter } from "./booking";

const caller = bookingRouter.createCaller({
  user: { id: "artist", role: "artist" },
} as any);
const everyDay = (start: string, end: string) =>
  JSON.stringify(
    Object.fromEntries(
      [
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
        "sunday",
      ].map(day => [day, { enabled: true, start, end, type: "work" }])
    )
  );
const ask = (startDate: string, over: Record<string, unknown> = {}) =>
  caller
    .checkAvailability({
      conversationId: 1,
      artistId: "artist",
      serviceName: "Half day",
      serviceDuration: 120,
      sittings: 2,
      price: 400,
      frequency: "weekly",
      startDate: new Date(startDate),
      // the device the quote is written on
      timeZone: "America/New_York",
      ...over,
    } as any)
    .then(({ dates }) => dates.map(d => new Date(d).toISOString()));

/* What an offer on a quote is checked against. */
describe("booking.checkAvailability", () => {
  it.each([
    // 9:15 am on Monday 1 February 2099, and a week on
    [
      "Australia/Sydney",
      "2099-02-01T22:15:00.000Z",
      "2099-02-08T22:15:00.000Z",
    ],
    [
      "Pacific/Auckland",
      "2099-02-01T20:15:00.000Z",
      "2099-02-08T20:15:00.000Z",
    ],
  ])(
    "keeps a 9:15 am start on the artist's saved clock in %s, whatever zone is sent",
    async (timeZone, first, second) => {
      m.settings = { timeZone, workSchedule: everyDay("09:15", "17:15") };
      expect(await ask(first)).toEqual([first, second]);
    }
  );

  it("offers the last hours of a day that closes at midnight", async () => {
    m.settings = {
      timeZone: "Australia/Sydney",
      workSchedule: everyDay("14:00", "24:00"),
    };
    // 10:00 pm in Sydney
    const start = "2099-02-02T11:00:00.000Z";
    expect(await ask(start, { sittings: 1, frequency: "single" })).toEqual([
      start,
    ]);
  });
});
