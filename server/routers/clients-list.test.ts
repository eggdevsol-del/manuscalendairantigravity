// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "../services/whereTestKit";

const mocks = vi.hoisted(() => ({
  convos: [] as Record<string, unknown>[],
  database: null as unknown,
}));
vi.mock("../services/safety", () => ({
  messagingBlocked: async () => false,
}));
vi.mock("../db", () => ({
  getConversationsForUser: async (id: string) =>
    mocks.convos.filter(c => c.artistId === id),
  getUser: async (id: string) => ({
    id,
    name: id,
    avatar: null,
    email: `${id}@example.com`,
    phone: null,
    city: null,
    country: null,
    gender: null,
    birthday: null,
  }),
}));
vi.mock("../services/core", () => ({ getDb: async () => mocks.database }));
vi.mock("../services/pushService", () => ({
  hasActiveSubscription: async () => false,
}));
vi.mock("../services/userService", () => ({
  getClientRelationships: async (_db: unknown, _me: string, ids: string[]) => ({
    related: new Set(ids),
    unclaimed: new Set(),
  }),
  shareStudio: async () => false,
}));
import { conversationsRouter, latestProject } from "./conversations";

// Friday 18 December 2026, 9:00 am in Brisbane
const NOW = Date.UTC(2026, 11, 17, 23, 0);
const at = (hours: number) =>
  new Date(NOW + hours * 3600000).toISOString().slice(0, 19).replace("T", " ");
const caller = (id = "artist-a", role = "artist") =>
  conversationsRouter.createCaller({
    user: { id, role },
    req: {},
    res: {},
  } as any);

let nextId = 1;
const sitting = (over: Record<string, unknown>) => ({
  id: nextId++,
  artistId: "artist-a",
  clientId: "mia",
  title: "Sitting",
  projectName: null,
  status: "completed",
  startTime: at(-24 * 30),
  endTime: at(-24 * 30 + 4),
  sessionPlanId: null,
  sessionTotal: null,
  clientPaid: 0,
  ...over,
});

let fake: FakeDatabase;
function world(tables: Record<string, Record<string, unknown>[]> = {}) {
  fake = fakeDatabase(
    {
      appointments: [],
      leads: [],
      sessionPlans: [],
      waitlist_entries: [],
      ...tables,
    },
    schema
  );
  mocks.database = fake.db;
}
const rowOf = async (clientId: string, artist = "artist-a") =>
  (await caller(artist).getClients()).find(r => r?.id === clientId);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  nextId = 1;
  mocks.convos = [
    // Mia wrote to artist A twice; the first conversation is when she was added
    {
      id: 1,
      artistId: "artist-a",
      clientId: "mia",
      createdAt: "2026-11-02 04:30:00",
    },
    {
      id: 2,
      artistId: "artist-a",
      clientId: "mia",
      createdAt: "2026-10-01 01:00:00",
    },
    {
      id: 3,
      artistId: "artist-a",
      clientId: "theo",
      createdAt: "2026-12-10 00:00:00",
    },
    // and artist B met her long before
    {
      id: 4,
      artistId: "artist-b",
      clientId: "mia",
      createdAt: "2025-01-01 00:00:00",
    },
  ];
  world();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the People list", () => {
  it("is for artists only", async () => {
    await expect(caller("mia", "client").getClients()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("gives each person the date they first wrote to this artist", async () => {
    expect((await rowOf("mia"))?.addedAt).toBe("2026-10-01T01:00:00.000Z");
    expect((await rowOf("theo"))?.addedAt).toBe("2026-12-10T00:00:00.000Z");
    expect((await rowOf("mia", "artist-b"))?.addedAt).toBe(
      "2025-01-01T00:00:00.000Z"
    );
  });

  it("counts how far the latest project has come", async () => {
    world({
      appointments: [
        // an older, finished single sitting
        sitting({ title: "Rose", startTime: at(-24 * 200) }),
        // the sleeve: two done, one cancelled, one booked, planned as five
        ...[1, 2].map(i =>
          sitting({
            sessionPlanId: 9,
            projectName: "Half sleeve",
            sessionTotal: 5,
            startTime: at(-24 * (60 - i)),
          })
        ),
        sitting({
          sessionPlanId: 9,
          projectName: "Half sleeve",
          sessionTotal: 5,
          status: "cancelled",
          startTime: at(24 * 90),
        }),
        sitting({
          sessionPlanId: 9,
          projectName: "Half sleeve",
          sessionTotal: 5,
          status: "confirmed",
          startTime: at(24 * 10),
        }),
        // another artist's later sitting with her does not count
        sitting({
          artistId: "artist-b",
          projectName: "Back piece",
          startTime: at(24 * 40),
        }),
      ],
    });
    expect((await rowOf("mia"))?.project).toEqual({
      sessionPlanId: 9,
      name: "Half sleeve",
      done: 2,
      total: 5,
    });
    expect((await rowOf("theo"))?.project).toBeNull();
  });

  it("knows a quote is out and a place on the waitlist, from this artist's rows only", async () => {
    world({
      sessionPlans: [
        { id: 1, artistId: "artist-a", clientId: "mia", status: "pending" },
        { id: 2, artistId: "artist-a", clientId: "theo", status: "accepted" },
        // another artist's quote and waitlist never show on artist A's list
        { id: 3, artistId: "artist-b", clientId: "theo", status: "pending" },
      ],
      // source is NOT NULL DEFAULT 'waitlist' in the database (20261219-slot-offers.sql)
      waitlist_entries: [
        {
          id: 1,
          artistId: "artist-a",
          clientId: "theo",
          status: "offered",
          source: "waitlist",
        },
        {
          id: 2,
          artistId: "artist-a",
          clientId: "mia",
          status: "declined",
          source: "waitlist",
        },
        {
          id: 3,
          artistId: "artist-b",
          clientId: "mia",
          status: "waiting",
          source: "waitlist",
        },
        // a last-minute slot offer is a posted time, not a place on the waitlist
        {
          id: 4,
          artistId: "artist-a",
          clientId: "mia",
          status: "offered",
          source: "slot_offer",
        },
      ],
    });
    expect(await rowOf("mia")).toMatchObject({
      quoteSent: true,
      onWaitlist: false,
    });
    expect(await rowOf("theo")).toMatchObject({
      quoteSent: false,
      onWaitlist: true,
    });
    expect(await rowOf("mia", "artist-b")).toMatchObject({
      quoteSent: false,
      onWaitlist: true,
    });
  });

  it("still lists everyone when the labels cannot be read", async () => {
    const select = fake.db.select;
    fake.db.select = () => {
      throw new Error("table missing");
    };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await rowOf("mia")).toMatchObject({
      quoteSent: false,
      onWaitlist: false,
    });
    spy.mockRestore();
    fake.db.select = select;
  });

  it("counts only confirmed sittings as upcoming, including one later today", async () => {
    world({
      appointments: [
        // later today: its stored text sorts before an ISO "now", but it is still ahead
        sitting({ status: "confirmed", startTime: at(3), endTime: at(7) }),
        sitting({ clientId: "theo", status: "pending", startTime: at(24 * 5) }),
      ],
    });
    expect(await rowOf("mia")).toMatchObject({
      hasUpcoming: true,
      hasPendingBooking: false,
    });
    // a date still waiting on its deposit is pending, not upcoming
    expect(await rowOf("theo")).toMatchObject({
      hasUpcoming: false,
      hasPendingBooking: true,
    });
    world({
      appointments: [
        sitting({ status: "confirmed", startTime: at(-1), endTime: at(3) }),
      ],
    });
    expect((await rowOf("mia"))?.hasUpcoming).toBe(false);
  });
});

describe("latestProject", () => {
  it("groups by quote, then by name, and picks the latest", () => {
    expect(latestProject([])).toBeNull();
    expect(
      latestProject([
        sitting({ title: "Rose", startTime: at(-100) }),
        sitting({ projectName: "Koi", sessionTotal: 2, startTime: at(-50) }),
        sitting({
          projectName: "koi ",
          status: "confirmed",
          startTime: at(20),
        }),
      ])
    ).toEqual({ sessionPlanId: null, name: "Koi", done: 1, total: 2 });
    // more sittings than planned: the count wins
    expect(
      latestProject([
        sitting({ sessionPlanId: 3, sessionTotal: 1 }),
        sitting({ sessionPlanId: 3, sessionTotal: 1, startTime: at(-2) }),
      ])
    ).toMatchObject({ done: 2, total: 2 });
    // only cancelled sittings: no project
    expect(latestProject([sitting({ status: "cancelled" })])).toBeNull();
  });
});
