// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as s from "../../drizzle/schema";

const m = vi.hoisted(() => ({
  db: null as any,
  settings: undefined as any,
  calendar: [] as any[],
  members: [] as any[],
  external: vi.fn(),
}));
vi.mock("../services/icalParser", () => ({
  parseExternalCalendar: m.external,
}));
vi.mock("../db", () => ({
  getDb: async () => m.db,
  getArtistSettings: async () => m.settings,
  getArtistCalendar: async () => m.calendar,
}));

import { bookingRouter } from "./booking";
import {
  clearOpeningsCache,
  currentOpening,
  openingStillFree,
  OPENINGS_CACHE_MS,
} from "../services/publicOpenings";

const dialect = new MySqlDialect();

/**
 * A database that answers each table with the rows given (artistSettings by the slug or user asked
 * for), counts the queries per table, and answers studioMembers lookups.
 */
function fakeDb(rows: Map<unknown, any[]>) {
  const asked = new Map<unknown, number>();
  const db = {
    select: () => ({
      from: (table: unknown) => {
        asked.set(table, (asked.get(table) ?? 0) + 1);
        const api = {
          leftJoin: () => api,
          where: (condition: any) => {
            const { params } = dialect.sqlToQuery(condition);
            let all = rows.get(table) ?? [];
            if (table === s.artistSettings)
              all = all.filter(
                row =>
                  params.includes(row.publicSlug) || params.includes(row.userId)
              );
            return Object.assign(Promise.resolve(all), {
              limit: async (n: number) => all.slice(0, n),
            });
          },
        };
        return api;
      },
    }),
    query: {
      studioMembers: {
        findFirst: async ({ where }: any) => {
          const sm = new Proxy({}, { get: (_t, key) => key });
          const test = where(sm, {
            eq: (k: string, v: unknown) => (row: any) => row[k] === v,
            and:
              (...fs: ((row: any) => boolean)[]) =>
              (row: any) =>
                fs.every(f => f(row)),
          });
          return m.members.find(test);
        },
      },
    },
  };
  return { db, asked: (table: unknown) => asked.get(table) ?? 0 };
}

// Tuesdays 9 to 5 in Brisbane (UTC+10, no daylight saving).
const workSchedule = JSON.stringify({
  tuesday: { enabled: true, start: "09:00", end: "17:00" },
});
const services = JSON.stringify([
  { name: "Small tattoo", duration: 120 },
  { name: "Half day", duration: 240 },
  { name: "Hidden", duration: 60, showInFunnel: false },
  { name: "No length" },
  { name: "Too long", duration: 5000 },
  { name: "Small tattoo", duration: 30 },
]);
const row = (over: Record<string, unknown> = {}) => ({
  userId: "artist-1",
  publicSlug: "mia-rossi",
  timeZone: "Australia/Brisbane",
  funnelEnabled: 1,
  publicOpenings: 1,
  workSchedule,
  services,
  ...over,
});
// A connected calendar. The fake database answers with whole rows, so the column busyTime selects it
// as (url) is there too.
const connected = {
  appleCalendarUrl: "https://calendar.example.test/feed.ics",
  url: "https://calendar.example.test/feed.ics",
};
// Sunday 28 Feb 2027, 9 am in Brisbane: the 24 hour notice rules out Monday morning
const NOW = new Date("2027-02-27T23:00:00Z");
const anyone = bookingRouter.createCaller({
  user: null,
  req: {},
  res: {},
} as any);
const as = (id: string, role = "client") =>
  bookingRouter.createCaller({
    user: { id, role },
    req: {},
    res: {},
  } as any);
const local = (iso: string) =>
  new Date(iso).toLocaleString("en-AU", {
    timeZone: "Australia/Brisbane",
    weekday: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

let f: ReturnType<typeof fakeDb>;
function world(settings = row(), extra: [unknown, any[]][] = []) {
  f = fakeDb(
    new Map<unknown, any[]>([[s.artistSettings, [settings]], ...extra])
  );
  m.db = f.db;
}

beforeEach(() => {
  clearOpeningsCache();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  m.external.mockReset();
  m.calendar = [];
  m.members = [];
  m.settings = undefined;
  world();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("booking.publicOpenings", () => {
  it("is null unless the booking page takes requests and the artist shows openings", async () => {
    for (const over of [
      { publicOpenings: 0 },
      { funnelEnabled: 0 },
      { funnelEnabled: null },
      { funnelEnabled: 0, publicOpenings: 0 },
    ]) {
      clearOpeningsCache();
      world(row(over));
      expect(await anyone.publicOpenings({ slug: "mia-rossi" })).toBeNull();
      expect(
        await anyone.publicOpenings({
          slug: "mia-rossi",
          serviceName: "Small tattoo",
        })
      ).toBeNull();
      // nothing about the diary was read
      expect(f.asked(s.appointments)).toBe(0);
    }
  });

  it("is null for an unknown page and for an artist with no working hours", async () => {
    expect(await anyone.publicOpenings({ slug: "nobody" })).toBeNull();
    world(row({ workSchedule: "{}" }));
    expect(await anyone.publicOpenings({ slug: "mia-rossi" })).toBeNull();
  });

  it("lists only the artist's own public services, by their own lengths", async () => {
    const result = await anyone.publicOpenings({ slug: "Mia-Rossi" });
    expect(result!.services.map(x => [x.serviceName, x.minutes])).toEqual([
      ["Small tattoo", 120],
      ["Half day", 240],
    ]);
    // a made-up length is not an input: the procedure takes no minutes at all
    const probed = await anyone.publicOpenings({
      slug: "mia-rossi",
      minutes: 17,
    } as any);
    expect(probed).toEqual(result);
    // a service the artist does not show has no starts
    expect(
      (await anyone.publicOpenings({
        slug: "mia-rossi",
        serviceName: "Hidden",
      }))!.starts
    ).toEqual([]);
  });

  it("finds times for a service past the twelfth, though the next openings stop at twelve", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      name: `Service ${i + 1}`,
      duration: 120,
    }));
    const late = row({ services: JSON.stringify(many) });
    world(late);
    for (const serviceName of ["Service 13", "Service 30"]) {
      const result = await anyone.publicOpenings({
        slug: "mia-rossi",
        serviceName,
      });
      expect(result!.services).toHaveLength(12);
      expect(result!.starts!.map(local)).toContain("Tue 2, 09:00");
      // and the time picked is taken: by the request form's check and by the one under the lock
      const start = new Date(result!.starts![0]);
      expect(await currentOpening(f.db, late, serviceName, start, NOW)).toEqual(
        {
          minutes: 120,
        }
      );
      expect(
        await openingStillFree(f.db, late, serviceName, start, NOW)
      ).toEqual({ minutes: 120 });
    }
  });

  it("gives starts on the artist's clock, at most three a day, a day ahead and 14 days out at most", async () => {
    const zone = process.env.TZ;
    try {
      for (const tz of ["UTC", "America/New_York"]) {
        process.env.TZ = tz;
        clearOpeningsCache();
        const result = await anyone.publicOpenings({
          slug: "mia-rossi",
          serviceName: "Small tattoo",
        });
        expect(result!.timeZone).toBe("Australia/Brisbane");
        expect(result!.starts!.map(local)).toEqual([
          "Tue 2, 09:00",
          "Tue 2, 09:30",
          "Tue 2, 10:00",
          "Tue 9, 09:00",
          "Tue 9, 09:30",
          "Tue 9, 10:00",
        ]);
        expect(result!.services[0].nextOpening).toBe(result!.starts![0]);
        // a four hour sitting fits from 9 until 1 only
        expect(local(result!.services[1].nextOpening!)).toBe("Tue 2, 09:00");
      }
    } finally {
      process.env.TZ = zone;
    }
    const week = await anyone.publicOpenings({
      slug: "mia-rossi",
      serviceName: "Small tattoo",
      days: 7,
    });
    expect(week!.starts!.map(local)).toEqual([
      "Tue 2, 09:00",
      "Tue 2, 09:30",
      "Tue 2, 10:00",
    ]);
    await expect(
      anyone.publicOpenings({ slug: "mia-rossi", days: 15 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("leaves out busy time and says nothing about what made it busy", async () => {
    world(row(), [
      [
        s.appointments,
        [
          {
            id: 7,
            clientId: "client-9",
            clientName: "Olivia Hart",
            serviceName: "Back piece",
            // Tue 2 Mar, 9 to 11 am Brisbane
            startTime: "2027-03-01 23:00:00",
            endTime: "2027-03-02 01:00:00",
          },
        ],
      ],
    ]);
    const result = await anyone.publicOpenings({
      slug: "mia-rossi",
      serviceName: "Small tattoo",
    });
    expect(result!.starts!.slice(0, 3).map(local)).toEqual([
      "Tue 2, 11:00",
      "Tue 2, 11:30",
      "Tue 2, 12:00",
    ]);
    expect(Object.keys(result!).sort()).toEqual([
      "services",
      "starts",
      "timeZone",
    ]);
    for (const service of result!.services)
      expect(Object.keys(service).sort()).toEqual([
        "minutes",
        "nextOpening",
        "serviceName",
      ]);
    const text = JSON.stringify(result);
    for (const secret of [
      "Olivia",
      "client-9",
      "Back piece",
      "busy",
      "artist-1",
    ])
      expect(text).not.toContain(secret);
  });

  it("keeps one read of the diary a minute per artist, but reads the switch every time", async () => {
    await anyone.publicOpenings({
      slug: "mia-rossi",
      serviceName: "Small tattoo",
    });
    const reads = f.asked(s.appointments);
    expect(reads).toBeGreaterThan(0);
    await anyone.publicOpenings({
      slug: "mia-rossi",
      serviceName: "Small tattoo",
    });
    expect(f.asked(s.appointments)).toBe(reads);

    // switched off: answered at once, whatever is kept
    world(row({ publicOpenings: 0 }));
    expect(
      await anyone.publicOpenings({
        slug: "mia-rossi",
        serviceName: "Small tattoo",
      })
    ).toBeNull();

    world();
    vi.setSystemTime(new Date(+NOW + OPENINGS_CACHE_MS + 1000));
    await anyone.publicOpenings({
      slug: "mia-rossi",
      serviceName: "Small tattoo",
    });
    expect(f.asked(s.appointments)).toBeGreaterThan(0);
  });

  it("reads the diary and the connected calendar once a minute however the services and days are cycled", async () => {
    m.external.mockResolvedValue([]);
    world(row(connected));
    const answers = [];
    for (let days = 1; days <= 14; days++)
      for (const serviceName of [undefined, "Small tattoo", "Half day"])
        answers.push(
          await anyone.publicOpenings({ slug: "mia-rossi", serviceName, days })
        );
    // one read of each source for the whole minute, not one per service or per number of days
    expect(f.asked(s.appointments)).toBe(1);
    expect(m.external).toHaveBeenCalledTimes(1);
    // and the answers still follow the days asked for: one day from Sunday morning has no Tuesday
    expect(answers[1]!.starts!.map(local)).toEqual([]);
    expect(answers[1]!.services[0].nextOpening).toBeNull();
    expect(answers[3 * 13 + 1]!.starts!.map(local)).toEqual([
      "Tue 2, 09:00",
      "Tue 2, 09:30",
      "Tue 2, 10:00",
      "Tue 9, 09:00",
      "Tue 9, 09:30",
      "Tue 9, 10:00",
    ]);
  });

  it("leaves out what the connected calendar has taken", async () => {
    m.external.mockResolvedValue([
      // Tue 2 Mar, 9 to 11 am Brisbane
      {
        start: new Date("2027-03-01T23:00:00Z"),
        end: new Date("2027-03-02T01:00:00Z"),
      },
    ]);
    world(row(connected));
    const result = await anyone.publicOpenings({
      slug: "mia-rossi",
      serviceName: "Small tattoo",
    });
    expect(result!.starts!.slice(0, 3).map(local)).toEqual([
      "Tue 2, 11:00",
      "Tue 2, 11:30",
      "Tue 2, 12:00",
    ]);
  });
});

describe("currentOpening, the check behind a picked time", () => {
  const tuesday9 = new Date("2027-03-01T23:00:00Z");

  it("accepts one of the starts the page offers for that service, with its length", async () => {
    expect(
      await currentOpening(f.db, row(), "Small tattoo", tuesday9, NOW)
    ).toEqual({ minutes: 120 });
  });

  it("goes by the same kept read as the page, so it agrees with what the client was shown", async () => {
    m.external.mockResolvedValue([]);
    world(row(connected));
    await anyone.publicOpenings({
      slug: "mia-rossi",
      serviceName: "Small tattoo",
    });
    const reads = f.asked(s.appointments);
    expect(
      await currentOpening(f.db, row(), "Small tattoo", tuesday9, NOW)
    ).toEqual({ minutes: 120 });
    expect(f.asked(s.appointments)).toBe(reads);
    expect(m.external).toHaveBeenCalledTimes(1);
  });

  it("refuses a time the page does not offer, an unknown service, and an artist who is not showing openings", async () => {
    const offStep = new Date(+tuesday9 + 15 * 60000);
    const fourth = new Date(+tuesday9 + 90 * 60000);
    const soon = new Date(+NOW + 60 * 60000);
    const far = new Date(+NOW + 20 * 24 * 3600000);
    for (const start of [offStep, fourth, soon, far])
      expect(
        await currentOpening(f.db, row(), "Small tattoo", start, NOW)
      ).toBeNull();
    expect(
      await currentOpening(f.db, row(), "Hidden", tuesday9, NOW)
    ).toBeNull();
    expect(
      await currentOpening(f.db, row(), "Made up", tuesday9, NOW)
    ).toBeNull();
    for (const over of [{ publicOpenings: 0 }, { funnelEnabled: 0 }])
      expect(
        await currentOpening(f.db, row(over), "Small tattoo", tuesday9, NOW)
      ).toBeNull();
  });
});

describe("openingStillFree, the check under the artist's lock", () => {
  const tuesday9 = new Date("2027-03-01T23:00:00Z");
  const calendar = connected;

  it("accepts a time nothing in the database takes, with the service's length", async () => {
    world(row(calendar));
    expect(
      await openingStillFree(f.db, row(calendar), "Small tattoo", tuesday9, NOW)
    ).toEqual({ minutes: 120 });
  });

  it("reads the database fresh, so a time taken since the page loaded is refused", async () => {
    await anyone.publicOpenings({
      slug: "mia-rossi",
      serviceName: "Small tattoo",
    });
    world(row(calendar), [
      [
        s.appointments,
        [
          {
            id: 8,
            startTime: "2027-03-01 23:00:00",
            endTime: "2027-03-02 01:00:00",
          },
        ],
      ],
    ]);
    // the kept read still shows it, the database under the lock does not
    expect(
      await currentOpening(f.db, row(), "Small tattoo", tuesday9, NOW)
    ).toEqual({ minutes: 120 });
    expect(
      await openingStillFree(f.db, row(calendar), "Small tattoo", tuesday9, NOW)
    ).toBeNull();
  });

  it("never reads the connected calendar, which must not hold the lock", async () => {
    m.external.mockImplementation(() => new Promise(() => {}));
    world(row(calendar));
    expect(
      await openingStillFree(f.db, row(calendar), "Small tattoo", tuesday9, NOW)
    ).toEqual({ minutes: 120 });
    expect(m.external).not.toHaveBeenCalled();
  });

  it("refuses once openings are off, the page is paused, or the service is gone", async () => {
    for (const over of [{ publicOpenings: 0 }, { funnelEnabled: 0 }])
      expect(
        await openingStillFree(f.db, row(over), "Small tattoo", tuesday9, NOW)
      ).toBeNull();
    for (const name of ["Hidden", "Made up"])
      expect(
        await openingStillFree(f.db, row(), name, tuesday9, NOW)
      ).toBeNull();
    expect(f.asked(s.appointments)).toBe(0);
  });
});

describe("booking.getCalendarIndicators", () => {
  const range = {
    artistId: "artist-1",
    startDate: new Date("2027-02-01T00:00:00Z"),
    endDate: new Date("2027-04-01T00:00:00Z"),
  };
  beforeEach(() => {
    m.settings = {
      ...row({ publicOpenings: 0 }),
      services: JSON.stringify([{ name: "Small tattoo", color: "#123456" }]),
    };
    m.calendar = [
      {
        status: "confirmed",
        serviceName: "Small tattoo",
        // 1 am Tuesday 2 March in Brisbane, still Monday 1 March in UTC
        startTime: "2027-03-01T15:00:00.000Z",
        endTime: "2027-03-01T19:00:00.000Z",
      },
    ];
  });
  const own = { "2027-03-02": [{ color: "#123456", percentage: 50 }] };

  it("no longer answers anyone signed out", async () => {
    await expect(anyone.getCalendarIndicators(range)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("answers the artist themselves, keyed by the day on their own clock", async () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = "UTC";
      expect(
        await as("artist-1", "artist").getCalendarIndicators(range)
      ).toEqual(own);
    } finally {
      process.env.TZ = zone;
    }
  });

  it("answers an admin and the artist's studio owner or manager", async () => {
    expect(await as("admin-1", "admin").getCalendarIndicators(range)).toEqual(
      own
    );
    m.members = [
      { userId: "artist-1", studioId: 5, status: "active", role: "artist" },
      { userId: "boss", studioId: 5, status: "active", role: "owner" },
      { userId: "desk", studioId: 5, status: "active", role: "manager" },
      { userId: "peer", studioId: 5, status: "active", role: "artist" },
      { userId: "gone", studioId: 5, status: "removed", role: "manager" },
    ];
    expect(await as("boss", "artist").getCalendarIndicators(range)).toEqual(
      own
    );
    expect(await as("desk", "artist").getCalendarIndicators(range)).toEqual(
      own
    );
    expect(await as("peer", "artist").getCalendarIndicators(range)).toEqual({});
    expect(await as("gone", "artist").getCalendarIndicators(range)).toEqual({});
  });

  it("gives anyone else {}, whether or not the artist shows their openings", async () => {
    // a stranger asking for years of the diary, past and future
    const wide = {
      artistId: "artist-1",
      startDate: new Date("2025-01-01T00:00:00Z"),
      endDate: new Date("2027-12-31T00:00:00Z"),
    };
    for (const over of [
      { publicOpenings: 0 },
      { publicOpenings: 1 },
      { publicOpenings: 1, funnelEnabled: 0 },
    ]) {
      m.settings = { ...m.settings, ...over };
      for (const caller of [as("client-1"), as("other-artist", "artist")]) {
        expect(await caller.getCalendarIndicators(range)).toEqual({});
        expect(await caller.getCalendarIndicators(wide)).toEqual({});
      }
    }
    // the artist still sees their own with openings on
    expect(await as("artist-1", "artist").getCalendarIndicators(range)).toEqual(
      own
    );
  });
});

describe("the public openings limiter", () => {
  it("is mounted on the tRPC path with the others", () => {
    const index = readFileSync(
      new URL("../_core/index.ts", import.meta.url),
      "utf8"
    );
    const mount = index.indexOf(
      'app.use("/api/trpc", trpcProcedureLimiter(publicLimiter));'
    );
    expect(mount).toBeGreaterThan(-1);
    expect(mount).toBeLessThan(index.indexOf("createExpressMiddleware({"));
  });
});

describe("booking.publicOpenings for the Pick a time sheet", () => {
  it("gives fewer starts when asked: at most perDay a day on the artist's clock and limit in all", async () => {
    const all = await anyone.publicOpenings({
      slug: "mia-rossi",
      serviceName: "Small tattoo",
    });
    const one = await anyone.publicOpenings({
      slug: "mia-rossi",
      serviceName: "Small tattoo",
      perDay: 1,
    });
    expect(one!.starts!.map(local)).toEqual(["Tue 2, 09:00", "Tue 9, 09:00"]);
    const four = await anyone.publicOpenings({
      slug: "mia-rossi",
      serviceName: "Small tattoo",
      limit: 4,
      perDay: 3,
    });
    expect(four!.starts).toEqual(all!.starts!.slice(0, 4));
    // never other starts, and the services and their next openings are as before
    expect(four!.services).toEqual(all!.services);
  });

  it("keeps the limits small and the length the named service's own", async () => {
    for (const over of [
      { limit: 13 },
      { limit: 0 },
      { perDay: 4 },
      { perDay: 0 },
    ])
      await expect(
        anyone.publicOpenings({
          slug: "mia-rossi",
          serviceName: "Small tattoo",
          ...over,
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // still off unless the artist shows openings
    world(row({ publicOpenings: 0 }));
    expect(
      await anyone.publicOpenings({
        slug: "mia-rossi",
        serviceName: "Small tattoo",
        limit: 12,
        perDay: 3,
      })
    ).toBeNull();
  });
});
