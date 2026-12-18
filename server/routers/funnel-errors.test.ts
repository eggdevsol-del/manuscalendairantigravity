// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";

/**
 * The refusals funnel.ts gives, read as a browser reads them: through the server's error formatter,
 * which replaces every INTERNAL_SERVER_ERROR message. Each refusal keeps its code and its exact words;
 * a database that is down stays the one generic message.
 */
const mocks = vi.hoisted(() => ({
  /** null: the database is unavailable. */
  up: true,
  lead: vi.fn(),
  appointment: vi.fn(),
  conversation: vi.fn(),
  message: vi.fn(),
  settings: vi.fn(),
  methods: vi.fn(async (): Promise<unknown[]> => []),
}));
vi.mock("../db", () => ({
  getDb: async () =>
    mocks.up
      ? {
          query: {
            leads: { findFirst: mocks.lead },
            appointments: { findFirst: mocks.appointment },
            conversations: { findFirst: mocks.conversation },
            messages: { findFirst: mocks.message },
            artistSettings: { findFirst: mocks.settings },
            users: { findFirst: async () => ({ name: "Artist" }) },
          },
          select: () => ({
            from: () => ({ where: mocks.methods }),
          }),
        }
      : null,
}));
vi.mock("../services/core", () => ({
  getDb: async () => null,
  withDatabaseTransaction: async () => {
    throw new Error("No transaction in this test.");
  },
}));
vi.mock("../services/artistPaymentReadiness", () => ({
  artistCanAcceptPayments: async () => false,
}));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: async () => "pro",
}));
import { funnelRouter } from "./funnel";
import {
  createBalanceToken,
  createDepositToken,
} from "../services/depositToken";

const GENERIC = "Something couldn’t be saved or loaded. Please try again.";

/** Calls one mutation over HTTP, as the client does, and returns the error the browser reads. */
async function refusal(
  path: string,
  input: unknown,
  user: { id: string; role: string } | null = null
): Promise<{ status: number; code: string; message: string; body: string }> {
  const response = await fetchRequestHandler({
    endpoint: "/trpc",
    req: new Request(`http://localhost/trpc/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ json: input }),
    }),
    router: funnelRouter,
    createContext: () => ({ user, req: {}, res: {} }) as any,
    onError: () => {},
  });
  const body = await response.text();
  // superjson wraps both ways
  const error = JSON.parse(body).error.json;
  return {
    status: response.status,
    code: error.data.code,
    message: error.message,
    body,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.up = true;
  mocks.methods.mockImplementation(async () => []);
});

describe("deposit link refusals", () => {
  it("says an unreadable deposit link is invalid, as a bad request", async () => {
    expect(
      await refusal("createDepositCheckout", { token: "not-a-token" })
    ).toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
      message: "Invalid or expired deposit link",
    });
    expect(
      await refusal("confirmDeposit", {
        token: "not-a-token",
        paymentMethod: "bank",
      })
    ).toMatchObject({
      code: "BAD_REQUEST",
      message: "Invalid or expired deposit link",
    });
  });

  it("says a deposit that is not there was not found", async () => {
    mocks.lead.mockResolvedValue(undefined);
    expect(
      await refusal("createDepositCheckout", { token: createDepositToken(42) })
    ).toMatchObject({
      status: 404,
      code: "NOT_FOUND",
      message:
        "This deposit could not be found. Ask your artist for a new link.",
    });
  });

  it("says a paid deposit is already paid, as a conflict", async () => {
    mocks.lead.mockResolvedValue({
      id: 42,
      artistId: "artist-a",
      depositAmount: 5000,
      depositVerifiedAt: "2026-09-09 00:00:00",
    });
    expect(
      await refusal("createDepositCheckout", { token: createDepositToken(42) })
    ).toMatchObject({
      status: 409,
      code: "CONFLICT",
      message: "This deposit has already been paid.",
    });
  });

  it("says the artist has to finish payment setup", async () => {
    mocks.lead.mockResolvedValue({
      id: 42,
      artistId: "artist-a",
      depositAmount: 5000,
      depositVerifiedAt: null,
    });
    mocks.settings.mockResolvedValue({ stripeConnectAccountId: null });
    expect(
      await refusal("createDepositCheckout", { token: createDepositToken(42) })
    ).toMatchObject({
      status: 412,
      code: "PRECONDITION_FAILED",
      message: "Your artist needs to finish payment setup.",
    });
  });
});

describe("balance link refusals", () => {
  it("never calls a bad balance link unauthorised", async () => {
    mocks.appointment.mockResolvedValue(undefined);
    const result = await refusal("confirmBalance", {
      bookingId: 3,
      token: createBalanceToken(4),
      paymentMethod: "cash",
    });
    expect(result).toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
      message: "Invalid or expired balance link",
    });
  });

  it("says a booking with nothing owing is not awaiting payment", async () => {
    mocks.appointment.mockResolvedValue({
      id: 3,
      artistId: "artist-a",
      clientId: "client-a",
      status: "confirmed",
      remainingBalanceCents: 0,
    });
    expect(
      await refusal("confirmBalance", {
        bookingId: 3,
        token: createBalanceToken(3),
        paymentMethod: "cash",
      })
    ).toMatchObject({
      code: "CONFLICT",
      message: "This booking is not awaiting payment.",
    });
  });

  it("says a payment method the artist does not take is not offered", async () => {
    mocks.appointment.mockResolvedValue({
      id: 3,
      artistId: "artist-a",
      clientId: "client-a",
      status: "confirmed",
      remainingBalanceCents: 10000,
    });
    mocks.methods.mockImplementation(async () => [
      { bankEnabled: 0, cashEnabled: 0 },
    ]);
    expect(
      await refusal("confirmBalance", {
        bookingId: 3,
        token: createBalanceToken(3),
        paymentMethod: "cash",
      })
    ).toMatchObject({
      message: "This payment method is not offered by your artist.",
    });
  });
});

describe("a client's deposit in their thread", () => {
  const client = { id: "client-a", role: "client" };

  it("says a conversation that is not theirs could not be found", async () => {
    mocks.conversation.mockResolvedValue({
      id: 9,
      artistId: "artist-a",
      clientId: "someone-else",
    });
    expect(
      await refusal("getClientDepositLink", { conversationId: 9 }, client)
    ).toMatchObject({
      status: 404,
      code: "NOT_FOUND",
      message: "This conversation could not be found.",
    });
  });

  it("refuses a message from another thread as not authorised", async () => {
    mocks.conversation.mockResolvedValue({
      id: 9,
      artistId: "artist-a",
      clientId: "client-a",
    });
    mocks.message.mockResolvedValue({
      id: 70,
      conversationId: 10,
      senderId: "artist-a",
      messageType: "appointment_request",
    });
    expect(
      await refusal(
        "getClientDepositLink",
        { conversationId: 9, messageId: 70 },
        client
      )
    ).toMatchObject({
      status: 403,
      code: "FORBIDDEN",
      message: "Not authorized",
    });
  });
});

describe("a database that is down", () => {
  it("stays the one generic message, naming nothing inside", async () => {
    mocks.up = false;
    const result = await refusal("createDepositCheckout", {
      token: createDepositToken(42),
    });
    expect(result).toMatchObject({
      status: 500,
      code: "INTERNAL_SERVER_ERROR",
      message: GENERIC,
    });
    expect(result.body).not.toContain("Database connection failed");
    expect(result.body).not.toContain('"stack"');
  });
});
