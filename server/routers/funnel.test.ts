// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => {
  const settings = vi.fn();
  /** Where each read ran: before the transaction, or in it (and the artist's lock). */
  const where = (name: string) =>
    mocks.reads.push(mocks.inTransaction ? `${name} in transaction` : name);
  const db = () => ({
    query: {
      leads: {
        findFirst: (...args: unknown[]) => {
          where("lead");
          return mocks.lead(...args);
        },
      },
      artistSettings: {
        findFirst: (...args: unknown[]) => {
          where("settings");
          return settings(...args);
        },
      },
      users: { findFirst: async () => ({ name: "Artist" }) },
      paymentRequests: { findFirst: mocks.request },
      appointments: { findFirst: mocks.appointment },
    },
    select: () => ({
      from: (table: unknown) => ({
        // awaited as is: a plain read (the claim link count, the artist's portfolio photos)
        where: () =>
          Object.assign(Promise.resolve(mocks.selected(table)), {
            // the artist's row is read under its lock with limit(1).for("update")
            limit: () =>
              Object.assign(Promise.resolve([]), {
                for: async () => {
                  mocks.events.push("lock");
                  where("lock");
                  return mocks.locked(table);
                },
              }),
            // rows read under the sitting's lock
            for: async () => mocks.locked(table),
          }),
      }),
    }),
    insert: (table: unknown) => ({
      values: async (value: any) => {
        mocks.inserts.push({ table, value });
        return [{ insertId: mocks.inserts.length }];
      },
    }),
    update: (table: unknown) => ({
      set: (value: unknown) => ({
        where: async (condition: unknown) => {
          mocks.updates.push({ table, value, condition });
        },
      }),
    }),
  });
  const mocks = {
    lead: vi.fn(),
    request: vi.fn(),
    appointment: vi.fn(),
    locked: vi.fn(async (_table: unknown): Promise<unknown[]> => []),
    /** Rows a plain select answers with, per table (claim link count, portfolio photos). */
    selected: vi.fn((_table: unknown): unknown[] => []),
    /** Stands in for MediaService.saveRequestImage. */
    saveRequestImage: vi.fn(),
    stripe: {
      checkout: { sessions: { retrieve: vi.fn(), expire: vi.fn() } },
    },
    createSession: vi.fn(),
    /** Stands in for offerBalance's startOfferBalance when set. */
    startOffer: null as null | ((...args: unknown[]) => Promise<unknown>),
    updates: [] as { table: unknown; value: any; condition: unknown }[],
    inserts: [] as { table: unknown; value: any }[],
    /** Stands in for publicOpenings' currentOpening: the picked time is an opening when set. */
    opening: vi.fn(),
    /** Stands in for busyTime's firstBusyConflict: what takes a picked time under the lock. */
    conflict: vi.fn(),
    /** True while the request's transaction runs. */
    inTransaction: false,
    /** What happened, in order, for the lock tests. */
    events: [] as string[],
    /** The reads, in order, tagged when they ran in the transaction. */
    reads: [] as string[],
    settings,
    db,
  };
  return mocks;
});
const policy = vi.hoisted(() => ({ row: undefined as any, log: vi.fn() }));
vi.mock("../services/policyService", () => ({
  getPolicyByType: async () => policy.row,
}));
vi.mock("../services/systemLogService", () => ({
  sysLogger: { info: policy.log },
  createLog: async () => {},
}));
vi.mock("../db", () => ({ getDb: async () => mocks.db() }));
vi.mock("../services/core", () => ({
  // the request log has no database here, as in the other router tests
  getDb: async () => null,
  withDatabaseTransaction: async (run: (db: unknown) => unknown) => {
    mocks.inTransaction = true;
    try {
      return await run(mocks.db());
    } finally {
      mocks.inTransaction = false;
    }
  },
}));
vi.mock("../services/artistPaymentReadiness", () => ({
  artistCanAcceptPayments: async () => true,
}));
vi.mock("../services/stripe", () => ({
  stripe: mocks.stripe,
  createPaymentRequestCheckoutSession: mocks.createSession,
}));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: async () => "free",
}));
// The sitting's balance moved under the client: the locked check finds a different amount.
vi.mock("../services/paymentRequestClose", async importActual => ({
  ...(await importActual<object>()),
  openBalanceIntent: async () => null,
}));
vi.mock("../services/offerBalance", async importActual => {
  const actual =
    await importActual<typeof import("../services/offerBalance")>();
  return {
    ...actual,
    startOfferBalance: (...args: unknown[]) =>
      mocks.startOffer
        ? mocks.startOffer(...args)
        : (actual.startOfferBalance as (...a: unknown[]) => unknown)(...args),
  };
});
vi.mock("../services/publicOpenings", async importActual => ({
  ...(await importActual<object>()),
  currentOpening: (...args: unknown[]) => {
    mocks.events.push(
      mocks.inTransaction ? "opening in transaction" : "opening"
    );
    return mocks.opening(...args);
  },
}));
vi.mock("../services/media.service", async importActual => {
  const actual =
    await importActual<typeof import("../services/media.service")>();
  return {
    ...actual,
    MediaService: { saveRequestImage: mocks.saveRequestImage },
  };
});
vi.mock("../services/busyTime", async importActual => ({
  ...(await importActual<object>()),
  firstBusyConflict: (...args: unknown[]) => {
    mocks.events.push("conflict");
    return mocks.conflict(...args);
  },
}));
import { funnelRouter } from "./funnel";
import {
  createBalanceToken,
  createDepositToken,
} from "../services/depositToken";
import { createPaymentRequestToken } from "../services/paymentRequestToken";
import type { TrpcContext } from "../_core/context";
import * as schema from "../../drizzle/schema";
const caller = funnelRouter.createCaller({
  user: null,
  req: {},
  res: {},
} as TrpcContext);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.updates = [];
  mocks.inserts = [];
  mocks.opening.mockResolvedValue(null);
  mocks.conflict.mockResolvedValue(null);
  mocks.inTransaction = false;
  mocks.events = [];
  mocks.reads = [];
  mocks.startOffer = null;
  mocks.locked.mockImplementation(async () => []);
  mocks.selected.mockImplementation(() => []);
  mocks.settings.mockResolvedValue({
    subscriptionTier: "free",
    businessName: "Test artist",
  });
});
describe("public deposit confirmation", () => {
  it("keeps a paid link readable so the client can confirm authoritative payment status", async () => {
    mocks.lead.mockResolvedValue({
      id: 42,
      artistId: "artist-a",
      depositAmount: 5000,
      depositVerifiedAt: "2026-09-09 00:00:00",
      status: "scheduled",
    });
    const result = await caller.getDepositInfo({
      token: createDepositToken(42),
    });
    expect(result).toMatchObject({
      status: "deposit_verified",
      depositAmount: 5000,
    });
  });
  it("does not represent a manual payment claim as verified", async () => {
    mocks.lead.mockResolvedValue({
      id: 42,
      artistId: "artist-a",
      depositAmount: 5000,
      depositClaimedAt: "2026-09-09 00:00:00",
      depositVerifiedAt: null,
      status: "deposit_claimed",
    });
    expect(
      await caller.getDepositInfo({ token: createDepositToken(42) })
    ).toMatchObject({ status: "deposit_claimed" });
  });
  it("does not expose payment details through an invalid link", async () => {
    expect(await caller.getDepositInfo({ token: "invalid" })).toBeNull();
    expect(mocks.lead).not.toHaveBeenCalled();
  });
});

describe("a /pay/ link", () => {
  const request = (over: Record<string, unknown>) => ({
    id: 9,
    appointmentId: 3,
    artistId: "artist-a",
    clientId: "client-a",
    amountCents: 5000,
    status: "pending",
    token: link,
    expiresAt: "2099-01-01 00:00:00",
    ...over,
  });
  let link: string;
  beforeEach(() => {
    link = createPaymentRequestToken(9);
  });
  it("reads as expired once it is marked expired", async () => {
    mocks.request.mockResolvedValue(request({ status: "expired" }));
    await expect(
      caller.getPaymentRequestInfo({ token: link })
    ).resolves.toEqual({ error: "expired" });
  });
  it("reads as expired while still pending past its 48 hours", async () => {
    mocks.request.mockResolvedValue(
      request({ expiresAt: "2026-01-01 00:00:00" })
    );
    await expect(
      caller.getPaymentRequestInfo({ token: link })
    ).resolves.toEqual({ error: "expired" });
    expect(mocks.appointment).not.toHaveBeenCalled();
  });
  it("cannot be paid past its 48 hours", async () => {
    mocks.request.mockResolvedValue(
      request({ expiresAt: "2026-01-01 00:00:00" })
    );
    await expect(
      caller.createPaymentRequestCheckout({
        token: link,
      })
    ).resolves.toEqual({ error: "expired" });
    expect(mocks.appointment).not.toHaveBeenCalled();
  });
  it("gives the sitting's start as an ISO instant, and keeps sessionDate for older pages", async () => {
    mocks.request.mockResolvedValue(request({}));
    mocks.appointment.mockResolvedValue({
      id: 3,
      startTime: "2099-03-04 23:30:00",
      timeZone: "Australia/Brisbane",
      serviceName: "Fine line",
    });
    const info: any = await caller.getPaymentRequestInfo({ token: link });
    expect(info.sessionStartsAt).toBe("2099-03-04T23:30:00Z");
    expect(new Date(info.sessionStartsAt).toISOString()).toBe(
      "2099-03-04T23:30:00.000Z"
    );
    expect(info.sessionDate).toBe(info.sessionStartsAt);
    expect(info.sessionTimeZone).toBe("Australia/Brisbane");
  });
});

describe("payment refusals reach the client in words", () => {
  it("says a deposit is already paid", async () => {
    mocks.lead.mockResolvedValue({
      id: 42,
      artistId: "artist-a",
      depositAmount: 5000,
      depositVerifiedAt: "2026-09-09 00:00:00",
    });
    await expect(
      caller.createDepositCheckout({ token: createDepositToken(42) })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This deposit has already been paid.",
    });
  });
  it("says an unreadable deposit link is invalid", async () => {
    await expect(
      caller.createDepositCheckout({ token: "invalid" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.lead).not.toHaveBeenCalled();
  });
  it("says the balance changed", async () => {
    mocks.appointment.mockResolvedValue({
      id: 3,
      artistId: "artist-a",
      clientId: "client-a",
      status: "completed",
      paymentStatus: "deposit_paid",
      remainingBalanceCents: 10000,
    });
    mocks.settings.mockResolvedValue({
      subscriptionTier: "free",
      stripeConnectAccountId: "acct_1",
    });
    await expect(
      caller.createBalanceCheckout({
        bookingId: 3,
        balanceToken: createBalanceToken(3),
      })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This balance has just changed. Refresh before paying.",
    });
  });
  it("refuses a missing booking and another client's balance alike, so ids cannot be probed", async () => {
    mocks.appointment.mockResolvedValue(undefined);
    const missing = await caller
      .createBalanceCheckout({ bookingId: 3 })
      .catch(e => e);
    mocks.appointment.mockResolvedValue({ id: 3, clientId: "client-a" });
    const notYours = await caller
      .createBalanceCheckout({ bookingId: 3 })
      .catch(e => e);
    const wrongLink = await caller
      .createBalanceCheckout({
        bookingId: 3,
        balanceToken: createBalanceToken(4),
      })
      .catch(e => e);
    expect(missing).toMatchObject({
      code: "NOT_FOUND",
      message:
        "This payment link isn't available. Ask your artist for a new link.",
    });
    for (const refusal of [notYours, wrongLink])
      expect({ code: refusal.code, message: refusal.message }).toEqual({
        code: missing.code,
        message: missing.message,
      });
  });
  it("says an unknown booking page was not found", async () => {
    mocks.settings.mockResolvedValue(undefined);
    await expect(
      caller.submitPublicBooking({
        artistSlug: "nobody-here",
        firstName: "Sam",
        lastName: "Lee",
        phone: "0400 000 000",
        email: "sam@example.com",
        birthdate: "1990-01-01",
        acceptedTerms: true,
        description: "A small fern on the forearm",
        styles: ["fine line"],
      })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "This booking page could not be found.",
    });
  });
});

describe("public balance claims", () => {
  it("answers a caller without the link the same for a missing booking and another client's live one", async () => {
    mocks.appointment.mockResolvedValue(undefined);
    const missing = await caller
      .confirmBalance({ bookingId: 3, paymentMethod: "cash" })
      .catch(e => e);
    mocks.appointment.mockResolvedValue({
      id: 4,
      clientId: "client-b",
      status: "confirmed",
      remainingBalanceCents: 10000,
    });
    const live = await caller
      .confirmBalance({ bookingId: 4, paymentMethod: "cash" })
      .catch(e => e);
    mocks.appointment.mockResolvedValue({
      id: 5,
      clientId: "client-b",
      status: "cancelled",
      remainingBalanceCents: 0,
    });
    const closed = await caller
      .confirmBalance({ bookingId: 5, paymentMethod: "cash" })
      .catch(e => e);
    expect(missing).toMatchObject({
      code: "BAD_REQUEST",
      message: "Invalid or expired balance link",
    });
    for (const refusal of [live, closed])
      expect({ code: refusal.code, message: refusal.message }).toEqual({
        code: missing.code,
        message: missing.message,
      });
  });
  it("tells the holder of the link that the booking is not awaiting payment", async () => {
    mocks.appointment.mockResolvedValue({
      id: 5,
      clientId: "client-b",
      status: "cancelled",
      remainingBalanceCents: 0,
    });
    await expect(
      caller.confirmBalance({
        bookingId: 5,
        token: createBalanceToken(5),
        paymentMethod: "cash",
      })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This booking is not awaiting payment.",
    });
  });
});

describe("a /pay/ checkout made across the 48 hour mark", () => {
  it("is expired, never stored or handed out", async () => {
    const link = createPaymentRequestToken(9);
    const pending = {
      id: 9,
      token: link,
      appointmentId: 3,
      artistId: "artist-a",
      clientId: "client-a",
      amountCents: 5000,
      status: "pending",
      stripeCheckoutSessionId: null,
    };
    const sitting = {
      id: 3,
      status: "completed",
      totalExpectedAmountCents: 20000,
      totalPaidAmountCents: 5000,
    };
    // still within its 48 hours when the client pressed pay
    mocks.request.mockResolvedValue({
      ...pending,
      expiresAt: "2099-01-01 00:00:00",
    });
    mocks.appointment.mockResolvedValue(sitting);
    mocks.settings.mockResolvedValue({
      subscriptionTier: "free",
      stripeConnectAccountId: "acct_1",
    });
    mocks.createSession.mockResolvedValue({
      sessionId: "cs_new",
      clientSecret: "secret",
      url: null,
    });
    mocks.stripe.checkout.sessions.expire.mockResolvedValue({});
    // past it by the time the session is made and the row is read again under the lock
    mocks.locked.mockImplementation(async table =>
      table === schema.appointments
        ? [sitting]
        : [{ ...pending, expiresAt: "2026-01-01 00:00:00" }]
    );
    await expect(
      caller.createPaymentRequestCheckout({ token: link })
    ).resolves.toEqual({ error: "booking_changed" });
    expect(mocks.stripe.checkout.sessions.expire).toHaveBeenCalledWith(
      "cs_new"
    );
  });
});

describe("Send again on a /pay/ link", () => {
  const sitting = {
    id: 3,
    status: "completed",
    startTime: "2026-12-24 01:30:00",
    timeZone: "Australia/Melbourne",
    totalExpectedAmountCents: 20000,
    totalPaidAmountCents: 5000,
  };
  /** The request after Send again: it carries the newest token only. */
  const rotated = (token: string, over: Record<string, unknown> = {}) => ({
    id: 9,
    appointmentId: 3,
    artistId: "artist-a",
    clientId: "client-a",
    amountCents: 5000,
    status: "pending",
    token,
    stripeCheckoutSessionId: null,
    sendCount: 2,
    seenAt: null,
    expiresAt: "2099-01-01 00:00:00",
    ...over,
  });
  // two correctly signed links for the same request, the older sent first
  let oldLink: string;
  let newLink: string;
  beforeEach(async () => {
    const { issuePaymentRequestToken } =
      await import("../services/paymentRequestToken");
    oldLink = issuePaymentRequestToken(9, Date.now() - 3_600_000).token;
    newLink = issuePaymentRequestToken(9).token;
    mocks.appointment.mockResolvedValue(sitting);
    mocks.settings.mockResolvedValue({
      subscriptionTier: "free",
      stripeConnectAccountId: "acct_1",
    });
  });

  it("reads the old link as expired once the request has a new one", async () => {
    mocks.request.mockResolvedValue(rotated(newLink));
    await expect(
      caller.getPaymentRequestInfo({ token: oldLink })
    ).resolves.toEqual({ error: "expired" });
    expect(mocks.appointment).not.toHaveBeenCalled();
  });

  it("never opens a checkout on the old link", async () => {
    mocks.request.mockResolvedValue(rotated(newLink));
    await expect(
      caller.createPaymentRequestCheckout({ token: oldLink })
    ).resolves.toEqual({ error: "expired" });
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("expires a session made on the old link when Send again lands meanwhile", async () => {
    // the link was current when the client pressed pay...
    mocks.request.mockResolvedValue(rotated(oldLink, { sendCount: 1 }));
    mocks.createSession.mockResolvedValue({
      sessionId: "cs_stale",
      clientSecret: "secret",
      url: null,
    });
    mocks.stripe.checkout.sessions.expire.mockResolvedValue({});
    // ...and had been replaced by the time the row is read again under the lock
    mocks.locked.mockImplementation(async table =>
      table === schema.appointments ? [sitting] : [rotated(newLink)]
    );
    await expect(
      caller.createPaymentRequestCheckout({ token: oldLink })
    ).resolves.toEqual({ error: "booking_changed" });
    expect(mocks.stripe.checkout.sessions.expire).toHaveBeenCalledWith(
      "cs_stale"
    );
    expect(mocks.updates).toEqual([]);
  });

  it("opens the new link's checkout with its send count and expiry", async () => {
    mocks.request.mockResolvedValue(rotated(newLink));
    mocks.createSession.mockResolvedValue({
      sessionId: "cs_new",
      clientSecret: "secret",
      url: null,
    });
    mocks.locked.mockImplementation(async table =>
      table === schema.appointments ? [sitting] : [rotated(newLink)]
    );
    const result = await caller.createPaymentRequestCheckout({
      token: newLink,
    });
    expect(result).toMatchObject({ clientSecret: "secret" });
    expect(mocks.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sendCount: 2,
        linkExpiresAt: "2099-01-01 00:00:00",
      })
    );
    // the artist's own fee and payout never reach the client
    expect((result as any).fees).toEqual({
      baseAmountCents: 5000,
      platformFeeCents: expect.any(Number),
      clientTotalCents: expect.any(Number),
    });
  });

  it("with offers on, never opens an offer checkout on the old link", async () => {
    const was = process.env.IVORY_OFFERS_ENABLED;
    process.env.IVORY_OFFERS_ENABLED = "true";
    try {
      // the link was current when read, and replaced by the time it is read under the lock
      mocks.request.mockResolvedValue(rotated(oldLink, { sendCount: 1 }));
      mocks.locked.mockImplementation(async table =>
        table === schema.appointments ? [sitting] : [rotated(newLink)]
      );
      await expect(
        caller.createPaymentRequestCheckout({ token: oldLink })
      ).resolves.toEqual({ error: "expired" });
    } finally {
      if (was === undefined) delete process.env.IVORY_OFFERS_ENABLED;
      else process.env.IVORY_OFFERS_ENABLED = was;
    }
  });

  it("with offers on, hands the client only their own fee lines from the offer checkout", async () => {
    const was = process.env.IVORY_OFFERS_ENABLED;
    process.env.IVORY_OFFERS_ENABLED = "true";
    try {
      mocks.request.mockResolvedValue(rotated(newLink));
      mocks.locked.mockImplementation(async table =>
        table === schema.appointments ? [sitting] : [rotated(newLink)]
      );
      // startOfferBalance's whole quote, as it comes back
      mocks.startOffer = async () => ({
        baseAmountCents: 4000,
        platformFeeCents: 136,
        artistFeeCents: 80,
        clientTotalCents: 4136,
        stripeApplicationFeeCents: 216,
        artistPayoutCents: 3920,
        due: 5000,
        discountCents: 1000,
        creditCents: 0,
        cashCents: 4000,
        totalCents: 4136,
        tier: "free",
        destination: "acct_secret",
        ready: true,
        original: null,
        offerId: 4,
        clientSecret: "pi_secret_x",
        confirmed: false,
      });
      const result = (await caller.createPaymentRequestCheckout({
        token: newLink,
      })) as any;
      expect(result.clientSecret).toBe("pi_secret_x");
      expect(result.fees).toEqual({
        baseAmountCents: 4000,
        platformFeeCents: 136,
        clientTotalCents: 4136,
        discountCents: 1000,
        creditCents: 0,
      });
      const text = JSON.stringify(result);
      expect(text).not.toContain("acct_secret");
      expect(text).not.toContain("artistFeeCents");
      expect(text).not.toContain("artistPayoutCents");
    } finally {
      if (was === undefined) delete process.env.IVORY_OFFERS_ENABLED;
      else process.env.IVORY_OFFERS_ENABLED = was;
    }
  });

  it("gives the sitting time as an ISO instant and keeps the artist's fee lines private", async () => {
    mocks.request.mockResolvedValue(rotated(newLink));
    const info = await caller.getPaymentRequestInfo({ token: newLink });
    expect(info).toMatchObject({ sessionDate: "2026-12-24T01:30:00Z" });
    const fees = (info as any).fees;
    expect(fees).not.toHaveProperty("artistFeeCents");
    expect(fees).not.toHaveProperty("artistPayoutCents");
    expect(fees).not.toHaveProperty("stripeApplicationFeeCents");
    expect(Object.keys(fees).sort()).toEqual([
      "baseAmountCents",
      "clientTotalCents",
      "platformFeeCents",
    ]);
  });
});

describe("markPaymentRequestSeen", () => {
  const pending = (token: string, over: Record<string, unknown> = {}) => ({
    id: 9,
    appointmentId: 3,
    artistId: "artist-a",
    clientId: "client-a",
    amountCents: 5000,
    status: "pending",
    token,
    seenAt: null,
    expiresAt: "2099-01-01 00:00:00",
    ...over,
  });
  const seenWrites = () =>
    mocks.updates.filter(u => u.table === schema.paymentRequests);
  const as = (id: string | null) =>
    funnelRouter.createCaller({
      user: id
        ? { id, role: id.startsWith("artist") ? "artist" : "user" }
        : null,
      req: {},
      res: {},
    } as unknown as TrpcContext);
  let link: string;
  beforeEach(() => {
    link = createPaymentRequestToken(9);
  });

  it("sets the time once, only while the link is pending and unseen", async () => {
    mocks.request.mockResolvedValue(pending(link));
    await expect(
      as(null).markPaymentRequestSeen({ token: link })
    ).resolves.toEqual({ ok: true });
    expect(seenWrites()).toHaveLength(1);
    expect(seenWrites()[0].value.seenAt).toMatch(
      /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/
    );
    // the write itself only lands on a pending, unseen row with this token
    const { MySqlDialect } = await import("drizzle-orm/mysql-core");
    const rendered = new MySqlDialect().sqlToQuery(
      seenWrites()[0].condition as any
    );
    expect(rendered.sql).toContain("`seenAt` is null");
    expect(rendered.params).toEqual(
      expect.arrayContaining([9, link, "pending"])
    );

    mocks.request.mockResolvedValue(
      pending(link, { seenAt: "2026-12-18 09:00:00" })
    );
    await as("client-a").markPaymentRequestSeen({ token: link });
    expect(seenWrites()).toHaveLength(1);
  });

  it("ignores a wrong, unreadable or replaced token, answering the same", async () => {
    mocks.request.mockResolvedValue(pending(link));
    const { issuePaymentRequestToken } =
      await import("../services/paymentRequestToken");
    const replaced = issuePaymentRequestToken(9, Date.now() - 60_000).token;
    for (const token of [
      "nonsense",
      `${link.slice(0, -1)}${link.endsWith("a") ? "b" : "a"}`,
      replaced,
    ])
      await expect(as(null).markPaymentRequestSeen({ token })).resolves.toEqual(
        { ok: true }
      );
    expect(seenWrites()).toEqual([]);
  });

  it("ignores paid, closed and expired links", async () => {
    for (const status of ["paid", "cancelled", "expired"]) {
      mocks.request.mockResolvedValue(pending(link, { status }));
      await expect(
        as(null).markPaymentRequestSeen({ token: link })
      ).resolves.toEqual({ ok: true });
    }
    expect(seenWrites()).toEqual([]);
  });

  it("does not count the artist opening their own link", async () => {
    mocks.request.mockResolvedValue(pending(link));
    await as("artist-a").markPaymentRequestSeen({ token: link });
    expect(seenWrites()).toEqual([]);
  });

  it("is not set by reading the link (previews and mail scanners)", async () => {
    mocks.request.mockResolvedValue(pending(link));
    mocks.appointment.mockResolvedValue({
      id: 3,
      startTime: "2026-12-24 01:30:00",
      totalExpectedAmountCents: 20000,
    });
    await caller.getPaymentRequestInfo({ token: link });
    expect(seenWrites()).toEqual([]);
  });
});

describe("the payment link's Checkout Session", () => {
  it("expires with the link, at most 24 h and at least 30 min from now", async () => {
    const { paymentRequestSessionWindow } =
      await vi.importActual<typeof import("../services/stripe")>(
        "../services/stripe"
      );
    const now = new Date("2026-12-18T10:04:00Z");
    const at = (d: string) => Date.parse(d) / 1000;
    const nowS = now.getTime() / 1000;
    // a link with 40 hours left: capped at 24 h
    const far = paymentRequestSessionWindow("2026-12-20 02:04:00", now);
    expect(far.expiresAt).toBeLessThanOrEqual(nowS + 24 * 3600);
    expect(far.expiresAt).toBeGreaterThan(nowS + 23.8 * 3600);
    // a link with 5 hours left: ends with the link
    expect(
      paymentRequestSessionWindow("2026-12-18 15:04:00", now).expiresAt
    ).toBe(at("2026-12-18T15:04:00Z"));
    // a link with 10 minutes left: Stripe's 30 minute minimum
    const near = paymentRequestSessionWindow("2026-12-18 10:14:00", now);
    expect(near.expiresAt).toBeGreaterThanOrEqual(nowS + 30 * 60 + 120);
    expect(near.expiresAt).toBeLessThanOrEqual(nowS + 42 * 60);
    // the last moment of a slot still leaves Stripe's 30 minutes with two to spare
    const slotEnd = new Date("2026-12-18T10:09:59.800Z");
    const late = paymentRequestSessionWindow("2026-12-18 10:14:00", slotEnd);
    expect(late.expiresAt - slotEnd.getTime() / 1000).toBeGreaterThanOrEqual(
      30 * 60 + 120
    );
    // and the first moment of a slot keeps under Stripe's 24 hours with two to spare
    const slotStart = new Date("2026-12-18T10:00:00Z");
    const longest = paymentRequestSessionWindow(null, slotStart);
    expect(longest.expiresAt - slotStart.getTime() / 1000).toBeLessThanOrEqual(
      24 * 3600 - 120
    );
    // no link expiry known: 24 h
    expect(paymentRequestSessionWindow(null, now).expiresAt).toBe(
      far.expiresAt
    );
    // the same answer for every call in the same ten minutes, so a retry matches its key
    expect(
      paymentRequestSessionWindow(
        "2026-12-20 02:04:00",
        new Date("2026-12-18T10:09:59Z")
      )
    ).toEqual(far);
  });

  it("keys the session by send count, so Send again never replays a dead session", async () => {
    const actual =
      await vi.importActual<typeof import("../services/stripe")>(
        "../services/stripe"
      );
    const create = vi
      .spyOn(actual.stripe.checkout.sessions, "create")
      .mockResolvedValue({
        id: "cs_x",
        url: null,
        client_secret: "secret",
      } as any);
    const base = {
      requestId: 9,
      appointmentId: 3,
      amountCents: 5000,
      platformFeeCents: 170,
      artistFeeCents: 0,
      clientTotalCents: 5170,
      clientEmail: "",
      artistName: "Artist",
      tier: "free",
      token: "t",
      linkExpiresAt: "2026-12-18 15:04:00",
      now: new Date("2026-12-18T10:04:00Z"),
    };
    await actual.createPaymentRequestCheckoutSession({ ...base, sendCount: 1 });
    await actual.createPaymentRequestCheckoutSession({ ...base, sendCount: 2 });
    const [first, second] = create.mock.calls;
    expect(first[1]?.idempotencyKey).toMatch(
      /^payment-request:9:1:initial:5170:/
    );
    expect(second[1]?.idempotencyKey).toMatch(
      /^payment-request:9:2:initial:5170:/
    );
    expect(first[0]).toMatchObject({
      expires_at: Date.parse("2026-12-18T15:04:00Z") / 1000,
    });
    create.mockRestore();
  });
});

describe("a public request to a paused booking page", () => {
  const request = {
    artistSlug: "mia-rossi",
    requestId: "8d1c2f4e-5b6a-4c3d-9e8f-7a6b5c4d3e2f",
    firstName: "Sam",
    lastName: "Lee",
    phone: "0400 000 000",
    email: "sam@example.com",
    birthdate: "1990-01-01",
    acceptedTerms: true,
    description: "A small fern on the forearm",
    styles: ["fine line"],
  };
  const settings = (over: Record<string, unknown> = {}) => ({
    userId: "artist-a",
    timeZone: "Australia/Brisbane",
    funnelEnabled: 1,
    ...over,
  });
  beforeEach(() => {
    // the artist's row, read under its lock
    mocks.locked.mockImplementation(async table =>
      table === schema.users ? [{ id: "artist-a", role: "artist" }] : []
    );
    mocks.lead.mockResolvedValue(undefined);
  });

  it("is refused with CONFLICT in calm words, before anything is written", async () => {
    for (const funnelEnabled of [0, null]) {
      mocks.settings.mockResolvedValue(settings({ funnelEnabled }));
      await expect(caller.submitPublicBooking(request)).rejects.toMatchObject({
        code: "CONFLICT",
        message: "This artist isn't taking new requests right now.",
      });
    }
    expect(mocks.inserts).toEqual([]);
    expect(mocks.updates).toEqual([]);
  });

  it("still answers a retry of a request sent before the pause with that request", async () => {
    mocks.settings.mockResolvedValue(settings({ funnelEnabled: 0 }));
    mocks.lead.mockResolvedValue({
      id: 71,
      conversationId: 101,
      consultationId: 9,
    });
    const result = await caller.submitPublicBooking(request);
    expect(result).toMatchObject({
      success: true,
      leadId: 71,
      conversationId: 101,
    });
    expect(result.leadToken).toEqual(expect.any(String));
    expect(mocks.inserts).toEqual([]);
  });

  it("is taken while the page is on", async () => {
    mocks.settings.mockResolvedValue(settings());
    const result = await caller.submitPublicBooking(request);
    expect(result.success).toBe(true);
    const lead = mocks.inserts.find(i => i.table === schema.leads)?.value;
    expect(lead).toMatchObject({ clientId: null, requestedStartsAt: null });
  });
});

describe("a picked time on a public request", () => {
  // Tuesday 9 to 5 in Brisbane
  const workSchedule = JSON.stringify({
    tuesday: { enabled: true, start: "09:00", end: "17:00" },
  });
  const request = {
    artistSlug: "mia-rossi",
    firstName: "Sam",
    lastName: "Lee",
    phone: "0400 000 000",
    email: "sam@example.com",
    birthdate: "1990-01-01",
    acceptedTerms: true,
    description: "A small fern on the forearm",
    styles: ["fine line"],
    requestedService: "Small tattoo",
    // Tuesday 2 March 2027, 10 am in Brisbane
    requestedStart: "2027-03-02T00:00:00.000Z",
  };
  const settings = {
    userId: "artist-a",
    timeZone: "Australia/Brisbane",
    funnelEnabled: 1,
    publicOpenings: 1,
    workSchedule,
    services: JSON.stringify([{ name: "Small tattoo", duration: 120 }]),
  };
  beforeEach(() => {
    mocks.locked.mockImplementation(async table =>
      table === schema.users ? [{ id: "artist-a", role: "artist" }] : []
    );
    mocks.lead.mockResolvedValue(undefined);
    mocks.settings.mockResolvedValue(settings);
  });

  it("is checked against the artist's openings now, then kept on the lead as a preferred time", async () => {
    mocks.opening.mockResolvedValue({ minutes: 120 });
    await caller.submitPublicBooking(request);
    const [, checked, service, start] = mocks.opening.mock.calls[0];
    expect(checked).toMatchObject({ userId: "artist-a", publicOpenings: 1 });
    expect(service).toBe("Small tattoo");
    expect((start as Date).toISOString()).toBe("2027-03-02T00:00:00.000Z");
    const lead = mocks.inserts.find(i => i.table === schema.leads)?.value;
    expect(lead.requestedStartsAt).toBe("2027-03-02 00:00:00");
    expect(lead.clientId).toBeNull();
    // the artist reads it on their own clock, and that it holds nothing
    const summary = mocks.inserts.find(i => i.table === schema.messages)?.value;
    expect(summary.content).toContain(
      "Preferred time: Small tattoo, Tue 2 Mar, 10:00 AM (not held)"
    );
    expect(summary.content).toMatch(/\nTimeframe: Flexible$/);
    // nothing is held or charged: no sitting, plan or payment rows
    expect(
      mocks.inserts
        .map(i => i.table)
        .filter(t =>
          [
            schema.appointments,
            schema.sessionPlans,
            schema.paymentRequests,
          ].includes(t as never)
        )
    ).toEqual([]);
  });

  it("is refused when it is no longer an opening, before anything is written", async () => {
    mocks.opening.mockResolvedValue(null);
    await expect(caller.submitPublicBooking(request)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "That time is no longer open. Pick another time, or send your request without one.",
    });
    expect(mocks.inserts).toEqual([]);
  });

  it("is refused without a service, which is what decides its length", async () => {
    const { requestedService: _, ...noService } = request;
    await expect(caller.submitPublicBooking(noService)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(mocks.opening).not.toHaveBeenCalled();
    expect(mocks.inserts).toEqual([]);
  });

  it("is refused outside the artist's hours even if the openings said yes", async () => {
    mocks.opening.mockResolvedValue({ minutes: 120 });
    await expect(
      caller.submitPublicBooking({
        ...request,
        // 4 pm Brisbane: a two hour sitting runs past 5
        requestedStart: "2027-03-02T06:00:00.000Z",
      })
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: "That time is outside your artist's hours",
    });
    expect(mocks.inserts).toEqual([]);
  });

  it("is checked only after the pause: a paused page refuses first", async () => {
    mocks.settings.mockResolvedValue({ ...settings, funnelEnabled: 0 });
    await expect(caller.submitPublicBooking(request)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This artist isn't taking new requests right now.",
    });
    expect(mocks.opening).not.toHaveBeenCalled();
  });

  it("reads the openings before the transaction and the artist's lock, and only the database under it", async () => {
    mocks.opening.mockResolvedValue({ minutes: 120 });
    await caller.submitPublicBooking(request);
    // the openings (which may wait on the connected calendar) are read with no lock and no transaction
    expect(mocks.events).toEqual(["opening", "lock", "conflict"]);
    // under the lock: what is booked now, from the database only
    const [tx, artistId, start, end, options] = mocks.conflict.mock.calls[0];
    expect(tx).toEqual(
      expect.objectContaining({ insert: expect.any(Function) })
    );
    expect(artistId).toBe("artist-a");
    expect((start as Date).toISOString()).toBe("2027-03-02T00:00:00.000Z");
    expect((end as Date).toISOString()).toBe("2027-03-02T02:00:00.000Z");
    expect((options as { includeExternal?: boolean }).includeExternal).not.toBe(
      true
    );
    expect((options as { kinds?: unknown }).kinds).toBeUndefined();
  });

  it("is refused when the time was taken since the openings were read, writing nothing", async () => {
    mocks.opening.mockResolvedValue({ minutes: 120 });
    mocks.conflict.mockResolvedValue({
      kind: "sitting",
      start: new Date("2027-03-02T00:00:00.000Z"),
      end: new Date("2027-03-02T02:00:00.000Z"),
    });
    await expect(caller.submitPublicBooking(request)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "That time is no longer open. Pick another time, or send your request without one.",
    });
    expect(mocks.inserts).toEqual([]);
    expect(mocks.updates).toEqual([]);
  });

  it("is refused when the artist turned openings off or changed the service before the lock", async () => {
    mocks.opening.mockResolvedValue({ minutes: 120 });
    for (const locked of [
      { ...settings, publicOpenings: 0 },
      {
        ...settings,
        services: JSON.stringify([{ name: "Small tattoo", duration: 180 }]),
      },
      { ...settings, services: JSON.stringify([]) },
    ]) {
      // the reads before the transaction (the opening, the slug) saw the openings; the one under
      // the artist's lock sees the change
      mocks.settings
        .mockResolvedValueOnce(settings)
        .mockResolvedValueOnce(settings)
        .mockResolvedValueOnce(locked);
      await expect(caller.submitPublicBooking(request)).rejects.toMatchObject({
        code: "CONFLICT",
        message:
          "That time is no longer open. Pick another time, or send your request without one.",
      });
    }
    expect(mocks.inserts).toEqual([]);
  });

  it("still answers a retry of a request already sent, even once its time is gone", async () => {
    mocks.opening.mockResolvedValue(null);
    mocks.lead.mockResolvedValue({
      id: 71,
      conversationId: 101,
      consultationId: 9,
    });
    const result = await caller.submitPublicBooking({
      ...request,
      requestId: "8d1c2f4e-5b6a-4c3d-9e8f-7a6b5c4d3e2f",
    });
    expect(result).toMatchObject({ success: true, leadId: 71 });
    expect(mocks.inserts).toEqual([]);
    expect(mocks.conflict).not.toHaveBeenCalled();
  });

  it("refuses a time that is not an ISO instant", async () => {
    await expect(
      caller.submitPublicBooking({ ...request, requestedStart: "tomorrow" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.inserts).toEqual([]);
  });
});

describe("a public request's answer and emailed claim link", () => {
  const request = {
    artistSlug: "mia-rossi",
    requestId: "8d1c2f4e-5b6a-4c3d-9e8f-7a6b5c4d3e2f",
    firstName: "Sam",
    lastName: "Lee",
    phone: "0400 000 000",
    email: "Sam@Example.com",
    birthdate: "1990-01-01",
    acceptedTerms: true,
    description: "A small fern on the forearm",
    styles: ["fine line"],
  };
  const claimLinks = () =>
    mocks.inserts.filter(i => i.table === schema.leadClaimLinks);
  const claimEmails = () =>
    mocks.inserts.filter(
      i =>
        i.table === schema.notificationOutbox &&
        i.value.eventType === "lead_claim_link"
    );
  /** How many links went to the address in the last 24 hours, as the count query answers. */
  const sentToday = (n: number) =>
    mocks.selected.mockImplementation(table =>
      table === schema.leadClaimLinks ? [{ n }] : []
    );
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    // a claim link is written only while email is on
    vi.stubEnv("RESEND_API_KEY", "test");
    vi.stubEnv("EMAIL_FROM", "Tattoi <hi@x.test>");
    mocks.locked.mockImplementation(async table =>
      table === schema.users ? [{ id: "artist-a", role: "artist" }] : []
    );
    mocks.lead.mockResolvedValue(undefined);
    mocks.settings.mockResolvedValue({
      userId: "artist-a",
      timeZone: "Australia/Brisbane",
      funnelEnabled: 1,
    });
    sentToday(0);
  });

  it("has no existingUser key, and the same keys whether or not the address has an account", async () => {
    const fresh = await caller.submitPublicBooking(request);
    expect(fresh).not.toHaveProperty("existingUser");
    expect(Object.keys(fresh).sort()).toEqual([
      "conversationId",
      // whether this server can send email, the same for every address
      "emailAvailable",
      "leadId",
      "leadToken",
      "success",
    ]);
    // a retry of a request already sent answers with the same keys
    mocks.lead.mockResolvedValue({
      id: 71,
      conversationId: 101,
      consultationId: 9,
    });
    const replay = await caller.submitPublicBooking(request);
    expect(Object.keys(replay).sort()).toEqual(Object.keys(fresh).sort());
    // no account is read, linked or changed: the lead stays unlinked whatever the address
    const lead = mocks.inserts.find(i => i.table === schema.leads)?.value;
    expect(lead.clientId).toBeNull();
    expect(mocks.updates.every(u => u.table !== schema.users)).toBe(true);
  });

  it("writes one claim link and an outbox email naming only the link's row", async () => {
    const before = Date.now();
    await caller.submitPublicBooking(request);
    const [link] = claimLinks();
    expect(claimLinks()).toHaveLength(1);
    expect(link.value).toMatchObject({ email: "sam@example.com" });
    expect(link.value.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(link.value.leadId).toBe(
      mocks.inserts.findIndex(i => i.table === schema.leads) + 1
    );
    const expires = new Date(`${link.value.expiresAt.replace(" ", "T")}Z`);
    const week = 7 * 24 * 60 * 60 * 1000;
    expect(expires.getTime()).toBeGreaterThanOrEqual(before + week - 1000);
    expect(expires.getTime()).toBeLessThanOrEqual(Date.now() + week);
    const [email] = claimEmails();
    const claimId = mocks.inserts.indexOf(link) + 1;
    expect(JSON.parse(email.value.payloadJson)).toEqual({ claimId });
    // the outbox holds no link, token or nonce
    expect(email.value.payloadJson).not.toContain(link.value.nonce);
    expect(email.value.payloadJson).not.toMatch(
      /claim\?t=|\.[A-Za-z0-9_-]{43}/
    );
  });

  it("writes no link or email on the 4th request to one address in 24 hours, and still takes the request", async () => {
    sentToday(3);
    const result = await caller.submitPublicBooking(request);
    expect(result.success).toBe(true);
    expect(mocks.inserts.some(i => i.table === schema.leads)).toBe(true);
    expect(claimLinks()).toEqual([]);
    expect(claimEmails()).toEqual([]);
  });

  it("takes the artist's lock before any read in the transaction, so a retry that waited sees its original", async () => {
    // InnoDB fixes a transaction's snapshot at its first plain read. The slug is read before the
    // transaction, so the lock comes first and the retry lookup reads after it.
    mocks.lead.mockResolvedValue({
      id: 71,
      conversationId: 101,
      consultationId: 9,
    });
    await caller.submitPublicBooking(request);
    expect(mocks.reads).toEqual([
      "settings",
      "lock in transaction",
      "settings in transaction",
      "lead in transaction",
    ]);
    expect(claimLinks()).toEqual([]);
    expect(claimEmails()).toEqual([]);
  });

  it("sends nothing for a retry of a request already sent", async () => {
    mocks.lead.mockResolvedValue({
      id: 71,
      conversationId: 101,
      consultationId: 9,
    });
    await caller.submitPublicBooking(request);
    expect(mocks.inserts).toEqual([]);
  });

  describe("the request in the thread", () => {
    const messages = () =>
      mocks.inserts.filter(i => i.table === schema.messages).map(i => i.value);

    it("keeps the summary's words and adds booking_request metadata, written with the artist's id", async () => {
      vi.stubEnv("R2_PUBLIC_URL", "https://media.example.test");
      try {
        const result = await caller.submitPublicBooking({
          ...request,
          placement: "Forearm",
          size: "Palm",
          timeframe: "Next month",
          styles: ["fine line", "botanical"],
          referenceUrls: ["https://media.example.test/requests/1.jpg"],
          placementUrls: ["https://media.example.test/requests/2.jpg"],
        });
        const [summary, ...grids] = messages();
        expect(summary).toMatchObject({
          conversationId: result.conversationId,
          senderId: "artist-a",
          messageType: "system",
        });
        expect(summary.content).toContain("New booking request from Sam Lee");
        expect(summary.content).toContain("Size: Palm");
        const consultationId =
          mocks.inserts.findIndex(i => i.table === schema.consultations) + 1;
        expect(JSON.parse(summary.metadata)).toEqual({
          type: "booking_request",
          leadId: result.leadId,
          consultationId,
          size: "Palm",
          timeframe: "Next month",
          styles: ["fine line", "botanical"],
          placement: "Forearm",
          photoCount: 2,
          from: "client",
        });
        // the grids keep their content JSON and carry no metadata
        expect(grids.map(g => JSON.parse(g.content).type)).toEqual([
          "reference_grid",
          "placement_grid",
        ]);
        expect(grids.every(g => g.metadata === undefined)).toBe(true);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("leaves unsent details as null in the metadata", async () => {
      await caller.submitPublicBooking(request);
      expect(JSON.parse(messages()[0].metadata)).toMatchObject({
        size: null,
        timeframe: null,
        placement: null,
        photoCount: 0,
      });
    });
  });

  describe("an optional phone number", () => {
    const lead = () => mocks.inserts.find(i => i.table === schema.leads)?.value;

    it("takes a request with no phone, storing none", async () => {
      const { phone: _phone, ...noPhone } = request;
      const result = await caller.submitPublicBooking(noPhone);
      expect(result.success).toBe(true);
      expect(lead().clientPhone).toBeNull();
    });

    it("reads an empty or blank phone as none", async () => {
      for (const phone of ["", "   ", " ( ) - "]) {
        mocks.inserts = [];
        await caller.submitPublicBooking({ ...request, phone });
        expect(lead().clientPhone).toBeNull();
      }
    });

    it("stores a typed phone without its spacing, as before", async () => {
      await caller.submitPublicBooking({
        ...request,
        phone: "(04) 00 000-000",
      });
      expect(lead().clientPhone).toBe("0400000000");
    });

    it("still refuses a number over 20 characters with the same words", async () => {
      await expect(
        caller.submitPublicBooking({ ...request, phone: "1".repeat(21) })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining(
          "Enter a phone number of at most 20 characters."
        ),
      });
      expect(mocks.inserts).toEqual([]);
    });
  });

  describe("photos", () => {
    const ours = (n: number) =>
      `https://media.example.test/requests/photo-${n}.jpg`;
    beforeEach(() => {
      vi.stubEnv("R2_PUBLIC_URL", "https://media.example.test");
    });
    afterEach(() => vi.unstubAllEnvs());

    it("refuses 11 photos before anything is written", async () => {
      await expect(
        caller.submitPublicBooking({
          ...request,
          referenceUrls: Array.from({ length: 11 }, (_, n) => ours(n)),
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      // 6 + 5 across both lists is 11 as well
      await expect(
        caller.submitPublicBooking({
          ...request,
          referenceUrls: Array.from({ length: 6 }, (_, n) => ours(n)),
          placementUrls: Array.from({ length: 5 }, (_, n) => ours(n + 6)),
        })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: "Add up to 10 photos from your device or this artist's work.",
      });
      expect(mocks.inserts).toEqual([]);
    });

    it("refuses a photo on a foreign host before anything is written", async () => {
      await expect(
        caller.submitPublicBooking({
          ...request,
          referenceUrls: [ours(1), "https://evil.example/tracker.png"],
        })
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: "Add up to 10 photos from your device or this artist's work.",
      });
      expect(mocks.inserts).toEqual([]);
    });

    it("keeps our photos, once each, on the lead and in the thread", async () => {
      await caller.submitPublicBooking({
        ...request,
        referenceUrls: [ours(1), ours(1), ours(2)],
        placementUrls: [ours(3)],
      });
      const lead = mocks.inserts.find(i => i.table === schema.leads)?.value;
      expect(JSON.parse(lead.referenceImages)).toEqual([ours(1), ours(2)]);
      expect(JSON.parse(lead.bodyPlacementImages)).toEqual([ours(3)]);
      const grids = mocks.inserts
        .filter(i => i.table === schema.messages)
        .map(i => i.value.content)
        .filter(c => c.startsWith("{"))
        .map(c => JSON.parse(c));
      expect(grids).toEqual([
        expect.objectContaining({
          type: "reference_grid",
          images: [ours(1), ours(2)],
        }),
        expect.objectContaining({
          type: "placement_grid",
          images: [ours(3)],
        }),
      ]);
    });
  });
});

describe("a public photo upload", () => {
  it("stores the photo through saveRequestImage and ignores the folder and filename", async () => {
    mocks.saveRequestImage.mockResolvedValue(
      "https://media.example.test/requests/abc.jpg"
    );
    const result = await caller.uploadPublicImage({
      base64: "data:image/jpeg;base64,/9j/AAAA",
      filename: "../../index.html",
      folder: "../site",
    });
    expect(result).toEqual({
      url: "https://media.example.test/requests/abc.jpg",
      success: true,
    });
    expect(mocks.saveRequestImage).toHaveBeenCalledWith(
      "data:image/jpeg;base64,/9j/AAAA"
    );
  });

  it("answers a refused photo with BAD_REQUEST in the same words", async () => {
    const { MediaUploadError } = await import("../services/media.service");
    mocks.saveRequestImage.mockRejectedValue(
      new MediaUploadError("Choose photos smaller than 10 MB each.")
    );
    await expect(
      caller.uploadPublicImage({ base64: "AAAA", filename: "a.jpg" })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Choose photos smaller than 10 MB each.",
    });
  });

  it("refuses an oversized body, filename or folder before reading it", async () => {
    for (const input of [
      { base64: "A".repeat(14_000_001), filename: "a.jpg" },
      { base64: "AAAA", filename: "a".repeat(256) },
      { base64: "AAAA", filename: "a.jpg", folder: "f".repeat(51) },
    ])
      await expect(caller.uploadPublicImage(input)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    expect(mocks.saveRequestImage).not.toHaveBeenCalled();
  });
});

describe("the cancellation policy before a link is paid", () => {
  const paymentRequest = (token: string) => ({
    id: 9,
    appointmentId: 3,
    artistId: "artist-a",
    clientId: "client-a",
    amountCents: 5000,
    status: "pending",
    token,
    expiresAt: "2099-01-01 00:00:00",
  });
  const sitting = {
    id: 3,
    artistId: "artist-a",
    clientId: "client-a",
    status: "confirmed",
    startTime: "2027-01-10 00:00:00",
    timeZone: "Australia/Sydney",
    totalExpectedAmountCents: 20000,
    totalPaidAmountCents: 5000,
    remainingBalanceCents: 15000,
  };
  const lead = {
    id: 42,
    artistId: "artist-a",
    clientId: "client-a",
    depositAmount: 5000,
    status: "deposit_requested",
  };
  beforeEach(() => {
    policy.row = undefined;
    policy.log.mockReset().mockResolvedValue(undefined);
  });

  it("is sent with the deposit, the balance and the payment request, the standard one when none is written", async () => {
    const { createBalanceToken } = await import("../services/depositToken");
    const request = createPaymentRequestToken(9);
    mocks.lead.mockResolvedValue(lead);
    mocks.appointment.mockResolvedValue(sitting);
    mocks.request.mockResolvedValue(paymentRequest(request));
    const read = async () => [
      await caller.getDepositInfo({ token: createDepositToken(42) }),
      await caller.getBalanceInfo({
        bookingId: 3,
        token: createBalanceToken(3),
      }),
      await caller.getPaymentRequestInfo({ token: request }),
    ];
    for (const info of await read())
      expect(info).toMatchObject({
        cancellationPolicy: {
          text: "Deposits are non-refundable.",
          custom: false,
        },
      });
    policy.row = { content: "A week's notice, please.", enabled: 1 };
    const own = await read();
    for (const info of own)
      expect(info).toMatchObject({
        cancellationPolicy: { text: "A week's notice, please.", custom: true },
      });
    // the balance page names the sitting's own clock
    expect(own[1]).toMatchObject({ sessionTimeZone: "Australia/Sydney" });
  });

  it("opens no checkout under words the artist has since changed", async () => {
    const { createBalanceToken } = await import("../services/depositToken");
    const request = createPaymentRequestToken(9);
    const old = { policyShown: "Deposits are non-refundable." };
    policy.row = { content: "A week's notice, please.", enabled: 1 };
    mocks.createSession.mockClear();
    mocks.lead.mockResolvedValue(lead);
    mocks.appointment.mockResolvedValue(sitting);
    mocks.request.mockResolvedValue(paymentRequest(request));
    await expect(
      caller.createDepositCheckout({ token: createDepositToken(42), ...old })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("policy has just changed"),
    });
    await expect(
      caller.createBalanceCheckout({
        bookingId: 3,
        balanceToken: createBalanceToken(3),
        ...old,
      })
    ).rejects.toMatchObject({
      message: expect.stringContaining("policy has just changed"),
    });
    await expect(
      caller.createPaymentRequestCheckout({ token: request, ...old })
    ).resolves.toEqual({ error: "policy_changed" });
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(policy.log).not.toHaveBeenCalled();
  });

  it("keeps the words the client was shown once the checkout is made", async () => {
    const request = createPaymentRequestToken(9);
    policy.row = { content: "A week's notice, please.", enabled: 1 };
    mocks.request.mockResolvedValue(paymentRequest(request));
    mocks.appointment.mockResolvedValue(sitting);
    mocks.settings.mockResolvedValue({
      subscriptionTier: "free",
      businessName: "Test artist",
      stripeConnectAccountId: "acct_1",
    });
    mocks.createSession.mockResolvedValue({
      sessionId: "cs_new",
      clientSecret: "secret",
      url: null,
    });
    mocks.locked.mockImplementation(async table =>
      table === schema.appointments ? [sitting] : [paymentRequest(request)]
    );
    expect(
      await caller.createPaymentRequestCheckout({
        token: request,
        policyShown: "A week's notice, please.",
      })
    ).toMatchObject({ clientSecret: "secret" });
    expect(policy.log).toHaveBeenCalledWith(
      "payment:cancellation_policy",
      expect.any(String),
      expect.objectContaining({
        route: "payment_request",
        requestId: 9,
        policy: "A week's notice, please.",
      }),
      "client-a"
    );
  });
});
