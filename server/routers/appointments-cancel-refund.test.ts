// @vitest-environment node
import { AsyncLocalStorage } from "node:async_hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "../services/whereTestKit";

/* Cancel and refund in one step (appointments.cancelSession with refund), on a fake database with
   real row locks and a Stripe stand-in that keeps a charge and its refunds. */

const m = vi.hoisted(() => ({
  close: vi.fn(),
  update: vi.fn(),
  fake: null as unknown as import("../services/whereTestKit").FakeDatabase,
  scope: null as unknown as AsyncLocalStorage<any>,
  /** Throw after the work of the next transaction, as a lost commit would. */
  failCommit: false,
  charge: {} as Record<string, any>,
  refunds: [] as Record<string, any>[],
  intents: {} as Record<string, Record<string, unknown>>,
  stripe: {
    retrieveIntent: vi.fn(),
    retrieveCharge: vi.fn(),
    listRefunds: vi.fn(),
    createRefund: vi.fn(),
    sessions: vi.fn(),
  },
}));
const writer = () => m.scope.getStore() ?? m.fake.db;
vi.mock("../db", () => ({
  updateAppointment: async (id: number, updates: object, by: string) => {
    m.update(id, updates, by);
    await writer()
      .update(schema.appointments)
      .set(updates)
      .where(eq(schema.appointments.id, id));
  },
  logAppointmentAction: async (log: object) => {
    await writer().insert(schema.appointmentLogs).values(log);
  },
}));
vi.mock("../services/core", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/core")>()),
  getDb: async () => writer(),
  withDatabaseTransaction: (work: (tx: unknown) => Promise<unknown>) =>
    m.fake.transaction(async tx => {
      const result = await m.scope.run(tx, () => work(tx));
      if (m.failCommit) {
        m.failCommit = false;
        throw new Error("Connection lost during commit");
      }
      return result;
    }),
}));
vi.mock("../services/paymentRequestClose", () => ({
  closeOpenPaymentLinks: m.close,
  isStripeError: (error: unknown) =>
    typeof (error as { type?: unknown } | null)?.type === "string" &&
    String((error as { type: string }).type).startsWith("Stripe"),
}));
vi.mock("../services/stripe", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/stripe")>()),
  stripe: {
    checkout: { sessions: { retrieve: m.stripe.sessions } },
    paymentIntents: {
      retrieve: m.stripe.retrieveIntent,
      cancel: vi.fn(),
      search: () => (async function* () {})(),
    },
    charges: { retrieve: m.stripe.retrieveCharge },
    refunds: { list: m.stripe.listRefunds, create: m.stripe.createRefund },
  },
}));
m.scope = new AsyncLocalStorage();

import { appointmentsRouter } from "./appointments";
import {
  CANCEL_REFUND_DECLINED,
  CANCEL_REFUND_NOT_SENT,
  REFUND_ON_ITS_WAY,
} from "../services/artistRefund";
import { REFUND_AMOUNT_CHANGED } from "../services/sittingCancellation";

const caller = (id = "artist") =>
  appointmentsRouter.createCaller({
    user: { id, role: "artist" },
    req: {},
    res: {},
  } as any);

const sitting = (o: Record<string, unknown> = {}) => ({
  id: 5,
  artistId: "artist",
  clientId: "client",
  conversationId: 12,
  title: "Half sleeve",
  // Tue 22 Dec 10:30 pm in Perth; already Wed 23 Dec in Brisbane
  startTime: "2026-12-22 14:30:00",
  endTime: "2026-12-22 17:30:00",
  timeZone: "Australia/Perth",
  status: "confirmed",
  depositPaid: 1,
  sessionPlanId: null,
  openBalancePaymentId: null,
  clientArrived: 0,
  ...o,
});

const deposit = (o: Record<string, unknown> = {}) => ({
  id: 40,
  bookingId: 5,
  artistId: "artist",
  clientId: "client",
  transactionType: "deposit",
  amountCents: 10000,
  platformFeeCents: 200,
  stripePaymentId: "pi_dep",
  ...o,
});

function world(
  appointments: Record<string, unknown>[] = [sitting()],
  extra: Record<string, Record<string, unknown>[]> = {}
): FakeDatabase {
  return (m.fake = fakeDatabase(
    {
      appointments,
      users: [{ id: "artist" }, { id: "client" }],
      payment_requests: [],
      payment_ledger: [deposit()],
      sessionPlans: [],
      sessionPlanItems: [],
      leads: [],
      reschedule_requests: [],
      appointment_logs: [],
      messages: [],
      conversations: [{ id: 12, lastMessageAt: null }],
      notification_outbox: [],
      user_blocks: [],
      ...extra,
    },
    schema
  ));
}

const statusOf = (id = 5) =>
  m.fake.tables.appointments.find(a => a.id === id)?.status;
const pushes = () =>
  m.fake.tables.notification_outbox.map(r => JSON.parse(String(r.payloadJson)));
const cancelAndRefund = (expectedRefundCents = 10200, appointmentId = 5) =>
  caller().cancelSession({
    appointmentId,
    reason: "Client asked",
    refund: { expectedRefundCents },
  });
const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error: { code?: string; message: string }) => error
  );

beforeEach(() => {
  m.close.mockReset().mockResolvedValue(0);
  m.update.mockReset();
  m.failCommit = false;
  m.refunds = [];
  m.intents = {
    pi_dep: { id: "pi_dep", status: "succeeded", latest_charge: "ch_1" },
    pi_plan: { id: "pi_plan", status: "succeeded", latest_charge: "ch_1" },
  };
  m.charge = {
    id: "ch_1",
    payment_intent: "pi_dep",
    paid: true,
    captured: true,
    disputed: false,
    amount: 10200,
    amount_refunded: 0,
    currency: "aud",
    transfer: "tr_1",
    application_fee: "fee_1",
  };
  m.stripe.sessions.mockReset();
  m.stripe.retrieveIntent.mockReset().mockImplementation(async (id: string) => {
    const intent = m.intents[id];
    if (!intent)
      throw Object.assign(new Error("No such payment"), {
        code: "resource_missing",
      });
    return intent;
  });
  m.stripe.retrieveCharge.mockReset().mockImplementation(async () => ({
    ...m.charge,
  }));
  // Stripe lists a charge's refunds newest first
  m.stripe.listRefunds.mockReset().mockImplementation(async () => ({
    data: [...m.refunds].reverse(),
    has_more: false,
  }));
  // a refund Stripe takes counts in amount_refunded at once, pending or not
  m.stripe.createRefund.mockReset().mockImplementation(async (params: any) => {
    const refund = {
      id: `re_${m.refunds.length + 1}`,
      amount: params.amount,
      currency: "aud",
      status: "succeeded",
      metadata: params.metadata,
    };
    m.refunds.push(refund);
    m.charge.amount_refunded += params.amount;
    return refund;
  });
});

describe("cancelSession with refund", () => {
  it("cancels, refunds the deposit once and tells the client on the sitting's clock", async () => {
    world();
    const result = await cancelAndRefund();
    expect(result).toMatchObject({
      success: true,
      cancelledCount: 1,
      appointmentId: 5,
      refund: { status: "succeeded", amountCents: 10200, currency: "aud" },
    });
    expect(statusOf()).toBe("cancelled");
    expect(m.stripe.createRefund).toHaveBeenCalledTimes(1);
    expect(m.stripe.createRefund).toHaveBeenCalledWith(
      {
        charge: "ch_1",
        amount: 10200,
        reverse_transfer: true,
        refund_application_fee: true,
        metadata: {
          artistId: "artist",
          ledgerId: "40",
          cancelAppointmentId: "5",
        },
      },
      { idempotencyKey: "cancel-refund:5:ch_1:0:none" }
    );
    // the payment links were closed in the same step, before the refund
    expect(m.close).toHaveBeenCalledWith(expect.anything(), 5);
    expect(m.close.mock.invocationCallOrder[0]).toBeLessThan(
      m.stripe.createRefund.mock.invocationCallOrder[0]
    );
    expect(m.fake.tables.messages).toHaveLength(1);
    expect(m.fake.tables.messages[0]).toMatchObject({
      conversationId: 12,
      messageType: "system",
      content:
        "Half sleeve on Tue 22 Dec, 10:30 pm has been cancelled and refunded A$102.00.",
    });
    expect(pushes()).toEqual([
      expect.objectContaining({
        targetUserId: "client",
        body: "Your sitting on Tue 22 Dec, 10:30 pm has been cancelled and A$102.00 refunded.",
        url: "/bookings",
      }),
    ]);
    expect(
      JSON.parse(String(m.fake.tables.appointment_logs[0].newValue))
    ).toMatchObject({
      cancelledBy: "artist",
      reason: "Client asked",
      refundCents: 10200,
    });
    // charge.refunded stays the only writer of refund ledger rows
    expect(m.fake.tables.payment_ledger).toHaveLength(1);
  });

  it("counts a pending refund as sent", async () => {
    world();
    m.stripe.createRefund.mockImplementationOnce(async (params: any) => {
      m.charge.amount_refunded += params.amount;
      return {
        id: "re_p",
        amount: params.amount,
        currency: "aud",
        status: "pending",
      };
    });
    const result = await cancelAndRefund();
    expect(result.refund).toMatchObject({ status: "pending" });
    expect(statusOf()).toBe("cancelled");
  });

  it("leaves the sitting booked, and tells nobody, when Stripe does not take the refund", async () => {
    world();
    m.stripe.createRefund.mockRejectedValueOnce(
      Object.assign(new Error("Network"), { type: "StripeConnectionError" })
    );
    const error = await refusal(cancelAndRefund());
    expect(error).toMatchObject({
      code: "CONFLICT",
      message: CANCEL_REFUND_NOT_SENT,
    });
    expect(statusOf()).toBe("confirmed");
    expect(m.fake.tables.messages).toHaveLength(0);
    expect(m.fake.tables.notification_outbox).toHaveLength(0);
    expect(m.fake.tables.appointment_logs).toHaveLength(0);
  });

  it("leaves the sitting booked when Stripe turns the refund down at once", async () => {
    world();
    m.stripe.createRefund.mockResolvedValueOnce({
      id: "re_f",
      amount: 10200,
      currency: "aud",
      status: "failed",
    });
    const error = await refusal(cancelAndRefund());
    expect(error).toMatchObject({
      code: "CONFLICT",
      message: CANCEL_REFUND_DECLINED,
    });
    expect(statusOf()).toBe("confirmed");
  });

  it("counts a refund Stripe made but whose answer was lost, and sends no second one", async () => {
    world();
    m.stripe.createRefund.mockImplementationOnce(async (params: any) => {
      m.refunds.push({
        id: "re_lost",
        amount: params.amount,
        currency: "aud",
        status: "succeeded",
        metadata: params.metadata,
      });
      m.charge.amount_refunded += params.amount;
      throw Object.assign(new Error("Timed out"), {
        type: "StripeConnectionError",
      });
    });
    const result = await cancelAndRefund();
    expect(result.refund).toMatchObject({ status: "succeeded" });
    expect(statusOf()).toBe("cancelled");
    expect(m.stripe.createRefund).toHaveBeenCalledTimes(1);
  });

  it("refuses an amount other than the one the artist saw, before anything is closed", async () => {
    world();
    const error = await refusal(cancelAndRefund(10000));
    expect(error).toMatchObject({
      code: "CONFLICT",
      message: REFUND_AMOUNT_CHANGED,
    });
    expect(m.close).not.toHaveBeenCalled();
    expect(m.stripe.createRefund).not.toHaveBeenCalled();
    expect(statusOf()).toBe("confirmed");
  });

  it("refuses while another refund of the deposit is on its way", async () => {
    world();
    m.refunds = [
      { id: "re_other", amount: 2000, status: "pending", metadata: {} },
    ];
    m.charge.amount_refunded = 2000;
    const error = await refusal(cancelAndRefund(8200));
    expect(error).toMatchObject({
      code: "CONFLICT",
      message: REFUND_ON_ITS_WAY,
    });
    expect(m.close).not.toHaveBeenCalled();
    expect(m.stripe.createRefund).not.toHaveBeenCalled();
    expect(statusOf()).toBe("confirmed");
  });

  it("refuses a deposit that paid for other sittings still going ahead, then allows it once they are cancelled", async () => {
    const plan = {
      appointments: [
        sitting({ sessionPlanId: 9 }),
        sitting({
          id: 6,
          sessionPlanId: 9,
          startTime: "2027-01-19 14:30:00",
          endTime: "2027-01-19 17:30:00",
        }),
      ],
      extra: {
        payment_ledger: [
          deposit({ bookingId: null, stripePaymentId: "pi_plan" }),
        ],
        sessionPlans: [
          { id: 9, artistId: "artist", stripeSessionId: "pi_plan" },
        ],
        sessionPlanItems: [
          { id: 1, sessionPlanId: 9, appointmentId: 5, depositCents: 5000 },
          { id: 2, sessionPlanId: 9, appointmentId: 6, depositCents: 5000 },
        ],
      },
    };
    m.charge.payment_intent = "pi_plan";
    world(plan.appointments, plan.extra);
    const error = await refusal(cancelAndRefund());
    expect(error).toMatchObject({
      code: "CONFLICT",
      message:
        "This deposit covers 2 sittings. Cancel the rest too, or refund in Payments.",
    });
    expect(m.close).not.toHaveBeenCalled();
    expect(m.stripe.createRefund).not.toHaveBeenCalled();
    expect(statusOf()).toBe("confirmed");

    world(
      [plan.appointments[0], { ...plan.appointments[1], status: "cancelled" }],
      plan.extra
    );
    await cancelAndRefund();
    expect(statusOf()).toBe("cancelled");
    expect(m.stripe.createRefund).toHaveBeenCalledTimes(1);
  });

  it("after a commit that failed once Stripe had refunded, a retry cancels without refunding again", async () => {
    world();
    m.failCommit = true;
    await expect(cancelAndRefund()).rejects.toThrow(/commit/);
    // the cancel did not save, but the refund was made
    expect(statusOf()).toBe("confirmed");
    expect(m.stripe.createRefund).toHaveBeenCalledTimes(1);

    // the artist slides again with the amount they saw
    const result = await cancelAndRefund();
    expect(m.stripe.createRefund).toHaveBeenCalledTimes(1);
    expect(statusOf()).toBe("cancelled");
    expect(result.refund).toMatchObject({
      status: "succeeded",
      amountCents: 10200,
    });
    expect(m.fake.tables.messages[0].content).toBe(
      "Half sleeve on Tue 22 Dec, 10:30 pm has been cancelled and refunded A$102.00."
    );
  });

  it("refuses when the deposit was already refunded some other way", async () => {
    world();
    m.refunds = [
      { id: "re_pay", amount: 10200, status: "succeeded", metadata: {} },
    ];
    m.charge.amount_refunded = 10200;
    const error = await refusal(cancelAndRefund());
    expect(error).toMatchObject({ code: "CONFLICT" });
    expect(error.message).toMatch(/already been refunded/);
    expect(statusOf()).toBe("confirmed");
    expect(m.stripe.createRefund).not.toHaveBeenCalled();
  });

  it("refuses while a balance payment is going through, before any refund", async () => {
    world([sitting({ openBalancePaymentId: "pi_bal" })]);
    m.intents.pi_bal = { id: "pi_bal", status: "processing" };
    const error = await refusal(cancelAndRefund());
    expect(error).toMatchObject({ code: "CONFLICT" });
    expect(error.message).toMatch(/going through/);
    expect(m.stripe.createRefund).not.toHaveBeenCalled();
    expect(statusOf()).toBe("confirmed");
  });

  it("refuses with no card deposit, another artist's sitting, and a cancelled one", async () => {
    world([sitting()], { payment_ledger: [] });
    expect(await refusal(cancelAndRefund())).toMatchObject({
      code: "BAD_REQUEST",
      message: "No card deposit to refund.",
    });
    world([sitting({ artistId: "someone" })]);
    expect(await refusal(cancelAndRefund())).toMatchObject({
      code: "FORBIDDEN",
    });
    world([sitting({ status: "cancelled" })]);
    expect(await refusal(cancelAndRefund())).toMatchObject({
      code: "CONFLICT",
      message: "This sitting is already cancelled.",
    });
    expect(m.stripe.createRefund).not.toHaveBeenCalled();
  });

  it("two slides at once: one cancel and one refund; the second waits for the lock and is refused", async () => {
    world();
    const [first, second] = await Promise.allSettled([
      cancelAndRefund(),
      cancelAndRefund(),
    ]);
    const outcomes = [first.status, second.status].sort();
    expect(outcomes).toEqual(["fulfilled", "rejected"]);
    const rejected = [first, second].find(
      r => r.status === "rejected"
    ) as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({
      code: "CONFLICT",
      message: "This sitting is already cancelled.",
    });
    expect(m.stripe.createRefund).toHaveBeenCalledTimes(1);
    expect(m.fake.tables.messages).toHaveLength(1);
  });

  it("without refund, cancels as before and refunds nothing", async () => {
    world();
    const result = await caller().cancelSession({ appointmentId: 5 });
    expect(result).toMatchObject({ success: true, refund: null });
    expect(statusOf()).toBe("cancelled");
    expect(m.stripe.createRefund).not.toHaveBeenCalled();
    expect(m.fake.tables.messages[0].content).toBe(
      "Half sleeve on Tue 22 Dec, 10:30 pm has been cancelled."
    );
  });

  it("refuses a refund amount that is not a positive whole number of cents", async () => {
    world();
    await expect(cancelAndRefund(0)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(cancelAndRefund(10.5)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(statusOf()).toBe("confirmed");
  });
});
