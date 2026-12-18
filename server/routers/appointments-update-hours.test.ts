// @vitest-environment node
import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "../services/whereTestKit";
const m = vi.hoisted(() => ({
  update: vi.fn(),
  close: vi.fn(),
  /** When set, the database the guarded writes read and lock; otherwise the one sitting below. */
  fake: null as FakeDatabase | null,
  scope: null as unknown as AsyncLocalStorage<any>,
}));
const writer = () => m.scope.getStore() ?? m.fake!.db;
vi.mock("../db", () => ({
  getAppointment: async (id: number) =>
    m.fake
      ? m.fake.tables.appointments.find(a => a.id === id)
      : {
          id: 5,
          artistId: "artist",
          clientId: "client",
          timeZone: "Australia/Brisbane",
          startTime: "2026-11-09T23:00:00.000Z",
          endTime: "2026-11-10T01:00:00.000Z",
        },
  getArtistSettings: async () => ({
    timeZone: "Australia/Brisbane",
    workSchedule: JSON.stringify({
      tuesday: { enabled: true, start: "09:00", end: "17:00", type: "work" },
    }),
  }),
  checkAppointmentOverlap: async () => false,
  updateAppointment: async (id: number, updates: object, by: string) => {
    const result = await m.update(id, updates, by);
    if (m.fake)
      await writer()
        .update(schema.appointments)
        .set(updates)
        .where(eq(schema.appointments.id, id));
    return result;
  },
  logAppointmentAction: async (log: object) => {
    if (m.fake) await writer().insert(schema.appointmentLogs).values(log);
  },
}));
// withDatabaseTransaction runs on the fake database, and legacy calls join it as getDb() does for real.
vi.mock("../services/core", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/core")>()),
  withDatabaseTransaction: (work: (tx: unknown) => Promise<unknown>) =>
    m.fake!.transaction(tx => m.scope.run(tx, () => work(tx))),
}));
vi.mock("../services/paymentRequestClose", () => ({
  closeOpenPaymentLinks: m.close,
  isStripeError: () => false,
}));
// The cancel looks at Stripe before writing; here nothing is open there.
vi.mock("../services/stripe", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/stripe")>()),
  stripe: {
    checkout: { sessions: { retrieve: vi.fn() } },
    paymentIntents: {
      retrieve: vi.fn(),
      cancel: vi.fn(),
      search: () => (async function* () {})(),
    },
  },
}));
m.scope = new AsyncLocalStorage();
import { appointmentsRouter } from "./appointments";
import { outsideHoursFromError } from "../../shared/businessHours";
const caller = (id = "artist") =>
  appointmentsRouter.createCaller({
    user: { id, role: id === "artist" ? "artist" : "client" },
    req: {},
    res: {},
  } as any);
beforeEach(() => {
  m.update.mockReset().mockResolvedValue({ success: true });
  m.close.mockReset().mockResolvedValue(0);
  m.fake = null;
});
afterEach(() => vi.useRealTimers());

// The edit sheet sends instants. Re-reading them as wall-clock time in the appointment's zone moved them
// by the server's own offset, so the guard judged, and refused, a time the artist never chose.
it("judges and stores the instant the client sent, whatever zone the server runs in", async () => {
  const zone = process.env.TZ;
  try {
    for (const tz of ["UTC", "America/New_York", "Australia/Brisbane"]) {
      process.env.TZ = tz;
      m.update.mockClear();
      // Tuesday 9:00–11:00 am in Brisbane: inside hours.
      await caller().update({
        id: 5,
        startTime: "2026-11-16T23:00:00.000Z",
        endTime: "2026-11-17T01:00:00.000Z",
      });
      expect(m.update.mock.calls[0][1]).toMatchObject({
        startTime: "2026-11-16T23:00:00.000Z",
        endTime: "2026-11-17T01:00:00.000Z",
      });
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
it("refuses a move outside hours under the key of the instants the client sent", async () => {
  const input = {
    id: 5,
    startTime: "2026-11-17T06:00:00.000Z",
    endTime: "2026-11-17T08:00:00.000Z",
  };
  const key = `${input.startTime}/${input.endTime}`;
  const error = await caller()
    .update(input)
    .catch(e => e);
  expect(outsideHoursFromError(error)).toMatchObject([
    { key, minutesAfter: 60 },
  ]);
  expect(m.update).not.toHaveBeenCalled();
  await caller().update({ ...input, confirmedOutsideHours: [key] });
  expect(m.update).toHaveBeenCalledOnce();
});
it("still reads a time without an offset as wall-clock time in the appointment's zone", async () => {
  await caller().update({
    id: 5,
    startTime: "2026-11-17T09:00",
    endTime: "2026-11-17T11:00",
  });
  expect(m.update.mock.calls[0][1]).toMatchObject({
    startTime: "2026-11-16T23:00:00.000Z",
    endTime: "2026-11-17T01:00:00.000Z",
  });
});

/* One cancel path, status guards and Arrived, on a fake database with real row locks. */
const row = (o: Record<string, unknown> = {}) => ({
  id: 5,
  artistId: "artist",
  clientId: "client",
  conversationId: 12,
  title: "Half sleeve",
  timeZone: "Australia/Brisbane",
  // Tue 10 Nov 2026, 9:00 to 11:00 am in Brisbane; still Mon 9 Nov in UTC
  startTime: "2026-11-09 23:00:00",
  endTime: "2026-11-10 01:00:00",
  status: "confirmed",
  depositAmount: 20000,
  depositPaid: 1,
  clientArrived: 0,
  actualStartTime: null,
  sessionPlanId: 7,
  ...o,
});
const use = (appointments: Record<string, unknown>[]) =>
  (m.fake = fakeDatabase(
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
    },
    schema
  ));
const at = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
};
const stored = (id = 5) => m.fake!.tables.appointments.find(a => a.id === id)!;

describe("appointments.update status guards", () => {
  it("refuses a cancel through update: Cancel sitting is the one path", async () => {
    use([row()]);
    await expect(
      caller().update({ id: 5, status: "cancelled" })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Use Cancel sitting.",
    });
    expect(m.update).not.toHaveBeenCalled();
    expect(stored().status).toBe("confirmed");
  });

  it("never takes the deposit flag from update, alone or with a status", async () => {
    use([row({ status: "pending", depositPaid: 0 })]);
    // two calls (flag, then confirm) would confirm with no deposit taken and its payment still open
    await expect(
      caller().update({ id: 5, depositPaid: 1 })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Record the deposit with Take payment.",
    });
    await expect(
      caller().update({ id: 5, depositPaid: true, status: "confirmed" })
    ).rejects.toMatchObject({
      message: "Record the deposit with Take payment.",
    });
    expect(m.update).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ depositPaid: 0, status: "pending" });
  });

  it("still confirms a pending sitting, as the bank-transfer confirm in the thread does", async () => {
    use([row({ status: "pending", depositPaid: 0 })]);
    await caller().update({ id: 5, status: "confirmed" });
    expect(stored()).toMatchObject({ status: "confirmed", depositPaid: 0 });
  });

  it("does not bring a cancelled sitting back", async () => {
    use([row({ status: "cancelled" })]);
    await expect(
      caller().update({ id: 5, status: "confirmed" })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "This sitting is cancelled. Book a new sitting instead.",
    });
  });

  it("leaves other status changes as they were, and judges them on the locked row", async () => {
    use([row()]);
    await caller().update({ id: 5, status: "completed" });
    expect(stored().status).toBe("completed");
    expect(m.fake!.locks.slice(0, 2)).toEqual([
      "users:update",
      "appointments:update",
    ]);
    // an unchanged status is no change
    await caller().update({ id: 5, status: "completed", title: "Sleeve" });
    expect(m.update).toHaveBeenCalledTimes(2);
  });
});

describe("appointments.update Arrived", () => {
  it("refuses the day before, on the sitting's own clock", async () => {
    use([row()]);
    // 11 pm Mon 9 Nov in Brisbane, an hour before the sitting's day starts there
    at("2026-11-09T13:00:00Z");
    await expect(
      caller().update({ id: 5, clientArrived: 1 })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "You can check in on the day of your sitting.",
    });
    await expect(
      caller("client").update({ id: 5, clientArrived: true })
    ).rejects.toMatchObject({
      message: "You can check in on the day of your sitting.",
    });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("allows it on the sitting's day although UTC is still the day before, and sets the time once", async () => {
    use([row()]);
    // 8:50 am Tue 10 Nov in Brisbane = 10:50 pm Mon 9 Nov UTC
    at("2026-11-09T22:50:00Z");
    await caller().update({
      id: 5,
      clientArrived: 1,
      status: "confirmed",
      actualStartTime: "2026-11-09T23:00:00.000Z",
    });
    expect(m.update.mock.calls[0][1]).toMatchObject({
      clientArrived: 1,
      actualStartTime: "2026-11-09T22:50:00.000Z",
    });
    expect(stored().actualStartTime).toBe("2026-11-09T22:50:00.000Z");
    // a second tap, by either person, keeps the first arrival time
    at("2026-11-09T23:20:00Z");
    await caller("client").update({ id: 5, clientArrived: 1 });
    expect(m.update.mock.calls[1][1]).not.toHaveProperty("actualStartTime");
    expect(stored().actualStartTime).toBe("2026-11-09T22:50:00.000Z");
  });

  it("refuses a sitting that is not booked", async () => {
    use([
      row({ status: "cancelled" }),
      row({ id: 6, status: "pending", depositPaid: 0 }),
    ]);
    at("2026-11-09T22:50:00Z");
    await expect(
      caller("client").update({ id: 5, clientArrived: 1 })
    ).rejects.toMatchObject({
      message: "Only a booked sitting can be checked in.",
    });
    await expect(
      caller().update({ id: 6, clientArrived: 1 })
    ).rejects.toMatchObject({
      message: "Only a booked sitting can be checked in.",
    });
    // the artist confirming it in the same tap checks the client in, as the arrival prompts do
    await caller().update({ id: 6, clientArrived: 1, status: "confirmed" });
    expect(stored(6)).toMatchObject({ status: "confirmed", clientArrived: 1 });
  });

  it("Undo clears the arrival time only while it is fresh", async () => {
    use([
      row({ clientArrived: 1, actualStartTime: "2026-11-09 22:50:00" }),
      row({ id: 6, clientArrived: 1, actualStartTime: "2026-11-09 22:30:00" }),
    ]);
    at("2026-11-09T22:55:00Z");
    await caller().update({ id: 5, clientArrived: 0 });
    expect(m.update.mock.calls[0][1]).toEqual({
      clientArrived: 0,
      actualStartTime: null,
    });
    await caller().update({ id: 6, clientArrived: 0 });
    expect(m.update.mock.calls[1][1]).toEqual({ clientArrived: 0 });
    expect(stored(6).actualStartTime).toBe("2026-11-09 22:30:00");
  });
});

describe("appointments.cancelSession", () => {
  it("cancels through the guarded path and says the client was told", async () => {
    use([row()]);
    const result = await caller().cancelSession({
      appointmentId: 5,
      reason: "Artist unwell",
    });
    expect(result).toMatchObject({
      success: true,
      cancelledCount: 1,
      notified: true,
    });
    expect(stored().status).toBe("cancelled");
    expect(m.fake!.tables.messages.map(x => x.content)).toEqual([
      "Half sleeve on Tue 10 Nov, 9:00 am has been cancelled.",
    ]);
    await expect(
      caller().cancelSession({ appointmentId: 5 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This sitting is already cancelled.",
    });
  });

  it("refuses a reason over 120 characters and a client", async () => {
    use([row()]);
    await expect(
      caller().cancelSession({ appointmentId: 5, reason: "x".repeat(121) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller("client").cancelSession({ appointmentId: 5 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(stored().status).toBe("confirmed");
  });
});

describe("appointments.cancelProjectSessions", () => {
  const plan = () => [
    row({ id: 1, status: "completed", startTime: "2026-10-01 00:00:00" }),
    row({ id: 2, startTime: "2026-10-20 00:00:00" }),
    row({ id: 3, startTime: "2026-11-20 00:00:00" }),
    row({ id: 4, status: "pending", startTime: "2026-12-04 00:00:00" }),
    row({ id: 5, startTime: "2026-12-18 00:00:00" }),
  ];
  it("never touches finished or past sittings", async () => {
    use(plan());
    at("2026-11-01T00:00:00Z");
    const result = await caller().cancelProjectSessions({ sessionPlanId: 7 });
    expect(result).toMatchObject({
      cancelledCount: 3,
      appointmentIds: [3, 4, 5],
    });
    expect(m.fake!.tables.appointments.map(a => a.status)).toEqual([
      "completed",
      "confirmed",
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
    expect(m.fake!.tables.messages.map(x => x.content)).toEqual([
      "3 sittings cancelled, from Fri 20 Nov.",
    ]);
    expect(m.fake!.tables.notification_outbox).toHaveLength(1);
  });

  it("starts from the sitting the artist chose", async () => {
    use(plan());
    at("2026-11-01T00:00:00Z");
    const result = await caller().cancelProjectSessions({
      sessionPlanId: 7,
      fromAppointmentId: 4,
    });
    expect(result.appointmentIds).toEqual([4, 5]);
    expect(stored(3).status).toBe("confirmed");
  });

  it("leaves a sitting the client has checked in for", async () => {
    use(
      plan().map(r =>
        r.id === 3
          ? { ...r, clientArrived: 1, startTime: "2026-11-01 00:00:00" }
          : r
      )
    );
    at("2026-11-01T01:00:00Z");
    const result = await caller().cancelProjectSessions({
      sessionPlanId: 7,
      fromAppointmentId: 3,
    });
    expect(result.appointmentIds).toEqual([4, 5]);
    expect(stored(3).status).toBe("confirmed");
    await expect(
      caller().cancelSession({ appointmentId: 3 })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses when nothing is left to cancel", async () => {
    use(plan());
    at("2027-01-01T00:00:00Z");
    await expect(
      caller().cancelProjectSessions({ sessionPlanId: 7 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
