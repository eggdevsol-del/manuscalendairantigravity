// @vitest-environment node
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
  stripe: {
    checkout: { sessions: { retrieve: vi.fn(), expire: vi.fn() } },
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
vi.mock("./paymentRequestClose", () => ({
  closeOpenPaymentLinks: m.close,
  isStripeError: (error: unknown) =>
    typeof (error as { type?: unknown } | null)?.type === "string" &&
    String((error as { type: string }).type).startsWith("Stripe"),
}));
// updateAppointment joins the caller's transaction, as getDb() does for real, and applies today's
// no-show rule: only the deposit counts as earned.
vi.mock("../db", () => ({
  getAppointment: async (id: number) => {
    const [row] = await m.scope
      .getStore()
      .select()
      .from(schema.appointments)
      .where(eq(schema.appointments.id, id))
      .limit(1);
    return row;
  },
  logAppointmentAction: async () => {},
  updateAppointment: async (id: number, updates: object, by: string) => {
    m.update(id, updates, by);
    const tx = m.scope.getStore();
    await tx
      .update(schema.appointments)
      .set(updates)
      .where(eq(schema.appointments.id, id));
    const [row] = await tx
      .select()
      .from(schema.appointments)
      .where(eq(schema.appointments.id, id))
      .limit(1);
    return row;
  },
}));

import {
  markNoShow,
  NO_SHOW_LINK_UNKNOWN,
  NO_SHOW_PAYMENT_BUSY,
  NO_SHOW_TOO_SOON,
  NO_SHOW_UNDER_WAY,
} from "./noShow";
import { noShowKept, noShowLine } from "../../shared/noShowWords";
import { firstBusyConflict } from "./busyTime";

m.scope = new AsyncLocalStorage();

// Tue 22 Dec 2026, 10:00 am to 1:00 pm in Brisbane
const START = "2026-12-22 00:00:00";
const END = "2026-12-22 03:00:00";
const DURING = new Date("2026-12-22T00:40:00Z");
const BEFORE = new Date("2026-12-21T23:50:00Z");

const sitting = (o: Record<string, unknown> = {}) => ({
  id: 1,
  artistId: "artist",
  clientId: "client",
  conversationId: 12,
  title: "Half sleeve",
  startTime: START,
  endTime: END,
  timeZone: "Australia/Brisbane",
  status: "confirmed",
  depositPaid: 1,
  depositAmount: 200,
  totalPaidAmountCents: 20000,
  clientArrived: 0,
  ...o,
});

const move = (o: Record<string, unknown> = {}) => ({
  id: 3,
  appointmentId: 1,
  artistId: "artist",
  clientId: "client",
  conversationId: 12,
  status: "pending",
  initiator: "client",
  startsAt: "2026-12-29 00:00:00",
  endsAt: "2026-12-29 03:00:00",
  expiresAt: "2099-01-01 00:00:00",
  termsJson: "{}",
  resolvedAt: null,
  ...o,
});

function world(
  appointments: Record<string, unknown>[] = [sitting()],
  extra: Record<string, Record<string, unknown>[]> = {}
) {
  return fakeDatabase(
    {
      appointments,
      users: [{ id: "artist" }, { id: "client" }],
      payment_requests: [],
      payment_ledger: [],
      offer_balance_checkouts: [],
      client_offers: [],
      reschedule_requests: [],
      messages: [],
      conversations: [{ id: 12, lastMessageAt: null }],
      notification_outbox: [],
      user_blocks: [],
      ...extra,
    },
    schema
  );
}

const mark = (
  fake: FakeDatabase,
  o: Partial<Parameters<typeof markNoShow>[1]> = {}
) =>
  fake.transaction(tx =>
    m.scope.run(tx, () =>
      markNoShow(tx, {
        appointmentId: 1,
        artistId: "artist",
        now: DURING,
        ...o,
      })
    )
  );

const statusOf = (fake: FakeDatabase, id = 1) =>
  fake.tables.appointments.find(a => a.id === id)?.status;
const pushes = (fake: FakeDatabase) =>
  fake.tables.notification_outbox.map(r => JSON.parse(String(r.payloadJson)));

beforeEach(() => {
  m.close.mockReset().mockResolvedValue(0);
  m.update.mockReset();
  m.stripe.checkout.sessions.retrieve
    .mockReset()
    .mockResolvedValue({ status: "open", payment_status: "unpaid" });
  m.stripe.checkout.sessions.expire.mockReset().mockResolvedValue({});
  m.stripe.paymentIntents.retrieve
    .mockReset()
    .mockImplementation(async (id: string) => ({
      id,
      status: "requires_payment_method",
    }));
  m.stripe.paymentIntents.cancel.mockReset().mockResolvedValue({});
  m.stripe.paymentIntents.search.mockReset().mockReturnValue([]);
  delete process.env.IVORY_OFFERS_ENABLED;
});

describe("markNoShow", () => {
  it("marks a started sitting, closes its payment links and tells nobody by default", async () => {
    m.close.mockResolvedValue(1);
    const fake = world();
    const result = await mark(fake);
    // the artist's row first, as every booking writer locks, then the sitting
    expect(fake.locks.slice(0, 2)).toEqual([
      "users:update",
      "appointments:update",
    ]);
    expect(m.close).toHaveBeenCalledWith(expect.anything(), 1);
    expect(m.update).toHaveBeenCalledWith(1, { status: "no-show" }, "artist");
    expect(statusOf(fake)).toBe("no-show");
    expect(result).toMatchObject({
      changed: true,
      linksClosed: 1,
      movesClosed: 0,
      messageId: null,
      pushed: false,
    });
    expect(fake.tables.messages).toEqual([]);
    expect(fake.tables.notification_outbox).toEqual([]);
  });

  it("closes the links before the status changes, so nothing is left to pay", async () => {
    const order: string[] = [];
    m.close.mockImplementation(async () => {
      order.push("close");
      return 0;
    });
    m.update.mockImplementation(() => order.push("status"));
    await mark(world());
    expect(order).toEqual(["close", "status"]);
  });

  it("refuses before the sitting has started, and changes nothing", async () => {
    const fake = world();
    await expect(mark(fake, { now: BEFORE })).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: NO_SHOW_TOO_SOON,
    });
    expect(m.close).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
    expect(statusOf(fake)).toBe("confirmed");
  });

  it("allows it from the booked start itself", async () => {
    const fake = world();
    await mark(fake, { now: new Date("2026-12-22T00:00:00Z") });
    expect(statusOf(fake)).toBe("no-show");
  });

  it.each([
    [
      "completed",
      "This sitting is finished, so it cannot be marked as a no-show.",
    ],
    [
      "cancelled",
      "This sitting is cancelled, so it cannot be marked as a no-show.",
    ],
    [
      "pending",
      "Only a booked sitting can be marked as a no-show. This one is still waiting for its deposit.",
    ],
  ])("refuses a %s sitting calmly", async (status, message) => {
    const fake = world([sitting({ status })]);
    await expect(mark(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message,
    });
    expect(m.close).not.toHaveBeenCalled();
    expect(statusOf(fake)).toBe(status);
  });

  it("refuses a client who has checked in", async () => {
    const fake = world([sitting({ clientArrived: 1 })]);
    await expect(mark(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message: NO_SHOW_UNDER_WAY,
    });
    expect(statusOf(fake)).toBe("confirmed");
  });

  it("refuses another artist's sitting and a missing one", async () => {
    const fake = world();
    await expect(mark(fake, { artistId: "other" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(mark(fake, { appointmentId: 99 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(statusOf(fake)).toBe("confirmed");
  });

  it("sends the thread line and one push only when the artist asks", async () => {
    const fake = world();
    const result = await mark(fake, { tellClient: true });
    expect(result).toMatchObject({ pushed: true });
    expect(result.messageId).toEqual(expect.any(Number));
    expect(fake.tables.messages).toHaveLength(1);
    expect(fake.tables.messages[0]).toMatchObject({
      conversationId: 12,
      senderId: "artist",
      messageType: "system",
      content: "Marked as a no-show, deposit kept.",
    });
    expect(pushes(fake)).toEqual([
      {
        targetUserId: "client",
        title: "Marked as a no-show",
        body: "Your sitting on Tue 22 Dec, 10:00 am was marked as a no-show, and the deposit is kept.",
        url: "/chat/12",
        data: {
          type: "appointment_no_show",
          appointmentId: 1,
          conversationId: 12,
        },
      },
    ]);
  });

  it("does not speak of a deposit when none was paid", async () => {
    const fake = world([sitting({ depositPaid: 0, totalPaidAmountCents: 0 })]);
    await mark(fake, { tellClient: true });
    expect(fake.tables.messages[0].content).toBe("Marked as a no-show.");
    expect(pushes(fake)[0].body).not.toContain("deposit");
  });

  it("says the amount paid is kept, not only the deposit, when more than the deposit was paid", async () => {
    // A$600 paid in full by card on a A$200 deposit: nothing is refunded, so the client is not led to
    // expect the rest back
    const fake = world([sitting({ totalPaidAmountCents: 60000 })]);
    await mark(fake, { tellClient: true });
    expect(fake.tables.messages[0].content).toBe(
      "Marked as a no-show. The amount paid is kept."
    );
    expect(pushes(fake)[0].body).toBe(
      "Your sitting on Tue 22 Dec, 10:00 am was marked as a no-show, and the amount paid is kept."
    );
  });

  it("reads what was paid the way payments do: a deposit flag with no total is the deposit", async () => {
    expect(noShowKept(20000, 20000)).toBe("deposit");
    expect(noShowKept(15000, 20000)).toBe("deposit");
    expect(noShowKept(20001, 20000)).toBe("paid");
    expect(noShowKept(5000, 0)).toBe("paid");
    expect(noShowKept(0, 20000)).toBe("nothing");
    const fake = world([sitting({ totalPaidAmountCents: 0, depositPaid: 1 })]);
    await mark(fake, { tellClient: true });
    expect(fake.tables.messages[0].content).toBe(noShowLine("deposit"));
  });

  it("tells nobody for a personal reminder, or when the two are blocked", async () => {
    const own = world([sitting({ clientId: "artist" })]);
    expect(await mark(own, { tellClient: true })).toMatchObject({
      messageId: null,
      pushed: false,
    });
    expect(own.tables.messages).toEqual([]);

    const blocked = world([sitting()], {
      user_blocks: [{ blockerId: "client", blockedId: "artist" }],
    });
    const result = await mark(blocked, { tellClient: true });
    expect(result.pushed).toBe(false);
    expect(blocked.tables.notification_outbox).toEqual([]);
    expect(statusOf(blocked)).toBe("no-show");
  });

  it("closes a move request still waiting on the sitting, so its held time is free, and tells nobody by default", async () => {
    const fake = world([sitting()], {
      reschedule_requests: [move(), move({ id: 4, appointmentId: 2 })],
    });
    const result = await mark(fake);
    expect(result.movesClosed).toBe(1);
    expect(fake.tables.reschedule_requests.map(r => r.status)).toEqual([
      "withdrawn",
      "pending",
    ]);
    // the artist left Tell off: the client hears nothing at all, the closed request included
    expect(result).toMatchObject({ messageId: null, pushed: false });
    expect(fake.tables.messages).toEqual([]);
    expect(fake.tables.notification_outbox).toEqual([]);
  });

  it("names the closed move request in the one line it sends when the artist asks", async () => {
    const fake = world([sitting()], { reschedule_requests: [move()] });
    const result = await mark(fake, { tellClient: true });
    expect(result.movesClosed).toBe(1);
    expect(fake.tables.reschedule_requests[0].status).toBe("withdrawn");
    expect(fake.tables.messages.map(x => x.content)).toEqual([
      "Marked as a no-show, deposit kept. The move request is closed.",
    ]);
    expect(pushes(fake)).toEqual([
      expect.objectContaining({
        targetUserId: "client",
        title: "Marked as a no-show",
        body: "Your sitting on Tue 22 Dec, 10:00 am was marked as a no-show, and the deposit is kept. The move request is closed.",
      }),
    ]);
  });

  it("hands a sitting already marked back unchanged: a retry sends nothing twice", async () => {
    const fake = world();
    await mark(fake, { tellClient: true });
    m.close.mockClear();
    m.update.mockClear();
    const again = await mark(fake, { tellClient: true });
    expect(again).toMatchObject({ changed: false, pushed: false });
    expect(again.appointment).toMatchObject({ id: 1, status: "no-show" });
    expect(m.close).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
    expect(fake.tables.messages).toHaveLength(1);
    expect(fake.tables.notification_outbox).toHaveLength(1);
  });

  it("refuses calmly when Stripe cannot be reached, and when a payment is going through", async () => {
    m.close.mockRejectedValueOnce(
      Object.assign(new Error("timeout"), { type: "StripeConnectionError" })
    );
    const fake = world();
    await expect(mark(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "Stripe could not be reached, so nothing was changed. Try again in a minute.",
    });
    m.close.mockRejectedValueOnce(
      new TRPCError({
        code: "CONFLICT",
        message:
          "A card payment for this sitting is going through. Wait a minute, refresh and check before recording cash.",
      })
    );
    // a no-show's words, not the cash recorder's
    await expect(mark(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message: NO_SHOW_PAYMENT_BUSY,
    });
    expect(m.update).not.toHaveBeenCalled();
    expect(statusOf(fake)).toBe("confirmed");
  });

  it("lets two taps at once mark it once: the second waits for the lock and finds it marked", async () => {
    const fake = world();
    let open!: () => void;
    const gate = new Promise<void>(resolve => (open = resolve));
    m.close.mockImplementationOnce(async () => {
      await gate;
      return 0;
    });
    const first = mark(fake, { tellClient: true });
    const second = mark(fake, { tellClient: true });
    for (let i = 0; i < 50 && !m.close.mock.calls.length; i++)
      await new Promise(resolve => setTimeout(resolve, 0));
    open();
    const results = await Promise.all([first, second]);
    expect(results.map(r => r.changed).sort()).toEqual([false, true]);
    expect(m.update).toHaveBeenCalledTimes(1);
    expect(fake.tables.messages).toHaveLength(1);
    expect(fake.tables.notification_outbox).toHaveLength(1);
  });
});

describe("markNoShow and the ways a client could still pay", () => {
  const link = (o: Record<string, unknown> = {}) => ({
    id: 9,
    appointmentId: 1,
    status: "pending",
    stripeCheckoutSessionId: "cs_link",
    ...o,
  });

  it("looks before it writes: a balance payment going through refuses before any link is closed at Stripe", async () => {
    // the client is paying the morning reminder's balance link while a /pay/ link is also out
    const fake = world([sitting({ openBalancePaymentId: "pi_balance" })], {
      payment_requests: [link()],
    });
    m.stripe.paymentIntents.retrieve.mockImplementation(async (id: string) => ({
      id,
      status: id === "pi_balance" ? "processing" : "requires_payment_method",
    }));
    await expect(mark(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message: NO_SHOW_PAYMENT_BUSY,
    });
    // nothing was written to Stripe, so the /pay/ link is still payable and still tracked
    expect(m.close).not.toHaveBeenCalled();
    expect(m.stripe.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(fake.tables.payment_requests[0].status).toBe("pending");
    expect(statusOf(fake)).toBe("confirmed");
  });

  it("refuses a paid /pay/ link not yet recorded, and one this server did not make, before writing", async () => {
    const paid = world([sitting()], { payment_requests: [link()] });
    m.stripe.checkout.sessions.retrieve.mockResolvedValueOnce({
      status: "complete",
      payment_status: "paid",
    });
    await expect(mark(paid)).rejects.toMatchObject({
      message: NO_SHOW_PAYMENT_BUSY,
    });
    const odd = world([sitting()], {
      payment_requests: [link({ stripeCheckoutSessionId: "odd_123" })],
    });
    await expect(mark(odd)).rejects.toMatchObject({
      code: "CONFLICT",
      message: NO_SHOW_LINK_UNKNOWN,
    });
    expect(m.close).not.toHaveBeenCalled();
  });

  it("with offers on, cancels the offered balance payment the client still holds open", async () => {
    process.env.IVORY_OFFERS_ENABLED = "true";
    const fake = world([sitting()], {
      offer_balance_checkouts: [
        {
          id: 21,
          bookingId: 1,
          activeKey: "1",
          paymentId: "pi_offer",
          offerId: null,
          requestId: null,
          status: "reserved",
        },
      ],
    });
    const order: string[] = [];
    m.close.mockImplementation(async () => {
      order.push("links");
      return 0;
    });
    m.stripe.paymentIntents.cancel.mockImplementation(async (id: string) => {
      order.push(`cancel ${id}`);
      return {};
    });
    m.update.mockImplementation(() => order.push("status"));
    await mark(fake);
    expect(order).toEqual(["links", "cancel pi_offer", "status"]);
    expect(fake.tables.offer_balance_checkouts[0]).toMatchObject({
      status: "cancelled",
      activeKey: null,
    });
    expect(statusOf(fake)).toBe("no-show");
  });

  it("with offers on, refuses while the offered balance payment is going through, before any link is closed", async () => {
    process.env.IVORY_OFFERS_ENABLED = "true";
    const fake = world([sitting()], {
      offer_balance_checkouts: [
        {
          id: 21,
          bookingId: 1,
          activeKey: "1",
          paymentId: "pi_offer",
          offerId: null,
          requestId: null,
          status: "reserved",
        },
      ],
    });
    m.stripe.paymentIntents.retrieve.mockImplementation(async (id: string) => ({
      id,
      status: "processing",
    }));
    await expect(mark(fake)).rejects.toMatchObject({
      code: "CONFLICT",
      message: NO_SHOW_PAYMENT_BUSY,
    });
    expect(m.close).not.toHaveBeenCalled();
    expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(fake.tables.offer_balance_checkouts[0].activeKey).toBe("1");
    expect(statusOf(fake)).toBe("confirmed");
  });
});

describe("the rest of a no-show's time", () => {
  it("can be booked by a walk-in once it is marked; before that it is taken", async () => {
    const fake = world();
    const walkIn = [
      new Date("2026-12-22T01:30:00Z"),
      new Date("2026-12-22T02:30:00Z"),
    ] as const;
    const clash = () =>
      firstBusyConflict(fake.db, "artist", ...walkIn, {
        kinds: ["sitting", "hold"],
        now: DURING,
      });
    expect(await clash()).toMatchObject({ kind: "sitting", appointmentId: 1 });
    await mark(fake);
    expect(await clash()).toBeNull();
    // history still counts it when asked
    expect(
      await firstBusyConflict(fake.db, "artist", ...walkIn, {
        kinds: ["sitting"],
        now: DURING,
        freeNoShows: false,
      })
    ).toMatchObject({ appointmentId: 1 });
  });
});
