// @vitest-environment node
/** The cancellation policy a client read is checked and kept when a balance is paid in the app, with and
 * without an offer; and the deposit message names what a card is charged. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "../services/whereTestKit";

const m = vi.hoisted(() => ({
  fake: null as FakeDatabase | null,
  create: vi.fn(),
  startOffer: vi.fn(),
  say: vi.fn(),
  log: vi.fn(),
  inTransaction: false,
}));
const find = (table: string, key: string, value: unknown) =>
  m.fake!.tables[table]?.find(row => row[key] === value);
vi.mock("../services/core", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/core")>()),
  getDb: async () => m.fake!.db,
  withDatabaseTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
    m.inTransaction = true;
    try {
      return await m.fake!.transaction(work);
    } finally {
      m.inTransaction = false;
    }
  },
}));
vi.mock("../db", () => ({
  getDb: async () => m.fake!.db,
  getAppointment: async (id: number) => find("appointments", "id", id),
  getConversationById: async (id: number) => find("conversations", "id", id),
  getArtistSettings: async (id: string) => find("artistSettings", "userId", id),
  createMessage: m.say,
}));
vi.mock("../services/systemLogService", () => ({
  sysLogger: { info: m.log },
}));
vi.mock("../services/artistPaymentReadiness", () => ({
  artistCanAcceptPayments: async () => true,
}));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: async () => "free",
}));
vi.mock("../services/paymentIntents", () => ({
  createBalancePaymentIntent: m.create,
}));
vi.mock("../services/offerBalance", () => ({
  startOfferBalance: m.startOffer,
  cancelOfferBalance: vi.fn(),
  getBalanceOffers: vi.fn(),
}));
import { appointmentsRouter } from "./appointments";
import { offersRouter } from "./offers";

const as = (id: string, role = "client") =>
  ({ user: { id, role }, req: {}, res: {} }) as any;
const OLD = "Full refund with a week's notice.";
const NOW = "No refunds.";

beforeEach(() => {
  vi.stubEnv("IVORY_OFFERS_ENABLED", "false");
  vi.stubEnv("APP_URL", "https://www.tattoi.example");
  m.log.mockReset().mockResolvedValue(undefined);
  m.say.mockReset().mockResolvedValue(undefined);
  m.create.mockReset().mockResolvedValue({
    clientSecret: "pi_1_secret",
    paymentIntentId: "pi_1",
  });
  m.startOffer.mockReset().mockResolvedValue({
    clientSecret: "pi_2_secret",
    confirmed: false,
    cashCents: 60000,
    platformFeeCents: 2040,
    totalCents: 62040,
  });
  m.fake = fakeDatabase(
    {
      appointments: [
        {
          id: 5,
          artistId: "artist",
          clientId: "client",
          status: "confirmed",
          paymentStatus: "deposit_paid",
          remainingBalanceCents: 60000,
          openBalancePaymentId: null,
        },
      ],
      policies: [
        {
          id: 1,
          artistId: "artist",
          policyType: "cancellation",
          content: NOW,
          enabled: 1,
        },
      ],
      artistSettings: [
        {
          userId: "artist",
          stripeConnectAccountId: "acct_1",
          autoSendDepositInfo: 1,
          depositAmount: 200,
        },
      ],
      users: [{ id: "client", email: "sam@example.invalid" }],
      conversations: [
        { id: 7, artistId: "artist", clientId: "client", leadId: 9 },
      ],
      leads: [{ id: 9, artistId: "artist", status: "new" }],
      payment_method_settings: [],
    },
    schema as unknown as Record<string, unknown>
  );
});
afterEach(() => vi.unstubAllEnvs());

const inApp = (policyShown?: string, id = "client") =>
  appointmentsRouter
    .createCaller(as(id))
    .createBalancePaymentIntent({ appointmentId: 5, policyShown });
const withOffer = (policyShown?: string, id = "client") =>
  offersRouter
    .createCaller(as(id))
    .balanceCheckout({ bookingId: 5, offerId: 3, policyShown });

describe.each([
  ["in the app", "false", inApp, () => m.create],
  ["in the app with offers on", "true", inApp, () => m.startOffer],
  ["with an offer", "true", withOffer, () => m.startOffer],
])("a balance paid %s", (_how, offers, pay, payment) => {
  beforeEach(() => vi.stubEnv("IVORY_OFFERS_ENABLED", offers));

  it("is refused under words the artist has since changed, with no payment made", async () => {
    await expect(pay(OLD)).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("policy has just changed"),
    });
    expect(payment()).not.toHaveBeenCalled();
    expect(m.log).not.toHaveBeenCalled();
  });

  it("keeps the words shown, once the payment is made and committed", async () => {
    m.log.mockImplementation(async () => {
      expect(payment()).toHaveBeenCalledTimes(1);
      expect(m.inTransaction).toBe(false);
    });
    await pay(NOW);
    expect(m.log).toHaveBeenCalledTimes(1);
    expect(m.log).toHaveBeenCalledWith(
      "payment:cancellation_policy",
      expect.any(String),
      expect.objectContaining({
        route: "balance",
        artistId: "artist",
        bookingId: 5,
        policy: NOW,
      }),
      "client"
    );
  });

  it("still goes through from an old page that sends no policy, with nothing kept", async () => {
    await expect(pay()).resolves.toMatchObject({
      clientSecret: expect.any(String),
    });
    expect(m.log).not.toHaveBeenCalled();
  });

  it("keeps nothing when the payment could not be made", async () => {
    payment().mockRejectedValue(new Error("Stripe is down"));
    await expect(pay(NOW)).rejects.toThrow("Stripe is down");
    expect(m.log).not.toHaveBeenCalled();
  });
});

it("tells a stranger nothing about the policy on someone else's sitting", async () => {
  vi.stubEnv("IVORY_OFFERS_ENABLED", "true");
  m.startOffer.mockRejectedValue(new Error("FORBIDDEN"));
  await expect(withOffer(OLD, "stranger")).rejects.toThrow("FORBIDDEN");
  await expect(inApp(OLD, "stranger")).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});

describe("the automatic deposit message", () => {
  const send = async (ways: object) => {
    m.fake!.tables.payment_method_settings = [
      { id: 1, artistId: "artist", ...ways },
    ];
    await appointmentsRouter
      .createCaller(as("artist", "artist"))
      .bookProject({ conversationId: 7, appointments: [] });
    expect(m.say).toHaveBeenCalledTimes(1);
    return m.say.mock.calls[0][0].content as string;
  };

  it("names the deposit and what a card is charged, fee included", async () => {
    const text = await send({
      stripeEnabled: 1,
      bankEnabled: 1,
      cashEnabled: 1,
    });
    // the conversation summary knows payment lines by these first words
    expect(text).toMatch(/^To secure your booking/);
    expect(text).toContain("the deposit of **A$200.00**");
    expect(text).toContain(
      "By card you pay A$206.80, including the A$6.80 booking fee. There is no booking fee by bank transfer or cash."
    );
    expect(text).toContain("https://www.tattoi.example/deposit/9.");
  });

  it("names no card total when the artist takes no cards", async () => {
    const text = await send({
      stripeEnabled: 0,
      bankEnabled: 0,
      cashEnabled: 1,
    });
    expect(text).toContain("You can pay by cash.");
    expect(text).not.toMatch(/card|booking fee|bank/i);
  });
});
