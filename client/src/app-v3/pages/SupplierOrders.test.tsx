import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({ role: "merchant", order: null as any }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "seller", role: m.role } }),
}));
vi.mock("@/lib/trpc", () => {
  const idle = { mutate: () => {}, isPending: false, reset: () => {} };
  const none = { data: undefined, isLoading: false, error: null };
  const procedure = (name: string) => ({
    useMutation: () => idle,
    useQuery: () =>
      name === "getOrders"
        ? { ...none, data: [m.order], refetch: async () => {} }
        : none,
    invalidate: () => {},
  });
  const routes: any = new Proxy(
    {},
    {
      get: (_t, name: string) =>
        name === "useUtils"
          ? () => routes
          : new Proxy({}, { get: (_r, p: string) => procedure(p) }),
    }
  );
  return { trpc: routes };
});
import { UIDebugProvider } from "@/_core/contexts/UIDebugContext";
import { SupplierOrders } from "./Supplier";

const open = () => {
  const { hook, searchHook } = memoryLocation({
    path: "/merchant/orders?order=5",
  });
  return render(
    <UIDebugProvider>
      <Router hook={hook} searchHook={searchHook}>
        <SupplierOrders />
      </Router>
    </UIDebugProvider>
  );
};
const fact = (label: string) =>
  screen.getByText(label).parentElement!.querySelector("dd");
beforeEach(() => {
  m.role = "merchant";
  m.order = {
    id: 5,
    status: "paid",
    refunded: false,
    currency: "aud",
    totalAmountCents: 5500,
    shippingCostCents: 500,
    platformFeeCents: 500,
    artistFeeCents: 110,
    fulfillmentMethod: "delivery",
    shippingAddress: JSON.stringify({
      name: "Sam Buyer",
      address: { line1: "12 Smith St", city: "Fitzroy", postal_code: "3065" },
    }),
    buyerName: "Sam Buyer",
    buyerEmail: "sam@buyer.test",
    createdAt: "2027-01-05T00:00:00Z",
    items: [
      {
        id: 1,
        productName: "Needles",
        quantity: 5,
        priceAtPurchaseCents: 1000,
      },
    ],
  };
});

it("opens the order an alert names, with its address, fee and what the supplier receives", () => {
  open();
  expect(screen.getByText("12 Smith St")).toBeInTheDocument();
  expect(screen.getByText("sam@buyer.test")).toHaveAttribute(
    "href",
    "mailto:sam@buyer.test"
  );
  expect(fact("Order total")).toHaveTextContent("55.00");
  expect(fact("Supplier fee, 2%")).toHaveTextContent("1.10");
  expect(fact("You receive")).toHaveTextContent("53.90");
  expect(screen.getByText("Mark as sent")).toBeInTheDocument();
  expect(screen.getByText("Refund this order")).toBeInTheDocument();
});
it("offers nothing to send once it was refunded, only a check on that refund", () => {
  m.order = { ...m.order, status: "cancelled", refunded: true };
  open();
  expect(screen.getByText(/refunded in full/)).toBeInTheDocument();
  expect(screen.queryByText("Mark as sent")).toBeNull();
  expect(screen.queryByText("Refund this order")).toBeNull();
  expect(
    screen.getByText("The buyer didn’t get the refund?")
  ).toBeInTheDocument();
});
it("calls an artist's fee the Artist fee, and says nothing about Shopify", () => {
  m.role = "artist";
  open();
  expect(fact("Artist fee")).toHaveTextContent("1.10");
  expect(screen.queryByText(/Shopify/)).toBeNull();
});
