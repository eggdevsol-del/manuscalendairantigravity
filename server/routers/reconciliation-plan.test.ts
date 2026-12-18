// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  retrieve: vi.fn(),
  fulfil: vi.fn(),
}));
vi.mock("../services/core", () => ({
  getDb: async () => ({
    query: { sessionPlans: { findFirst: mocks.findFirst } },
  }),
}));
vi.mock("../services/stripe", () => ({
  stripe: { paymentIntents: { retrieve: mocks.retrieve } },
}));
vi.mock("../services/sessionPlanFulfillment", () => ({
  fulfillSessionPlan: mocks.fulfil,
}));

import { reconciliationRouter } from "./reconciliation";

const admin = () =>
  reconciliationRouter.createCaller({
    user: { id: "admin-1", email: "admin@example.test", role: "admin" },
    req: {},
    res: {},
  } as any);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findFirst.mockResolvedValue({ id: 7, stripeSessionId: "pi_7" });
  mocks.retrieve.mockResolvedValue({ id: "pi_7", status: "succeeded" });
});

describe("reconciliation.reconcilePlan", () => {
  it("says every session is confirmed when the paid plan is booked", async () => {
    mocks.fulfil.mockResolvedValue({ alreadyProcessed: false });
    expect(await admin().reconcilePlan({ id: 7 })).toEqual({
      confirmed: true,
      message: "Payment verified and every session confirmed.",
    });
    expect(mocks.fulfil).toHaveBeenCalledWith(
      expect.anything(),
      7,
      expect.objectContaining({ id: "pi_7" })
    );
  });

  it("says the deposit was refunded, not booked, when the time was taken first", async () => {
    mocks.fulfil.mockResolvedValue({ alreadyProcessed: false, refunded: true });
    expect(await admin().reconcilePlan({ id: 7 })).toEqual({
      confirmed: false,
      message:
        "The time could not be booked; the deposit has been refunded in full.",
    });
  });

  it("says the same on a retry of a plan already refunded", async () => {
    mocks.fulfil.mockResolvedValue({ alreadyProcessed: true, refunded: true });
    expect((await admin().reconcilePlan({ id: 7 })).confirmed).toBe(false);
  });

  it("changes nothing while the payment has not succeeded", async () => {
    mocks.retrieve.mockResolvedValue({ id: "pi_7", status: "processing" });
    expect(await admin().reconcilePlan({ id: 7 })).toEqual({
      confirmed: false,
      message: "Stripe status: processing. No booking changes made.",
    });
    expect(mocks.fulfil).not.toHaveBeenCalled();
  });

  it("is for admins only", async () => {
    await expect(
      reconciliationRouter
        .createCaller({
          user: { id: "artist-a", role: "artist" },
          req: {},
          res: {},
        } as any)
        .reconcilePlan({ id: 7 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.retrieve).not.toHaveBeenCalled();
  });
});
