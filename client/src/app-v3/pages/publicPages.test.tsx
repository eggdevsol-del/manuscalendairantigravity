import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "wouter";
import { slugProblem } from "@shared/publicSlug";

const m = vi.hoisted(() => ({
  user: null as null | { role: string },
  status: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: m.user }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: { storefront: { getOrderStatus: { useQuery: m.status } } },
}));
import DeleteAccount from "./DeleteAccount";
import OrderStatus from "./OrderStatus";

const open = (path: string) => {
  window.history.pushState(null, "", path);
  render(<Route path="/order/:id" component={OrderStatus} />);
};
beforeEach(() => {
  m.user = null;
  m.status.mockReset().mockReturnValue({ data: undefined });
});

describe("an order's link, signed out", () => {
  it("shows the order it names", () => {
    m.status.mockReturnValue({
      data: {
        status: "paid",
        totalAmountCents: 9000,
        platformFeeCents: 500,
        currency: "aud",
      },
    });
    open("/order/12?session_id=cs_test_1");
    expect(m.status).toHaveBeenCalledWith(
      { orderId: 12, sessionId: "cs_test_1" },
      expect.objectContaining({ enabled: true })
    );
    expect(screen.getByText("Paid")).toBeVisible();
    expect(screen.getByText(/95/)).toBeVisible();
  });
  it("says who it is from, what was bought and how to follow it", () => {
    m.status.mockReturnValue({
      data: {
        status: "fulfilled",
        fulfillmentMethod: "delivery",
        sellerName: "Ink House",
        totalAmountCents: 9000,
        shippingCostCents: 500,
        platformFeeCents: 500,
        currency: "aud",
        items: [{ id: 1, name: "Needles", quantity: 2, priceCents: 4250 }],
        carrier: "Bob's Vans",
        trackingNumber: "B12",
      },
    });
    open("/order/12?session_id=cs_test_1");
    expect(screen.getByRole("status")).toHaveTextContent("Sent");
    expect(screen.getByText(/Ink House/)).toBeVisible();
    expect(screen.getByText("2 × Needles")).toBeVisible();
    expect(screen.getByText("B12")).toBeVisible();
  });
  it("tells a refund from a checkout that was never paid", () => {
    const data = {
      status: "cancelled",
      totalAmountCents: 9000,
      platformFeeCents: 500,
      currency: "aud",
    };
    m.status.mockReturnValue({ data: { ...data, refunded: true } });
    open("/order/12?session_id=cs_test_1");
    expect(screen.getByRole("status")).toHaveTextContent("Refunded");
    cleanup();
    m.status.mockReturnValue({ data });
    open("/order/12?session_id=cs_test_1");
    expect(screen.getByRole("status")).toHaveTextContent("Closed");
  });
  it("asks for nothing without the whole link", () => {
    open("/order/12");
    expect(m.status.mock.calls[0][1].enabled).toBe(false);
    expect(screen.getByText("We can’t find this order")).toBeVisible();
  });
});

describe("delete account", () => {
  it("opens signed out, with sign in and an email address", () => {
    render(<DeleteAccount />);
    expect(screen.getByText("Sign in")).toHaveAttribute("href", "/login");
    expect(screen.getByRole("link", { name: /@/ })).toBeVisible();
  });
  it("takes a signed-in supplier straight to it", () => {
    m.user = { role: "merchant" };
    render(<DeleteAccount />);
    expect(
      screen.getByRole("link", { name: "Your data and account" })
    ).toHaveAttribute("href", "/account-settings?section=danger-zone");
  });
});

describe("their addresses", () => {
  it("cannot be taken as a link name, and never bounce to sign in", () => {
    const main = readFileSync("client/src/main.tsx", "utf8");
    const app = readFileSync("client/src/App.tsx", "utf8");
    for (const name of ["order", "delete-account"])
      expect(slugProblem(name)).toBe("reserved");
    expect(main).toContain('normalizedPath.startsWith("/order/")');
    expect(main).toContain('"/delete-account"');
    expect(app).toContain('<Route path="/order/:id"');
    expect(app).toContain('<Route path="/delete-account"');
  });
});
