// @vitest-environment node
import { AsyncLocalStorage } from "node:async_hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../drizzle/schema";
import { fakeDatabase, type FakeDatabase } from "./whereTestKit";

/* A sitting that moves is reminded again at its new time: updateAppointment puts reminderSent back to
   0 whenever the start really changes (the reminder job sends only while it is 0). */

const m = vi.hoisted(() => ({
  fake: null as unknown as import("./whereTestKit").FakeDatabase,
  scope: null as unknown as AsyncLocalStorage<any>,
}));
vi.mock("./core", async importOriginal => ({
  ...(await importOriginal<typeof import("./core")>()),
  getDb: async () => m.scope.getStore() ?? m.fake.db,
  withDatabaseTransaction: (work: (tx: unknown) => Promise<unknown>) =>
    m.scope.getStore()
      ? work(m.scope.getStore())
      : m.fake.transaction(tx => m.scope.run(tx, () => work(tx))),
}));
// the time is free; busyTime.test.ts checks the busy-time queries themselves
vi.mock("./busyTime", async importOriginal => ({
  ...(await importOriginal<typeof import("./busyTime")>()),
  firstBusyConflict: async () => null,
}));
vi.mock("./offerBalance", () => ({ cancelOfferBalance: async () => {} }));
vi.mock("./offerRestoration", () => ({
  restoreCancelledOfferCredit: async () => {},
}));

import { updateAppointment } from "./appointmentService";

m.scope = new AsyncLocalStorage();

const sitting = (o: Record<string, unknown> = {}) => ({
  id: 5,
  artistId: "artist",
  clientId: "client",
  conversationId: 12,
  title: "Half sleeve",
  startTime: "2027-01-05 00:00:00",
  endTime: "2027-01-05 03:00:00",
  timeZone: "Australia/Brisbane",
  status: "confirmed",
  reminderSent: 1,
  ...o,
});

function world(rows = [sitting()]): FakeDatabase {
  return (m.fake = fakeDatabase(
    {
      appointments: rows,
      users: [{ id: "artist" }, { id: "client" }],
      appointment_logs: [],
      artistSettings: [],
    },
    schema
  ));
}
const stored = () => m.fake.tables.appointments[0];

beforeEach(() => {
  world();
});

describe("updateAppointment and the reminder flag", () => {
  it("puts reminderSent back to 0 when the start moves", async () => {
    await updateAppointment(
      5,
      {
        startTime: "2027-01-12T00:00:00.000Z",
        endTime: "2027-01-12T03:00:00.000Z",
      },
      "artist"
    );
    expect(stored()).toMatchObject({
      startTime: "2027-01-12 00:00:00",
      reminderSent: 0,
    });
  });

  it("clears a balance link's retry wait, which was for the old time", async () => {
    world([
      sitting({
        reminderSent: 0,
        balanceReminderRetryAt: "2027-01-04 22:00:00",
      }),
    ]);
    await updateAppointment(
      5,
      {
        startTime: "2027-01-12T00:00:00.000Z",
        endTime: "2027-01-12T03:00:00.000Z",
      },
      "artist"
    );
    expect(stored()).toMatchObject({
      reminderSent: 0,
      balanceReminderRetryAt: null,
    });
  });

  it("keeps it when only the end changes, or the same start is sent again", async () => {
    await updateAppointment(
      5,
      { endTime: "2027-01-05T04:00:00.000Z" },
      "artist"
    );
    expect(stored().reminderSent).toBe(1);
    await updateAppointment(
      5,
      { startTime: "2027-01-05T00:00:00.000Z" },
      "artist"
    );
    expect(stored().reminderSent).toBe(1);
  });

  it("keeps it for a change that is not a time", async () => {
    await updateAppointment(5, { title: "Full sleeve" }, "artist");
    expect(stored()).toMatchObject({ title: "Full sleeve", reminderSent: 1 });
  });

  it("does not let a caller's own reminderSent win over a moved start", async () => {
    await updateAppointment(
      5,
      {
        startTime: "2027-01-06T00:00:00.000Z",
        endTime: "2027-01-06T03:00:00.000Z",
        reminderSent: 1,
      } as any,
      "artist"
    );
    expect(stored().reminderSent).toBe(0);
  });
});
