import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ArtistSetupContext } from "@/features/onboarding/ArtistSetupContext";

const mocks = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  mutate: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "qa-artist", role: "artist" } }),
}));
vi.mock("@/components/tooltip-tour/TourHelp", () => ({ TourHelp: () => null }));
vi.mock("@/components/ui/overlays/sheet-shell", () => ({
  SheetShell: ({ isOpen, title, children }: any) =>
    isOpen ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    artistSettings: {
      get: {
        useQuery: () => ({
          data: mocks.settings,
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        }),
      },
      upsert: {
        useMutation: () => ({
          mutate: mocks.mutate,
          reset: vi.fn(),
          isPending: false,
        }),
      },
    },
    useUtils: () => ({
      artistSettings: { invalidate: vi.fn() },
      feed: { invalidate: vi.fn() },
    }),
  },
}));
import WorkingHours from "./WorkingHours";

const services = JSON.stringify([
  {
    name: "Small piece",
    duration: 120,
    price: 400,
    description: "",
    sittings: 1,
    showInFunnel: true,
  },
]);

function mount(setup = false) {
  const location = memoryLocation({ path: "/work-hours" });
  const page = (
    <Router hook={location.hook} searchHook={location.searchHook}>
      <WorkingHours />
    </Router>
  );
  return render(
    setup ? (
      <ArtistSetupContext.Provider
        value={{
          step: "services",
          onSaved: vi.fn(),
          progress: <p>Finish setup</p>,
        }}
      >
        {page}
      </ArtistSetupContext.Provider>
    ) : (
      page
    )
  );
}
const depositRow = () => screen.queryByRole("link", { name: /^Deposit/ });

describe("WorkingHours: the deposit row on the Services tab", () => {
  beforeEach(() => {
    mocks.mutate.mockReset();
    mocks.settings = {
      subscriptionTier: "pro",
      depositPercentage: 35,
      services,
      workSchedule: "{}",
    };
  });

  it("shows the deposit in force and opens Settings at the deposit card", () => {
    mount();
    fireEvent.click(screen.getByRole("tab", { name: "Services" }));
    const row = depositRow();
    expect(row).toHaveAttribute("href", "/settings?show=deposit");
    expect(row).toHaveTextContent("35% of the price holds the date");
  });

  it("shows the plan's fixed deposit, as the server charges it, on a fixed plan", () => {
    mocks.settings = {
      ...mocks.settings,
      subscriptionTier: "free",
      depositPercentage: 40,
    };
    mount();
    fireEvent.click(screen.getByRole("tab", { name: "Services" }));
    expect(depositRow()).toHaveTextContent("25% of the price holds the date");
  });

  it("is left out of setup, which carries on with services alone", () => {
    mount(true);
    expect(screen.getByRole("tab", { name: "Services" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(screen.getByText("Small piece")).toBeVisible();
    expect(depositRow()).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
  });
});
