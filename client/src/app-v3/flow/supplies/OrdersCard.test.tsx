import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  practice: null as unknown,
  settings: { emailSupplierOrders: 0 } as any,
  upsert: vi.fn(),
  send: vi.fn(),
  arrived: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => m.practice,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      artistSettings: { get: { invalidate: m.invalidate } },
      supplierOrders: {
        getSupplierOrders: { invalidate: m.invalidate },
        getSupplierOrderStatus: { invalidate: m.invalidate },
      },
    }),
    artistSettings: {
      get: { useQuery: () => ({ data: m.settings }) },
      upsert: { useMutation: () => ({ mutateAsync: m.upsert }) },
    },
    supplierOrders: {
      sendOrderToSupplier: { useMutation: () => ({ mutateAsync: m.send }) },
      markSupplierOrderDelivered: {
        useMutation: () => ({ mutateAsync: m.arrived }),
      },
    },
  },
}));

import { OrdersCard } from "./OrdersCard";
import type { SupplyOrder } from "./supplyData";

const now = Date.UTC(2027, 1, 10, 0);
const emailSupplier = {
  name: "Northside Supply",
  merchantId: null,
  contactEmail: "orders@northside.test",
};
const order = (over: Partial<SupplyOrder> = {}): SupplyOrder => ({
  id: 12,
  supplierId: 1,
  status: "paid",
  createdAt: new Date(now - 2 * 86400000).toISOString(),
  subtotalCents: 8000,
  shippingCents: 1500,
  platformFeeCents: 500,
  totalCents: 10000,
  currency: "AUD",
  supplier: emailSupplier,
  items: [
    {
      id: 1,
      supplierProductId: 1,
      variantId: 11,
      productTitle: "Dynamic Black",
      variantTitle: "240 ml",
      quantity: 2,
      priceCents: 4000,
    },
  ],
  ...over,
});
const open = (o: SupplyOrder) =>
  render(<OrdersCard orders={[o]} openId={o.id} now={now} />);

beforeEach(() => {
  vi.clearAllMocks();
  m.practice = null;
  m.settings = { emailSupplierOrders: 0 };
  m.upsert.mockResolvedValue({});
  m.send.mockResolvedValue({ queued: true });
  m.arrived.mockResolvedValue({ fulfilmentStatus: "delivered" });
  m.invalidate.mockResolvedValue(undefined);
});

describe("an order's place after payment", () => {
  it("asks the artist to tell a supplier Tattoi has not sent it to, and offers the email", async () => {
    open(order());
    expect(
      screen.getByText(/Tell Northside Supply yourself/)
    ).toBeInTheDocument();
    const email = screen.getByRole("button", {
      name: "Email this order to Northside Supply",
    });
    await act(async () => fireEvent.click(email));
    // one tap only asks: nothing reaches the supplier until the artist confirms
    expect(m.send).not.toHaveBeenCalled();
    expect(
      screen.getByRole("group", {
        name: /Email this order to Northside Supply\?/,
      })
    ).toHaveTextContent(
      "They get the items, your name, email and delivery address. No prices or card details."
    );
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Send to Northside Supply" })
      )
    );
    expect(m.send).toHaveBeenCalledWith({ orderId: 12 });
    expect(m.invalidate).toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Sending this order to Northside Supply by email."
    );
    expect(
      screen.queryByRole("button", {
        name: "Email this order to Northside Supply",
      })
    ).toBeNull();
  });

  it("shows the server's calm refusal and keeps the button", async () => {
    m.send.mockRejectedValue(
      new Error(
        "Northside Supply has no email address in Tattoi. Contact them yourself."
      )
    );
    open(order());
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", {
          name: "Email this order to Northside Supply",
        })
      )
    );
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Send to Northside Supply" })
      )
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Northside Supply has no email address in Tattoi."
    );
    expect(
      screen.getByRole("button", { name: "Send to Northside Supply" })
    ).toBeInTheDocument();
  });

  it("sends nothing when the artist steps back from the confirm", async () => {
    open(order());
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", {
          name: "Email this order to Northside Supply",
        })
      )
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Not now" }))
    );
    expect(m.send).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", {
        name: "Email this order to Northside Supply",
      })
    ).toBeInTheDocument();
  });

  it("offers no email for an old order, which the artist arranged some other way", () => {
    open(order({ createdAt: new Date(now - 15 * 86400000).toISOString() }));
    expect(
      screen.getByText(/Tell Northside Supply yourself/)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Email this order/ })
    ).toBeNull();
    // Arrived is still there
    expect(screen.getByRole("button", { name: "Arrived" })).toBeInTheDocument();
  });

  it("offers no email for an order the artist marked arrived", () => {
    open(
      order({
        fulfilmentStatus: "delivered",
        deliveredAt: "2027-02-09T12:00:00Z",
      })
    );
    expect(
      screen.queryByRole("button", { name: /Email this order/ })
    ).toBeNull();
  });

  it("hides a masked server failure behind plain words", async () => {
    m.arrived.mockRejectedValue(new Error("Internal server error"));
    open(order());
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Arrived" }))
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "That did not save. Try again."
    );
  });

  it("offers no email once the supplier was emailed, and says so", () => {
    open(
      order({
        supplierNotifiedAt: "2027-02-09T01:00:00Z",
        fulfilmentStatus: "with_supplier",
      })
    );
    expect(
      screen.getByText(/Northside Supply was emailed this order/)
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Email this order/ })
    ).toBeNull();
    expect(
      screen.getByRole("list", { name: "Order #12 progress" })
    ).toHaveTextContent("With supplier, doneShipped, now");
  });

  it("links to the tracking a store gave, with the arrival date only when known", () => {
    const shipped = order({
      supplier: { name: "Studio Box Co", merchantId: 7 },
      shopifyDraftOrderId: "900",
      fulfilmentStatus: "shipped",
      trackingNumber: "AP123",
      trackingCompany: "Australia Post",
      trackingUrl: "https://auspost.test/AP123",
    });
    const { unmount } = open(shipped);
    const link = screen.getByRole("link", {
      name: "Track with Australia Post",
    });
    expect(link).toHaveAttribute("href", "https://auspost.test/AP123");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getAllByText("Shipped").length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/arrives/i);
    unmount();
    open({ ...shipped, estimatedDeliveryAt: "2027-02-14T12:00:00Z" });
    expect(
      screen.getByText("Shipped · arrives 14 February")
    ).toBeInTheDocument();
  });

  it("never links an unsafe tracking address", () => {
    open(
      order({
        fulfilmentStatus: "shipped",
        trackingUrl: "javascript:alert(1)",
      })
    );
    expect(screen.queryByRole("link", { name: /Track/ })).toBeNull();
  });

  it("marks an order arrived, and offers it no more once delivered", async () => {
    const { unmount } = open(
      order({
        fulfilmentStatus: "with_supplier",
        supplierNotifiedAt: "2027-02-09T01:00:00Z",
      })
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Arrived" }))
    );
    expect(m.arrived).toHaveBeenCalledWith({ orderId: 12 });
    unmount();
    open(
      order({
        fulfilmentStatus: "delivered",
        deliveredAt: "2027-02-09T12:00:00Z",
      })
    );
    expect(screen.queryByRole("button", { name: "Arrived" })).toBeNull();
    expect(screen.getByText(/Arrived 9 February\./)).toBeInTheDocument();
  });

  it("leaves out both order actions in the practice preview", () => {
    m.practice = { cart: {} };
    open(order());
    expect(
      screen.queryByRole("button", { name: /Email this order/ })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Arrived" })).toBeNull();
  });

  it("offers nothing for an order that is not paid", () => {
    open(order({ status: "abandoned" }));
    expect(
      screen.queryByRole("button", { name: /Email this order/ })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Arrived" })).toBeNull();
  });
});

describe("the email switch", () => {
  const toggle = () =>
    screen.getByRole("switch", {
      name: "Send paid orders to suppliers by email",
    });

  it("says so while Tattoi cannot send email", () => {
    const words = /Tattoi cannot send email right now/;
    const { unmount } = open(order());
    expect(screen.queryByText(words)).toBeNull();
    unmount();
    open(order({ supplierEmail: "off" }));
    expect(screen.getByText(words)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Email this order/ })
    ).toBeNull();
  });

  it("starts off, as the server stores it, and says what the supplier gets", () => {
    open(order());
    expect(toggle()).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText(
        /Your name, email and delivery address go only to the supplier you paid\./
      )
    ).toBeInTheDocument();
  });

  it("is there before the first order, so the first one can go automatically", async () => {
    render(<OrdersCard orders={[]} now={now} />);
    expect(screen.getByText("No supply orders yet.")).toBeInTheDocument();
    await act(async () => fireEvent.click(toggle()));
    expect(m.upsert).toHaveBeenCalledWith({ emailSupplierOrders: 1 });
  });

  it("saves on and shows what is stored", async () => {
    open(order());
    await act(async () => fireEvent.click(toggle()));
    expect(m.upsert).toHaveBeenCalledWith({ emailSupplierOrders: 1 });
    expect(m.invalidate).toHaveBeenCalled();
  });

  it("shows a stored on, and puts the switch back when saving fails", async () => {
    m.settings = { emailSupplierOrders: 1 };
    m.upsert.mockRejectedValue(new Error("down"));
    open(order());
    expect(toggle()).toHaveAttribute("aria-checked", "true");
    await act(async () => fireEvent.click(toggle()));
    expect(m.upsert).toHaveBeenCalledWith({ emailSupplierOrders: 0 });
    expect(toggle()).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "That did not save. Try again."
    );
  });
});
