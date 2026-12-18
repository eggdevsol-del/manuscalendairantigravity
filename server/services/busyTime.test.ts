// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as s from "../../drizzle/schema";

const m = vi.hoisted(() => ({ calendar: vi.fn() }));
vi.mock("./icalParser", () => ({ parseExternalCalendar: m.calendar }));

import {
  busyRanges,
  conflictMessage,
  EXTERNAL_TIMEOUT_MS,
  firstBusyConflict,
  freeStarts,
  hasWorkingDays,
  itemRange,
  offerGroupOfPlan,
  overlappingCheckouts,
  overlappingPendingPlans,
  PAYER_KINDS,
  WRITER_KINDS,
} from "./busyTime";
import { hasRescheduleHold } from "./rescheduleHolds";

const dialect = new MySqlDialect();
type Query = {
  table: unknown;
  joined: boolean;
  where: { sql: string; params: unknown[] };
  limit: number | null;
  /** The locking clause asked for (FOR SHARE, FOR UPDATE), if any. */
  lock?: string;
};

/** A database that answers each table with the rows given and records every query it was asked. */
function fakeDb(rows: Map<unknown, any[]>) {
  const queries: Query[] = [];
  const db = {
    select: () => ({
      from: (table: unknown) => {
        const q: Query = {
          table,
          joined: false,
          where: { sql: "", params: [] },
          limit: null,
        };
        queries.push(q);
        const api = {
          leftJoin: () => {
            q.joined = true;
            return api;
          },
          innerJoin: () => {
            q.joined = true;
            return api;
          },
          where: (condition: any) => {
            const { sql, params } = dialect.sqlToQuery(condition);
            q.where = { sql, params };
            const all = rows.get(table) ?? [];
            return Object.assign(Promise.resolve(all), {
              limit: (n: number) => {
                q.limit = n;
                const some = all.slice(0, n);
                return Object.assign(Promise.resolve(some), {
                  for: async (mode: string) => {
                    q.lock = mode;
                    return some;
                  },
                });
              },
            });
          },
        };
        return api;
      },
    }),
  };
  return {
    db,
    queries,
    of: (table: unknown) => queries.filter(q => q.table === table),
  };
}

const NOW = new Date("2027-03-01T00:00:00Z");
const FROM = new Date("2027-03-02T00:00:00Z");
const TO = new Date("2027-03-03T00:00:00Z");

beforeEach(() => {
  m.calendar.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("busyRanges", () => {
  it("matches by overlap, so a sitting that began before the window still counts", async () => {
    const f = fakeDb(
      new Map([
        [
          s.appointments,
          [
            {
              id: 7,
              clientId: "c1",
              clientName: "Olivia Hart",
              startTime: "2027-03-01 22:00:00",
              endTime: "2027-03-02 02:00:00",
            },
          ],
        ],
      ])
    );
    const busy = await busyRanges(f.db, "artist", FROM, TO, { now: NOW });
    expect(busy).toEqual([
      {
        kind: "sitting",
        start: new Date("2027-03-01T22:00:00Z"),
        end: new Date("2027-03-02T02:00:00Z"),
        appointmentId: 7,
        clientId: "c1",
        clientName: "Olivia Hart",
      },
    ]);
    const [q] = f.of(s.appointments);
    expect(q.joined).toBe(true);
    expect(q.where.sql).toContain("`appointments`.`startTime` < ?");
    expect(q.where.sql).toContain("`appointments`.`endTime` > ?");
    expect(q.where.sql).not.toContain("`appointments`.`startTime` >= ?");
    expect(q.where.params).toEqual(
      expect.arrayContaining([
        "artist",
        "2027-03-03 00:00:00",
        "2027-03-02 00:00:00",
      ])
    );
  });

  it("ignores cancelled sittings, frees a no-show by default and keeps it busy only when asked", async () => {
    const plain = fakeDb(new Map());
    await busyRanges(plain.db, "artist", FROM, TO, { now: NOW });
    const [a] = plain.of(s.appointments);
    expect(a.where.sql).toContain("`appointments`.`status` not in (?, ?)");
    expect(a.where.params).toEqual(
      expect.arrayContaining(["cancelled", "no-show"])
    );

    const kept = fakeDb(new Map());
    await busyRanges(kept.db, "artist", FROM, TO, {
      now: NOW,
      freeNoShows: false,
    });
    const [b] = kept.of(s.appointments);
    expect(b.where.sql).toContain("`appointments`.`status` not in (?)");
    expect(b.where.params).toContain("cancelled");
    expect(b.where.params).not.toContain("no-show");
  });

  it("lets a writer book the rest of a no-show's time by default", async () => {
    const plain = fakeDb(new Map());
    await firstBusyConflict(
      plain.db,
      "artist",
      new Date("2027-03-02T01:00:00Z"),
      new Date("2027-03-02T02:00:00Z"),
      { now: NOW, kinds: ["sitting"] }
    );
    const [a] = plain.of(s.appointments);
    expect(a.where.params).toEqual(
      expect.arrayContaining(["cancelled", "no-show"])
    );
    const kept = fakeDb(new Map());
    await firstBusyConflict(
      kept.db,
      "artist",
      new Date("2027-03-02T01:00:00Z"),
      new Date("2027-03-02T02:00:00Z"),
      { now: NOW, kinds: ["sitting"], freeNoShows: false }
    );
    const [b] = kept.of(s.appointments);
    expect(b.where.params).not.toContain("no-show");
  });

  it("counts only pending, unexpired move requests, by overlap", async () => {
    const f = fakeDb(
      new Map([
        [
          s.rescheduleRequests,
          [
            {
              id: 3,
              appointmentId: 11,
              clientId: "c2",
              clientName: "Ben",
              startsAt: "2027-03-02 01:00:00",
              endsAt: "2027-03-02 03:00:00",
              expiresAt: "2027-03-01 12:00:00",
            },
          ],
        ],
      ])
    );
    const busy = await busyRanges(f.db, "artist", FROM, TO, { now: NOW });
    expect(busy).toMatchObject([
      {
        kind: "hold",
        appointmentId: 11,
        clientName: "Ben",
        expiresAt: new Date("2027-03-01T12:00:00Z"),
      },
    ]);
    const [q] = f.of(s.rescheduleRequests);
    expect(q.where.sql).toContain("`reschedule_requests`.`status` = ?");
    expect(q.where.sql).toContain("`reschedule_requests`.`expiresAt` > ?");
    expect(q.where.sql).toContain("`reschedule_requests`.`startsAt` < ?");
    expect(q.where.sql).toContain("`reschedule_requests`.`endsAt` > ?");
    // an expired hold is left out by the query: its expiry is compared with now
    expect(q.where.params).toEqual(
      expect.arrayContaining(["pending", "2027-03-01 00:00:00"])
    );
  });

  it("counts a live waitlist offer for readers, one range per entry, by overlap", async () => {
    const f = fakeDb(
      new Map([
        [
          s.waitlistEntries,
          [
            {
              id: 21,
              clientId: "c3",
              clientName: "Theo",
              startsAt: "2027-03-02 04:00:00",
              durationMinutes: 90,
              expiresAt: "2027-03-01 20:00:00",
            },
            // no length: holds nothing
            {
              id: 22,
              clientId: "c4",
              startsAt: "2027-03-02 06:00:00",
              durationMinutes: null,
              expiresAt: "2027-03-01 20:00:00",
            },
          ],
        ],
      ])
    );
    const busy = await busyRanges(f.db, "artist", FROM, TO, { now: NOW });
    expect(busy).toEqual([
      {
        kind: "offer",
        start: new Date("2027-03-02T04:00:00Z"),
        end: new Date("2027-03-02T05:30:00Z"),
        entryId: 21,
        clientId: "c3",
        clientName: "Theo",
        expiresAt: new Date("2027-03-01T20:00:00Z"),
      },
    ]);
    const [q] = f.of(s.waitlistEntries);
    expect(q.where.sql).toContain("`waitlist_entries`.`status` = ?");
    expect(q.where.sql).toContain("`waitlist_entries`.`expiresAt` > ?");
    expect(q.where.sql).toContain("`waitlist_entries`.`startsAt` is not null");
    expect(q.where.sql).toContain(
      "DATE_ADD(`waitlist_entries`.`startsAt`, INTERVAL `waitlist_entries`.`durationMinutes` MINUTE) > ?"
    );
    expect(q.where.params).toContain("offered");
  });

  it("counts one time offered to several people once, and an entry with no group alone", async () => {
    const offered = {
      startsAt: "2027-03-02 04:00:00",
      durationMinutes: 90,
      expiresAt: "2027-03-01 20:00:00",
    };
    const f = fakeDb(
      new Map([
        [
          s.waitlistEntries,
          [
            { id: 21, clientId: "c1", clientName: "Ana", offerGroupId: "g1", ...offered },
            { id: 22, clientId: "c2", clientName: "Ben", offerGroupId: "g1", ...offered },
            { id: 23, clientId: "c3", clientName: "Cy", offerGroupId: "g1", ...offered },
            { id: 24, clientId: "c4", clientName: "Dee", offerGroupId: null, ...offered },
          ],
        ],
      ])
    );
    const busy = await busyRanges(f.db, "artist", FROM, TO, {
      now: NOW,
      kinds: ["offer"],
    });
    expect(busy).toEqual([
      {
        kind: "offer",
        start: new Date("2027-03-02T04:00:00Z"),
        end: new Date("2027-03-02T05:30:00Z"),
        entryId: 21,
        offerGroupId: "g1",
        groupSize: 3,
        clientName: "3 people",
        expiresAt: new Date("2027-03-01T20:00:00Z"),
      },
      {
        kind: "offer",
        start: new Date("2027-03-02T04:00:00Z"),
        end: new Date("2027-03-02T05:30:00Z"),
        entryId: 24,
        clientId: "c4",
        clientName: "Dee",
        expiresAt: new Date("2027-03-01T20:00:00Z"),
      },
    ]);
  });

  it("applies every exclusion: the moving sitting, its own move request and replaced offers", async () => {
    const f = fakeDb(new Map());
    await busyRanges(f.db, "artist", FROM, TO, {
      now: NOW,
      excludeAppointmentId: 11,
      excludeEntryIds: [21, 22],
      excludePlanIds: [5],
      excludeOfferGroupId: "g1",
    });
    const [a] = f.of(s.appointments);
    expect(a.where.sql).toContain("`appointments`.`id` <> ?");
    expect(a.where.params).toContain(11);
    const [h] = f.of(s.rescheduleRequests);
    expect(h.where.sql).toContain("`reschedule_requests`.`appointmentId` <> ?");
    expect(h.where.params).toContain(11);
    const [o] = f.of(s.waitlistEntries);
    expect(o.where.sql).toContain("`waitlist_entries`.`id` not in (?, ?)");
  });

  it("reads only the sources asked for, and puts them in time order", async () => {
    const f = fakeDb(
      new Map<unknown, any[]>([
        [
          s.appointments,
          [
            {
              id: 1,
              startTime: "2027-03-02 05:00:00",
              endTime: "2027-03-02 06:00:00",
            },
          ],
        ],
        [
          s.rescheduleRequests,
          [
            {
              id: 2,
              appointmentId: 9,
              startsAt: "2027-03-02 01:00:00",
              endsAt: "2027-03-02 02:00:00",
              expiresAt: "2027-03-01 12:00:00",
            },
          ],
        ],
      ])
    );
    expect(
      (await busyRanges(f.db, "artist", FROM, TO, { now: NOW })).map(
        b => b.kind
      )
    ).toEqual(["hold", "sitting"]);
    const only = fakeDb(new Map());
    await busyRanges(only.db, "artist", FROM, TO, { kinds: ["hold"] });
    expect(only.queries.map(q => q.table)).toEqual([s.rescheduleRequests]);
    // an empty or backwards window asks nothing
    const none = fakeDb(new Map());
    expect(await busyRanges(none.db, "artist", TO, FROM)).toEqual([]);
    expect(none.queries).toEqual([]);
  });

  it("reads the connected calendar only when asked, by overlap", async () => {
    m.calendar.mockResolvedValue([
      {
        start: new Date("2027-03-01T23:00:00Z"),
        end: new Date("2027-03-02T01:00:00Z"),
        summary: "Dentist",
      },
      {
        start: new Date("2027-03-04T01:00:00Z"),
        end: new Date("2027-03-04T02:00:00Z"),
        summary: "Later",
      },
    ]);
    const rows = new Map<unknown, any[]>([
      [s.artistSettings, [{ url: "https://example.test/cal.ics" }]],
    ]);
    const without = fakeDb(rows);
    expect(await busyRanges(without.db, "artist", FROM, TO)).toEqual([]);
    expect(m.calendar).not.toHaveBeenCalled();
    const withIt = fakeDb(rows);
    expect(
      await busyRanges(withIt.db, "artist", FROM, TO, { includeExternal: true })
    ).toEqual([
      {
        kind: "external",
        start: new Date("2027-03-01T23:00:00Z"),
        end: new Date("2027-03-02T01:00:00Z"),
      },
    ]);
  });

  it("goes on without the connected calendar after three seconds", async () => {
    vi.useFakeTimers();
    m.calendar.mockReturnValue(new Promise(() => {}));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = fakeDb(
      new Map([[s.artistSettings, [{ url: "https://example.test/cal.ics" }]]])
    );
    const read = busyRanges(f.db, "artist", FROM, TO, {
      includeExternal: true,
    });
    await vi.advanceTimersByTimeAsync(EXTERNAL_TIMEOUT_MS + 1);
    expect(await read).toEqual([]);
    warn.mockRestore();
  });
});

describe("firstBusyConflict", () => {
  it("checks writers' sources only: sittings, holds, held quotes and live offers, never the connected calendar", async () => {
    expect(WRITER_KINDS).toEqual(["sitting", "hold", "quote", "offer"]);
    const f = fakeDb(new Map());
    expect(
      await firstBusyConflict(f.db, "artist", FROM, TO, {
        now: NOW,
        includeExternal: true,
      })
    ).toBeNull();
    expect(f.queries.map(q => q.table)).toEqual([
      s.appointments,
      s.rescheduleRequests,
      s.sessionPlanItems,
      s.waitlistEntries,
    ]);
    expect(f.queries.every(q => q.limit === 1 && !q.joined)).toBe(true);
    expect(m.calendar).not.toHaveBeenCalled();
  });

  it("refuses every writer over a live offer by default", async () => {
    const f = fakeDb(
      new Map([
        [
          s.waitlistEntries,
          [
            {
              id: 21,
              clientId: "c3",
              startsAt: "2027-03-02 04:00:00",
              durationMinutes: 90,
              expiresAt: "2027-03-01 20:00:00",
              offerGroupId: "g1",
            },
          ],
        ],
      ])
    );
    expect(
      await firstBusyConflict(f.db, "artist", FROM, TO, { now: NOW })
    ).toMatchObject({ kind: "offer", entryId: 21, offerGroupId: "g1" });
  });

  it("lets one offer group's own offers and accepted quotes through", async () => {
    const f = fakeDb(new Map());
    await firstBusyConflict(f.db, "artist", FROM, TO, {
      now: NOW,
      excludeOfferGroupId: "g1",
    });
    const [o] = f.of(s.waitlistEntries);
    expect(o.where.sql).toContain(
      "(`waitlist_entries`.`offerGroupId` is null or `waitlist_entries`.`offerGroupId` <> ?)"
    );
    expect(o.where.params).toContain("g1");
    const [qt] = f.of(s.sessionPlanItems);
    expect(qt.where.sql).toContain(
      "NOT IN (SELECT `sessionPlanId` FROM `waitlist_entries` WHERE `artistId` = ? AND `offerGroupId` = ? AND `sessionPlanId` IS NOT NULL)"
    );
    expect(qt.where.params).toEqual(expect.arrayContaining(["artist", "g1"]));
  });

  it("asks nothing of groups when none is excluded", async () => {
    const f = fakeDb(new Map());
    await firstBusyConflict(f.db, "artist", FROM, TO, { now: NOW });
    expect(f.of(s.waitlistEntries)[0].where.sql).not.toContain("offerGroupId");
    expect(f.of(s.sessionPlanItems)[0].where.sql).not.toContain(
      "waitlist_entries"
    );
  });

  it("stops at the cheapest source that clashes", async () => {
    const f = fakeDb(
      new Map<unknown, any[]>([
        [
          s.appointments,
          [
            {
              id: 4,
              startTime: "2027-03-02 01:00:00",
              endTime: "2027-03-02 02:00:00",
            },
          ],
        ],
        [s.rescheduleRequests, [{ id: 1, appointmentId: 3 }]],
      ])
    );
    expect(
      await firstBusyConflict(f.db, "artist", FROM, TO, { now: NOW })
    ).toMatchObject({ kind: "sitting", appointmentId: 4 });
    expect(f.queries.map(q => q.table)).toEqual([s.appointments]);
  });

  it("reports a held move request with its expiry", async () => {
    const f = fakeDb(
      new Map([
        [
          s.rescheduleRequests,
          [
            {
              id: 1,
              appointmentId: 3,
              startsAt: "2027-03-02 01:00:00",
              endsAt: "2027-03-02 02:00:00",
              expiresAt: "2027-03-01 06:00:00",
            },
          ],
        ],
      ])
    );
    expect(
      await firstBusyConflict(f.db, "artist", FROM, TO, { now: NOW })
    ).toMatchObject({
      kind: "hold",
      appointmentId: 3,
      expiresAt: new Date("2027-03-01T06:00:00Z"),
    });
  });

  it("checks a live offer when a caller asks for offers", async () => {
    const f = fakeDb(
      new Map([
        [
          s.waitlistEntries,
          [
            {
              id: 21,
              startsAt: "2027-03-02 04:00:00",
              durationMinutes: 60,
              expiresAt: "2027-03-01 20:00:00",
            },
          ],
        ],
      ])
    );
    expect(
      await firstBusyConflict(f.db, "artist", FROM, TO, {
        now: NOW,
        kinds: ["offer"],
      })
    ).toMatchObject({ kind: "offer", entryId: 21 });
  });

  it("is what hasRescheduleHold reads, on the caller's connection", async () => {
    const held = fakeDb(
      new Map([[s.rescheduleRequests, [{ id: 1, appointmentId: 3 }]]])
    );
    expect(await hasRescheduleHold(held.db, "artist", FROM, TO, 9)).toBe(true);
    expect(held.queries.map(q => q.table)).toEqual([s.rescheduleRequests]);
    expect(held.queries[0].where.params).toContain(9);
    const free = fakeDb(new Map());
    expect(await hasRescheduleHold(free.db, "artist", FROM, TO)).toBe(false);
  });

  it("hasRescheduleHold reads held move requests only: a checkout someone has only opened is not a hold", async () => {
    // first deposit wins: an open checkout over the time never holds it up for an artist move
    const opened = fakeDb(
      new Map([
        [
          s.sessionPlanItems,
          [{ id: 12, clientId: "ben", conversationId: 4, stripeSessionId: "pi_12" }],
        ],
      ])
    );
    expect(await hasRescheduleHold(opened.db, "artist", FROM, TO)).toBe(false);
    expect(opened.queries.map(q => q.table)).toEqual([s.rescheduleRequests]);
  });
});

describe("reading the newest rows", () => {
  it("reads sittings and held move requests with FOR SHARE when the caller asks", async () => {
    const f = fakeDb(new Map());
    await firstBusyConflict(f.db, "artist", FROM, TO, {
      kinds: ["sitting", "hold"],
      lock: true,
      now: NOW,
    });
    expect(f.of(s.appointments).map(q => q.lock)).toEqual(["share"]);
    expect(f.of(s.rescheduleRequests).map(q => q.lock)).toEqual(["share"]);
  });

  it("takes no lock by default", async () => {
    const f = fakeDb(new Map());
    await firstBusyConflict(f.db, "artist", FROM, TO, { now: NOW });
    expect(f.queries.length).toBeGreaterThan(0);
    for (const q of f.queries) expect(q.lock).toBeUndefined();
  });

  it("lets a client pay over a live offer, but not over a sitting, hold or held quote", () => {
    expect(PAYER_KINDS).toEqual(["sitting", "hold", "quote"]);
    expect(WRITER_KINDS).toContain("offer");
  });
});

describe("conflictMessage", () => {
  const at = new Date("2027-03-01T06:00:00Z");
  it("says what holds the time, until when, on the artist's clock", () => {
    expect(conflictMessage({ kind: "sitting" })).toBe(
      "This time is already booked."
    );
    expect(conflictMessage({ kind: "external" })).toBe(
      "This time is already booked."
    );
    expect(conflictMessage(null)).toBe("This time is already booked.");
    expect(
      conflictMessage({ kind: "hold", expiresAt: at }, "Australia/Sydney")
    ).toBe("This time is held for a move request until Mon 1 Mar, 5:00 pm.");
    expect(
      conflictMessage({ kind: "quote", expiresAt: at }, "Australia/Perth")
    ).toBe(
      "This time is held for another client's quote until Mon 1 Mar, 2:00 pm."
    );
    expect(
      conflictMessage({ kind: "offer", expiresAt: at }, "Pacific/Auckland")
    ).toBe(
      "This time has been offered to someone on your waitlist until Mon 1 Mar, 7:00 pm."
    );
    // no zone: the business zone, never the machine's
    expect(conflictMessage({ kind: "hold", expiresAt: at }, null)).toBe(
      "This time is held for a move request until Mon 1 Mar, 4:00 pm."
    );
    expect(conflictMessage({ kind: "hold" })).toBe(
      "This time is held for a move request."
    );
  });
});

describe("freeStarts", () => {
  // Tuesdays 9 to 5 with a 12 to 1 break.
  const schedule = JSON.stringify({
    tuesday: {
      enabled: true,
      start: "09:00",
      end: "17:00",
      breaks: [{ start: "12:00", end: "13:00" }],
    },
  });
  const settings = (over: Record<string, unknown> = {}) =>
    new Map<unknown, any[]>([
      [
        s.artistSettings,
        [{ timeZone: "Australia/Brisbane", workSchedule: schedule, ...over }],
      ],
    ]);
  // Tuesday 2 March 2027 in Brisbane (UTC+10, no daylight saving).
  const day = {
    from: new Date("2027-03-01T14:00:00Z"),
    to: new Date("2027-03-02T14:00:00Z"),
  };
  const local = (d: Date) =>
    d.toLocaleTimeString("en-AU", {
      timeZone: "Australia/Brisbane",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });

  it("judges hours in the artist's zone, whatever zone the machine runs in", async () => {
    const zone = process.env.TZ;
    try {
      for (const tz of ["UTC", "America/New_York", "Asia/Kolkata"]) {
        process.env.TZ = tz;
        const f = fakeDb(settings());
        const result = await freeStarts(f.db, "artist", {
          ...day,
          minutes: 120,
          now: NOW,
        });
        expect(result.timeZone).toBe("Australia/Brisbane");
        expect(result.slots.map(x => local(x.start))).toEqual([
          "09:00",
          "09:30",
          "10:00",
          "13:00",
          "13:30",
          "14:00",
          "14:30",
          "15:00",
        ]);
      }
    } finally {
      process.env.TZ = zone;
    }
  });

  it("leaves out busy time, honours notice, step, perDay and limit", async () => {
    const rows = settings();
    rows.set(s.appointments, [
      {
        id: 1,
        // 8:00 to 10:30 am Brisbane: began before opening
        startTime: "2027-03-01 22:00:00",
        endTime: "2027-03-02 00:30:00",
      },
    ]);
    const f = fakeDb(rows);
    const result = await freeStarts(f.db, "artist", {
      ...day,
      minutes: 60,
      step: 60,
      now: NOW,
    });
    expect(result.slots.map(x => local(x.start))).toEqual([
      "11:00",
      "13:00",
      "14:00",
      "15:00",
      "16:00",
    ]);
    expect(result.busy.map(b => b.kind)).toEqual(["sitting"]);
    // busy time is read past the window by the sitting's length
    const [q] = f.of(s.appointments);
    expect(q.where.params).toContain("2027-03-02 15:00:00");

    const soon = await freeStarts(fakeDb(settings()).db, "artist", {
      ...day,
      minutes: 30,
      // 10:15 am Brisbane, with an hour's notice by default
      now: new Date("2027-03-02T00:15:00Z"),
      perDay: 2,
    });
    expect(soon.slots.map(x => local(x.start))).toEqual(["11:30", "13:00"]);
    const one = await freeStarts(fakeDb(settings()).db, "artist", {
      ...day,
      minutes: 60,
      now: NOW,
      limit: 1,
    });
    expect(one.slots).toHaveLength(1);
  });

  it("refuses with 'Set your working hours first' when no working day is set", async () => {
    for (const workSchedule of [
      "{}",
      "",
      "not json",
      JSON.stringify({
        monday: { enabled: false, start: "09:00", end: "17:00" },
      }),
      JSON.stringify({
        monday: { enabled: true, type: "design", start: "09:00", end: "17:00" },
      }),
    ])
      await expect(
        freeStarts(fakeDb(settings({ workSchedule })).db, "artist", {
          ...day,
          minutes: 60,
          now: NOW,
        })
      ).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        message: "Set your working hours first",
      });
    await expect(
      freeStarts(fakeDb(new Map()).db, "artist", { ...day, minutes: 60 })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  it("offers nothing on a day whose hours run past midnight, as today", async () => {
    const f = fakeDb(
      settings({
        workSchedule: JSON.stringify({
          tuesday: { enabled: true, start: "18:00", end: "02:00" },
        }),
      })
    );
    expect(
      (await freeStarts(f.db, "artist", { ...day, minutes: 60, now: NOW }))
        .slots
    ).toEqual([]);
    expect(hasWorkingDays('{"tuesday":{"enabled":"false"}}')).toBe(false);
  });
});

describe("held quotes", () => {
  const quoteRow = {
    planId: 31,
    startsAt: "2027-03-02 03:00:00",
    durationMinutes: 120,
    expiresAt: "2027-03-01 12:00:00",
    clientId: "c9",
    clientName: "Mia Rowe",
  };

  it("counts only a pending quote whose expiry is set and still ahead, by overlap", async () => {
    const f = fakeDb(new Map([[s.sessionPlanItems, [quoteRow]]]));
    const busy = await busyRanges(f.db, "artist", FROM, TO, {
      now: NOW,
      kinds: ["quote"],
    });
    expect(busy).toEqual([
      {
        kind: "quote",
        start: new Date("2027-03-02T03:00:00Z"),
        end: new Date("2027-03-02T05:00:00Z"),
        planId: 31,
        clientId: "c9",
        clientName: "Mia Rowe",
        expiresAt: new Date("2027-03-01T12:00:00Z"),
      },
    ]);
    const [q] = f.of(s.sessionPlanItems);
    // a quote without expiresAt holds nothing: today's behaviour while quoteHoldHours is off; a book-now
    // plan holds while its holdUntil is ahead or its checkout is open
    expect(q.where.sql).toContain(
      "`sessionPlanItems`.`sessionPlanId` IN (SELECT `id` FROM `sessionPlans` WHERE `artistId` = ? AND `status` = 'pending' AND ((`expiresAt` IS NOT NULL AND `expiresAt` > ?) OR (`source` = 'booknow' AND (`holdUntil` > ? OR `stripeSessionId` IS NOT NULL))))"
    );
    expect(q.where.sql).toContain("`sessionPlanItems`.`startsAt` < ?");
    expect(q.where.sql).toContain(
      "DATE_ADD(`sessionPlanItems`.`startsAt`, INTERVAL `sessionPlanItems`.`durationMinutes` MINUTE) > ?"
    );
    expect(q.where.params).toEqual([
      "artist",
      "2027-03-01 00:00:00",
      "2027-03-01 00:00:00",
      "2027-03-03 00:00:00",
      "2027-03-02 00:00:00",
    ]);
  });

  it("reads a held book-now plan as a quote that holds its time until holdUntil", async () => {
    const f = fakeDb(
      new Map([
        [
          s.sessionPlanItems,
          [
            {
              ...quoteRow,
              planId: 44,
              expiresAt: null,
              source: "booknow",
              holdUntil: "2027-03-01 00:15:00",
            },
          ],
        ],
      ])
    );
    const hit = await firstBusyConflict(f.db, "artist", FROM, TO, {
      now: NOW,
    });
    expect(hit).toMatchObject({
      kind: "quote",
      planId: 44,
      bookNow: true,
      expiresAt: new Date("2027-03-01T00:15:00Z"),
    });
    // no end time is promised to the artist: the client may be paying
    expect(conflictMessage(hit, "Australia/Brisbane")).toBe(
      "A client is booking this time right now."
    );
    // a quote range never says bookNow
    const quote = fakeDb(new Map([[s.sessionPlanItems, [quoteRow]]]));
    expect(
      await firstBusyConflict(quote.db, "artist", FROM, TO, { now: NOW })
    ).not.toHaveProperty("bookNow");
  });

  it("lets a book-now plan's own time through when it is excluded (accept and fulfil pass their own)", async () => {
    const f = fakeDb(new Map());
    await firstBusyConflict(f.db, "artist", FROM, TO, {
      now: NOW,
      kinds: ["quote"],
      excludePlanIds: [44],
    });
    const [q] = f.of(s.sessionPlanItems);
    expect(q.where.sql).toContain(
      "OR `stripeSessionId` IS NOT NULL))) AND `id` NOT IN (?))"
    );
    expect(q.where.params).toContain(44);
  });

  it("leaves out the quotes asked to be excluded", async () => {
    const f = fakeDb(new Map());
    await busyRanges(f.db, "artist", FROM, TO, {
      now: NOW,
      kinds: ["quote"],
      excludePlanIds: [5, 6],
    });
    const [q] = f.of(s.sessionPlanItems);
    expect(q.where.sql).toContain(
      "OR `stripeSessionId` IS NOT NULL))) AND `id` NOT IN (?, ?))"
    );
    expect(q.where.params).toEqual(expect.arrayContaining([5, 6]));
  });

  it("refuses a writer over another client's held quote, with its expiry, without a join", async () => {
    const f = fakeDb(new Map([[s.sessionPlanItems, [quoteRow]]]));
    const hit = await firstBusyConflict(f.db, "artist", FROM, TO, {
      now: NOW,
    });
    expect(hit).toMatchObject({
      kind: "quote",
      planId: 31,
      clientId: "c9",
      expiresAt: new Date("2027-03-01T12:00:00Z"),
    });
    expect(hit).not.toHaveProperty("clientName");
    const [q] = f.of(s.sessionPlanItems);
    expect(q.limit).toBe(1);
    expect(q.joined).toBe(false);
    expect(conflictMessage(hit, "Australia/Brisbane")).toBe(
      "This time is held for another client's quote until Mon 1 Mar, 10:00 pm."
    );
  });

  it("is skipped when the caller excludes quotes by kind", async () => {
    const f = fakeDb(new Map([[s.sessionPlanItems, [quoteRow]]]));
    expect(
      await firstBusyConflict(f.db, "artist", FROM, TO, {
        now: NOW,
        kinds: ["sitting", "hold"],
      })
    ).toBeNull();
    expect(f.of(s.sessionPlanItems)).toEqual([]);
  });
});

describe("other clients' quotes over the same time", () => {
  /** Records the joined plan query and answers it with `rows`. */
  const joined = (rows: any[]) => {
    const asked: { sql: string; params: unknown[] }[] = [];
    const db = {
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            where: async (condition: any) => {
              asked.push(dialect.sqlToQuery(condition));
              return rows;
            },
          }),
        }),
      }),
    };
    return { db, asked };
  };
  const range = itemRange({ startsAt: "2027-03-02 01:00:00", durationMinutes: 90 });

  it("reads a sitting as [start, end)", () => {
    expect(range).toEqual({
      start: new Date("2027-03-02T01:00:00Z"),
      end: new Date("2027-03-02T02:30:00Z"),
    });
  });

  it("finds pending quotes with a checkout started that overlap, leaving the quote itself out", async () => {
    const f = joined([
      { id: 9, clientId: "ben", conversationId: 2, stripeSessionId: "pi_9" },
      { id: 9, clientId: "ben", conversationId: 2, stripeSessionId: "pi_9" },
    ]);
    expect(await overlappingCheckouts(f.db, "artist", [range], [5])).toEqual([
      { id: 9, clientId: "ben", conversationId: 2, stripeSessionId: "pi_9" },
    ]);
    const [q] = f.asked;
    expect(q.sql).toContain("`sessionPlans`.`status` = ?");
    expect(q.sql).toContain("`sessionPlans`.`stripeSessionId` is not null");
    expect(q.sql).toContain("`sessionPlans`.`id` not in (?)");
    expect(q.sql).toContain(
      "DATE_ADD(`sessionPlanItems`.`startsAt`, INTERVAL `sessionPlanItems`.`durationMinutes` MINUTE) > ?"
    );
    expect(q.params).toEqual([
      "artist",
      "pending",
      "2027-03-02 02:30:00",
      "2027-03-02 01:00:00",
      5,
    ]);
  });

  it("finds every overlapping pending quote, paying or not, for the winner to close", async () => {
    const f = joined([]);
    await overlappingPendingPlans(f.db, "artist", [range, range], []);
    expect(f.asked).toHaveLength(2);
    expect(f.asked[0].sql).not.toContain("stripeSessionId");
    expect(f.asked[0].sql).not.toContain("not in");
  });

  it("names the offer group a quote was accepted from", async () => {
    const asked: unknown[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: (condition: any) => {
            asked.push(dialect.sqlToQuery(condition).params);
            return { limit: async () => [{ offerGroupId: "g1" }] };
          },
        }),
      }),
    };
    expect(await offerGroupOfPlan(db, "artist", 8)).toBe("g1");
    // narrowed by the artist, so the waitlist's artist indexes serve it
    expect(asked).toEqual([["artist", 8]]);
  });
});
