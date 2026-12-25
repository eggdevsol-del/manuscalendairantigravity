// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
const read = vi.hoisted(() => vi.fn());
const tables = vi.hoisted(() => ({ rows: null as null | Map<unknown, any[]> }));
const settings = vi.hoisted(() => ({
  row: null as null | { timeZone: string },
}));
vi.mock("../services/core", () => ({
  getDb: async () => ({
    query: {
      conversations: {
        findFirst: async () => ({
          id: 1,
          artistId: "artist",
          clientId: "client",
        }),
      },
      artistSettings: { findFirst: async () => settings.row },
    },
    select: (fields?: Record<string, unknown>) => {
      read(fields);
      // each table answers with its fixture rows, picking out the selected fields
      return {
        from: (table: unknown) => {
          const rows = () =>
            (tables.rows?.get(table) ?? [])
              .filter(r =>
                // the pending-link read asks for the token; it only sees pending rows
                fields && "token" in fields ? r.status === "pending" : true
              )
              .map(r =>
                fields
                  ? Object.fromEntries(
                      Object.keys(fields).map(k => [k, r[k] ?? null])
                    )
                  : r
              );
          const result: any = {
            where: () => result,
            orderBy: () => result,
            then: (resolve: (v: unknown) => unknown) =>
              Promise.resolve(rows()).then(resolve),
          };
          return result;
        },
      };
    },
  }),
}));
vi.mock("../services/rescheduledSittings", () => ({
  rescheduledSittingIds: async () => new Set<number>(),
}));
import { lapsedRequestOf, projectsRouter } from "./projects";
import type { TrpcContext } from "../_core/context";
import * as schema from "../../drizzle/schema";
import { depositLedgerMetadata } from "../services/proposalConfirmation";
describe("project history authorization", () => {
  it("denies an unrelated account before reading payments or forms", async () => {
    const caller = projectsRouter.createCaller({
      user: { id: "outsider", role: "client" },
      req: {},
      res: {},
    } as TrpcContext);
    await expect(caller.summary({ conversationId: 1 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(read).not.toHaveBeenCalled();
  });
});
describe("lapsed payment links in the summary", () => {
  const now = new Date("2026-12-19T12:00:00Z");
  const row = (
    id: number,
    appointmentId: number,
    expiresAt: string | null
  ) => ({
    id,
    appointmentId,
    amountCents: id * 1000,
    expiresAt,
  });
  it("gives the newest pending link past its expiry, without its token", () => {
    const found = lapsedRequestOf(
      [
        row(1, 5, "2026-12-10 09:00:00"),
        row(3, 5, "2026-12-18 09:00:00"),
        row(4, 6, "2026-12-01 09:00:00"),
      ],
      5,
      now
    );
    expect(found).toEqual({
      id: 3,
      amountCents: 3000,
      expiresAt: "2026-12-18 09:00:00",
    });
    expect(found).not.toHaveProperty("token");
  });
  it("leaves out live links and links with no expiry", () => {
    expect(
      lapsedRequestOf(
        [row(1, 5, "2026-12-20 09:00:00"), row(2, 5, null)],
        5,
        now
      )
    ).toBeNull();
  });
});

describe("payment link tracking in the summary", () => {
  const as = (id: string) =>
    projectsRouter.createCaller({
      user: { id, role: id === "artist" ? "artist" : "client" },
      req: {},
      res: {},
    } as TrpcContext);
  const request = (over: Record<string, unknown>) => ({
    id: 1,
    appointmentId: 5,
    status: "pending",
    token: "live-token",
    amountCents: 15000,
    createdAt: "2026-12-18 01:00:00",
    lastSentAt: "2026-12-18 03:00:00",
    sendCount: 2,
    seenAt: "2026-12-18 04:30:00",
    paidAt: null,
    expiresAt: "2099-01-01 00:00:00",
    ...over,
  });
  const sitting = (id: number) => ({
    id,
    timeZone: "Australia/Melbourne",
    startsAt: "2026-12-20 00:00:00",
    endsAt: "2026-12-20 04:00:00",
    status: "confirmed",
    expected: 30000,
    paid: 15000,
    remaining: 15000,
    paymentStatus: "deposit_paid",
  });
  const mount = (requests: any[]) => {
    tables.rows = new Map<unknown, any[]>([
      [schema.appointments, [sitting(5), sitting(6)]],
      [
        schema.users,
        [
          { id: "artist", name: "Artist" },
          { id: "client", name: "Client" },
        ],
      ],
      [schema.paymentRequests, requests],
    ]);
  };

  it("gives the artist when the link was sent, how often and when it was seen", async () => {
    mount([
      request({}),
      request({
        id: 2,
        appointmentId: 6,
        status: "paid",
        token: "paid-token",
        paidAt: "2026-12-17 05:00:00",
        seenAt: null,
      }),
      request({ id: 0, appointmentId: 6, status: "expired", token: "old" }),
    ]);
    const summary = await as("artist").summary({ conversationId: 1 });
    const [five, six] = summary.sessions as any[];
    expect(five.pendingRequest).toMatchObject({
      id: 1,
      token: "live-token",
      createdAt: "2026-12-18T01:00:00.000Z",
      lastSentAt: "2026-12-18T03:00:00.000Z",
      sendCount: 2,
      seenAt: "2026-12-18T04:30:00.000Z",
    });
    expect(five.latestRequest).toMatchObject({ id: 1, status: "pending" });
    expect(six.pendingRequest).toBeNull();
    expect(six.latestRequest).toEqual({
      id: 2,
      status: "paid",
      amountCents: 15000,
      createdAt: "2026-12-18T01:00:00.000Z",
      lastSentAt: "2026-12-18T03:00:00.000Z",
      seenAt: null,
      paidAt: "2026-12-17T05:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    // shown, never paid from: no token on the latest request
    expect(six.latestRequest).not.toHaveProperty("token");
  });

  it("says the artist's zone, for whoever is reading", async () => {
    mount([]);
    settings.row = { timeZone: "Australia/Perth" };
    for (const who of ["artist", "client"])
      expect(
        (await as(who).summary({ conversationId: 1 })).artistTimeZone
      ).toBe("Australia/Perth");
    settings.row = null;
    expect(
      (await as("client").summary({ conversationId: 1 })).artistTimeZone
    ).toBe("Australia/Brisbane");
  });

  it("gives the client the link exactly as before, with no tracking", async () => {
    mount([request({})]);
    read.mockClear();
    const summary = await as("client").summary({ conversationId: 1 });
    const [five, six] = summary.sessions as any[];
    expect(five.pendingRequest).toEqual({
      id: 1,
      token: "live-token",
      appointmentId: 5,
      amountCents: 15000,
      expiresAt: "2099-01-01 00:00:00",
    });
    for (const s of [five, six]) expect(s).not.toHaveProperty("latestRequest");
    // the tracking read is never made for the client
    expect(
      read.mock.calls.some(([fields]) => fields && "seenAt" in fields)
    ).toBe(false);
  });
});

describe("fees in the summary", () => {
  const as = (id: string) =>
    projectsRouter.createCaller({
      user: { id, role: id === "artist" ? "artist" : "client" },
      req: {},
      res: {},
    } as TrpcContext);
  const sitting = (id: number, over = {}) => ({
    id,
    timeZone: "Australia/Melbourne",
    startsAt: "2026-12-20 00:00:00",
    endsAt: "2026-12-20 04:00:00",
    status: "confirmed",
    expected: 30000,
    paid: 20000,
    remaining: 10000,
    paymentStatus: "deposit_paid",
    depositAmount: 100,
    ...over,
  });
  const entry = (over: object) => ({
    bookingId: 5,
    stripePaymentId: null,
    type: "deposit",
    transactionType: "deposit",
    amountCents: 10000,
    platformFeeCents: 0,
    artistFeeCents: 0,
    method: "cash",
    metadata: null,
    createdAt: "2026-12-18 01:00:00",
    ...over,
  });
  const mount = (ledger: object[]) => {
    tables.rows = new Map<unknown, any[]>([
      [
        schema.appointments,
        [
          sitting(5),
          sitting(6, { depositPaymentId: "pi_two" }),
          sitting(7, { depositPaymentId: "pi_two", depositAmount: 50 }),
        ],
      ],
      [schema.paymentLedger, ledger],
    ]);
  };
  const ledger = [
    entry({ id: 1 }),
    entry({
      id: 2,
      type: "balance",
      platformFeeCents: 500,
      artistFeeCents: 200,
      method: "card",
      stripePaymentId: "pi_one",
    }),
    // one card deposit for sittings 6 and 7, then sitting 7's part refunded
    entry({
      id: 3,
      bookingId: null,
      stripePaymentId: "pi_two",
      amountCents: 15000,
      platformFeeCents: 510,
      artistFeeCents: 301,
      method: "card",
    }),
    entry({
      id: 4,
      type: "refund",
      bookingId: null,
      stripePaymentId: "pi_two",
      amountCents: -5000,
      platformFeeCents: -170,
      artistFeeCents: -100,
      method: "card",
      metadata: JSON.stringify({
        allocations: [{ appointmentId: 7, cents: 5000 }],
      }),
    }),
  ];

  it("gives the artist the plan fee each sitting's payments really carried", async () => {
    mount(ledger);
    const { sessions } = await as("artist").summary({ conversationId: 1 });
    expect((sessions as any[]).map(s => s.planFeeCents)).toEqual([200, 201, 0]);
  });

  /** A card deposit on an older quote or a deposit link, as the webhook writes it. */
  const linkDeposit = (over: object = {}, settlement: object = {}) =>
    entry({
      id: 20,
      bookingId: null,
      stripePaymentId: "pi_link",
      amountCents: 20000,
      platformFeeCents: 680,
      artistFeeCents: 400,
      method: "card",
      metadata: depositLedgerMetadata(8, {
        action: "confirm",
        basis: "checkout",
        reason: null,
        appointmentIds: [5],
        conversationId: 1,
        messageId: 9,
        paidCents: 20000,
        dueCents: 20000,
        ...settlement,
      } as any),
      ...over,
    });
  const planFees = async (rows: object[]) => {
    mount(rows);
    const summary = await as("artist").summary({ conversationId: 1 });
    return (summary.sessions as any[]).map(s => s.planFeeCents);
  };

  it("counts the fee on a deposit paid through an older quote or a deposit link", async () => {
    expect(await planFees([linkDeposit()])).toEqual([400, 0, 0]);
    // split by their deposits, A$100 and A$50
    expect(
      await planFees([linkDeposit({}, { appointmentIds: [6, 7] })])
    ).toEqual([0, 267, 133]);
  });

  it("takes off the fee a refund of that deposit gave back", async () => {
    const refund = entry({
      id: 21,
      type: "refund",
      bookingId: null,
      stripePaymentId: "pi_link",
      amountCents: -10000,
      artistFeeCents: -200,
      method: "card",
      metadata: JSON.stringify({
        chargeId: "ch_1",
        cumulativeBaseRefundCents: 10000,
        allocations: [],
      }),
    });
    expect(await planFees([linkDeposit(), refund])).toEqual([200, 0, 0]);
  });

  it("leaves out a deposit that paid for no sitting", async () => {
    expect(
      await planFees([
        linkDeposit({}, { action: "review", reason: "amount_mismatch" }),
      ])
    ).toEqual([0, 0, 0]);
    expect(
      await planFees([
        linkDeposit({
          metadata: JSON.stringify({ unfulfilled: true, sessionPlanId: 4 }),
        }),
      ])
    ).toEqual([0, 0, 0]);
  });

  it("gives no figure when a fee cannot be placed, so the screen estimates it", async () => {
    expect(await planFees([linkDeposit({ metadata: null })])).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("never shows the client the artist's fee, and gives them their booking fee", async () => {
    mount(ledger);
    const summary = await as("client").summary({ conversationId: 1 });
    expect(JSON.stringify(summary)).not.toMatch(
      /artistFeeCents|planFeeCents|allocations/
    );
    expect(summary.history[1]).toMatchObject({
      amountCents: 10000,
      platformFeeCents: 500,
    });
  });
});
