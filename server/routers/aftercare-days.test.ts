import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  appointment: null as Record<string, unknown> | null,
}));
vi.mock("../db", () => ({
  getDb: async () => ({
    query: {
      appointments: { findFirst: async () => m.appointment },
      aftercareTemplates: {
        findFirst: async () => ({ id: 1, totalDays: 28, phases: [] }),
      },
    },
  }),
}));

import { aftercareRouter } from "./aftercare";
import { healingDay } from "../services/reminderJobs";

const ctx = (id: string) =>
  ({ user: { id, role: "client" }, req: {}, res: {} }) as any;

describe("aftercare.getForBooking's day count", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads completedAt as UTC, so it matches the check-in push on any server", async () => {
    // finished 23:30 UTC, 9:30 am Fri 11 Dec in Brisbane (the studio's default clock); 22 and a half
    // hours later it is 8 am Sat 12 Dec there, so day 2, on a server in Auckland too
    const zone = process.env.TZ;
    process.env.TZ = "Pacific/Auckland";
    vi.setSystemTime(new Date("2026-12-11T22:00:00Z"));
    m.appointment = {
      id: 501,
      clientId: "sam",
      artistId: "kai",
      status: "completed",
      completedAt: "2026-12-10 23:30:00",
      aftercareTemplateId: 1,
    };
    const plan = await aftercareRouter
      .createCaller(ctx("sam"))
      .getForBooking({ appointmentId: 501 });
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
    expect(plan?.daysSince).toBe(2);
    expect(plan?.daysSince).toBe(
      healingDay(new Date(), new Date("2026-12-10T23:30:00Z"), undefined)
    );
  });
});
