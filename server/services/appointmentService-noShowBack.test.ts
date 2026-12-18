// @vitest-environment node
import { AsyncLocalStorage } from "node:async_hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "./whereTestKit";

/* A no-show's time is free to book (busyTime). Any way back to a sitting that holds its time again
   (undone to booked, or finished after all when the client turned up late) is checked against what was
   booked in that time meanwhile, under the artist's lock, so the calendar never holds two at once. */

const m = vi.hoisted(() => ({
  fake: null as unknown as import("./whereTestKit").FakeDatabase,
  scope: null as unknown as AsyncLocalStorage<any>,
  conflict: vi.fn(),
}));
vi.mock("./core", async importOriginal => ({
  ...(await importOriginal<typeof import("./core")>()),
  getDb: async () => m.scope.getStore() ?? m.fake.db,
  withDatabaseTransaction: (work: (tx: unknown) => Promise<unknown>) =>
    m.scope.getStore()
      ? work(m.scope.getStore())
      : m.fake.transaction(tx => m.scope.run(tx, () => work(tx))),
}));
// busyTime.test.ts checks the busy-time queries themselves; here only who asks, and when
vi.mock("./busyTime", async importOriginal => ({
  ...(await importOriginal<typeof import("./busyTime")>()),
  firstBusyConflict: (...args: unknown[]) => m.conflict(...args),
}));
vi.mock("./offerBalance", () => ({ cancelOfferBalance: async () => {} }));
vi.mock("./offerRestoration", () => ({
  restoreCancelledOfferCredit: async () => {},
}));

import * as service from "./appointmentService";

m.scope = new AsyncLocalStorage();

// Tue 22 Dec 2026, 10:00 am to 1:00 pm in Brisbane, marked a no-show at 10:05
const noShow = (o: Record<string, unknown> = {}) => ({
  id: 1,
  artistId: "artist",
  clientId: "client",
  conversationId: 12,
  title: "Half sleeve",
  startTime: "2026-12-22 00:00:00",
  endTime: "2026-12-22 03:00:00",
  timeZone: "Australia/Brisbane",
  status: "no-show",
  depositPaid: 1,
  depositAmount: 200,
  ...o,
});
// the walk-in booked into the freed time, 11:00 am to 12:00 pm
const walkIn = {
  kind: "sitting",
  appointmentId: 2,
  start: new Date("2026-12-22T01:00:00Z"),
  end: new Date("2026-12-22T02:00:00Z"),
};

function world(rows = [noShow()]): FakeDatabase {
  return (m.fake = fakeDatabase(
    {
      appointments: rows,
      users: [{ id: "artist" }, { id: "client" }],
      appointment_logs: [],
      artistSettings: [],
      aftercareTemplates: [],
    },
    schema
  ));
}
const stored = () => m.fake.tables.appointments[0];

beforeEach(() => {
  world();
  m.conflict.mockReset().mockResolvedValue(null);
});

describe("updateAppointment: back from a no-show", () => {
  it.each(["completed", "confirmed", "pending"])(
    "refuses %s when its time was booked meanwhile, and changes nothing",
    async status => {
      m.conflict.mockResolvedValue(walkIn);
      await expect(
        service.updateAppointment(1, { status: status as any }, "artist")
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(stored().status).toBe("no-show");
      // judged under the artist's lock, over the sitting's own time, never against itself
      expect(m.fake.locks[0]).toBe("users:update");
      expect(m.conflict).toHaveBeenCalledWith(
        expect.anything(),
        "artist",
        new Date("2026-12-22T00:00:00Z"),
        new Date("2026-12-22T03:00:00Z"),
        expect.objectContaining({ excludeAppointmentId: 1 })
      );
      expect(m.fake.tables.appointment_logs).toEqual([]);
    }
  );

  it("lets it back when its time is still free", async () => {
    await service.updateAppointment(1, { status: "confirmed" }, "artist");
    expect(m.conflict).toHaveBeenCalledOnce();
    expect(stored().status).toBe("confirmed");
  });

  it("does not check the time for a cancel, which holds none, or for another field", async () => {
    m.conflict.mockResolvedValue(walkIn);
    await service.updateAppointment(
      1,
      { title: "Half sleeve, part 1" },
      "artist"
    );
    expect(stored().title).toBe("Half sleeve, part 1");
    await service.updateAppointment(1, { status: "cancelled" }, "artist");
    expect(stored().status).toBe("cancelled");
    expect(m.conflict).not.toHaveBeenCalled();
  });

  it("finishing a sitting that was never a no-show is not checked again", async () => {
    world([noShow({ status: "confirmed" })]);
    m.conflict.mockResolvedValue(walkIn);
    // the procedure log after it is not this test's business: only that no clash check runs first
    await service
      .updateAppointment(1, { status: "completed" }, "artist")
      .catch(() => {});
    expect(m.conflict).not.toHaveBeenCalled();
  });
});
