// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  stored: undefined as Record<string, unknown> | undefined,
  upsert: vi.fn(),
}));
vi.mock("../db", () => ({
  getArtistSettings: async () => mocks.stored,
  upsertArtistSettings: mocks.upsert,
}));
vi.mock("../services/core", () => ({ getDb: async () => null }));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: async () => "pro",
}));
vi.mock("../services/geocode", () => ({ geocodeAddress: async () => null }));
vi.mock("../services/publicSlug", () => ({
  claimSlug: vi.fn(),
  retryOnDeadlock: (work: () => unknown) => work(),
}));

import { TRPCError } from "@trpc/server";
import { artistSettingsRouter } from "./artistSettings";

const caller = () =>
  artistSettingsRouter.createCaller({
    user: { id: "mika", role: "artist" },
    req: {},
    res: {},
  } as any);

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as TRPCError;
  }
  throw new Error("expected a refusal");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.stored = { userId: "mika", workSchedule: "{}", services: "[]" };
  mocks.upsert.mockImplementation(async (values: unknown) => values);
});

describe("artistSettings: reminders", () => {
  it("get returns the reminder settings at their defaults for an artist with no settings yet", async () => {
    mocks.stored = undefined;
    const settings = await caller().get();
    expect(settings).toMatchObject({
      sendAutomatedReminders: true,
      remindForms: 0,
      remindQuote: 0,
      remindAftercare: 0,
      reminderHour: 7,
      quoteHoldHours: null,
    });
  });

  it("get returns what is stored", async () => {
    mocks.stored = {
      userId: "mika",
      sendAutomatedReminders: 0,
      remindForms: 1,
      remindAftercare: 1,
      remindQuote: 1,
      reminderHour: 9,
      quoteHoldHours: 48,
    };
    expect(await caller().get()).toMatchObject({
      sendAutomatedReminders: 0,
      remindForms: 1,
      remindAftercare: 1,
      remindQuote: 1,
      reminderHour: 9,
      quoteHoldHours: 48,
    });
  });

  it("upsert stores the four switches as 1 or 0 and the hour as given", async () => {
    await caller().upsert({
      sendAutomatedReminders: false,
      remindForms: true,
      remindQuote: true,
      remindAftercare: false,
      reminderHour: 8,
    });
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "mika",
        sendAutomatedReminders: 0,
        remindForms: 1,
        remindQuote: 1,
        remindAftercare: 0,
        reminderHour: 8,
      })
    );
  });

  it("upsert leaves a switch alone when it is not sent", async () => {
    await caller().upsert({ remindAftercare: true });
    const saved = mocks.upsert.mock.calls[0][0];
    expect(saved).toMatchObject({ remindAftercare: 1 });
    expect(saved.remindForms).toBeUndefined();
    expect(saved.sendAutomatedReminders).toBeUndefined();
    expect(saved.reminderHour).toBeUndefined();
  });

  it("refuses an hour outside 0-23 or not whole, and saves nothing", async () => {
    for (const reminderHour of [24, -1, 7.5]) {
      const error = await refusal(caller().upsert({ reminderHour }));
      expect(error.code).toBe("BAD_REQUEST");
    }
    expect(mocks.upsert).not.toHaveBeenCalled();
    await caller().upsert({ reminderHour: 0 });
    await caller().upsert({ reminderHour: 23 });
    expect(mocks.upsert).toHaveBeenCalledTimes(2);
  });
});
