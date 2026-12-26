// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, type SQL } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, renderWhere, type FakeDatabase } from "./whereTestKit";

/* Calendar rows carry their zone, whether a balance payment is open, the sitting's open payment link
   (never its token) and, when asked, today's cancellations. Client bookings carry the arrival time. */

const m = vi.hoisted(() => ({
  fake: null as unknown as import("./whereTestKit").FakeDatabase,
  /** The calendar rows the appointments query answers with, and the WHERE it was asked. */
  rows: [] as Record<string, unknown>[],
  where: null as SQL | undefined | null,
  /** The payment links query fails, as a lost connection or a missing column would. */
  failLinks: false,
  /** The move requests query fails. */
  failMoves: false,
  /** The artist's settings row, for a connected calendar of their own. */
  settings: undefined as Record<string, unknown> | undefined,
}));

/** The fake database, with the calendar's joined appointments query answered from m.rows. */
const calendarDb = () => {
  const base = m.fake.db;
  return {
    ...base,
    // a connected calendar only where a test sets one; every other table as the fake has it
    query: new Proxy(base.query, {
      get: (target, key: string) =>
        key === "artistSettings"
          ? { findFirst: async () => m.settings }
          : target[key],
    }),
    select: (fields?: Record<string, unknown>) => ({
      from: (table: any) => {
        if (m.failLinks && getTableName(table) === "payment_requests")
          throw new Error("Unknown column 'seenAt' in 'field list'");
        if (m.failMoves && getTableName(table) === "reschedule_requests")
          throw new Error("Unknown column 'initiator' in 'field list'");
        if (getTableName(table) !== "appointments")
          return base.select(fields).from(table);
        const chain: any = {
          leftJoin: () => chain,
          where: (condition: SQL | undefined) => {
            m.where = condition;
            return chain;
          },
          orderBy: async () => m.rows.map(row => ({ ...row })),
        };
        return chain;
      },
    }),
  };
};

vi.mock("./core", async importOriginal => ({
  ...(await importOriginal<typeof import("./core")>()),
  getDb: async () => calendarDb(),
}));
/** The fake database as the routers use it: their `where: (table, { eq, and }) => ...` callbacks
 *  are turned into the condition the fake reads. */
const routerDb = async () => {
  const { and, eq } = await import("drizzle-orm");
  const base = m.fake.db;
  return {
    ...base,
    query: new Proxy(base.query, {
      get: (target, key: string) => {
        const table = (schema as Record<string, any>)[key];
        const tableQuery = target[key];
        const where = (options?: { where?: unknown }) =>
          typeof options?.where === "function"
            ? { ...options, where: options.where(table, { and, eq }) }
            : options;
        return {
          findFirst: (options?: { where?: unknown }) =>
            tableQuery.findFirst(where(options)),
          findMany: (options?: { where?: unknown }) =>
            tableQuery.findMany(where(options)),
        };
      },
    }),
  };
};
vi.mock("../db", async () => ({
  ...(await vi.importActual<typeof import("../db")>("../db")),
  // db re-exports this module, which may still be loading when the line above copies it
  getStudioCalendar: async (...args: Parameters<typeof getStudioCalendar>) =>
    (await import("./appointmentService")).getStudioCalendar(...args),
  getDb: () => routerDb(),
}));
vi.mock("./icalParser", () => ({
  parseExternalCalendar: async () => [
    {
      summary: "Dentist",
      start: new Date("2026-12-18T00:00:00Z"),
      end: new Date("2026-12-18T01:00:00Z"),
    },
  ],
}));
vi.mock("./projectImages", () => ({
  withProjectImages: async (items: unknown[]) => items,
}));
vi.mock("./rescheduledSittings", () => ({
  rescheduledSittingIds: async () => new Set<number>(),
}));

import {
  calendarStatusCondition,
  getArtistCalendar,
  getStudioCalendar,
  pendingMovesFor,
  pendingRequestsFor,
  startMoved,
} from "./appointmentService";
import { appointmentsRouter } from "../routers/appointments";

const NOW = new Date("2026-12-18T02:00:00Z");

const request = (o: Record<string, unknown> = {}) => ({
  id: 1,
  appointmentId: 5,
  artistId: "artist",
  clientId: "client",
  amountCents: 60000,
  status: "pending",
  token: "secret-token",
  stripeCheckoutSessionId: null,
  createdAt: "2026-12-17 01:00:00",
  expiresAt: "2026-12-19 01:00:00",
  seenAt: null,
  lastSentAt: "2026-12-17 01:00:00",
  sendCount: 1,
  ...o,
});

const row = (o: Record<string, unknown> = {}) => ({
  id: 5,
  conversationId: 12,
  artistId: "artist",
  clientId: "client",
  title: "Half sleeve",
  startTime: "2026-12-18 00:00:00",
  endTime: "2026-12-18 04:00:00",
  status: "confirmed",
  timeZone: "Australia/Perth",
  hasOpenBalance: 0,
  createdAt: "2026-12-01 00:00:00",
  updatedAt: "2026-12-01 00:00:00",
  ...o,
});

function world(tables: Record<string, Record<string, unknown>[]> = {}) {
  return (m.fake = fakeDatabase(
    {
      payment_requests: [],
      reschedule_requests: [],
      studio_members: [],
      ...tables,
    },
    schema
  ));
}

beforeEach(() => {
  m.rows = [];
  m.where = null;
  m.failLinks = false;
  m.failMoves = false;
  world();
});

describe("pendingRequestsFor", () => {
  it("gives each sitting its newest pending link, marks a lapsed one and never the token", async () => {
    const fake: FakeDatabase = world({
      payment_requests: [
        request({ id: 1, createdAt: "2026-12-16 01:00:00" }),
        request({
          id: 2,
          createdAt: "2026-12-17 03:00:00",
          seenAt: "2026-12-17 05:00:00",
          lastSentAt: "2026-12-17 04:00:00",
          sendCount: 2,
        }),
        // paid and cancelled links are not open
        request({ id: 3, status: "paid", createdAt: "2026-12-17 09:00:00" }),
        request({ id: 4, appointmentId: 6, expiresAt: "2026-12-18 01:00:00" }),
        // another artist's link on a sitting not in these rows
        request({ id: 5, appointmentId: 7, artistId: "other" }),
      ],
    });
    const found = await pendingRequestsFor(
      fake.db,
      [
        { id: 5, artistId: "artist" },
        { id: 6, artistId: "artist" },
        // a connected calendar's event: never looked up
        { id: -3, artistId: "artist" },
      ],
      NOW
    );
    expect(found.get(5)).toEqual({
      id: 2,
      amountCents: 60000,
      createdAt: "2026-12-17T03:00:00Z",
      lastSentAt: "2026-12-17T04:00:00Z",
      sendCount: 2,
      seenAt: "2026-12-17T05:00:00Z",
      expiresAt: "2026-12-19T01:00:00Z",
      expired: false,
    });
    expect(found.get(6)).toMatchObject({ id: 4, expired: true });
    expect(found.has(7)).toBe(false);
    expect(JSON.stringify([...found.values()])).not.toContain("secret-token");
  });

  it("asks nothing when there are no sittings", async () => {
    const spy = vi.spyOn(m.fake.db, "select");
    expect((await pendingRequestsFor(m.fake.db, [])).size).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("getArtistCalendar extras", () => {
  it("adds the zone, the open balance flag and the pending link to each row", async () => {
    world({ payment_requests: [request()] });
    m.rows = [row(), row({ id: 6, hasOpenBalance: 1, timeZone: null })];
    const rows = await getArtistCalendar("artist");
    expect(rows[0]).toMatchObject({
      id: 5,
      timeZone: "Australia/Perth",
      hasOpenBalance: false,
      pendingRequest: { id: 1, amountCents: 60000, sendCount: 1 },
    });
    expect(rows[0].pendingRequest).not.toHaveProperty("token");
    expect(rows[1]).toMatchObject({
      id: 6,
      timeZone: null,
      hasOpenBalance: true,
      pendingRequest: null,
    });
    expect(JSON.stringify(rows)).not.toContain("secret-token");
  });

  it.each(["Pacific/Auckland", "Australia/Sydney"])(
    "gives an event from the artist's own calendar their saved zone, %s",
    async timeZone => {
      world();
      m.rows = [];
      m.settings = {
        appleCalendarUrl: "https://calendar.test/a.ics",
        timeZone,
      };
      try {
        expect(await getArtistCalendar("artist")).toMatchObject([
          { title: "Dentist", timeZone },
        ]);
      } finally {
        m.settings = undefined;
      }
    }
  );

  it("keeps cancelled sittings hidden unless asked", async () => {
    await getArtistCalendar("artist", undefined, undefined, [
      "cancelled",
      "pending",
    ]);
    const { sql, params } = renderWhere(m.where!);
    expect(sql).toContain("`appointments`.`status` not in (?, ?)");
    expect(sql).not.toContain("`updatedAt`");
    expect(params).toEqual(["artist", "cancelled", "pending"]);
  });

  it("with includeCancelledSince, also returns sittings cancelled since then, as cancelled", async () => {
    const since = new Date("2026-12-17T16:00:00Z");
    m.rows = [
      row(),
      row({ id: 8, status: "cancelled", updatedAt: "2026-12-18 01:00:00" }),
    ];
    const rows = await getArtistCalendar(
      "artist",
      undefined,
      undefined,
      ["cancelled", "pending"],
      { includeCancelledSince: since }
    );
    const { sql, params } = renderWhere(m.where!);
    expect(sql).toContain(
      "(`appointments`.`status` not in (?, ?) or (`appointments`.`status` = ? and `appointments`.`updatedAt` >= ?))"
    );
    expect(params).toEqual([
      "artist",
      "cancelled",
      "pending",
      "cancelled",
      "2026-12-17 16:00:00",
    ]);
    expect(rows.find(r => r.id === 8)).toMatchObject({ status: "cancelled" });
  });

  it("asks for cancelled rows only where cancelled ones are hidden", () => {
    const since = new Date("2026-12-17T16:00:00Z");
    expect(calendarStatusCondition([], since)).toBeUndefined();
    expect(
      renderWhere(calendarStatusCondition(["pending"], since)).sql
    ).not.toContain("updatedAt");
  });

  it("the studio calendar carries the same extras", async () => {
    world({
      payment_requests: [request()],
      studio_members: [
        { id: 1, studioId: "s1", userId: "artist", status: "active" },
      ],
    });
    m.rows = [row()];
    const rows = await getStudioCalendar("s1");
    expect(rows[0]).toMatchObject({
      timeZone: "Australia/Perth",
      hasOpenBalance: false,
      pendingRequest: { id: 1 },
    });
  });
});

describe("calendar extras that cannot be read", () => {
  it("leave the rows without a payment link instead of failing the calendar", async () => {
    world({ payment_requests: [request()] });
    m.rows = [row()];
    m.failLinks = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const rows = await getArtistCalendar("artist");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 5, timeZone: "Australia/Perth" });
    // left off, never null: null says no link is out, and Home trusts it over the project summary
    expect(rows[0]).not.toHaveProperty("pendingRequest");
    // the move requests were read, so they still say so
    expect(rows[0]).toHaveProperty("pendingMove", null);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("the studio calendar too", async () => {
    world({
      payment_requests: [request()],
      studio_members: [
        { id: 1, studioId: "s1", userId: "artist", status: "active" },
      ],
    });
    m.rows = [row()];
    m.failLinks = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const rows = await getStudioCalendar("s1");
    expect(rows[0]).toMatchObject({ id: 5 });
    expect(rows[0]).not.toHaveProperty("pendingRequest");
    warn.mockRestore();
  });
});

describe("appointments.getStudioCalendar", () => {
  const studio = (role: string) => {
    world({
      payment_requests: [
        request({ id: 1, appointmentId: 5, artistId: "artist" }),
        request({
          id: 2,
          appointmentId: 6,
          artistId: "other",
          seenAt: "2026-12-17 05:00:00",
          sendCount: 3,
        }),
      ],
      studio_members: [
        { id: 1, studioId: "s1", userId: "artist", status: "active", role },
        {
          id: 2,
          studioId: "s1",
          userId: "other",
          status: "active",
          role: "artist",
        },
      ],
    });
    m.rows = [row(), row({ id: 6, artistId: "other", clientId: "c2" })];
    return appointmentsRouter
      .createCaller({
        user: { id: "artist", role: "artist" },
        req: {},
        res: {},
      } as any)
      .getStudioCalendar({ studioId: "s1" });
  };

  it("shows a plain member only their own payment link, not whether another artist's was seen", async () => {
    const rows = await studio("artist");
    const byId = new Map(rows.map(r => [r.id, r]));
    expect(byId.get(5)?.pendingRequest).toMatchObject({ id: 1 });
    expect(byId.get(6)).toMatchObject({ artistId: "other" });
    expect(byId.get(6)?.pendingRequest).toBeNull();
    expect(JSON.stringify(rows)).not.toContain("2026-12-17T05:00:00Z");
  });

  it.each(["owner", "manager"])(
    "shows a studio %s every artist's link",
    async role => {
      const rows = await studio(role);
      const byId = new Map(rows.map(r => [r.id, r]));
      expect(byId.get(5)?.pendingRequest).toMatchObject({ id: 1 });
      expect(byId.get(6)?.pendingRequest).toMatchObject({
        id: 2,
        sendCount: 3,
        seenAt: "2026-12-17T05:00:00Z",
      });
    }
  );
});

describe("getClientBookings", () => {
  it("carries when the client was checked in, and null before", async () => {
    world({
      appointments: [
        {
          ...row({
            startTime: "2027-01-05 00:00:00",
            endTime: "2027-01-05 04:00:00",
          }),
          clientArrived: 1,
          actualStartTime: "2027-01-05 00:07:00",
          sessionPlanId: null,
        },
        {
          ...row({
            id: 6,
            startTime: "2027-02-05 00:00:00",
            endTime: "2027-02-05 04:00:00",
          }),
          sessionPlanId: null,
          actualStartTime: null,
        },
      ],
      users: [{ id: "artist", name: "Mia" }],
      artistSettings: [],
      consentForms: [],
      leads: [],
      consultations: [],
      sessionPlans: [],
    });
    const caller = appointmentsRouter.createCaller({
      user: { id: "client", role: "client" },
      req: {},
      res: {},
    } as any);
    const result = await caller.getClientBookings({ tab: "upcoming" });
    const byId = new Map(result.appointments.map(a => [a.id, a]));
    expect(byId.get(5)?.arrivedAt).toBe("2027-01-05T00:07:00Z");
    expect(byId.get(6)?.arrivedAt).toBeNull();
  });
});

/* Calendar rows say when a move request is waiting, so Move can offer to withdraw or decline it. */
const moveRow = (o: Record<string, unknown> = {}) => ({
  id: 3,
  appointmentId: 5,
  artistId: "artist",
  clientId: "client",
  conversationId: 12,
  status: "pending",
  initiator: "client",
  startsAt: "2026-12-29 00:00:00",
  endsAt: "2026-12-29 04:00:00",
  expiresAt: "2099-01-01 00:00:00",
  createdAt: "2026-12-17 00:00:00",
  termsJson: "{}",
  ...o,
});

describe("pendingMovesFor", () => {
  it("gives each sitting its live waiting request, in one query, and skips the rest", async () => {
    const fake = world({
      reschedule_requests: [
        moveRow(),
        moveRow({ id: 4, appointmentId: 6, initiator: "artist" }),
        // run out, answered, or on a sitting not in these rows
        moveRow({ id: 5, appointmentId: 7, expiresAt: "2026-12-18 01:00:00" }),
        moveRow({ id: 6, appointmentId: 8, status: "declined" }),
        moveRow({ id: 7, appointmentId: 99 }),
      ],
    });
    const spy = vi.spyOn(fake.db, "select");
    const found = await pendingMovesFor(
      fake.db,
      [{ id: 5 }, { id: 6 }, { id: 7 }, { id: 8 }, { id: -2 }],
      NOW
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(found.get(5)).toEqual({
      id: 3,
      initiator: "client",
      startsAt: "2026-12-29T00:00:00Z",
      endsAt: "2026-12-29T04:00:00Z",
      expiresAt: "2099-01-01T00:00:00Z",
    });
    expect(found.get(6)).toMatchObject({ id: 4, initiator: "artist" });
    expect([...found.keys()].sort()).toEqual([5, 6]);
  });

  it("asks nothing when there are no sittings", async () => {
    const spy = vi.spyOn(m.fake.db, "select");
    expect((await pendingMovesFor(m.fake.db, [{ id: -1 }])).size).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("calendar rows and waiting move requests", () => {
  it("carry pendingMove beside pendingRequest, null when nothing waits", async () => {
    world({ reschedule_requests: [moveRow()] });
    m.rows = [row(), row({ id: 6 })];
    const rows = await getArtistCalendar("artist");
    expect(rows[0]).toMatchObject({
      id: 5,
      pendingMove: { id: 3, initiator: "client" },
    });
    expect(rows[1]).toMatchObject({ id: 6, pendingMove: null });
    expect(JSON.stringify(rows[0].pendingMove)).not.toContain("termsJson");
  });

  it("the studio calendar too", async () => {
    world({
      reschedule_requests: [moveRow()],
      studio_members: [
        { id: 1, studioId: "s1", userId: "artist", status: "active" },
      ],
    });
    m.rows = [row()];
    const rows = await getStudioCalendar("s1");
    expect(rows[0]).toMatchObject({ pendingMove: { id: 3 } });
  });

  it("go out without it when the requests cannot be read", async () => {
    world({ reschedule_requests: [moveRow()] });
    m.rows = [row()];
    m.failMoves = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const rows = await getArtistCalendar("artist");
    expect(rows[0]).toMatchObject({ id: 5 });
    expect(rows[0]).not.toHaveProperty("pendingMove");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("a plain studio member does not see another artist's waiting request", async () => {
    const studio = (role: string) => {
      world({
        reschedule_requests: [
          moveRow(),
          moveRow({ id: 4, appointmentId: 6, artistId: "other" }),
        ],
        studio_members: [
          { id: 1, studioId: "s1", userId: "artist", status: "active", role },
          {
            id: 2,
            studioId: "s1",
            userId: "other",
            status: "active",
            role: "artist",
          },
        ],
      });
      m.rows = [row(), row({ id: 6, artistId: "other", clientId: "c2" })];
      return appointmentsRouter
        .createCaller({
          user: { id: "artist", role: "artist" },
          req: {},
          res: {},
        } as any)
        .getStudioCalendar({ studioId: "s1" });
    };
    const plain = new Map((await studio("artist")).map(r => [r.id, r]));
    expect(plain.get(5)?.pendingMove).toMatchObject({ id: 3 });
    expect(plain.get(6)?.pendingMove).toBeNull();
    const owner = new Map((await studio("owner")).map(r => [r.id, r]));
    expect(owner.get(6)?.pendingMove).toMatchObject({ id: 4 });
  });
});

describe("startMoved: when a moved sitting is reminded again", () => {
  it("is true only for a different moment, whatever form the time is written in", () => {
    const stored = "2026-12-18T00:00:00Z";
    expect(startMoved(stored, undefined)).toBe(false);
    expect(startMoved(stored, "2026-12-18 00:00:00")).toBe(false);
    expect(startMoved(stored, "2026-12-18T10:00:00+10:00")).toBe(false);
    expect(startMoved(stored, new Date("2026-12-18T00:00:00Z"))).toBe(false);
    expect(startMoved(stored, "2026-12-18T01:00:00.000Z")).toBe(true);
    expect(startMoved(stored, "not a time")).toBe(false);
    expect(startMoved(null, "2026-12-18T01:00:00.000Z")).toBe(true);
  });
});
