import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  plan: undefined as { tier: string } | undefined,
  planError: null as Error | null,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist", role: "artist" } }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    artistSettings: {
      get: {
        useQuery: () => ({ data: m.settings, error: null }),
      },
    },
    billing: {
      subscriptionStatus: {
        useQuery: () => ({ data: m.plan, error: m.planError }),
      },
    },
  },
}));
import { useArtistHours } from "./useRiverData";

beforeEach(() => {
  // a Pro subscription that has lapsed: the saved tier still says Pro, with a 50% deposit
  m.settings = {
    timeZone: "Australia/Perth",
    subscriptionTier: "pro",
    depositPercentage: 50,
  };
  m.plan = { tier: "free" };
  m.planError = null;
});

describe("the artist's hours and deposit rule", () => {
  it("works the deposit out on the plan the server charges by, not the saved tier", () => {
    const { result } = renderHook(() => useArtistHours());
    expect(result.current.tier).toBe("free");
    expect(result.current.depositPct).toBe(25);
    expect(result.current.ready).toBe(true);
  });

  it("keeps the saved deposit while the subscription is live", () => {
    m.plan = { tier: "pro" };
    const { result } = renderHook(() => useArtistHours());
    expect(result.current.tier).toBe("pro");
    expect(result.current.depositPct).toBe(50);
  });

  it("waits for the plan before days are laid out, so no deposit is worked out on a guess", () => {
    m.plan = undefined;
    expect(renderHook(() => useArtistHours()).result.current.ready).toBe(false);
    // when the plan cannot be read the saved tier stands, as it did before
    m.planError = new Error("Network");
    const { result } = renderHook(() => useArtistHours());
    expect(result.current.ready).toBe(true);
    expect(result.current.tier).toBe("pro");
  });
});
