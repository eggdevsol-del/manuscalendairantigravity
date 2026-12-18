// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => {
  const settings = vi.fn();
  const db = () => ({
    query: {
      leads: { findFirst: mocks.lead },
      artistSettings: { findFirst: settings },
      users: { findFirst: async () => ({ name: "Artist" }) },
      paymentRequests: { findFirst: mocks.request },
      appointments: { findFirst: mocks.appointment },
    },
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => [],
          // rows read under the sitting's lock
          for: async () => mocks.locked(table),
        }),
      }),
    }),
  });
  const mocks = {
    lead: vi.fn(),
    request: vi.fn(),
    appointment: vi.fn(),
    locked: vi.fn(async (_table: unknown): Promise<unknown[]> => []),
    stripe: {
      checkout: { sessions: { retrieve: vi.fn(), expire: vi.fn() } },
    },
    createSession: vi.fn(),
    settings,
    db,
  };
  return mocks;
});
vi.mock("../db", () => ({ getDb: async () => mocks.db() }));
vi.mock("../services/core", () => ({
  // the request log has no database here, as in the other router tests
  getDb: async () => null,
  withDatabaseTransaction: async (run: (db: unknown) => unknown) =>
    run(mocks.db()),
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
    expiresAt: "2099-01-01 00:00:00",
    ...over,
  });
  it("reads as expired once it is marked expired", async () => {
    mocks.request.mockResolvedValue(request({ status: "expired" }));
    await expect(
      caller.getPaymentRequestInfo({ token: createPaymentRequestToken(9) })
    ).resolves.toEqual({ error: "expired" });
  });
  it("reads as expired while still pending past its 48 hours", async () => {
    mocks.request.mockResolvedValue(
      request({ expiresAt: "2026-01-01 00:00:00" })
    );
    await expect(
      caller.getPaymentRequestInfo({ token: createPaymentRequestToken(9) })
    ).resolves.toEqual({ error: "expired" });
    expect(mocks.appointment).not.toHaveBeenCalled();
  });
  it("cannot be paid past its 48 hours", async () => {
    mocks.request.mockResolvedValue(
      request({ expiresAt: "2026-01-01 00:00:00" })
    );
    await expect(
      caller.createPaymentRequestCheckout({
        token: createPaymentRequestToken(9),
      })
    ).resolves.toEqual({ error: "expired" });
    expect(mocks.appointment).not.toHaveBeenCalled();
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
    const pending = {
      id: 9,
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
      caller.createPaymentRequestCheckout({
        token: createPaymentRequestToken(9),
      })
    ).resolves.toEqual({ error: "booking_changed" });
    expect(mocks.stripe.checkout.sessions.expire).toHaveBeenCalledWith(
      "cs_new"
    );
  });
});
