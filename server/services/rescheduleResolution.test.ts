// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as s from "../../drizzle/schema";
const m = vi.hoisted(() => ({
  request: {} as any,
  booking: {} as any,
  tx: {} as any,
  update: vi.fn(),
  message: vi.fn(),
  push: vi.fn(),
  overlap: vi.fn(),
  hours: vi.fn(),
  writes: [] as any[],
  blocks: [] as any[],
}));
vi.mock("./core", () => ({
  withDatabaseTransaction: async (fn: any) => {
    const saved = { ...m.request };
    try {
      return await fn(m.tx);
    } catch (e) {
      m.request = saved;
      throw e;
    }
  },
}));
vi.mock("./appointmentService", () => ({
  checkAppointmentOverlap: m.overlap,
  updateAppointment: m.update,
}));
vi.mock("./conversationService", () => ({ createMessage: m.message }));
vi.mock("./booking.service", () => ({
  parseWorkSchedule: () => [],
  validateAppointmentForWorkHours: m.hours,
}));
import {
  MOVE_CLOSED_NOTE,
  closePendingMoveRequests,
  proposeReschedule,
  resolveReschedule,
} from "./rescheduleApproval";
import { fakeDatabase } from "./whereTestKit";
import { alertTag } from "./alertTag";
beforeEach(() => {
  vi.clearAllMocks();
  m.writes = [];
  m.blocks = [];
  m.overlap.mockResolvedValue(false);
  m.hours.mockReturnValue({ valid: true });
  const terms = {
    oldStart: "2027-01-05T00:00:00Z",
    oldEnd: "2027-01-05T01:00:00Z",
    oldEstimateCents: 75000,
    paidCents: 20000,
    estimateCents: 100000,
    removedDiscountCents: 25000,
    itemId: 3,
    applicationId: 6,
    timeZone: "Australia/Brisbane",
  };
  m.request = {
    id: 1,
    artistId: "artist",
    clientId: "client",
    appointmentId: 4,
    conversationId: 9,
    status: "pending",
    expiresAt: "2027-01-01 00:00:00",
    startsAt: "2027-02-05 00:00:00",
    endsAt: "2027-02-05 01:00:00",
    termsJson: JSON.stringify(terms),
  };
  m.booking = {
    id: 4,
    sessionPlanId: 2,
    status: "confirmed",
    startTime: terms.oldStart,
    endTime: terms.oldEnd,
    totalExpectedAmountCents: 75000,
    totalPaidAmountCents: 20000,
  };
  m.tx = {
    query: {
      rescheduleRequests: { findFirst: async () => m.request },
      artistSettings: { findFirst: async () => ({ workSchedule: [] }) },
      paymentRequests: { findFirst: async () => null },
      offerApplications: {
        findFirst: async () => ({
          id: 6,
          status: "redeemed",
          quoteJson: JSON.stringify({
            items: [{ id: 3, estimateCents: 75000 }],
            totalEstimateCents: 75000,
            discountCents: 25000,
            amount: 25000,
          }),
        }),
      },
    },
    select: () => ({
      from: (table: any) => ({
        where: () => ({
          limit: async () => (table === s.userBlocks ? m.blocks : []),
          for: async () =>
            table === s.rescheduleRequests
              ? [m.request]
              : table === s.appointments
                ? [m.booking]
                : [],
        }),
      }),
    }),
    update: (table: any) => ({
      set: (value: any) => ({
        where: async () => {
          m.writes.push({ table, value });
          if (table === s.rescheduleRequests) Object.assign(m.request, value);
        },
      }),
    }),
    insert: () => ({ values: m.push }),
  };
});
it("client acceptance changes the existing sitting and preserves credited payments", async () => {
  expect(await resolveReschedule(1, "client", "accept")).toEqual({
    status: "accepted",
  });
  expect(m.update).toHaveBeenCalledWith(
    4,
    expect.objectContaining({
      totalExpectedAmountCents: 100000,
      totalPaidAmountCents: 20000,
      remainingBalanceCents: 80000,
      startTime: "2027-02-05T00:00:00.000Z",
    }),
    "client"
  );
  expect(m.writes.some(w => w.table === s.sessionPlans)).toBe(true);
  expect(m.writes.some(w => w.table === s.offerApplications)).toBe(true);
  expect(JSON.parse(m.push.mock.calls[0][0].payloadJson).targetUserId).toBe(
    "artist"
  );
});
it("names the sitting, so updates about two sittings in one chat never replace each other", async () => {
  await resolveReschedule(1, "client", "accept");
  Object.assign(m.request, { status: "pending", id: 2, appointmentId: 5 });
  await resolveReschedule(2, "client", "decline");
  const alerts = m.push.mock.calls.map(c => JSON.parse(c[0].payloadJson));
  expect(alerts.map(a => a.data)).toEqual([
    { appointmentId: 4, conversationId: 9 },
    { appointmentId: 5, conversationId: 9 },
  ]);
  expect(new Set(alerts.map(alertTag)).size).toBe(2);
});
it("an answer past a block moves the sitting and writes the line, with no alert", async () => {
  m.blocks = [{ blockerId: "artist" }];
  expect(await resolveReschedule(1, "client", "accept")).toEqual({
    status: "accepted",
  });
  expect(m.update).toHaveBeenCalledOnce();
  expect(m.message).toHaveBeenCalledOnce();
  expect(m.push).not.toHaveBeenCalled();
});
it("rejects acceptance from the artist or unrelated account", async () => {
  await expect(resolveReschedule(1, "artist", "accept")).rejects.toThrow();
  await expect(resolveReschedule(1, "other", "accept")).rejects.toThrow();
  expect(m.update).not.toHaveBeenCalled();
});
it("decline and expiry keep the original sitting unchanged", async () => {
  await resolveReschedule(1, "client", "decline");
  expect(m.update).not.toHaveBeenCalled();
  m.request.status = "pending";
  m.request.expiresAt = "2020-01-01 00:00:00";
  expect(await resolveReschedule(1, "client", "accept")).toEqual({
    status: "expired",
  });
  expect(m.update).not.toHaveBeenCalled();
});
it("repeated acceptance has no second price increase or notification", async () => {
  await resolveReschedule(1, "client", "accept");
  await resolveReschedule(1, "client", "accept");
  expect(m.update).toHaveBeenCalledOnce();
  expect(m.push).toHaveBeenCalledOnce();
});
it("rejects changed payments and unavailable dates", async () => {
  m.booking.totalPaidAmountCents = 30000;
  await expect(resolveReschedule(1, "client", "accept")).rejects.toThrow(
    "payments changed"
  );
  m.booking.totalPaidAmountCents = 20000;
  m.overlap.mockResolvedValue(true);
  await expect(resolveReschedule(1, "client", "accept")).rejects.toThrow(
    "no longer available"
  );
  expect(m.update).not.toHaveBeenCalled();
});

/* lane b3-client-ask: who answers depends on who asked; the artist's proposals work as before. */
it("treats a request with no initiator, or the artist's, exactly as before", async () => {
  for (const initiator of [undefined, "artist"]) {
    m.request.status = "pending";
    m.request.initiator = initiator;
    vi.clearAllMocks();
    await expect(resolveReschedule(1, "client", "withdraw")).rejects.toThrow();
    await expect(resolveReschedule(1, "artist", "decline")).rejects.toThrow();
    expect(await resolveReschedule(1, "client", "decline")).toEqual({
      status: "declined",
    });
    expect(m.message).toHaveBeenCalledWith(
      expect.objectContaining({
        content:
          "Reschedule request closed. The original booking remains unchanged.",
      })
    );
    m.request.status = "pending";
    expect(await resolveReschedule(1, "artist", "withdraw")).toEqual({
      status: "withdrawn",
    });
  }
  expect(m.update).not.toHaveBeenCalled();
});
it("lets the artist answer and the client withdraw a client's ask, not the other way round", async () => {
  m.request.initiator = "client";
  await expect(resolveReschedule(1, "client", "accept")).rejects.toThrow();
  await expect(resolveReschedule(1, "client", "decline")).rejects.toThrow();
  await expect(resolveReschedule(1, "artist", "withdraw")).rejects.toThrow();
  expect(m.update).not.toHaveBeenCalled();
  expect(m.request.status).toBe("pending");
});

describe("proposeReschedule while a request waits", () => {
  const pendingOf = (initiator?: string) => ({
    id: 7,
    appointmentId: 4,
    status: "pending",
    initiator,
    expiresAt: "2099-01-01 00:00:00",
    termsJson: JSON.stringify({ other: true }),
  });
  const propose = (pending: object[]) =>
    proposeReschedule(
      {
        query: { sessionPlanItems: { findFirst: async () => ({ id: 3 }) } },
        select: () => ({
          from: () => ({
            where: async () => pending,
            innerJoin: () => ({ where: () => ({ limit: async () => [] }) }),
          }),
        }),
        insert: () => ({ values: m.push }),
      },
      {
        id: 4,
        artistId: "artist",
        clientId: "client",
        conversationId: 9,
        timeZone: "Australia/Brisbane",
        sessionIndex: 1,
        startTime: "2099-01-05T00:00:00Z",
        endTime: "2099-01-05T01:00:00Z",
        totalExpectedAmountCents: 75000,
        totalPaidAmountCents: 20000,
      },
      {
        id: 6,
        originalJson: JSON.stringify({
          items: [{ id: 3, estimateCents: 100000 }],
        }),
        quoteJson: JSON.stringify({
          items: [{ id: 3, estimateCents: 75000 }],
        }),
      },
      { kind: "discount", name: "January" },
      new Date("2099-02-05T00:00:00Z"),
      new Date("2099-02-05T01:00:00Z"),
      true
    );

  it("tells the artist to answer a client's ask, which they cannot withdraw", async () => {
    await expect(propose([pendingOf("client")])).rejects.toThrow(
      "Your client has asked to move this sitting. Agree or decline that first."
    );
    expect(m.push).not.toHaveBeenCalled();
    expect(m.message).not.toHaveBeenCalled();
  });

  it("still asks the artist to withdraw their own proposal first", async () => {
    for (const initiator of [undefined, "artist"])
      await expect(propose([pendingOf(initiator)])).rejects.toThrow(
        "A reschedule request is already awaiting the client. Withdraw it before sending another."
      );
  });
});

describe("closePendingMoveRequests", () => {
  const request = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    appointmentId: 4,
    artistId: "artist",
    clientId: "client",
    conversationId: 9,
    status: "pending",
    initiator: "client",
    startsAt: "2099-02-05 00:00:00",
    endsAt: "2099-02-05 01:00:00",
    expiresAt: "2099-01-01 00:00:00",
    termsJson: "{}",
    ...over,
  });
  const world = (rows: object[]) =>
    fakeDatabase(
      {
        reschedule_requests: rows,
        messages: [],
        conversations: [{ id: 9 }],
        notification_outbox: [],
        user_blocks: [],
      },
      s
    );

  it("withdraws the live requests and says so once, to the other person", async () => {
    const db = world([
      request(1),
      request(2, { initiator: "artist" }),
      request(3, { expiresAt: "2020-01-01 00:00:00" }),
      request(4, { status: "declined" }),
      request(5, { appointmentId: 99 }),
    ]);
    expect(await closePendingMoveRequests(db.db, 4, "artist")).toBe(2);
    const status = Object.fromEntries(
      db.tables.reschedule_requests.map(r => [r.id, r.status])
    );
    expect(status).toEqual({
      1: "withdrawn",
      2: "withdrawn",
      3: "expired",
      4: "declined",
      5: "pending",
    });
    expect(db.tables.messages).toHaveLength(1);
    expect(db.tables.messages[0]).toMatchObject({
      conversationId: 9,
      senderId: "artist",
      messageType: "system",
      content: `${MOVE_CLOSED_NOTE}.`,
    });
    expect(JSON.parse(db.tables.messages[0].metadata)).toMatchObject({
      type: "reschedule_update",
      requestIds: [1, 2],
      status: "withdrawn",
    });
    const pushes = db.tables.notification_outbox.map(r =>
      JSON.parse(r.payloadJson)
    );
    expect(pushes).toEqual([
      expect.objectContaining({ targetUserId: "client", url: "/chat/9" }),
    ]);
    // a second call finds nothing open and says nothing
    expect(await closePendingMoveRequests(db.db, 4, "artist")).toBe(0);
    expect(db.tables.messages).toHaveLength(1);
    expect(db.tables.notification_outbox).toHaveLength(1);
  });

  it("uses the caller's words and tells the artist when the client's side closes it", async () => {
    const db = world([request(1)]);
    await closePendingMoveRequests(
      db.db,
      4,
      "client",
      "The sitting was cancelled, so the move request is closed"
    );
    expect(db.tables.messages[0].content).toBe(
      "The sitting was cancelled, so the move request is closed."
    );
    expect(
      JSON.parse(db.tables.notification_outbox[0].payloadJson).targetUserId
    ).toBe("artist");
  });

  it("says nothing when only run-out requests were open", async () => {
    const db = world([request(1, { expiresAt: "2020-01-01 00:00:00" })]);
    expect(await closePendingMoveRequests(db.db, 4, "artist")).toBe(0);
    expect(db.tables.reschedule_requests[0].status).toBe("expired");
    expect(db.tables.messages).toHaveLength(0);
    expect(db.tables.notification_outbox).toHaveLength(0);
  });
});
