import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ loading: false }));
vi.mock("@/lib/trpc", () => {
  const q = (data: unknown) => ({
    useQuery: () => ({
      data: m.loading ? undefined : data,
      isLoading: m.loading,
      error: null,
    }),
  });
  return {
    trpc: {
      appointments: {
        getClientBookings: q({
          appointments: [],
          pendingRequests: [],
          pendingConsults: [],
        }),
      },
      sessionPlans: { getByClient: q([]) },
    },
  };
});
vi.mock("../components/Offers", () => ({
  ClientOffers: () => <p>Vouchers</p>,
}));
vi.mock("./Checkout", () => ({ SessionPlanCheckoutSheet: () => null }));

import { navigate } from "wouter/use-browser-location";
import { FlowSheet } from "../flow/Sheet";
import ClientBookings from "./ClientBookings";

const scrolled = vi.fn();
beforeEach(() => {
  scrolled.mockReset();
  Element.prototype.scrollIntoView = function (this: Element, o: unknown) {
    scrolled(this.id, o);
  } as typeof Element.prototype.scrollIntoView;
  m.loading = false;
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("/bookings#vouchers", () => {
  it("lands on the vouchers once the bookings have loaded", () => {
    window.history.replaceState(null, "", "/bookings#vouchers");
    m.loading = true;
    const view = render(<ClientBookings />);
    expect(scrolled).not.toHaveBeenCalled();
    m.loading = false;
    view.rerender(<ClientBookings />);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled.mock.calls[0][0]).toBe("vouchers");
    expect(scrolled.mock.calls[0][1]).toMatchObject({ block: "start" });
    view.rerender(<ClientBookings />);
    expect(scrolled).toHaveBeenCalledTimes(1);
  });
  it("lands on them again when an alert is tapped with the page already open", () => {
    window.history.replaceState(null, "", "/bookings");
    render(<ClientBookings />);
    expect(scrolled).not.toHaveBeenCalled();
    // the way an alert moves the app: wouter's navigate, a pushState
    act(() => navigate("/bookings#vouchers"));
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled.mock.calls[0][0]).toBe("vouchers");
  });
  it("stays where it is when a sheet opens over it at the same address", () => {
    window.history.replaceState(null, "", "/bookings#vouchers");
    const page = (open: boolean) => (
      <>
        <ClientBookings />
        <FlowSheet open={open} onClose={() => {}} title="Pay the deposit">
          Deposit
        </FlowSheet>
      </>
    );
    const view = render(page(false));
    expect(scrolled).toHaveBeenCalledTimes(1);
    view.rerender(page(true));
    // the sheet added its own history entry, still at #vouchers
    expect(window.history.state?.tfSheet).toBe(1);
    expect(window.location.hash).toBe("#vouchers");
    expect(scrolled).toHaveBeenCalledTimes(1);
    // an alert tapped while the sheet is open still lands on them
    act(() => navigate("/bookings#vouchers"));
    expect(scrolled).toHaveBeenCalledTimes(2);
  });
  it("stays at the top without the hash", () => {
    window.history.replaceState(null, "", "/bookings");
    render(<ClientBookings />);
    expect(scrolled).not.toHaveBeenCalled();
  });
});
