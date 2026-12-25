import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "sam", role: "client" } }),
}));
vi.mock("@/lib/trpc", () => {
  const query = (data: unknown) => ({
    useQuery: () => ({
      data,
      isLoading: false,
      error: null,
      refetch: async () => {},
    }),
  });
  return {
    trpc: {
      storefront: {
        getPurchases: query([
          {
            id: 9,
            status: "paid",
            currency: "aud",
            totalAmountCents: 20000,
            platformFeeCents: 680,
            fulfillmentMethod: "pickup",
            trackingNumber: null,
            carrier: null,
            createdAt: "2027-01-05T00:00:00Z",
            items: [
              {
                id: 1,
                name: "Print",
                quantity: 2,
                priceCents: 10000,
                eventAccess: null,
              },
            ],
          },
        ]),
      },
    },
  };
});
import { UIDebugProvider } from "@/_core/contexts/UIDebugContext";
import Purchases from "./Purchases";

it("shows the platform fee and the total the card was charged", () => {
  const { hook } = memoryLocation({ path: "/purchases" });
  render(
    <UIDebugProvider>
      <Router hook={hook}>
        <Purchases />
      </Router>
    </UIDebugProvider>
  );
  fireEvent.click(screen.getByText("Order #9"));
  const fact = (label: string) =>
    screen.getByText(label).parentElement!.querySelector("dd");
  expect(fact("Order value")).toHaveTextContent("A$200.00 AUD");
  expect(fact("Platform fee")).toHaveTextContent("A$6.80");
  expect(fact("Total charged")).toHaveTextContent("A$206.80 AUD");
});
