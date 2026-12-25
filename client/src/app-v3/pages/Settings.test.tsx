import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const mocks = vi.hoisted(() => ({
  user: { id: "qa-artist", role: "artist" } as any,
  queries: {} as Record<string, { data?: unknown; isLoading?: boolean }>,
  native: false,
}));
vi.mock("@/lib/platform", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  isNativeApp: () => mocks.native,
}));
// the pages behind ?section= are their own; here only that each address opens its page
vi.mock("./Notifications", () => ({
  default: () => <h1>Notifications page</h1>,
}));
vi.mock("./Forms", () => ({ default: () => <h1>Forms page</h1> }));
vi.mock("./Travel", () => ({ default: () => <h1>Travel page</h1> }));
vi.mock("./DataImport", () => ({ default: () => <h1>Import page</h1> }));
vi.mock("./Integrations", () => ({
  InstagramImport: () => <h1>Instagram page</h1>,
}));
vi.mock("./AccountControls", () => ({
  AccountRemoval: () => <h1>Your data page</h1>,
  Consultations: () => <h1>Consultations page</h1>,
}));
vi.mock("./SettingsEditors", () => ({
  AccountEditor: () => <h1>Profile page</h1>,
  BusinessEditor: () => <h1>Business page</h1>,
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
import { SUPPORT_EMAIL } from "@shared/support";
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

describe("Settings: the cancellation policy", () => {
  let scroll: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    mocks.user = { id: "qa-artist", role: "artist" };
    mocks.queries = {
      "artistSettings.get": {
        data: { depositPercentage: 30, subscriptionTier: "pro" },
      },
      "billing.subscriptionStatus": { data: undefined, isLoading: true },
      "policies.list": { data: [] },
    };
  });
  const card = () =>
    screen.getByRole("region", { name: "Cancellation policy" });

  it("a link to show=policy opens at the card, once the deposit above it is drawn", async () => {
    const view = mount("/settings?show=policy");
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(scroll).not.toHaveBeenCalled();
    mocks.queries["billing.subscriptionStatus"] = { data: { tier: "pro" } };
    view.again();
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    expect(scroll.mock.contexts[0]).toBe(card());
  });

  it("a link to a card under the booking page also waits for what is above it", async () => {
    const view = mount("/settings?show=hours");
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(scroll).not.toHaveBeenCalled();
    mocks.queries["billing.subscriptionStatus"] = { data: { tier: "pro" } };
    view.again();
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    expect(scroll.mock.contexts[0]).toBe(
      screen.getByRole("region", { name: "Hours" })
    );
  });

  it("has a chip that jumps to it", () => {
    mocks.queries["billing.subscriptionStatus"] = { data: { tier: "pro" } };
    mount("/settings");
    const chips = screen.getByRole("navigation", { name: "Jump to a card" });
    fireEvent.click(
      within(chips).getByRole("button", { name: "Cancellation policy" })
    );
    expect(scroll.mock.contexts[0]).toBe(card());
  });
});

describe("Settings: nothing is orphaned", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    mocks.native = false;
    mocks.user = { id: "qa-artist", role: "artist", name: "Mika" };
    mocks.queries = {
      "artistSettings.get": {
        data: { depositPercentage: 30, subscriptionTier: "pro" },
      },
      "billing.subscriptionStatus": {
        data: { tier: "pro", tierLabel: "Pro", subscriptionStatus: "active" },
      },
    };
  });

  it("lists every settings page the cards do not cover on the last card", () => {
    mount("/settings");
    const more = screen.getByRole("region", { name: "More settings" });
    const hrefs = within(more)
      .getAllByRole("link")
      .map(a => a.getAttribute("href"));
    for (const href of [
      "/settings?section=profile",
      "/settings?section=notifications",
      "/settings?section=business",
      "/bank-payouts",
      "/settings?section=travel",
      "/settings?section=regulation",
      "/settings?section=consultations",
      "/studio",
      "/settings?section=data-import",
      "/settings?section=instagram",
      "/settings?section=danger-zone",
      "/privacy",
      "/terms",
    ])
      expect(hrefs).toContain(href);
    expect(
      within(more).getByRole("button", { name: /Reload latest version/ })
    ).toBeVisible();
    expect(
      within(more).getByRole("button", { name: /Sign out/ })
    ).toBeVisible();
  });

  it.each(["artist", "client", "merchant"])(
    "gives a signed-in %s an address to write to for help",
    role => {
      mocks.user = { id: "qa", role, name: "Mika" };
      mount(role === "merchant" ? "/account-settings" : "/settings");
      expect(screen.getByRole("link", { name: /^Help/ })).toHaveAttribute(
        "href",
        `mailto:${SUPPORT_EMAIL}`
      );
    }
  );

  it("jumps to each card from the chips at the top", () => {
    mount("/settings");
    const chips = screen.getByRole("navigation", { name: "Jump to a card" });
    for (const name of ["Booking page", "Hours", "Services", "Reminders"])
      expect(within(chips).getByRole("button", { name })).toBeVisible();
  });

  it.each([
    ["profile", "Profile page"],
    ["notifications", "Notifications page"],
    ["business", "Business page"],
    ["regulation", "Forms page"],
    ["travel", "Travel page"],
    ["data-import", "Import page"],
    ["instagram", "Instagram page"],
    ["consultations", "Consultations page"],
    ["danger-zone", "Your data page"],
  ])("still opens ?section=%s at its own page", (section, heading) => {
    mount(`/settings?section=${section}`);
    expect(screen.getByRole("heading", { name: heading })).toBeVisible();
  });

  it.each([
    ["work-hours", "/work-hours"],
    ["studio", "/studio"],
    ["portfolio", "/artist-profile"],
    ["how-tos", "/settings"],
  ])("an old link to ?section=%s leaves nothing behind for Back to loop on", (section, to) => {
    const location = memoryLocation({
      path: `/settings?section=${section}`,
      record: true,
    });
    render(
      <Router hook={location.hook} searchHook={location.searchHook}>
        <Route path="/settings" component={Settings} />
      </Router>
    );
    expect(location.history).toEqual([to]);
  });

  it("opens the booking link page at ?section=booking-link", () => {
    mount("/settings?section=booking-link");
    expect(screen.getByRole("region", { name: "Booking page" })).toBeVisible();
  });

  it("shows no plan prices or way to buy in the native app", () => {
    mocks.native = true;
    mount("/settings");
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(
      /A\$\s?99|A\$\s?499|per month|Upgrade|Choose Pro/i
    );
    expect(screen.queryByRole("button", { name: /Choose|Switch/i })).toBeNull();
    // the plan card the "Your plan" chip jumps to still says which plan this is
    const plan = document.getElementById("settings-plan")!;
    expect(
      within(plan).getByRole("heading", { name: "Your plan" })
    ).toBeTruthy();
    expect(within(plan).getByText("Pro")).toBeTruthy();
  });
});
