import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const mocks = vi.hoisted(() => ({
  user: { id: "qa-artist", role: "artist" } as any,
  queries: {} as Record<string, { data?: unknown; isLoading?: boolean }>,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: mocks.user, logout: vi.fn() }),
}));
vi.mock("@/lib/version", () => ({ APP_VERSION: "settings-test" }));
vi.mock("@/lib/pwa", () => ({ forceUpdate: vi.fn() }));
vi.mock("@/_core/contexts/UIDebugContext", () => ({
  useUIDebug: () => ({ showDebugLabels: false }),
}));
vi.mock("@/components/tooltip-tour/TourHelp", () => ({ TourHelp: () => null }));
// every query answers from mocks.queries by its path, and is empty until a test fills it in
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return () => ({
            data: undefined,
            isLoading: false,
            isFetched: true,
            isError: false,
            refetch: vi.fn(),
            ...mocks.queries[name],
          });
        if (key === "useMutation")
          return () => ({
            mutate: vi.fn(),
            mutateAsync: vi.fn(),
            reset: vi.fn(),
            isPending: false,
          });
        if (key === "useUtils") return () => node([]);
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});
import Settings from "./Settings";

function mount(path: string) {
  const location = memoryLocation({ path });
  const tree = () => (
    <Router hook={location.hook} searchHook={location.searchHook}>
      <Settings />
    </Router>
  );
  const view = render(tree());
  return { ...view, again: () => view.rerender(tree()) };
}

describe("Settings: the deposit card", () => {
  let scroll: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    mocks.user = { id: "qa-artist", role: "artist" };
    mocks.queries = {
      "artistSettings.get": {
        data: { depositPercentage: 30, subscriptionTier: "pro" },
      },
      // the plan comes from the payment provider, so it is the last to arrive
      "billing.subscriptionStatus": { data: undefined, isLoading: true },
    };
  });

  it("a link to show=deposit brings the card into view once its bar is drawn", () => {
    const view = mount("/settings?show=deposit");
    expect(screen.getByText("Loading your deposit")).toBeVisible();
    expect(scroll).not.toHaveBeenCalled();
    mocks.queries["billing.subscriptionStatus"] = { data: { tier: "pro" } };
    view.again();
    const card = screen.getByRole("region", { name: "Deposit" });
    expect(screen.getByRole("slider", { name: "Deposit" })).toHaveAttribute(
      "aria-valuenow",
      "30"
    );
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(card);
  });

  it("waits for the person to be known before there is a card to show", () => {
    mocks.user = null;
    mocks.queries["billing.subscriptionStatus"] = { data: { tier: "pro" } };
    const view = mount("/settings?show=deposit");
    expect(screen.queryByRole("region", { name: "Deposit" })).toBeNull();
    expect(scroll).not.toHaveBeenCalled();
    mocks.user = { id: "qa-artist", role: "artist" };
    view.again();
    expect(screen.getByRole("slider", { name: "Deposit" })).toBeVisible();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("opens at the top without the link", () => {
    mocks.queries["billing.subscriptionStatus"] = { data: { tier: "pro" } };
    mount("/settings");
    expect(screen.getByRole("slider", { name: "Deposit" })).toBeVisible();
    expect(scroll).not.toHaveBeenCalled();
  });
});
