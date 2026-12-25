// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  tier: "pro",
  upsert: vi.fn(),
}));
vi.mock("../services/dataImport", () => ({ processImport: async () => [] }));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: async () => m.tier,
}));
vi.mock("../db", () => ({
  getArtistSettings: async () => m.settings,
  upsertArtistSettings: m.upsert,
}));
import { dataImportRouter } from "./dataImport";

const commit = async (depositPercent: number) =>
  (
    await dataImportRouter
      .createCaller({
        user: { id: "mika", role: "artist" },
        req: {},
        res: {},
      } as any)
      .commit({
        mode: "appointments",
        rows: [{ name: "Sam" }],
        serviceMap: {},
        depositPercent,
        saveDefaultDeposit: true,
      } as any)
  ).defaultDeposit;

beforeEach(() => {
  vi.clearAllMocks();
  m.tier = "pro";
  m.settings = { depositPercentage: 30 };
});

describe("import: the standard deposit", () => {
  it.each([10, 35, 50])("saves %s%%", async pct => {
    expect(await commit(pct)).toEqual({ saved: true, percent: pct });
    expect(m.upsert).toHaveBeenCalledWith({
      userId: "mika",
      depositPercentage: pct,
    });
  });

  it.each([0, 5, 80])(
    "leaves a Pro artist's own at 30%% when the import uses %s%%, and says it was the range",
    async pct => {
      expect(await commit(pct)).toEqual({
        saved: false,
        percent: 30,
        reason: "range",
      });
      expect(m.upsert).not.toHaveBeenCalled();
    }
  );

  it("names the plan only for an artist whose plan fixes it", async () => {
    m.tier = "free";
    expect(await commit(40)).toEqual({
      saved: false,
      percent: 25,
      reason: "plan",
    });
    expect(m.upsert).not.toHaveBeenCalled();
  });

  it("keeps a percentage saved before the range was shared", async () => {
    m.settings = { depositPercentage: 80 };
    expect(await commit(80)).toEqual({ saved: true, percent: 80 });
  });
});
