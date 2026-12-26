import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({ update: vi.fn(), waiting: [] as number[] }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    catalogue: {
      needsCount: {
        useQuery: () => ({
          data: f.waiting,
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      updateProducts: { useMutation: () => ({ mutateAsync: f.update }) },
    },
  },
}));
import { ProductPublisher } from "./ProductPublisher";

const product = (id: number, more: object = {}) =>
  ({
    id,
    title: `Product ${id}`,
    priceCents: 1000,
    inventoryCount: 2,
    isActive: 0,
    shippingCents: 0,
    fulfillmentType: "delivery",
    variants: [],
    ...more,
  }) as any;
const show = (products: any[]) =>
  render(
    <ProductPublisher products={products} currency="AUD" onChanged={vi.fn()} />
  );
const tick = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("checkbox", { name }));

beforeEach(() => {
  f.waiting = [];
  f.update.mockReset().mockResolvedValue({ changed: 1, problems: [] });
});

it("does not publish until delivery is chosen, and shows both fees", async () => {
  show([product(1), product(2), product(3, { isActive: 1 })]);
  tick("All 2");
  expect(document.body.textContent).toContain("2% Supplier fee");
  expect(document.body.textContent).toContain("3.4% Booking fee, at least $5");
  expect(screen.getByLabelText(/^Delivery/)).toBeRequired();
  expect(screen.getByLabelText(/^Delivery/)).toHaveValue("");
  fireEvent.change(screen.getByLabelText(/^Delivery/), {
    target: { value: "price" },
  });
  fireEvent.change(screen.getByLabelText(/Delivery price for each item/), {
    target: { value: "9.50" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Put 2 on sale" }));
  await waitFor(() =>
    expect(f.update).toHaveBeenCalledWith({
      ids: [1, 2],
      live: true,
      delivery: { priceCents: 950 },
    })
  );
});

it("asks how many there are only when the store did not say", async () => {
  f.waiting = [2];
  show([product(1), product(2)]);
  tick(/Product 1/);
  expect(screen.queryByLabelText(/How many of each/)).toBeNull();
  tick(/Product 2/);
  fireEvent.change(screen.getByLabelText(/How many of each/), {
    target: { value: "8" },
  });
  fireEvent.change(screen.getByLabelText(/^Delivery/), {
    target: { value: "free" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Put 2 on sale" }));
  await waitFor(() =>
    expect(f.update).toHaveBeenCalledWith({
      ids: [1, 2],
      live: true,
      delivery: { free: true },
      stockEach: 8,
    })
  );
});

it("says which ones are not on sale and why", async () => {
  f.update.mockResolvedValue({
    changed: 0,
    problems: [{ id: 1, title: "Product 1", reason: "Set a price." }],
  });
  show([product(1, { fulfillmentType: "pickup" })]);
  tick("All 1");
  fireEvent.click(screen.getByRole("button", { name: "Put 1 on sale" }));
  expect(
    await screen.findByText("Product 1: Set a price.")
  ).toBeInTheDocument();
});

it("is not shown when nothing is hidden", () => {
  const { container } = show([product(1, { isActive: 1 })]);
  expect(container).toBeEmptyDOMElement();
});
