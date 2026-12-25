// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  stored: undefined as Record<string, unknown> | undefined,
  upsert: vi.fn(),
  claim: vi.fn(),
  tier: "pro",
}));
vi.mock("../db", () => ({
  getArtistSettings: async () => mocks.stored,
  upsertArtistSettings: mocks.upsert,
}));
vi.mock("../services/core", () => ({ getDb: async () => null }));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: async () => mocks.tier,
}));
vi.mock("../services/geocode", () => ({ geocodeAddress: async () => null }));
vi.mock("../services/publicSlug", () => ({
  claimSlug: mocks.claim,
  retryOnDeadlock: (work: () => unknown) => work(),
}));

import { TRPCError } from "@trpc/server";
import { SettingsIssuesError } from "../../shared/settingsSchemas";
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

const day = (start: string, end: string, breaks: object[] = []) => ({
  enabled: true,
  start,
  end,
  type: "work",
  breaks,
});
const goodWeek = JSON.stringify({ monday: day("09:00", "17:00") });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tier = "pro";
  mocks.stored = {
    userId: "mika",
    workSchedule: goodWeek,
    services: JSON.stringify([{ name: "Flash", duration: 60, price: 150 }]),
  };
  mocks.upsert.mockImplementation(async (values: unknown) => values);
});

describe("artistSettings.upsert: working hours", () => {
  it("refuses a changed week with a broken day, with the issues, and saves nothing", async () => {
    const error = await refusal(
      caller().upsert({
        workSchedule: JSON.stringify({
          monday: day("09:00", "17:00", [{ start: "08:00", end: "08:30" }]),
        }),
      })
    );
    expect(error.code).toBe("BAD_REQUEST");
    expect(error.message).toBe(
      "Keep Monday’s breaks within its working hours."
    );
    expect(error.cause).toBeInstanceOf(SettingsIssuesError);
    expect((error.cause as SettingsIssuesError).issues).toMatchObject([
      { code: "break-outside", day: "monday" },
    ]);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("names every problem the change brings in, not only the first day's", async () => {
    // the message names every problem too, for screens that read only the message
    const error = await refusal(
      caller().upsert({
        workSchedule: JSON.stringify({
          monday: day("09:00", "17:00", [
            { start: "12:00", end: "13:00" },
            { start: "12:30", end: "13:30" },
          ]),
          friday: day("10:00", "18:00", [{ start: "19:00", end: "19:30" }]),
        }),
      })
    );
    expect(error.code).toBe("BAD_REQUEST");
    expect(error.message).toBe(
      "Two breaks on Monday overlap. Move one. Keep Friday’s breaks within its working hours."
    );
    expect((error.cause as SettingsIssuesError).issues).toMatchObject([
      { code: "break-overlap", day: "monday" },
      { code: "break-outside", day: "friday" },
    ]);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("carries every issue to the client in data.settingsIssues, through the real formatter", async () => {
    const error = await refusal(
      caller().upsert({
        workSchedule: JSON.stringify({
          monday: day("09:00", "17:00", [
            { start: "12:00", end: "13:00" },
            { start: "12:30", end: "13:30" },
          ]),
          friday: day("10:00", "18:00", [{ start: "19:00", end: "19:30" }]),
        }),
      })
    );
    const formatted = (artistSettingsRouter as any)._def._config.errorFormatter(
      {
        shape: {
          message: error.message,
          code: -32600,
          data: {
            code: "BAD_REQUEST",
            httpStatus: 400,
            path: "artistSettings.upsert",
            stack: "hidden",
          },
        },
        error,
        type: "mutation",
        path: "artistSettings.upsert",
        input: undefined,
        ctx: undefined,
      }
    );
    expect(formatted.data.settingsIssues).toMatchObject([
      { code: "break-overlap", day: "monday" },
      { code: "break-outside", day: "friday" },
    ]);
    expect(formatted.data).not.toHaveProperty("stack");
    expect(formatted.message).toBe(error.message);
  });

  it("saves overnight hours and every older shape", async () => {
    for (const workSchedule of [
      JSON.stringify({ friday: day("18:00", "02:00") }),
      JSON.stringify([
        {
          day: "Tuesday",
          enabled: "true",
          startTime: "9:00 AM",
          endTime: "5:00 PM",
        },
      ]),
    ])
      await caller().upsert({ workSchedule });
    expect(mocks.upsert).toHaveBeenCalledTimes(2);
  });

  it("never re-checks the week already saved, even when it is broken", async () => {
    const broken = JSON.stringify({ monday: day("09:00", "09:00") });
    mocks.stored!.workSchedule = broken;
    await caller().upsert({ workSchedule: broken, businessName: "Mika Ink" });
    // and a change elsewhere in the week keeps the old problem without adding one
    await caller().upsert({
      workSchedule: JSON.stringify({
        monday: day("09:00", "09:00"),
        tuesday: day("10:00", "18:00"),
      }),
    });
    expect(mocks.upsert).toHaveBeenCalledTimes(2);
  });
});

describe("artistSettings.upsert: services", () => {
  it("saves prices and lengths saved as text by older screens, and the book-now switch", async () => {
    await caller().upsert({
      services: JSON.stringify([
        { name: "Flash", duration: "60", price: "150", bookNow: true },
      ]),
    });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
  });

  it("refuses a negative price", async () => {
    const error = await refusal(
      caller().upsert({
        services: JSON.stringify([{ name: "Flash", duration: 60, price: -5 }]),
      })
    );
    expect(error.code).toBe("BAD_REQUEST");
    expect(error.message).toBe("Enter a price of A$0 or more for Flash.");
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("lets a list with an old broken service change another one", async () => {
    mocks.stored!.services = JSON.stringify([
      { name: "Custom", duration: 0, price: 0 },
      { name: "Flash", duration: 60, price: 150 },
    ]);
    await caller().upsert({
      services: JSON.stringify([
        { name: "Custom", duration: 0, price: 0 },
        { name: "Flash", duration: 90, price: 150 },
      ]),
    });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
  });
});

describe("artistSettings.upsert: deposit", () => {
  it("refuses a huge, negative or endless deposit amount", async () => {
    for (const depositAmount of [100001, -1, Number.POSITIVE_INFINITY]) {
      const error = await refusal(caller().upsert({ depositAmount }));
      expect(error.code, String(depositAmount)).toBe("BAD_REQUEST");
    }
    await caller().upsert({ depositAmount: 200 });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
  });

  it("takes a standard deposit from 10% to 50%, and keeps an older one until it is changed", async () => {
    mocks.stored = { ...mocks.stored, depositPercentage: 80 };
    for (const depositPercentage of [5, 9, 51, 100]) {
      const error = await refusal(caller().upsert({ depositPercentage }));
      expect(error.code, String(depositPercentage)).toBe("BAD_REQUEST");
      expect(error.message).toBe("Choose a deposit from 10% to 50%.");
    }
    expect(mocks.upsert).not.toHaveBeenCalled();
    for (const depositPercentage of [80, 10, 50])
      await caller().upsert({ depositPercentage });
    expect(mocks.upsert).toHaveBeenCalledTimes(3);
  });

  it("keeps the Free plan's fixed percentage", async () => {
    mocks.tier = "free";
    const error = await refusal(caller().upsert({ depositPercentage: 30 }));
    expect(error.code).toBe("FORBIDDEN");
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});

describe("artistSettings.upsert: the link name", () => {
  it("is claimed through its own checks before anything is saved, and never written here", async () => {
    mocks.claim.mockRejectedValue(
      new TRPCError({ code: "CONFLICT", message: "Taken" })
    );
    const error = await refusal(
      caller().upsert({ publicSlug: "rory", businessName: "Mika Ink" })
    );
    expect(error.code).toBe("CONFLICT");
    expect(mocks.upsert).not.toHaveBeenCalled();
    mocks.claim.mockResolvedValue({ publicSlug: "mika-2", changed: true });
    await caller().upsert({ publicSlug: "mika-2", businessName: "Mika Ink" });
    expect(mocks.claim).toHaveBeenLastCalledWith("mika", "mika-2");
    expect(mocks.upsert.mock.calls[0][0]).not.toHaveProperty("publicSlug");
  });
});
