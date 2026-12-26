import { render, screen } from "@testing-library/react";
import { vi, it, expect } from "vitest";
const state = vi.hoisted(() => ({ data: { status: "pending" } as any }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    storefront: { getOrderStatus: { useQuery: () => ({ data: state.data }) } },
  },
}));
import { OrderConfirmation, returnedOrder } from "./OrderConfirmation";
it("does not trust a success URL and only confirms recorded payment", () => {
  window.history.replaceState({}, "", "/?status=success");
  expect(returnedOrder()).toBeNull();
  const confirmed = vi.fn();
  const result = render(
    <OrderConfirmation
      identity={{ orderId: 1, sessionId: "cs_test" }}
      onConfirmed={confirmed}
    />
  );
  expect(screen.getByText("Confirming your order…")).toBeTruthy();
  expect(confirmed).not.toHaveBeenCalled();
  state.data = { status: "paid" };
  result.rerender(
    <OrderConfirmation
      identity={{ orderId: 1, sessionId: "cs_test" }}
      onConfirmed={confirmed}
    />
  );
  expect(screen.getByText("Order confirmed")).toBeTruthy();
  expect(confirmed).toHaveBeenCalledTimes(1);
  // a guest's way back to the order
  expect(screen.getByText("See your order").closest("a")).toHaveAttribute(
    "href",
    "/order/1?session_id=cs_test"
  );
});
it("says an event's date on the artist's clock, with the clock named", () => {
  state.data = {
    id: 1,
    status: "paid",
    eventAccess: [
      {
        title: "Fine line night",
        date: "2027-01-08 23:00:00",
        timeZone: "Australia/Sydney",
        locationUrl: null,
        type: "in_person",
      },
    ],
  };
  render(<OrderConfirmation identity={{ orderId: 1, sessionId: "cs_test" }} />);
  expect(screen.getByText(/10:00.am, Sydney time/)).toHaveTextContent(
    /^Sat,? 9 Jan/
  );
});
