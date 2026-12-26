// @vitest-environment node
import { SUPPORT_EMAIL } from "../../shared/support";
import { AsyncLocalStorage } from "node:async_hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "./whereTestKit";

const m = vi.hoisted(() => ({
  close: vi.fn(),
  update: vi.fn(),
  scope: null as unknown as AsyncLocalStorage<any>,
  /** The database resolveReschedule's own transaction runs on. */
  fake: null as any,
  message: vi.fn(),
  stripe: {
    checkout: { sessions: { retrieve: vi.fn() } },
    paymentIntents: { retrieve: vi.fn(), cancel: vi.fn(), search: vi.fn() },
  },
}));
vi.mock("./stripe", () => ({
  stripe: {
    checkout: m.stripe.checkout,
    paymentIntents: {
      retrieve: m.stripe.paymentIntents.retrieve,
      cancel: m.stripe.paymentIntents.cancel,
      // Stripe's search result is read with for await
      search: (params: { query: string }) => {
        const found = (m.stripe.paymentIntents.search(params) ?? []) as any[];
        return (async function* () {
          yield* found;
        })();
      },
    },
  },
}));
// A move request is resolved in its own transaction on the same fake database, as for real.
vi.mock("./core", async importOriginal => ({
  ...(await importOriginal<typeof import("./core")>()),
  withDatabaseTransaction: (work: (tx: unknown) => Promise<unknown>) =>
    m.fake.transaction((tx: unknown) => m.scope.run(tx, () => work(tx))),
}));
vi.mock("./conversationService", () => ({
  createMessage: async (message: object) => {
    await m.message(message);
    await m.scope.getStore().insert(schema.messages).values(message);
  },
}));
vi.mock("./appointmentService", () => ({
  checkAppointmentOverlap: async () => false,
  updateAppointment: async () => {},
}));
vi.mock("./paymentRequestClose", () => ({
  closeOpenPaymentLinks: m.close,
  isStripeError: (error: unknown) =>
    typeof (error as { type?: unknown } | null)?.type === "string" &&
    String((error as { type: string }).type).startsWith("Stripe"),
}));
// updateAppointment and logAppointmentAction join the caller's transaction, as getDb() does for real.
vi.mock("../db", () => ({
  updateAppointment: async (id: number, updates: object, by: string) => {
    m.update(id, updates, by);
    const tx = m.scope.getStore();
    await tx
      .update(schema.appointments)
      .set(updates)
      .where(eq(schema.appointments.id, id));
  },
  logAppointmentAction: async (log: object) => {
    await m.scope.getStore().insert(schema.appointmentLogs).values(log);
  },
}));

import {
  bundledRefusal,
  CANCEL_REASON_MAX,
  cancelledRefundedLine,
  cancelProjectSittings,
  cancelSitting,
  cleanReason,
  refundMoney,
  sittingsToCancel,
} from "./sittingCancellation";
import { resolveReschedule } from "./rescheduleApproval";

m.scope = new AsyncLocalStorage();

const sitting = (o: Record<string, unknown> = {}) => ({
  id: 1,
  artistId: "artist",
  clientId: "client",
  conversationId: 12,
  title: "Half sleeve",
  // Tue 22 Dec 10:30 pm in Perth; already Wed 23 Dec in Brisbane and Sydney
  startTime: "2026-12-22 14:30:00",
  endTime: "2026-12-22 17:30:00",
  timeZone: "Australia/Perth",
  status: "confirmed",
  sessionPlanId: 5,
  ...o,
});

function world(
  appointments: Record<string, unknown>[] = [sitting()],
  extra: Record<string, Record<string, unknown>[]> = {}
) {
  return (m.fake = fakeDatabase(
    {
      appointments,
      users: [{ id: "artist" }, { id: "client" }],
      payment_requests: [],
      payment_ledger: [],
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

/** Runs work as withDatabaseTransaction does: one transaction, joined by the legacy service calls. */
const inTransaction = <T>(fake: FakeDatabase, work: (tx: any) => Promise<T>) =>
  fake.transaction(tx => m.scope.run(tx, () => work(tx)));

const cancel = (
  fake: FakeDatabase,
  o: Partial<Parameters<typeof cancelSitting>[1]> = {}
) =>
  inTransaction(fake, tx =>
    cancelSitting(tx, { appointmentId: 1, artistId: "artist", ...o })
  );

const statusOf = (fake: FakeDatabase, id = 1) =>
  fake.tables.appointments.find(a => a.id === id)?.status;
const pushes = (fake: FakeDatabase) =>
  fake.tables.notification_outbox.map(r => JSON.parse(String(r.payloadJson)));

beforeEach(() => {
  m.close.mockReset().mockResolvedValue(0);
  m.update.mockReset();
  m.message.mockReset();
  m.stripe.checkout.sessions.retrieve
    .mockReset()
    .mockResolvedValue({ status: "open", payment_status: "unpaid" });
  m.stripe.paymentIntents.retrieve
    .mockReset()
    .mockResolvedValue({ id: "pi_x", status: "requires_payment_method" });
  m.stripe.paymentIntents.cancel.mockReset().mockResolvedValue({});
  m.stripe.paymentIntents.search.mockReset().mockReturnValue([]);
});

// every real function still runs (email is off here, so nothing is queued); calls can be read
vi.mock("./clientEmails", { spy: true });
import { emailCancelled } from "./clientEmails";

describe("cancelSitting", () => {
  it("closes the payment links, cancels, logs the reason and tells the client on the sitting's clock", async () => {
    m.close.mockResolvedValue(2);
    const fake = world();
    const result = await cancel(fake, { reason: "  Artist unwell  " });
    // the artist's row first, as every booking writer locks, then the sitting
    expect(fake.locks.slice(0, 2)).toEqual([
      "users:update",
      "appointments:update",
    ]);
    expect(m.close).toHaveBeenCalledWith(expect.anything(), 1);
    expect(m.update).toHaveBeenCalledWith(1, { status: "cancelled" }, "artist");
    expect(statusOf(fake)).toBe("cancelled");
    expect(result).toMatchObject({
      appointmentId: 1,
      linksClosed: 2,
      when: "Tue 22 Dec, 10:30 pm",
      pushed: true,
    });
    expect(fake.tables.messages).toHaveLength(1);
    expect(fake.tables.messages[0]).toMatchObject({
      conversationId: 12,
      senderId: "artist",
      messageType: "system",
      content: "Half sleeve on Tue 22 Dec, 10:30 pm has been cancelled.",
    });
    // the reason is the artist's own record: it is not in the thread or the push
    expect(String(fake.tables.messages[0].content)).not.toContain("unwell");
    expect(pushes(fake)).toEqual([
      {
        targetUserId: "client",
        title: "Sitting cancelled",
        body: "Your sitting on Tue 22 Dec, 10:30 pm has been cancelled.",
        url: "/bookings",
        data: { type: "appointment_cancelled", appointmentId: 1 },
      },
    ]);
    expect(vi.mocked(emailCancelled).mock.lastCall![1]).toMatchObject({
      clientId: "client",
      appointmentIds: [1],
    });
    expect(fake.tables.appointment_logs).toHaveLength(1);
    expect(
      JSON.parse(String(fake.tables.appointment_logs[0].newValue))
    ).toEqual({
      cancelledBy: "artist",
      reason: "Artist unwell",
      batch: false,
      sessionPlanId: 5,
    });
  });

  it("refuses a second cancel, so it never closes links or messages twice", async () => {
    const fake = world();
    await cancel(fake);
    const error = await cancel(fake).catch(e => e);
    expect(error).toBeInstanceOf(TRPCError);
    expect(error).toMatchObject({
      code: "CONFLICT",
      message: "This sitting is already cancelled.",
    });
    expect(m.close).toHaveBeenCalledOnce();
    expect(fake.tables.messages).toHaveLength(1);
    expect(fake.tables.notification_outbox).toHaveLength(1);
  });

  it("lets only one of two cancels sent together through", async () => {
    const fake = world();
    const results = await Promise.allSettled([cancel(fake), cancel(fake)]);
    expect(results.map(r => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const refused = results.find(r => r.status === "rejected") as
      | PromiseRejectedResult
      | undefined;
    expect(refused?.reason).toMatchObject({
      code: "CONFLICT",
      message: "This sitting is already cancelled.",
    });
    expect(m.close).toHaveBeenCalledOnce();
    expect(fake.tables.messages).toHaveLength(1);
    expect(fake.tables.notification_outbox).toHaveLength(1);
  });

  it.each([
    ["completed", "A finished sitting cannot be cancelled."],
    [
      "no-show",
      "This sitting is marked as a no-show, so it cannot be cancelled.",
    ],
  ])("refuses a %s sitting and changes nothing", async (status, message) => {
    const fake = world([sitting({ status })]);
    await expect(cancel(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message,
    });
    expect(m.close).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
    expect(statusOf(fake)).toBe(status);
    expect(fake.tables.messages).toEqual([]);
  });

  it("cancels a pending sitting too", async () => {
    const fake = world([sitting({ status: "pending" })]);
    await cancel(fake);
    expect(statusOf(fake)).toBe("cancelled");
  });

  it("refuses another artist's sitting and a sitting that does not exist", async () => {
    const fake = world();
    await expect(cancel(fake, { artistId: "other" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(cancel(fake, { appointmentId: 99 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(m.close).not.toHaveBeenCalled();
    expect(statusOf(fake)).toBe("confirmed");
  });

  it("refuses while a card payment is going through, and changes nothing", async () => {
    m.close.mockRejectedValue(
      new TRPCError({
        code: "CONFLICT",
        message:
          "A card payment for this sitting is going through. Wait a minute, refresh and check before recording cash.",
      })
    );
    const move = {
      id: 3,
      appointmentId: 1,
      artistId: "artist",
      clientId: "client",
      status: "pending",
      resolvedAt: null,
    };
    const fake = world([sitting()], { reschedule_requests: [move] });
    await expect(cancel(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "A card payment for this sitting is going through. Wait a minute and refresh before cancelling.",
    });
    expect(m.update).not.toHaveBeenCalled();
    expect(statusOf(fake)).toBe("confirmed");
    expect(fake.tables.reschedule_requests).toEqual([move]);
    expect(fake.tables.messages).toEqual([]);
    expect(fake.tables.notification_outbox).toEqual([]);
    expect(fake.tables.appointment_logs).toEqual([]);
  });

  it("refuses calmly when a link needs checking or Stripe cannot be reached", async () => {
    m.close.mockRejectedValueOnce(
      new TRPCError({
        code: "CONFLICT",
        message: "A payment link for this sitting needs checking.",
      })
    );
    const fake = world();
    await expect(cancel(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        `A payment link for this sitting needs checking before it can be cancelled. Email ${SUPPORT_EMAIL}.`,
    });
    m.close.mockRejectedValueOnce(
      Object.assign(new Error("timeout"), { type: "StripeConnectionError" })
    );
    await expect(cancel(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "Stripe could not be reached, so nothing was cancelled. Try again in a minute.",
    });
    expect(statusOf(fake)).toBe("confirmed");
  });

  it("writes the thread line but queues no push when the client and artist are blocked", async () => {
    const fake = world([sitting()], {
      user_blocks: [{ blockerId: "client", blockedId: "artist" }],
    });
    const result = await cancel(fake);
    expect(result.pushed).toBe(false);
    expect(fake.tables.notification_outbox).toEqual([]);
    expect(fake.tables.messages).toHaveLength(1);
    expect(statusOf(fake)).toBe("cancelled");
  });

  it("withdraws the sitting's pending move requests, says so once in the cancel's line and leaves the rest", async () => {
    const base = {
      artistId: "artist",
      clientId: "client",
      conversationId: 12,
      resolvedAt: null,
      startsAt: "2099-01-05 00:00:00",
      endsAt: "2099-01-05 03:00:00",
      expiresAt: "2099-01-01 00:00:00",
      termsJson: "{}",
    };
    const fake = world([sitting()], {
      reschedule_requests: [
        { ...base, id: 3, appointmentId: 1, status: "pending" },
        { ...base, id: 4, appointmentId: 1, status: "declined" },
        { ...base, id: 5, appointmentId: 2, status: "pending" },
        // run out but not yet closed by the hourly job: closed quietly
        {
          ...base,
          id: 6,
          appointmentId: 1,
          status: "pending",
          expiresAt: "2020-01-01 00:00:00",
        },
      ],
    });
    const result = await cancel(fake);
    expect(result.movesWithdrawn).toBe(1);
    const [a, b, c, d] = fake.tables.reschedule_requests;
    expect(a).toMatchObject({ status: "withdrawn" });
    expect(String(a.resolvedAt)).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    expect(b).toMatchObject({ status: "declined", resolvedAt: null });
    expect(c).toMatchObject({ status: "pending", resolvedAt: null });
    expect(d).toMatchObject({ status: "expired" });
    // one line and one push: the cancel, naming the closed request
    expect(fake.tables.messages.map(x => x.content)).toEqual([
      "Half sleeve on Tue 22 Dec, 10:30 pm has been cancelled. The move request is closed.",
    ]);
    expect(pushes(fake)).toEqual([
      expect.objectContaining({
        title: "Sitting cancelled",
        body: "Your sitting on Tue 22 Dec, 10:30 pm has been cancelled. The move request is closed.",
      }),
    ]);
  });

  it("tells nobody in a batch, or for a personal reminder", async () => {
    const batch = world([sitting()], {
      reschedule_requests: [
        {
          id: 3,
          appointmentId: 1,
          artistId: "artist",
          clientId: "client",
          conversationId: 12,
          status: "pending",
          resolvedAt: null,
          expiresAt: "2099-01-01 00:00:00",
          termsJson: "{}",
        },
      ],
    });
    const result = await cancel(batch, { batch: true });
    // a waiting move request is closed quietly too: the batch's caller tells the client once
    expect(result.movesWithdrawn).toBe(1);
    expect(batch.tables.reschedule_requests[0].status).toBe("withdrawn");
    expect(result).toMatchObject({ messageId: null, pushed: false });
    expect(batch.tables.messages).toEqual([]);
    expect(batch.tables.notification_outbox).toEqual([]);
    expect(
      JSON.parse(String(batch.tables.appointment_logs[0].newValue))
    ).toMatchObject({ batch: true, reason: null });

    const own = world([sitting({ clientId: "artist" })]);
    await cancel(own);
    expect(own.tables.messages).toEqual([]);
    expect(own.tables.notification_outbox).toEqual([]);
    expect(statusOf(own)).toBe("cancelled");
  });

  it("pushes but writes no line for a sitting without a thread", async () => {
    const fake = world([sitting({ conversationId: null })]);
    const result = await cancel(fake);
    expect(result.messageId).toBeNull();
    expect(fake.tables.messages).toEqual([]);
    expect(pushes(fake)).toHaveLength(1);
  });
});

describe("cancelSitting: under way", () => {
  it("refuses a sitting the client has checked in for, and changes nothing", async () => {
    const fake = world([sitting({ clientArrived: 1 })]);
    await expect(cancel(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "The client has checked in, so this sitting cannot be cancelled. Undo Arrived first if that was a mistake.",
    });
    expect(m.close).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
    expect(statusOf(fake)).toBe("confirmed");
  });
});

describe("cancelSitting: Stripe is looked at before anything is written", () => {
  const request = (o: Record<string, unknown> = {}) => ({
    id: 40,
    appointmentId: 1,
    status: "pending",
    stripeCheckoutSessionId: "cs_1",
    ...o,
  });

  it("refuses while a payment link has been paid, before closing anything", async () => {
    m.stripe.checkout.sessions.retrieve.mockResolvedValue({
      status: "complete",
      payment_status: "paid",
    });
    const fake = world([sitting()], { payment_requests: [request()] });
    await expect(cancel(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "A card payment for this sitting is going through. Wait a minute and refresh before cancelling.",
    });
    expect(m.close).not.toHaveBeenCalled();
    expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(statusOf(fake)).toBe("confirmed");
  });

  it.each([
    ["processing", undefined],
    ["requires_capture", undefined],
    ["succeeded", "not recorded"],
  ])("refuses while the stored balance payment is %s", async (status, _why) => {
    m.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_bal",
      status,
    });
    const fake = world([sitting({ openBalancePaymentId: "pi_bal" })]);
    await expect(cancel(fake)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.close).not.toHaveBeenCalled();
  });

  it("with offers on, refuses while the offered balance payment is going through, before closing anything", async () => {
    process.env.IVORY_OFFERS_ENABLED = "true";
    try {
      m.stripe.paymentIntents.retrieve.mockResolvedValue({
        id: "pi_offer",
        status: "processing",
      });
      const fake = world([sitting()], {
        offer_balance_checkouts: [
          { id: 21, bookingId: 1, activeKey: "1", paymentId: "pi_offer" },
        ],
      });
      await expect(cancel(fake)).rejects.toMatchObject({
        code: "CONFLICT",
        message:
          "A card payment for this sitting is going through. Wait a minute and refresh before cancelling.",
      });
      expect(m.close).not.toHaveBeenCalled();
      expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
      expect(statusOf(fake)).toBe("confirmed");
    } finally {
      delete process.env.IVORY_OFFERS_ENABLED;
    }
  });

  it("goes ahead when the stored balance payment was paid and recorded, or Stripe no longer has it", async () => {
    m.stripe.paymentIntents.retrieve.mockResolvedValueOnce({
      id: "pi_bal",
      status: "succeeded",
    });
    const paid = world([sitting({ openBalancePaymentId: "pi_bal" })], {
      payment_ledger: [{ id: 1, stripePaymentId: "pi_bal" }],
    });
    await cancel(paid);
    expect(statusOf(paid)).toBe("cancelled");

    m.stripe.paymentIntents.retrieve.mockRejectedValueOnce(
      Object.assign(new Error("No such payment_intent"), {
        type: "StripeInvalidRequestError",
        code: "resource_missing",
      })
    );
    const gone = world([sitting({ openBalancePaymentId: "pi_gone" })]);
    await cancel(gone);
    expect(statusOf(gone)).toBe("cancelled");
  });

  it("refuses an older balance payment found by search while it is processing", async () => {
    m.stripe.paymentIntents.search.mockImplementation(
      ({ query }: { query: string }) =>
        query.includes("bookingId")
          ? [
              {
                id: "pi_old",
                status: "processing",
                metadata: { type: "balance" },
              },
            ]
          : []
    );
    const fake = world();
    await expect(cancel(fake)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.close).not.toHaveBeenCalled();
  });

  it("refuses a link this server did not make, in a cancel's words", async () => {
    const fake = world([sitting()], {
      payment_requests: [request({ stripeCheckoutSessionId: "plink_1" })],
    });
    await expect(cancel(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        `A payment link for this sitting needs checking before it can be cancelled. Email ${SUPPORT_EMAIL}.`,
    });
    expect(m.close).not.toHaveBeenCalled();
  });

  it("says Stripe could not be reached when looking fails", async () => {
    m.stripe.checkout.sessions.retrieve.mockRejectedValue(
      Object.assign(new Error("timeout"), { type: "StripeConnectionError" })
    );
    const fake = world([sitting()], { payment_requests: [request()] });
    await expect(cancel(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "Stripe could not be reached, so nothing was cancelled. Try again in a minute.",
    });
    expect(statusOf(fake)).toBe("confirmed");
  });

  it("turns a Stripe fault or refusal while setting the status (offered balance) into calm words", async () => {
    m.update.mockImplementationOnce(() => {
      throw Object.assign(new Error("timeout"), {
        type: "StripeConnectionError",
      });
    });
    const fake = world();
    await expect(cancel(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "Stripe could not be reached, so nothing was cancelled. Try again in a minute.",
    });
    m.update.mockImplementationOnce(() => {
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "A payment is processing. Wait for confirmation before changing this sitting.",
      });
    });
    await expect(cancel(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "A card payment for this sitting is going through. Wait a minute and refresh before cancelling.",
    });
    // a database fault is not a refusal: it goes through as itself
    m.update.mockImplementationOnce(() => {
      throw new Error("Deadlock found when trying to get lock");
    });
    await expect(cancel(fake)).rejects.toThrow("Deadlock found");
    expect(statusOf(fake)).toBe("confirmed");
    expect(fake.tables.messages).toEqual([]);
  });
});

describe("cancelSitting: the deposit the client could still pay", () => {
  const deposit = (o: Record<string, unknown> = {}) => ({
    id: "pi_dep",
    status: "requires_payment_method",
    ...o,
    metadata: {
      type: "deposit",
      leadId: "30",
      appointmentIds: "1,2",
      ...((o.metadata as object) ?? {}),
    },
  });
  const pendingWorld = (found: unknown[], extra = {}) => {
    m.stripe.paymentIntents.search.mockImplementation(
      ({ query }: { query: string }) =>
        query === "metadata['leadId']:'30' AND metadata['type']:'deposit'"
          ? found
          : []
    );
    return world([sitting({ status: "pending", depositPaid: 0 })], {
      leads: [{ id: 30, artistId: "artist", conversationId: 12 }],
      ...extra,
    });
  };

  it("cancels an unpaid deposit payment that covers the sitting, after the sitting is cancelled", async () => {
    const fake = pendingWorld([
      deposit(),
      // covers other sittings only, or none: left alone
      deposit({ id: "pi_other", metadata: { appointmentIds: "2,3" } }),
      deposit({ id: "pi_none", metadata: { appointmentIds: "none" } }),
      // a session plan deposit shares the metadata key: not this lead's
      deposit({ id: "pi_plan", metadata: { type: "session_plan_deposit" } }),
      // recorded nothing: may cover it, so it is closed too
      deposit({ id: "pi_legacy", metadata: { appointmentIds: "" } }),
      deposit({ id: "pi_done", status: "canceled" }),
    ]);
    m.stripe.paymentIntents.cancel.mockImplementation(async () => {
      // the sitting is already cancelled in this transaction when Stripe is told
      expect(m.update).toHaveBeenCalled();
      return {};
    });
    await cancel(fake);
    expect(statusOf(fake)).toBe("cancelled");
    expect(m.stripe.paymentIntents.cancel.mock.calls.map(c => c[0])).toEqual([
      "pi_dep",
      "pi_legacy",
    ]);
  });

  it.each(["processing", "requires_capture"])(
    "refuses while the deposit is %s, and changes nothing",
    async status => {
      const fake = pendingWorld([deposit({ status })]);
      await expect(cancel(fake)).rejects.toMatchObject({
        code: "CONFLICT",
        message:
          "A card payment for this sitting is going through. Wait a minute and refresh before cancelling.",
      });
      expect(m.close).not.toHaveBeenCalled();
      expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
      expect(statusOf(fake)).toBe("pending");
    }
  );

  it("refuses a deposit paid but not yet recorded; goes ahead once it is recorded", async () => {
    const unrecorded = pendingWorld([deposit({ status: "succeeded" })]);
    await expect(cancel(unrecorded)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(statusOf(unrecorded)).toBe("pending");

    const recorded = pendingWorld([deposit({ status: "succeeded" })], {
      payment_ledger: [{ id: 9, stripePaymentId: "pi_dep" }],
    });
    await cancel(recorded);
    expect(statusOf(recorded)).toBe("cancelled");
    expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
  });

  it("rolls back when Stripe starts taking the deposit before it can be cancelled", async () => {
    const fake = pendingWorld([deposit()]);
    m.stripe.paymentIntents.cancel.mockRejectedValue(
      Object.assign(new Error("cannot cancel"), {
        type: "StripeInvalidRequestError",
      })
    );
    m.stripe.paymentIntents.retrieve.mockResolvedValue({
      id: "pi_dep",
      status: "processing",
    });
    await expect(cancel(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "A card payment for this sitting is going through. Wait a minute and refresh before cancelling.",
    });
    expect(statusOf(fake)).toBe("pending");
    expect(fake.tables.appointment_logs).toEqual([]);
  });

  it("does not look for a deposit once it is paid, or for a confirmed sitting", async () => {
    const paid = world([sitting({ status: "pending", depositPaid: 1 })], {
      leads: [{ id: 30, artistId: "artist", conversationId: 12 }],
    });
    await cancel(paid);
    const confirmed = world([sitting()], {
      leads: [{ id: 30, artistId: "artist", conversationId: 12 }],
    });
    await cancel(confirmed);
    expect(
      m.stripe.paymentIntents.search.mock.calls.map(c => c[0].query)
    ).toEqual(["metadata['bookingId']:'1'", "metadata['bookingId']:'1'"]);
  });
});

describe("cancelSitting and a move request at the same time", () => {
  const move = {
    id: 3,
    appointmentId: 1,
    artistId: "artist",
    clientId: "client",
    conversationId: 12,
    status: "pending",
    resolvedAt: null,
    expiresAt: "2099-01-01 00:00:00",
    termsJson: "{}",
  };
  const later = () => {
    let open!: () => void;
    const gate = new Promise<void>(resolve => (open = resolve));
    return { gate, open };
  };
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++)
      await new Promise(resolve => setTimeout(resolve, 0));
  };

  it("queues the client's answer behind a cancel already holding the artist row", async () => {
    const fake = world([sitting()], { reschedule_requests: [move] });
    const { gate, open } = later();
    // the cancel holds its locks while Stripe is slow
    m.close.mockImplementation(async () => {
      await gate;
      return 0;
    });
    const cancelling = cancel(fake);
    await until(() => m.close.mock.calls.length > 0);
    const answering = resolveReschedule(3, "client", "decline");
    await until(() => fake.locks.length >= 3);
    open();
    const [cancelled, answered] = await Promise.all([cancelling, answering]);
    expect(cancelled.movesWithdrawn).toBe(1);
    // the answer finds the request already withdrawn: no error, nothing changed twice
    expect(answered).toEqual({ status: "withdrawn" });
    expect(statusOf(fake)).toBe("cancelled");
    expect(fake.tables.reschedule_requests[0].status).toBe("withdrawn");
    // both took the artist's row first
    expect(fake.locks.filter(l => l === "users:update")).toHaveLength(2);
    expect(fake.locks[0]).toBe("users:update");
    expect(m.message).not.toHaveBeenCalled();
  });

  it("queues a cancel behind the client's answer already holding the artist row", async () => {
    const fake = world([sitting()], { reschedule_requests: [move] });
    const { gate, open } = later();
    m.message.mockImplementation(async () => {
      await gate;
    });
    const answering = resolveReschedule(3, "client", "decline");
    await until(() => m.message.mock.calls.length > 0);
    const cancelling = cancel(fake);
    await until(() => fake.locks.length >= 4);
    expect(m.close).not.toHaveBeenCalled();
    open();
    const [answered, cancelled] = await Promise.all([answering, cancelling]);
    expect(answered).toEqual({ status: "declined" });
    expect(cancelled.movesWithdrawn).toBe(0);
    expect(fake.tables.reschedule_requests[0].status).toBe("declined");
    expect(statusOf(fake)).toBe("cancelled");
  });
});

describe("cleanReason", () => {
  it("trims, folds spaces and caps the length", () => {
    expect(cleanReason("  ")).toBeNull();
    expect(cleanReason(undefined)).toBeNull();
    expect(cleanReason(" Client\n asked ")).toBe("Client asked");
    expect(cleanReason("x".repeat(200))).toHaveLength(CANCEL_REASON_MAX);
  });
});

/* A project: one finished, one past and still booked, the chosen sitting, two later ones, a cancelled
   later one, and rows of another project and another artist. Now is Mon 1 Feb 2027 in Brisbane. */
const NOW = new Date("2027-02-01T00:00:00Z");
const project = () => [
  sitting({ id: 6, status: "completed", startTime: "2027-01-10 00:00:00" }),
  sitting({ id: 9, status: "confirmed", startTime: "2027-01-20 00:00:00" }),
  sitting({ id: 1, startTime: "2027-02-04 00:00:00" }),
  sitting({ id: 7, startTime: "2027-02-18 00:00:00" }),
  sitting({ id: 8, status: "pending", startTime: "2027-02-25 00:00:00" }),
  sitting({ id: 10, status: "cancelled", startTime: "2027-03-04 00:00:00" }),
  sitting({ id: 11, sessionPlanId: 6, startTime: "2027-03-11 00:00:00" }),
  sitting({ id: 12, artistId: "other", startTime: "2027-03-18 00:00:00" }),
];
const cancelProject = (
  fake: FakeDatabase,
  o: Partial<Parameters<typeof cancelProjectSittings>[1]> = {}
) =>
  inTransaction(fake, tx =>
    cancelProjectSittings(tx, {
      sessionPlanId: 5,
      artistId: "artist",
      now: NOW,
      ...o,
    })
  );
const statuses = (fake: FakeDatabase) =>
  Object.fromEntries(fake.tables.appointments.map(a => [a.id, a.status]));

describe("cancelProjectSittings", () => {
  it("cancels the chosen sitting and the booked ones after it, never finished or past ones, and tells the client once", async () => {
    const fake = world(project());
    const result = await cancelProject(fake, { fromAppointmentId: 7 });
    expect(result.cancelled.map(c => c.appointmentId)).toEqual([7, 8]);
    expect(statuses(fake)).toEqual({
      6: "completed",
      9: "confirmed",
      1: "confirmed",
      7: "cancelled",
      8: "cancelled",
      10: "cancelled",
      11: "confirmed",
      12: "confirmed",
    });
    expect(fake.tables.messages.map(x => x.content)).toEqual([
      "2 sittings cancelled, from Thu 18 Feb.",
    ]);
    // one email for both
    expect(vi.mocked(emailCancelled).mock.lastCall![1].appointmentIds).toEqual([
      7, 8,
    ]);
    expect(pushes(fake)).toEqual([
      {
        targetUserId: "client",
        title: "Sittings cancelled",
        body: "2 of your sittings have been cancelled, from Thu 18 Feb.",
        url: "/bookings",
        data: {
          type: "appointment_cancelled",
          appointmentId: 7,
          appointmentIds: [7, 8],
          sessionPlanId: 5,
        },
      },
    ]);
    // every sitting is logged as part of the batch
    expect(
      fake.tables.appointment_logs.map(l => JSON.parse(String(l.newValue)))
    ).toEqual([
      { cancelledBy: "artist", reason: null, batch: true, sessionPlanId: 5 },
      { cancelledBy: "artist", reason: null, batch: true, sessionPlanId: 5 },
    ]);
  });

  it("closes waiting move requests on its sittings quietly and names them once in its one line", async () => {
    const waiting = (id: number, appointmentId: number) => ({
      id,
      appointmentId,
      artistId: "artist",
      clientId: "client",
      conversationId: 12,
      status: "pending",
      resolvedAt: null,
      expiresAt: "2099-01-01 00:00:00",
      termsJson: "{}",
    });
    const fake = world(project(), {
      reschedule_requests: [waiting(3, 1), waiting(4, 8)],
    });
    const result = await cancelProject(fake);
    expect(result.cancelled.map(c => c.movesWithdrawn)).toEqual([1, 0, 1]);
    expect(fake.tables.reschedule_requests.map(r => r.status)).toEqual([
      "withdrawn",
      "withdrawn",
    ]);
    expect(fake.tables.messages.map(x => x.content)).toEqual([
      "3 sittings cancelled, from Thu 4 Feb. The move requests are closed.",
    ]);
    expect(pushes(fake)).toEqual([
      expect.objectContaining({
        title: "Sittings cancelled",
        body: "3 of your sittings have been cancelled, from Thu 4 Feb. The move requests are closed.",
      }),
    ]);
  });

  it("without a sitting to start from, cancels every booked sitting from now on", async () => {
    const fake = world(project());
    const result = await cancelProject(fake);
    expect(result.cancelled.map(c => c.appointmentId)).toEqual([1, 7, 8]);
    expect(statuses(fake)[9]).toBe("confirmed");
    expect(statuses(fake)[6]).toBe("completed");
  });

  it("words a single sitting like a single cancel", async () => {
    const fake = world(project());
    await cancelProject(fake, { fromAppointmentId: 8 });
    expect(fake.tables.messages.map(x => x.content)).toEqual([
      "Half sleeve on Thu 25 Feb, 8:00 am has been cancelled.",
    ]);
  });

  it("refuses a start sitting from another project, and a project with nothing left", async () => {
    const fake = world(project());
    await expect(
      cancelProject(fake, { fromAppointmentId: 11 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      cancelProject(fake, { fromAppointmentId: 12 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      cancelProject(fake, { now: new Date("2027-06-01T00:00:00Z") })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "There are no booked sittings left to cancel in this project.",
    });
    expect(m.close).not.toHaveBeenCalled();
  });

  it("rolls the whole project back when one sitting is refused, and names it", async () => {
    m.close.mockImplementation(async (_tx: unknown, id: number) => {
      if (id === 8)
        throw new TRPCError({
          code: "CONFLICT",
          message: "A card payment for this sitting is going through.",
        });
      return 0;
    });
    const fake = world(project());
    await expect(cancelProject(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "Nothing was cancelled. Thu 25 Feb: A card payment for this sitting is going through. Wait a minute and refresh before cancelling.",
    });
    // the app shows a refusal of up to 140 characters in full
    const error = await cancelProject(fake).catch(e => e);
    expect(error.message.length).toBeLessThanOrEqual(140);
    expect(statuses(fake)).toMatchObject({
      1: "confirmed",
      7: "confirmed",
      8: "pending",
    });
    expect(fake.tables.messages).toEqual([]);
    expect(fake.tables.appointment_logs).toEqual([]);
  });
});

describe("cancelProjectSittings: every sitting looked at first", () => {
  it("refuses on the last sitting before any link of an earlier one is closed", async () => {
    m.stripe.checkout.sessions.retrieve.mockImplementation(
      async (id: string) =>
        id === "cs_8"
          ? { status: "complete", payment_status: "paid" }
          : { status: "open", payment_status: "unpaid" }
    );
    const fake = world(project(), {
      payment_requests: [1, 7, 8].map(id => ({
        id: 40 + id,
        appointmentId: id,
        status: "pending",
        stripeCheckoutSessionId: `cs_${id}`,
      })),
    });
    await expect(cancelProject(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "Nothing was cancelled. Thu 25 Feb: A card payment for this sitting is going through. Wait a minute and refresh before cancelling.",
    });
    // nothing was expired or cancelled at Stripe for sittings 1 and 7
    expect(m.close).not.toHaveBeenCalled();
    expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(statuses(fake)).toMatchObject({ 1: "confirmed", 7: "confirmed" });
    expect(fake.locks.slice(0, 2)).toEqual([
      "users:update",
      "appointments:update",
    ]);
  });

  it("leaves a sitting the client has checked in for, and cancels the rest after it", async () => {
    const rows = project().map(row =>
      row.id === 1 ? { ...row, clientArrived: 1 } : row
    );
    const fake = world(rows);
    const result = await cancelProject(fake, { fromAppointmentId: 1 });
    expect(result.cancelled.map(c => c.appointmentId)).toEqual([7, 8]);
    expect(statuses(fake)[1]).toBe("confirmed");
  });
});

describe("sittingsToCancel", () => {
  const row = (id: number, startTime: string, status = "confirmed") => ({
    id,
    startTime,
    status,
  });
  it("keeps a chosen sitting that has started, but no other past sitting", () => {
    const rows = [
      row(1, "2027-01-31 22:00:00"),
      row(2, "2027-01-31 23:00:00"),
      row(3, "2027-02-02 00:00:00"),
      row(4, "2027-02-03 00:00:00", "no-show"),
    ];
    expect(sittingsToCancel(rows, rows[1], NOW).map(r => r.id)).toEqual([2, 3]);
  });
  it("never keeps a sitting the client has checked in for", () => {
    const rows = [
      { ...row(1, "2027-01-31 23:00:00"), clientArrived: 1 },
      { ...row(2, "2027-02-02 00:00:00"), clientArrived: true },
      row(3, "2027-02-03 00:00:00"),
    ];
    expect(sittingsToCancel(rows, rows[0], NOW).map(r => r.id)).toEqual([3]);
  });
});

describe("cancelSitting with a refund", () => {
  it("names the refund in the thread, the push and the log, on the sitting's clock", async () => {
    const fake = world();
    await cancel(fake, { refund: { amountCents: 15050, currency: "aud" } });
    expect(fake.tables.messages[0].content).toBe(
      "Half sleeve on Tue 22 Dec, 10:30 pm has been cancelled and refunded A$150.50."
    );
    expect(pushes(fake)[0]).toMatchObject({
      body: "Your sitting on Tue 22 Dec, 10:30 pm has been cancelled and A$150.50 refunded.",
      data: {
        type: "appointment_cancelled",
        appointmentId: 1,
        refundCents: 15050,
      },
    });
    expect(
      JSON.parse(String(fake.tables.appointment_logs[0].newValue))
    ).toMatchObject({ refundCents: 15050, refundCurrency: "aud" });
  });

  it("writes money in its own currency and the bundled refusal in plain words", () => {
    expect(refundMoney(15000, "aud")).toBe("A$150.00");
    expect(refundMoney(15000, "nzd")).toBe("150.00 NZD");
    expect(
      cancelledRefundedLine(null, "Tue 22 Dec, 10:30 pm", {
        amountCents: 900,
        currency: "aud",
      })
    ).toBe(
      "Sitting on Tue 22 Dec, 10:30 pm has been cancelled and refunded A$9.00."
    );
    expect(bundledRefusal(3)).toBe(
      "This deposit covers 3 sittings. Cancel the rest too, or refund in Payments."
    );
  });
});
