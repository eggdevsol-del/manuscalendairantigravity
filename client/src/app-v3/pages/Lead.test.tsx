import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  lead: null as Record<string, unknown> | null,
  openQuote: vi.fn(),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    funnel: {
      getLead: {
        useQuery: () => ({
          data: m.lead,
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        }),
      },
      updateLeadStatus: {
        useMutation: () => ({
          mutate: vi.fn(),
          mutateAsync: vi.fn(),
          isPending: false,
          error: null,
        }),
      },
    },
    useUtils: () => ({
      funnel: { getLeads: { invalidate: vi.fn() } },
      dashboard: { invalidate: vi.fn() },
    }),
  },
}));
vi.mock("../data/useSavedDays", () => ({
  useSavedDays: () => ({ get: () => null }),
}));
vi.mock("../flow/quote", () => ({
  openQuote: m.openQuote,
  QuoteSheetHost: () => null,
}));
vi.mock("@/_core/contexts/UIDebugContext", () => ({
  useUIDebug: () => ({ showDebugLabels: false }),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist-1", role: "artist" } }),
}));
import Lead from "./Lead";

const lead = (patch: Record<string, unknown> = {}) => ({
  id: 12,
  clientName: "Rory Bennett",
  clientEmail: "rory@example.com",
  clientPhone: null,
  conversationId: 21,
  clientId: "rory",
  status: "new",
  projectType: "tattoo",
  projectDescription: "A peony",
  stylePreferences: [],
  referenceImages: [],
  bodyPlacementImages: [],
  ...patch,
});
function mount() {
  const location = memoryLocation({ path: "/lead/12" });
  render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <Route path="/lead/:id" component={Lead} />
    </Router>
  );
}
beforeEach(() => {
  m.openQuote.mockClear();
});

describe("a booking request", () => {
  it("opens the Quote sheet for the request", () => {
    m.lead = lead();
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Write a quote" }));
    expect(m.openQuote).toHaveBeenCalledWith({ leadId: 12 });
  });

  it("says a sent quote holds no dates", () => {
    m.lead = lead({ status: "proposal_sent" });
    mount();
    expect(screen.getByText(/It holds no dates/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Send another quote" })
    ).toBeTruthy();
  });

  it("offers no quote when the request has no conversation", () => {
    m.lead = lead({ conversationId: null });
    mount();
    expect(screen.queryByRole("button", { name: "Write a quote" })).toBeNull();
    expect(screen.getByText(/so a quote\s+cannot reach them/)).toBeTruthy();
  });
});
