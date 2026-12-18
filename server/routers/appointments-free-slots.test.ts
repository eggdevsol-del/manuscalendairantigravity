// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as s from "../../drizzle/schema";

const m = vi.hoisted(() => ({
  rows: new Map<unknown, any[]>(),
  wheres: [] as { table: unknown; sql: string; params: unknown[] }[],
}));
const dialect = new MySqlDialect();
vi.mock("../db", () => ({
  getDb: async () => ({
    select: () => ({
      from: (table: unknown) => {
        const api = {
          leftJoin: () => api,
          where: (condition: any) => {
            const { sql, params } = dialect.sqlToQuery(condition);
            m.wheres.push({ table, sql, params });
            const all = m.rows.get(table) ?? [];
            return Object.assign(Promise.resolve(all), {
              limit: async (n: number) => all.slice(0, n),
            });
          },
        };
        return api;
      },
    }),
  }),
}));
vi.mock("../services/icalParser", () => ({
  parseExternalCalendar: async () => [],
}));
import { appointmentsRouter } from "./appointments";

const DAY = 86400000;
const caller = (role = "artist") =>
  appointmentsRouter.createCaller({
    user: { id: "artist", role },
  } as any);
// Tuesdays 9 to 5 in Perth (UTC+8, no daylight saving).
const settings = (over: Record<string, unknown> = {}) => ({
  timeZone: "Australia/Perth",
  workSchedule: JSON.stringify({
    tuesday: { enabled: true, start: "09:00", end: "17:00" },
  }),
  ...over,
});
// Tuesday 2 March 2100, from Perth midnight: far enough ahead that notice never trims it.
const from = new Date("2100-03-01T16:00:00Z");
const perth = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-AU", {
    timeZone: "Australia/Perth",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

beforeEach(() => {
  m.rows = new Map([[s.artistSettings, [settings()]]]);
  m.wheres = [];
});

describe("appointments.freeSlots", () => {
  it("is for artists only", async () => {
    await expect(
      caller("client").freeSlots({
        from,
        to: new Date(+from + DAY),
        minutes: 60,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.wheres).toEqual([]);
  });

  it("refuses an end at or before the start, and a window over 56 days", async () => {
    await expect(
      caller().freeSlots({ from, to: from, minutes: 60 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().freeSlots({ from, to: new Date(+from - 1), minutes: 60 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().freeSlots({
        from,
        to: new Date(+from + 57 * DAY),
        minutes: 60,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Ask for 56 days or fewer at a time.",
    });
    expect(m.wheres).toEqual([]);
    // 56 days, and 56 days across a daylight-saving change, are fine
    await caller().freeSlots({
      from,
      to: new Date(+from + 56 * DAY + 3600000),
      minutes: 60,
    });
  });

  it("refuses lengths outside 15 minutes to a day, and steps other than 15, 30 or 60", async () => {
    const to = new Date(+from + DAY);
    for (const input of [
      { from, to, minutes: 10 },
      { from, to, minutes: 1441 },
      { from, to, minutes: 60, step: 20 as any },
    ])
      await expect(caller().freeSlots(input)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
  });

  it("judges hours in the artist's saved zone, whatever zone the server runs in", async () => {
    const zone = process.env.TZ;
    try {
      for (const tz of ["UTC", "Pacific/Auckland", "America/Los_Angeles"]) {
        process.env.TZ = tz;
        const result = await caller().freeSlots({
          from,
          to: new Date(+from + DAY),
          minutes: 240,
          step: 60,
        });
        expect(result.timeZone).toBe("Australia/Perth");
        expect(result.slots.map(x => perth(x.start))).toEqual([
          "09:00",
          "10:00",
          "11:00",
          "12:00",
          "13:00",
        ]);
      }
    } finally {
      process.env.TZ = zone;
    }
  });

  it("says 'Set your working hours first' when no working day is set", async () => {
    m.rows.set(s.artistSettings, [settings({ workSchedule: "{}" })]);
    await expect(
      caller().freeSlots({ from, to: new Date(+from + DAY), minutes: 60 })
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: "Set your working hours first",
    });
  });

  it("returns the artist's own busy time with names, and leaves the moving sitting out", async () => {
    m.rows.set(s.appointments, [
      {
        id: 9,
        clientId: "c1",
        clientName: "Olivia Hart",
        startTime: "2100-03-02 01:00:00",
        endTime: "2100-03-02 04:00:00",
      },
    ]);
    const result = await caller().freeSlots({
      from,
      to: new Date(+from + DAY),
      minutes: 60,
      step: 60,
      excludeAppointmentId: 4,
    });
    expect(result.busy).toEqual([
      {
        kind: "sitting",
        start: "2100-03-02T01:00:00.000Z",
        end: "2100-03-02T04:00:00.000Z",
        appointmentId: 9,
        planId: null,
        entryId: null,
        offerGroupId: null,
        clientId: "c1",
        clientName: "Olivia Hart",
        expiresAt: null,
      },
    ]);
    // 9 am to noon Perth is taken
    expect(result.slots.map(x => perth(x.start))).toEqual([
      "12:00",
      "13:00",
      "14:00",
      "15:00",
      "16:00",
    ]);
    const sittings = m.wheres.find(w => w.table === s.appointments)!;
    expect(sittings.sql).toContain("`appointments`.`id` <> ?");
    expect(sittings.params).toContain(4);
    // only the caller's own diary is read
    expect(
      m.wheres
        .filter(w => w.table !== s.artistSettings)
        .every(w => w.params.includes("artist"))
    ).toBe(true);
  });

  it("skips the connected calendar only when asked", async () => {
    m.rows.set(s.artistSettings, [
      { ...settings(), url: "https://example.test/cal.ics" },
    ]);
    await caller().freeSlots({
      from,
      to: new Date(+from + DAY),
      minutes: 60,
      includeExternal: false,
    });
    expect(m.wheres.filter(w => w.table === s.artistSettings)).toHaveLength(1);
    m.wheres = [];
    await caller().freeSlots({ from, to: new Date(+from + DAY), minutes: 60 });
    expect(m.wheres.filter(w => w.table === s.artistSettings)).toHaveLength(2);
  });
});
