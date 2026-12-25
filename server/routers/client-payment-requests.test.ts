// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";

const mocks = vi.hoisted(() => {
  const state = {
    requests: [] as Record<string, unknown>[],
    appointments: [] as Record<string, unknown>[],
    users: [] as Record<string, unknown>[],
    settings: [] as Record<string, unknown>[],
    /** The where clause of each payment request read, to check what the database is asked for. */
    requestWheres: [] as unknown[],
    findMany: {
      appointments: 0,
      users: 0,
      artistSettings: 0,
    },
  };
  const db = {
    // the artist's own cancellation policy: they have written none, so the standard one is shown
    select: () => ({
      from: () => ({
        where: () => ({ orderBy: () => ({ limit: async () => [] }) }),
      }),
    }),
    query: {
      paymentRequests: {
        findMany: async ({ where }: { where: unknown }) => {
          state.requestWheres.push(where);
          return state.requests;
        },
        findFirst: async () => state.requests[0],
      },
      appointments: {
        findMany: async () => {
          state.findMany.appointments++;
          return state.appointments;
        },
        findFirst: async () => state.appointments[0],
      },
      users: {
        findMany: async () => {
          state.findMany.users++;
          return state.users;
        },
        findFirst: async () => state.users[0],
      },
      artistSettings: {
        findMany: async () => {
          state.findMany.artistSettings++;
          return state.settings;
        },
        findFirst: async () => state.settings[0],
      },
      // effectivePaymentTier looks for a paid studio membership: there is none here
      studioMembers: { findFirst: async () => undefined },
    },
  };
  return { state, db };
});

vi.mock("../db", () => ({ getDb: async () => mocks.db }));
vi.mock("../services/core", () => ({
  getDb: async () => mocks.db,
  withDatabaseTransaction: async (run: (db: unknown) => unknown) =>
    run(mocks.db),
}));
vi.mock("../services/stripe", () => ({ stripe: {} }));

import { clientProfileRouter } from "./clientProfile";
import { funnelRouter } from "./funnel";
import { createPaymentRequestToken } from "../services/paymentRequestToken";
import type { TrpcContext } from "../_core/context";

const client = (id = "client-a") =>
  clientProfileRouter.createCaller({
    user: { id, role: "client" },
    req: {},
    res: {},
  } as TrpcContext);
const publicCaller = funnelRouter.createCaller({
  user: null,
  req: {},
  res: {},
} as TrpcContext);

const render = (where: unknown) => new MySqlDialect().sqlToQuery(where as SQL);

const request = (over: Record<string, unknown> = {}) => ({
  id: 9,
  appointmentId: 3,
  artistId: "artist-a",
  clientId: "client-a",
  amountCents: 60000,
  status: "pending",
  token: "pr_9",
  createdAt: "2026-12-17 01:00:00",
  expiresAt: "2099-01-01 00:00:00",
  ...over,
});

const proSettings = {
  userId: "artist-a",
  businessName: "Kai Ink",
  displayName: "Kai",
  subscriptionTier: "pro",
  subscriptionStatus: "active",
  stripeSubscriptionId: "sub_1",
};
const freeSettings = {
  userId: "artist-a",
  businessName: null,
  displayName: "Kai",
  subscriptionTier: "free",
  subscriptionStatus: null,
  stripeSubscriptionId: null,
};

beforeEach(() => {
  mocks.state.requests = [request()];
  mocks.state.appointments = [
    {
      id: 3,
      startTime: "2099-02-03 23:00:00",
      timeZone: "Australia/Brisbane",
      serviceName: "Japanese sleeve",
      title: "Sleeve",
      totalExpectedAmountCents: 120000,
      totalPaidAmountCents: 60000,
    },
  ];
  mocks.state.users = [{ id: "artist-a", name: "Kai Nakamura", avatar: null }];
  mocks.state.settings = [freeSettings];
  mocks.state.requestWheres = [];
  mocks.state.findMany = { appointments: 0, users: 0, artistSettings: 0 };
});

describe("the client's payment requests", () => {
  it.each([
    ["Free", freeSettings],
    ["Pro", proSettings],
  ])(
    "on %s, carry the same booking fee and total as the pay page",
    async (_plan, settings) => {
      mocks.state.settings = [settings];
      const token = createPaymentRequestToken(9);
      mocks.state.requests = [request({ token })];
      const [row] = await client().getMyPaymentRequests();
      const page = await publicCaller.getPaymentRequestInfo({ token });
      if (!("fees" in page) || !page.fees)
        throw new Error(JSON.stringify(page));
      expect(row.bookingFeeCents).toBe(page.fees.platformFeeCents);
      expect(row.clientTotalCents).toBe(page.fees.clientTotalCents);
      expect(row.clientTotalCents).toBe(60000 + row.bookingFeeCents);
      expect(row.artistName).toBe(page.artistName);
      expect(page.cancellationPolicy).toMatchObject({
        text: "Deposits are non-refundable.",
      });
      expect(row).toMatchObject({
        amountCents: 60000,
        currency: "aud",
        expiresAt: "2099-01-01T00:00:00.000Z",
        sessionDate: "2099-02-03T23:00:00.000Z",
        serviceName: "Japanese sleeve",
      });
    }
  );

  it("never sends the artist's own fee", async () => {
    mocks.state.settings = [freeSettings];
    const rows = await client().getMyPaymentRequests();
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty("artistFeeCents");
    expect(rows[0]).not.toHaveProperty("artistPayoutCents");
    expect(rows[0]).not.toHaveProperty("stripeApplicationFeeCents");
    expect(JSON.stringify(rows)).not.toMatch(/artistFee|Payout/);
  });

  it("asks only for the caller's own open links that have not lapsed", async () => {
    await client("client-b").getMyPaymentRequests();
    const query = render(mocks.state.requestWheres[0]);
    expect(query.sql).toMatch(/`clientId` = \?/);
    expect(query.sql).toMatch(/`status` = \?/);
    expect(query.sql).toMatch(/`expiresAt` is null or .*`expiresAt` > \?/);
    expect(query.params).toContain("client-b");
    expect(query.params).toContain("pending");
    expect(query.params).not.toContain("client-a");
  });

  it("leaves out a link past its expiry even if the database still returns it", async () => {
    mocks.state.requests = [
      request({ id: 9, expiresAt: "2026-01-01 00:00:00" }),
      request({ id: 10, token: "pr_10", expiresAt: null }),
    ];
    const rows = await client().getMyPaymentRequests();
    expect(rows.map(r => r.id)).toEqual([10]);
    expect(rows[0].expiresAt).toBeNull();
  });

  it("reads appointments, artists and settings once for many requests", async () => {
    mocks.state.requests = [
      request({ id: 9 }),
      request({ id: 10, token: "pr_10", amountCents: 1000 }),
      request({ id: 11, token: "pr_11", amountCents: 25000 }),
    ];
    const rows = await client().getMyPaymentRequests();
    expect(rows).toHaveLength(3);
    expect(mocks.state.findMany).toEqual({
      appointments: 1,
      users: 1,
      artistSettings: 1,
    });
    // the $5 minimum booking fee applies to a small request, as at checkout
    expect(rows[1]).toMatchObject({
      bookingFeeCents: 500,
      clientTotalCents: 1500,
    });
  });

  it("returns nothing and reads nothing more when there are no open links", async () => {
    mocks.state.requests = [];
    expect(await client().getMyPaymentRequests()).toEqual([]);
    expect(mocks.state.findMany.appointments).toBe(0);
  });

  it("names the artist as the pay page does, falling back to their name", async () => {
    mocks.state.settings = [];
    const [row] = await client().getMyPaymentRequests();
    expect(row.artistName).toBe("Kai Nakamura");
  });
});
