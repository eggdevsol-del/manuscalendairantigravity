import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({ update: vi.fn(), products: [] as any[] }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "seller", role: "merchant" } }),
}));
vi.mock("../components/ProductPublisher", () => ({
  ProductPublisher: () => null,
}));
vi.mock("@/lib/trpc", () => {
  const node: any = new Proxy(() => {}, {
    get: (_t, key) => (key === "then" ? undefined : node),
    apply: () => Promise.resolve(),
  });
  const idle = {
    isPending: false,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    reset: vi.fn(),
  };
  const any = {
    useQuery: () => ({ ...idle, data: undefined }),
    useMutation: () => idle,
  };
  const router = (own: any) =>
    new Proxy(own, { get: (t, key: string) => t[key] ?? any });
  return {
    trpc: router({
      useUtils: () => node,
      storefront: router({
        getProducts: { useQuery: () => ({ ...idle, data: f.products }) },
        updateProduct: { useMutation: () => ({ ...idle, mutate: f.update }) },
      }),
      merchantAuth: router({}),
      auth: router({}),
    }),
  };
});
import Products from "./Products";

beforeEach(() => {
  f.update.mockReset();
  f.products = Array.from({ length: 60 }, (_, i) => ({
    id: i + 1,
    title: `Product ${i + 1}`,
    description: "",
    priceCents: 1000,
    inventoryCount: 4,
    shippingCents: 0,
    imageUrl: null,
    fulfillmentType: "delivery",
    isActive: 0,
    variants: i
      ? []
      : [{ id: 9, name: "Black", priceCents: 1000, inventoryCount: 4 }],
  }));
});

it("sends suppliers to the import page, and shows 50 products at a time", () => {
  render(<Products />);
  expect(screen.getByRole("link", { name: "Add products" })).toHaveAttribute(
    "href",
    "/merchant/import"
  );
  expect(screen.getAllByRole("article")).toHaveLength(50);
  fireEvent.click(screen.getByRole("button", { name: "Show more products" }));
  expect(screen.getAllByRole("article")).toHaveLength(60);
});

it("sends the stock it loaded, and says free delivery only when it was chosen", async () => {
  render(<Products />);
  fireEvent.click(screen.getAllByRole("button", { name: /^Edit/ })[0]);
  const save = () =>
    fireEvent.submit(screen.getByLabelText(/^Product name/).closest("form")!);
  save();
  await waitFor(() => expect(f.update).toHaveBeenCalledTimes(1));
  expect(f.update.mock.calls[0][0]).toMatchObject({
    id: 1,
    confirmFreeDelivery: false,
    expectedStock: 4,
    variants: [{ id: 9, expectedStock: 4 }],
  });
  expect(screen.queryByLabelText("Deliver this for free")).toBeNull();
});
