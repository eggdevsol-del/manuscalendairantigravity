import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  lead: null as Record<string, unknown> | null,
  openQuote: vi.fn(),
  confirm: vi.fn(),
  notEmailed: false,
  emailOff: false,
  quotes: undefined as unknown,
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
    artistSettings: {
      get: {
        useQuery: () => ({
          data: { timeZone: "Australia/Perth" },
          isLoading: false,
        }),
      },
    },
    sessionPlans: {
      getByConversation: {
        useQuery: (_input: unknown, options: { enabled: boolean }) => ({
          data: options.enabled ? m.quotes : undefined,
        }),
      },
      clientNotEmailed: {
        useQuery: (_input: unknown, options: { enabled: boolean }) => ({
          data: options.enabled ? { notEmailed: m.notEmailed, emailOff: m.emailOff } : undefined,
        }),
      },
    },
    appointments: {
      confirmDeposit: {
        useMutation: () => ({
          mutate: m.confirm,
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
  m.confirm.mockClear();
  m.notEmailed = false;
  m.emailOff = false;
  m.quotes = undefined;
});

describe("a booking request", () => {
  it("opens the Quote sheet for the request", () => {
    m.lead = lead();
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Write a quote" }));
    expect(m.openQuote).toHaveBeenCalledWith({ leadId: 12 });
  });

  it("says until when a sent quote holds its dates, on the artist's clock", () => {
    m.lead = lead({ status: "proposal_sent" });
    m.quotes = [
      // 10 am in Perth
      { id: 5, status: "pending", expiresAt: "2099-01-08T02:00:00.000Z" },
      { id: 4, status: "withdrawn", expiresAt: null },
    ];
    mount();
    expect(screen.getByText("quote sent")).toBeTruthy();
    expect(screen.queryByText(/proposal/i)).toBeNull();
    expect(
      screen.getByText(/Its dates are held until .*8 Jan.*10:00 am\./)
    ).toBeTruthy();
    expect(screen.queryByText(/holds no dates|stay free/)).toBeNull();
  });

  it("promises nothing about dates before the quote is read, or once it has run out", () => {
    m.lead = lead({ status: "proposal_sent" });
    mount();
    expect(screen.getByText("A quote is with your client.")).toBeTruthy();
    m.quotes = [{ id: 5, status: "lapsed", expiresAt: "2020-01-08T02:00:00Z" }];
    mount();
    expect(screen.getByText(/its dates are free again/)).toBeTruthy();
  });

  it.each([
    ["declined", "Your client declined your quote."],
    ["withdrawn", "You withdrew your quote."],
    ["accepted", "Your client accepted your quote."],
  ])("says how the newest quote ended when it was %s", (status, words) => {
    m.lead = lead({ status: "proposal_sent" });
    m.quotes = [
      // the client's own booking, never paid: not a quote
      { id: 7, status: "withdrawn", expiresAt: null, source: "booknow" },
      { id: 6, status, expiresAt: null, source: "quote" },
      { id: 5, status: "lapsed", expiresAt: null, source: "quote" },
    ];
    mount();
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText(/is with your client/)).toBeNull();
  });

  it("says a sent quote holds no dates when it holds none", () => {
    m.lead = lead({ status: "proposal_sent" });
    m.quotes = [{ id: 5, status: "pending", expiresAt: null }];
    mount();
    expect(screen.getByText(/It holds no dates/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Send another quote" })
    ).toBeTruthy();
  });

  it("asks the artist to check a deposit the client says they paid, then marks it paid", () => {
    m.lead = lead({
      status: "deposit_pending",
      depositMethod: "bank_transfer",
      depositAmount: 20000,
      depositVerifiedAt: null,
    });
    mount();
    expect(
      screen.getByText(/says they paid\s+A?\$200\.00\s+by bank transfer/)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark deposit paid" }));
    expect(m.confirm).not.toHaveBeenCalled();
    const buttons = screen.getAllByRole("button", {
      name: "Mark deposit paid",
      hidden: true,
    });
    fireEvent.click(buttons[buttons.length - 1]);
    expect(m.confirm).toHaveBeenCalledWith({ conversationId: 21 });
  });

  it("does not offer to mark a card deposit held for review as paid", () => {
    m.lead = lead({ status: "deposit_pending", depositMethod: "stripe" });
    mount();
    expect(
      screen.queryByRole("button", { name: "Mark deposit paid" })
    ).toBeNull();
  });

  it("says when an answer to a request nobody has claimed went out with no email", () => {
    m.notEmailed = true;
    m.lead = lead({ clientId: null });
    mount();
    expect(screen.getByText("Rory Bennett was not emailed")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(
      "we could not email them about it"
    );
  });

  it("does not blame the client's address when Tattoi cannot send email", () => {
    m.notEmailed = m.emailOff = true;
    m.lead = lead({ clientId: null });
    mount();
    const words = screen.getByRole("status").textContent;
    expect(words).toContain("Tattoi can’t send email right now.");
    expect(words).not.toContain("in a day");
  });

  it("says nothing about email once the client has an account", () => {
    m.notEmailed = true;
    m.lead = lead();
    mount();
    expect(screen.queryByText(/was not emailed/)).toBeNull();
  });

  it("offers no quote when the request has no conversation", () => {
    m.lead = lead({ conversationId: null });
    mount();
    expect(screen.queryByRole("button", { name: "Write a quote" })).toBeNull();
    expect(screen.getByText(/so a quote\s+cannot reach them/)).toBeTruthy();
  });
});
