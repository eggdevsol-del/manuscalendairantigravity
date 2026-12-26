import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  push: {} as Record<string, unknown>,
  practice: null as unknown,
  chats: [] as unknown[],
  home: false,
}));
vi.mock("@/hooks/useWebPush", () => ({ useWebPush: () => m.push }));
vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => m.practice,
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/lib/webAlerts", async original => ({
  ...(await original<typeof import("@/lib/webAlerts")>()),
  needsHomeScreen: () => m.home,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    conversations: {
      list: {
        useQuery: (_: unknown, options: { enabled: boolean }) => ({
          data: options.enabled ? m.chats : undefined,
        }),
      },
    },
  },
}));
import { alertsChoice, rememberAlerts } from "@/lib/webAlerts";
import { AlertsNotice, SupplierAlertsCard } from "./AlertsPrompt";

const subscribe = vi.fn();
const later = () => act(async () => void vi.advanceTimersByTime(10_000));
const notice = async (role = "client") => {
  render(<AlertsNotice userId="u" role={role} />);
  await later();
};
const offered = () => screen.queryByRole("region", { name: "Notifications" });
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  window.history.replaceState(null, "", "/home");
  m.practice = null;
  m.home = false;
  m.chats = [{ id: 1 }];
  m.push = {
    status: "default",
    checked: true,
    subscription: null,
    needsTap: false,
    isSubscribing: false,
    subscribe,
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("the notice for artists and clients", () => {
  it("is offered once, and asks the browser only on a tap", async () => {
    await notice();
    expect(offered()).toBeTruthy();
    expect(subscribe).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(subscribe).toHaveBeenCalledTimes(1);
    cleanup();
    await notice();
    expect(offered()).toBeNull();
  });

  it("waits until there is a conversation to hear about", async () => {
    m.chats = [];
    await notice();
    expect(offered()).toBeNull();
  });

  it("shows on the home page only, and not in practice", async () => {
    window.history.replaceState(null, "", "/chat/4");
    await notice();
    expect(offered()).toBeNull();
    cleanup();
    window.history.replaceState(null, "", "/home");
    m.practice = {};
    await notice();
    expect(offered()).toBeNull();
  });

  it("stays away while they are on, blocked or not possible here", async () => {
    for (const push of [
      { status: "granted", subscription: {} },
      { status: "denied" },
      { status: "unsupported" },
      { checked: false },
    ]) {
      const before = m.push;
      m.push = { ...before, ...push };
      await notice();
      expect(offered()).toBeNull();
      cleanup();
      m.push = before;
    }
  });

  it("gives way to another notice or an open sheet", async () => {
    const other = document.createElement("div");
    other.className = "tattoi-notice";
    document.body.append(other);
    await notice();
    expect(offered()).toBeNull();
    other.remove();
    await later();
    expect(offered()).toBeTruthy();
  });

  it("offers to bring back alerts that were lost, even after being asked before", async () => {
    await notice();
    cleanup();
    rememberAlerts("u", true);
    m.push = { ...m.push, status: "granted", needsTap: true };
    await notice();
    expect(screen.getByText("Turn notifications back on")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(offered()).toBeNull();
    expect(alertsChoice("u")).toBe("off");
  });
});

describe("the supplier's card", () => {
  it("stays until it is answered, then does not come back", () => {
    render(<SupplierAlertsCard userId="u" />);
    cleanup();
    render(<SupplierAlertsCard userId="u" />);
    expect(screen.getByText("Know when an order comes in")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(offered()).toBeNull();
    cleanup();
    render(<SupplierAlertsCard userId="u" />);
    expect(offered()).toBeNull();
  });

  it("shows an iPhone browser how, since it cannot turn them on there", () => {
    m.push = { ...m.push, status: "unsupported" };
    m.home = true;
    render(<SupplierAlertsCard userId="u" />);
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Show me how" }).getAttribute("href")
    ).toBe("/account-settings?section=notifications");
  });
});
