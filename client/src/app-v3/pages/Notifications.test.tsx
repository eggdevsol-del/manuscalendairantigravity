import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  push: {} as Record<string, unknown>,
  role: "merchant",
  home: false,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u", role: m.role } }),
}));
vi.mock("@/hooks/useWebPush", () => ({ useWebPush: () => m.push }));
vi.mock("@/lib/webAlerts", () => ({ needsHomeScreen: () => m.home }));
vi.mock("@/lib/trpc", () => ({ trpc: {} }));
vi.mock("../components/Offers", () => ({
  OfferNotificationPreferences: () => null,
}));
vi.mock("@/components/tooltip-tour/TourHelp", () => ({ TourHelp: () => null }));
import Notifications from "./Notifications";

const turnOff = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  m.role = "merchant";
  m.home = false;
  m.push = { status: "granted", subscription: {}, turnOff };
});
afterEach(cleanup);

describe("notifications on this device", () => {
  it("can be turned off", () => {
    render(<Notifications />);
    fireEvent.click(
      screen.getByRole("button", { name: "Turn off on this device" })
    );
    expect(turnOff).toHaveBeenCalledTimes(1);
  });

  it("shows a supplier their own alerts, not an artist's", () => {
    const { container } = render(<Notifications />);
    expect(screen.getByText("New order")).toBeTruthy();
    expect(container.textContent).not.toMatch(/half sleeve|Deposit/);
  });

  it("gives the Home Screen steps in an iPhone browser, and only there", () => {
    m.push = { status: "unsupported", subscription: null };
    render(<Notifications />);
    expect(screen.queryByText(/Add to Home Screen/)).toBeNull();
    cleanup();
    m.home = true;
    render(<Notifications />);
    expect(screen.getByText(/Add to Home Screen/)).toBeTruthy();
  });
});
