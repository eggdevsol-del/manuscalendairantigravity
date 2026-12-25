import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* An address that only sends people on must not stay behind them, or Back lands on it and is sent
   forward again, for ever. The shells and the Back button are real; the pages are stand-ins. */
const m = vi.hoisted(() => ({ role: "merchant" }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u", role: m.role } }),
}));
vi.mock("@/components/tooltip-tour/TourHelp", () => ({ TourHelp: () => null }));
vi.mock("@/app-v3/pages/Supplier", async () => {
  const { Screen } = await import("@/app-v3/design/primitives");
  return {
    default: () => <p>Store</p>,
    SupplierOrders: () => <p>Orders</p>,
    SupplierSettings: () => <Screen title="Store settings">Stripe</Screen>,
  };
});
vi.mock("@/app-v3/pages/SupplierHome", () => ({
  default: () => <p>Supplier home</p>,
}));
vi.mock("@/app-v3/pages/ClientHome", () => ({
  default: () => <p>My booking</p>,
}));
vi.mock("@/app-v3/pages/Purchases", () => ({ default: () => null }));
vi.mock("@/app-v3/pages/Products", () => ({ default: () => null }));
vi.mock("@/app-v3/pages/Inbox", () => ({ default: () => null }));
vi.mock("@/app-v3/pages/Settings", () => ({ default: () => null }));
vi.mock("@/app-v3/pages/Waitlist", () => ({ default: () => null }));
vi.mock("@/app-v3/pages/Booking", () => ({ default: () => null }));
vi.mock("@/app-v3/pages/Discover", () => ({ default: () => null }));
vi.mock("@/app-v3/pages/ClientBookings", () => ({ default: () => null }));
vi.mock("@/app-v3/pages/Profile", () => ({ default: () => null }));
vi.mock("@/pages/NotFound", () => ({ default: () => <p>Not found</p> }));
vi.mock("./ArtistRoutes", () => ({ ArtistRoutes: () => <p>Artist page</p> }));
vi.mock("@/features/onboarding/ArtistSetupGate", () => ({
  ArtistSetupGate: ({ children }: { children: unknown }) => children,
}));
vi.mock("@/features/appointments/useAppointmentCheckIn", () => ({
  useAppointmentCheckIn: () => ({ activeCheckIn: null }),
}));

import { FlowHost } from "@/app-v3/flow/FlowHost";
import ArtistShell from "./ArtistShell";
import ClientShell from "./ClientShell";
import MerchantShell from "./MerchantShell";

/** As App does: the host is there first, and the shell arrives once the person is known. */
const open = (Shell: () => ReactNode) => {
  const view = render(<FlowHost>{null}</FlowHost>);
  view.rerender(
    <FlowHost>
      <Shell />
    </FlowHost>
  );
};
const at = () => window.location.pathname;
beforeEach(() => {
  m.role = "merchant";
  window.history.pushState(null, "", "/start");
});

describe("a supplier back from Stripe", () => {
  it("goes home from Store settings on the first Back", async () => {
    // where Stripe returns them (server/routers/merchantAuth.ts)
    window.history.pushState(null, "", "/onboarding/merchant");
    open(MerchantShell);
    await waitFor(() => expect(at()).toBe("/settings"));
    fireEvent.click(await screen.findByLabelText("Back"));
    await screen.findByText("Supplier home");
    expect(at()).toBe("/dashboard");
  });
});

describe("an address that sends people on", () => {
  it.each([
    ["merchant", MerchantShell, "/", "/dashboard"],
    ["merchant", MerchantShell, "/merchant", "/dashboard"],
    ["merchant", MerchantShell, "/onboarding/merchant", "/settings"],
    ["client", ClientShell, "/", "/home"],
    ["artist", ArtistShell, "/practice?return=/calendar", "/calendar"],
    ["artist", ArtistShell, "/practice", "/dashboard"],
  ])("is replaced for a %s (%#)", async (role, Shell, from, to) => {
    m.role = role;
    window.history.pushState(null, "", from);
    const entries = window.history.length;
    open(Shell);
    await waitFor(() => expect(at()).toBe(to));
    expect(window.history.length).toBe(entries);
  });
});
