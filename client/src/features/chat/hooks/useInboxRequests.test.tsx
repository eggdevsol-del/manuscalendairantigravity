import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useInboxRequests } from "./useInboxRequests";

const mocks = vi.hoisted(() => ({
  role: "artist",
  leadsError: new Error("Could not load booking requests") as Error | null,
  leads: undefined as unknown,
  refetchLeads: vi.fn(),
  refetchConsultations: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "user", role: mocks.role } }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    funnel: {
      getLeads: {
        useQuery: () => ({
          data: mocks.leads,
          isLoading: false,
          error: mocks.leadsError,
          refetch: mocks.refetchLeads,
        }),
      },
    },
    consultations: {
      list: {
        useQuery: () => ({
          data: [],
          isLoading: false,
          error: null,
          refetch: mocks.refetchConsultations,
        }),
      },
    },
  },
}));

beforeEach(() => {
  mocks.role = "artist";
  mocks.leadsError = new Error("Could not load booking requests");
  mocks.leads = undefined;
  vi.clearAllMocks();
});

describe("inbox request recovery", () => {
  it("exposes request failures and retries both request sources", async () => {
    const hook = renderHook(() => useInboxRequests());
    expect(hook.result.current.error).toBe(mocks.leadsError);
    await hook.result.current.refetch();
    expect(mocks.refetchLeads).toHaveBeenCalledOnce();
    expect(mocks.refetchConsultations).toHaveBeenCalledOnce();
  });

  it("does not force artist-only request queries when a client retries their inbox", async () => {
    mocks.role = "client";
    const hook = renderHook(() => useInboxRequests());
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.requestItems).toEqual([]);
    await hook.result.current.refetch();
    expect(mocks.refetchLeads).not.toHaveBeenCalled();
    expect(mocks.refetchConsultations).not.toHaveBeenCalled();
  });
});

describe("inbox request rows", () => {
  it("say the kind of project in sentence case, never the stored slug", () => {
    mocks.leadsError = null;
    mocks.leads = {
      leads: [{ id: 1, clientName: "Alex Taylor", projectType: "full-day" }],
    };
    const hook = renderHook(() => useInboxRequests());
    expect(hook.result.current.requestItems[0].subject).toBe("Full day");
  });
});
