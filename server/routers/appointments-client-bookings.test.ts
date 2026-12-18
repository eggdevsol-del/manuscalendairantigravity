// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { fakeDatabase } from "../services/whereTestKit";

/* appointments.getClientBookings: a request the artist has answered with a quote or a sitting is not a
   second booking, artists are named as clients know them, and each sitting says whether the client is
   in the chair. Read-only, and only ever the signed-in client's own rows. */

const m = vi.hoisted(() => ({
  fake: null as unknown as import("../services/whereTestKit").FakeDatabase,
}));

/** The fake database as the router uses it: `where: (table, ops) => ...` callbacks are read too. */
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
  getDb: () => routerDb(),
}));
vi.mock("../services/projectImages", () => ({
  withProjectImages: async (items: unknown[]) => items,
}));
vi.mock("../services/rescheduledSittings", () => ({
  rescheduledSittingIds: async () => new Set<number>(),
}));

import { answeredRequestIds, appointmentsRouter } from "./appointments";

const sitting = (o: Record<string, unknown> = {}) => ({
  id: 5,
  conversationId: 12,
  artistId: "mia",
  clientId: "client",
  title: "Peonies",
  startTime: "2027-01-05 00:00:00",
  endTime: "2027-01-05 04:00:00",
  timeZone: "Australia/Melbourne",
  status: "confirmed",
  sessionPlanId: null,
  clientArrived: 0,
  actualStartTime: null,
  completedAt: null,
  totalExpectedAmountCents: 60000,
  totalPaidAmountCents: 15000,
  remainingBalanceCents: 45000,
  depositPaid: 1,
  depositAmount: 150,
  paymentStatus: "deposit_paid",
  createdAt: "2026-12-10 00:00:00",
  ...o,
});
const lead = (o: Record<string, unknown> = {}) => ({
  id: 71,
  artistId: "mia",
  clientId: "client",
  clientName: "Sam",
  clientEmail: "sam@example.com",
  status: "proposal_sent",
  projectDescription: "Peonies on the forearm",
  conversationId: 12,
  createdAt: "2026-12-01 00:00:00",
  ...o,
});
const plan = (o: Record<string, unknown> = {}) => ({
  id: 301,
  artistId: "mia",
  clientId: "client",
  conversationId: 12,
  status: "pending",
  totalEstimateCents: 60000,
  depositTotalCents: 15000,
  createdAt: "2026-12-02 00:00:00",
  ...o,
});

function world(tables: Record<string, Record<string, unknown>[]> = {}) {
  return (m.fake = fakeDatabase(
    {
      appointments: [],
      users: [
        { id: "mia", name: "Mia Rossi" },
        { id: "kai", name: "Kai Nakamura" },
      ],
      artistSettings: [],
      payment_requests: [],
      consent_forms: [],
      leads: [],
      consultations: [],
      sessionPlans: [],
      ...tables,
    },
    schema
  ));
}

const caller = (id = "client") =>
  appointmentsRouter.createCaller({
    user: { id, role: "client" },
    req: {},
    res: {},
  } as any);

beforeEach(() => {
  world();
});

describe("a request the artist has answered", () => {
  it("is left out once a quote waits for its deposit; a request with no quote stays", async () => {
    world({
      leads: [
        lead(),
        lead({ id: 72, artistId: "kai", conversationId: 14, status: "new" }),
      ],
      sessionPlans: [plan()],
    });
    const result = await caller().getClientBookings({ tab: "upcoming" });
    expect(result.pendingRequests.map(r => r.id)).toEqual([72]);
  });

  it("is left out for an accepted quote or a sitting booked since, and kept for a lapsed quote", async () => {
    world({
      leads: [
        lead({ id: 1, conversationId: 21 }),
        lead({ id: 2, conversationId: 22 }),
        lead({ id: 3, conversationId: 23 }),
        lead({ id: 4, conversationId: 24 }),
        lead({ id: 5, conversationId: 25 }),
      ],
      sessionPlans: [
        plan({ id: 1, conversationId: 21, status: "accepted" }),
        // a lapsed quote leaves the request on every list; My booking shows the quote in its place
        plan({ id: 2, conversationId: 22, status: "lapsed" }),
        // a declined or withdrawn quote answers nothing: the request is open again
        plan({ id: 3, conversationId: 23, status: "withdrawn" }),
      ],
      appointments: [
        sitting({ id: 40, conversationId: 24, status: "pending" }),
        // a cancelled sitting answers nothing
        sitting({ id: 41, conversationId: 25, status: "cancelled" }),
      ],
    });
    const result = await caller().getClientBookings({ tab: "upcoming" });
    expect(result.pendingRequests.map(r => r.id).sort()).toEqual([2, 3, 5]);
  });

  it("says when each request was sent, as an instant", async () => {
    world({ leads: [lead({ status: "new" })] });
    const result = await caller().getClientBookings({ tab: "upcoming" });
    expect(result.pendingRequests[0].createdAt).toBe("2026-12-01T00:00:00Z");
  });

  it("keeps a returning client's new request beside an earlier, finished booking", async () => {
    world({
      leads: [lead({ status: "new", createdAt: "2026-12-15 09:00:00" })],
      sessionPlans: [plan({ status: "accepted" })],
      appointments: [
        sitting({
          status: "completed",
          completedAt: "2026-12-05 04:00:00",
          startTime: "2026-12-05 00:00:00",
          endTime: "2026-12-05 04:00:00",
        }),
      ],
    });
    const result = await caller().getClientBookings({ tab: "upcoming" });
    expect(result.pendingRequests.map(r => r.id)).toEqual([71]);
  });

  it("reads another client's quotes never, and asks once for every conversation", async () => {
    world({
      leads: [lead()],
      // the same conversation id, but another client's quote
      sessionPlans: [plan({ clientId: "someone-else" })],
    });
    const select = vi.spyOn(m.fake.db, "select");
    const result = await caller().getClientBookings({ tab: "upcoming" });
    expect(result.pendingRequests.map(r => r.id)).toEqual([71]);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("the past tab reads no requests and no quotes", async () => {
    world({ leads: [lead()], sessionPlans: [plan()] });
    const select = vi.spyOn(m.fake.db, "select");
    const result = await caller().getClientBookings({ tab: "past" });
    expect(result.pendingRequests).toEqual([]);
    expect(select).not.toHaveBeenCalled();
  });
});

describe("the artist's name", () => {
  it("is their display name, else their account name, for requests and consultations", async () => {
    world({
      artistSettings: [
        {
          id: 1,
          userId: "mia",
          displayName: "Mia Ink",
          timeZone: "Australia/Perth",
        },
      ],
      leads: [
        lead({ status: "new" }),
        lead({ id: 72, artistId: "kai", conversationId: 14 }),
      ],
      consultations: [
        {
          id: 9,
          artistId: "mia",
          clientId: "client",
          status: "pending",
          subject: "Cover-up",
          conversationId: 12,
          createdAt: "2026-12-01 00:00:00",
        },
      ],
    });
    const result = await caller().getClientBookings({ tab: "upcoming" });
    expect(result.pendingRequests).toEqual([
      expect.objectContaining({
        id: 71,
        artistId: "mia",
        artistName: "Mia Ink",
      }),
      expect.objectContaining({
        id: 72,
        artistId: "kai",
        artistName: "Kai Nakamura",
      }),
    ]);
    expect(result.pendingConsults[0]).toMatchObject({ artistName: "Mia Ink" });
    expect(result.artistTimeZones).toEqual({
      mia: "Australia/Perth",
      kai: "Australia/Brisbane",
    });
  });

  it("is 'Your artist' when the artist has no name", async () => {
    world({ users: [], leads: [lead({ status: "new" })] });
    const result = await caller().getClientBookings({ tab: "upcoming" });
    expect(result.pendingRequests[0].artistName).toBe("Your artist");
  });

  it("gives a quoting artist's zone though they have no sitting yet", async () => {
    world({
      artistSettings: [
        {
          id: 2,
          userId: "kai",
          displayName: null,
          timeZone: "Australia/Sydney",
        },
      ],
      sessionPlans: [plan({ artistId: "kai", conversationId: 30 })],
    });
    const result = await caller().getClientBookings({ tab: "upcoming" });
    expect(result.artistTimeZones).toEqual({ kai: "Australia/Sydney" });
  });
});

describe("in the chair", () => {
  it("says whether the client is checked in and when the sitting started, as instants", async () => {
    world({
      appointments: [
        sitting({ clientArrived: 1, actualStartTime: "2027-01-05 00:07:00" }),
        sitting({
          id: 6,
          startTime: "2027-02-05 00:00:00",
          endTime: "2027-02-05 04:00:00",
        }),
        // the artist undid Arrived after a while: no longer checked in, the start stays
        sitting({
          id: 7,
          startTime: "2027-03-05 00:00:00",
          endTime: "2027-03-05 04:00:00",
          clientArrived: 0,
          actualStartTime: "2027-03-05 00:03:00",
        }),
      ],
    });
    const result = await caller().getClientBookings({ tab: "upcoming" });
    const byId = new Map(result.appointments.map(a => [a.id, a]));
    expect(byId.get(5)).toMatchObject({
      arrived: true,
      startedAt: "2027-01-05T00:07:00Z",
      arrivedAt: "2027-01-05T00:07:00Z",
    });
    expect(byId.get(6)).toMatchObject({ arrived: false, startedAt: null });
    expect(byId.get(7)).toMatchObject({
      arrived: false,
      startedAt: "2027-03-05T00:03:00Z",
    });
    expect(new Date(byId.get(5)!.startedAt!).toISOString()).toBe(
      "2027-01-05T00:07:00.000Z"
    );
  });

  it("only ever reads the signed-in client's sittings", async () => {
    world({
      appointments: [sitting(), sitting({ id: 8, clientId: "someone-else" })],
    });
    const result = await caller().getClientBookings({ tab: "upcoming" });
    expect(result.appointments.map(a => a.id)).toEqual([5]);
  });
});

describe("answeredRequestIds", () => {
  it("counts only answers made at or after the request", () => {
    const leads = [
      { id: 1, conversationId: 9, createdAt: "2026-12-10 10:00:00" },
    ];
    expect(
      answeredRequestIds(
        leads,
        [
          {
            conversationId: 9,
            status: "pending",
            createdAt: "2026-12-10 10:00:00",
          },
        ],
        []
      ).has(1)
    ).toBe(true);
    expect(
      answeredRequestIds(
        leads,
        [
          {
            conversationId: 9,
            status: "pending",
            createdAt: "2026-12-09 10:00:00",
          },
        ],
        [
          {
            conversationId: 9,
            status: "completed",
            createdAt: "2026-12-01 00:00:00",
          },
        ]
      ).has(1)
    ).toBe(false);
  });

  it("does not count a lapsed, declined or withdrawn quote as an answer", () => {
    for (const status of ["lapsed", "declined", "withdrawn", "refunded"])
      expect(
        answeredRequestIds(
          [{ id: 1, conversationId: 9, createdAt: "2026-12-10 10:00:00" }],
          [{ conversationId: 9, status, createdAt: "2026-12-11 10:00:00" }],
          []
        ).has(1)
      ).toBe(false);
  });

  it("never matches a request with no conversation", () => {
    expect(
      answeredRequestIds(
        [{ id: 1, conversationId: null, createdAt: null }],
        [{ conversationId: null, status: "pending", createdAt: null }],
        []
      ).size
    ).toBe(0);
  });
});
