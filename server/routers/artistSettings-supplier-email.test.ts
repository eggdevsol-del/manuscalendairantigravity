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

import { artistSettingsRouter } from "./artistSettings";

const caller = (role = "artist") =>
  artistSettingsRouter.createCaller({
    user: { id: "mika", role },
    req: {},
    res: {},
  } as any);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.stored = { userId: "mika", workSchedule: "{}", services: "[]" };
  mocks.upsert.mockImplementation(async (values: unknown) => values);
});

describe("artistSettings: emailing paid orders to suppliers", () => {
  it("is off for an artist with no settings yet", async () => {
    mocks.stored = undefined;
    expect(await caller().get()).toMatchObject({ emailSupplierOrders: 0 });
  });

  it("saves 1 and 0", async () => {
    await caller().upsert({ emailSupplierOrders: 1 });
    expect(mocks.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId: "mika", emailSupplierOrders: 1 })
    );
    await caller().upsert({ emailSupplierOrders: 0 });
    expect(mocks.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ emailSupplierOrders: 0 })
    );
  });

  it("leaves the switch alone when another setting saves", async () => {
    await caller().upsert({ remindForms: true });
    expect(mocks.upsert.mock.calls[0][0].emailSupplierOrders).toBeUndefined();
  });

  it("takes only 0 or 1, and only from the artist", async () => {
    for (const value of [2, -1, 0.5])
      await expect(
        caller().upsert({ emailSupplierOrders: value })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller("client").upsert({ emailSupplierOrders: 1 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});
