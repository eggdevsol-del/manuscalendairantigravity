import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  status: {} as any,
  connect: vi.fn(),
  take: vi.fn(),
  disconnect: vi.fn(),
}));
vi.mock("@/lib/trpc", () => {
  const mutation = (mutate: unknown) => ({
    useMutation: () => ({ mutate, isPending: false, error: null, reset() {} }),
  });
  return {
    trpc: {
      useUtils: () => ({}),
      shopifyConnection: {
        status: {
          useQuery: () => ({
            data: m.status,
            isLoading: false,
            error: null,
            refetch: async () => {},
          }),
        },
        connect: mutation(m.connect),
        check: mutation(vi.fn()),
        disconnect: mutation(m.disconnect),
        useShopifyCount: mutation(m.take),
      },
    },
  };
});
import { SUPPLIER_FEE_STEP, supplierGuides } from "../pages/Guides";
import { ShopifyConnect } from "./ShopifyConnect";

const show = (path = "/settings") =>
  render(
    <Router hook={memoryLocation({ path }).hook}>
      <ShopifyConnect />
    </Router>
  );
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
beforeEach(() => {
  vi.clearAllMocks();
  m.status = {
    available: true,
    connected: false,
    domain: null,
    kind: null,
    needsReconnect: false,
    stockChecks: true,
  };
});

describe("connecting Shopify", () => {
  it("shows the steps and sends a Client ID and secret", () => {
    show();
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(screen.getByText("read_products,read_inventory")).toBeTruthy();
    type("Store domain", " ink.myshopify.com ");
    type("Client ID", "client-1");
    type("Client secret", "secret-1");
    fireEvent.click(screen.getByText("Connect store"));
    expect(m.connect).toHaveBeenCalledWith({
      shopUrl: "ink.myshopify.com",
      clientId: "client-1",
      clientSecret: "secret-1",
    });
  });
  it("still takes an older token", () => {
    show();
    fireEvent.click(screen.getByText("I have an older token"));
    type("Store domain", "ink.myshopify.com");
    type("Admin API access token", "old-1");
    fireEvent.click(screen.getByText("Connect store"));
    expect(m.connect).toHaveBeenCalledWith({
      shopUrl: "ink.myshopify.com",
      accessToken: "old-1",
    });
  });
  it("offers the other ways when connecting is not available", () => {
    m.status.available = false;
    show();
    expect(
      screen.getByText(/Connecting Shopify is not available yet/)
    ).toBeTruthy();
    expect(screen.queryByText("Connect store")).toBeNull();
    expect(
      screen.getByText("Other ways to add products").getAttribute("href")
    ).toBe("/merchant/import");
  });
});

describe("a connected store", () => {
  beforeEach(() => {
    Object.assign(m.status, { connected: true, domain: "ink.myshopify.com" });
  });
  it("takes Shopify's count only on a tap, holding unsent orders unless told otherwise", () => {
    show();
    expect(m.take).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Use Shopify’s count"));
    expect(m.take).toHaveBeenLastCalledWith({ ordersEntered: false });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByText("Use Shopify’s count"));
    expect(m.take).toHaveBeenLastCalledWith({ ordersEntered: true });
  });
  it("promises stock checks only where they run", () => {
    m.status.stockChecks = false;
    show();
    expect(screen.queryByText(/every 15 minutes/)).toBeNull();
  });
  it("asks before disconnecting", () => {
    show();
    fireEvent.click(screen.getByText("Disconnect store"));
    expect(m.disconnect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Disconnect"));
    expect(m.disconnect).toHaveBeenCalled();
  });
  it("says when it needs reconnecting", () => {
    m.status.needsReconnect = true;
    show();
    expect(screen.getByText("Needs attention")).toBeTruthy();
    expect(screen.queryByText("Use Shopify’s count")).toBeNull();
    expect(document.body.textContent).toContain("connect your store again");
  });
  it("does not say to connect again when that is not possible", () => {
    Object.assign(m.status, { needsReconnect: true, available: false });
    show();
    expect(document.body.textContent).toContain(
      "Changing your Shopify connection is not available yet."
    );
    expect(document.body.textContent).not.toContain("connect your store again");
  });
});

it("the supplier guides send nobody to Shopify for Tattoi orders or stock, and show the fee", () => {
  const words = supplierGuides.flatMap(g => g.steps).join(" ");
  expect(words).not.toMatch(/Edit catalogue in Shopify|Open Shopify orders/);
  expect(words).toContain("Tattoi orders do not appear in Shopify");
  expect(words).toContain(SUPPLIER_FEE_STEP);
  expect(SUPPLIER_FEE_STEP).toContain("Supplier fee is 2%");
  expect(SUPPLIER_FEE_STEP).toContain("3.4% Booking fee, at least $5");
});
