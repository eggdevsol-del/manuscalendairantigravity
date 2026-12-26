import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  send: vi.fn(),
  refund: vi.fn(),
  preview: null as any,
}));
vi.mock("@/lib/trpc", () => {
  const mutation = (mutate: unknown) => ({
    useMutation: () => ({ mutate, isPending: false, reset: () => {} }),
  });
  return {
    trpc: {
      storefront: {
        dispatchOrder: mutation(m.send),
        refundOrder: mutation(m.refund),
        refundPreview: {
          useQuery: (_input: unknown, options: { enabled: boolean }) => ({
            data: options.enabled ? m.preview : undefined,
            isLoading: false,
            error: null,
          }),
        },
      },
    },
  };
});
import { RefundOrder, SendOrder } from "./StoreOrderActions";

const order = {
  id: 5,
  status: "paid",
  currency: "aud",
  fulfillmentMethod: "delivery",
};
beforeEach(() => {
  m.send.mockReset();
  m.refund.mockReset();
  m.preview = {
    amountCents: 6000,
    currency: "aud",
    alreadyRefundedCents: 0,
    fromSellerCents: 5390,
    sent: false,
  };
});

describe("sending an order", () => {
  it("sends the carrier and tracking number", () => {
    render(<SendOrder order={order} onSaved={() => {}} />);
    fireEvent.change(screen.getByLabelText(/^Carrier/), {
      target: { value: "Sendle" },
    });
    fireEvent.change(screen.getByLabelText(/^Tracking number/), {
      target: { value: " S1 " },
    });
    fireEvent.click(screen.getByText("Mark as sent"));
    expect(m.send).toHaveBeenCalledWith({
      orderId: 5,
      carrier: "Sendle",
      trackingNumber: "S1",
    });
  });
  it("asks for neither when the buyer collects", () => {
    render(
      <SendOrder
        order={{ ...order, fulfillmentMethod: "pickup" }}
        onSaved={() => {}}
      />
    );
    expect(screen.queryByLabelText(/^Carrier/)).toBeNull();
    fireEvent.click(screen.getByText("Mark as ready"));
    expect(m.send).toHaveBeenCalledWith({ orderId: 5 });
  });
  it("opens a sent order's own tracking to edit", () => {
    render(
      <SendOrder
        order={{
          ...order,
          status: "fulfilled",
          carrier: "Bob's Vans",
          trackingNumber: "B1",
        }}
        onSaved={() => {}}
      />
    );
    fireEvent.click(screen.getByText("Edit tracking"));
    expect(screen.getByLabelText("Carrier name")).toHaveValue("Bob's Vans");
    expect(screen.getByLabelText(/^Tracking number/)).toHaveValue("B1");
  });
});

describe("refunding an order", () => {
  it("shows both amounts before anything is sent", () => {
    render(<RefundOrder order={order} onRefunded={() => {}} />);
    fireEvent.click(screen.getByText("Refund this order"));
    expect(m.refund).not.toHaveBeenCalled();
    expect(screen.getByText(/The buyer gets/)).toHaveTextContent("60.00");
    expect(screen.getByText(/comes out of your/)).toHaveTextContent("53.90");
    fireEvent.click(screen.getByRole("button", { name: /^Refund .*60\.00/ }));
    expect(m.refund.mock.calls[0][0]).toEqual({
      orderId: 5,
      expectedAmountCents: 6000,
    });
  });
  it("sends a refund that came back again, in words that fit", () => {
    m.preview = { ...m.preview, fromSellerCents: null, again: true };
    render(
      <RefundOrder
        order={{ ...order, status: "cancelled" }}
        again
        onRefunded={() => {}}
      />
    );
    fireEvent.click(screen.getByText("The buyer didn’t get the refund?"));
    expect(screen.getByText(/came back to Stripe/)).toBeInTheDocument();
    expect(screen.queryByText(/stock/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Refund .*60\.00/ }));
    expect(m.refund.mock.calls[0][0]).toEqual({
      orderId: 5,
      expectedAmountCents: 6000,
    });
  });
});
