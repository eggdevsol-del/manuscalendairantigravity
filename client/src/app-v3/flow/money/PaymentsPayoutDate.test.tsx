import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      payouts: { invalidate: () => {} },
      projects: { invalidate: () => {} },
      appointments: { invalidate: () => {} },
    }),
    payouts: {
      refundPreview: {
        useQuery: () => ({
          data: undefined,
          isLoading: false,
          isFetching: false,
          error: null,
          refetch: () => {},
        }),
      },
      refundTransaction: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async () => ({}),
        }),
      },
    },
  },
}));

import { PaymentRow, PaymentSheet } from "./Payments";
import { readPayment, type LedgerEntry } from "./moneyData";

// with no settings here, the screens use the business default zone
const ZONE = "Australia/Brisbane";
const now = Date.UTC(2026, 11, 16, 1); // Wed 16 Dec, 11 am
const entry = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: 500,
  type: "deposit",
  amountCents: 60000,
  platformFeeCents: 2040,
  artistFeeCents: 1200,
  netCents: 58800,
  payoutStatus: "pending",
  paymentMethod: "card",
  createdAt: "2026-12-14 04:00:00",
  stripePaymentId: "pi_1",
  clientName: "Jack Thompson",
  ...o,
});
const sheet = (e: LedgerEntry) => {
  render(
    <div className="tf-root">
      <PaymentSheet payment={readPayment(e, now, ZONE)} onClose={() => {}} />
    </div>
  );
  return screen.getByLabelText("Payout to your bank");
};

describe("a card payment's payout date", () => {
  it("shows the day Stripe lands it on the row and the full date in the sheet", () => {
    const e = entry({
      stripePayoutId: "po_1",
      payoutArrivalDate: "2026-12-18T00:00:00.000Z",
      payoutPaidAt: null,
    });
    render(<PaymentRow p={readPayment(e, now, ZONE)!} onOpen={() => {}} />);
    expect(
      screen.getByRole("button", {
        name: /Jack Thompson, Deposit, .*Lands Fri$/,
      })
    ).toBeTruthy();
    const line = sheet(e);
    expect(within(line).getByText("Lands Fri 18 Dec")).toBeTruthy();
    expect(within(line).getByText("Stripe’s date for your bank")).toBeTruthy();
  });

  it("says when it was paid out", () => {
    const line = sheet(
      entry({
        stripePayoutId: "po_1",
        payoutArrivalDate: "2026-12-11T00:00:00.000Z",
        payoutPaidAt: "2026-12-11T03:00:00.000Z",
      })
    );
    expect(within(line).getByText("Paid out Fri 11 Dec")).toBeTruthy();
  });

  it("adds no payout card while it is in no payout, so no date is ever promised", () => {
    // no Connect, a manual payout, or a payment older than the backfill: no date may ever come
    for (const o of [
      {},
      { payoutStatus: "paid" },
      { payoutStatus: "held", stripePayoutId: "po_1" },
      { stripePayoutId: "po_1", payoutArrivalDate: null },
    ] as Partial<LedgerEntry>[]) {
      const { unmount } = render(
        <div className="tf-root">
          <PaymentSheet
            payment={readPayment(entry(o), now, ZONE)}
            onClose={() => {}}
          />
        </div>
      );
      expect(screen.queryByLabelText("Payout to your bank")).toBeNull();
      expect(screen.queryByText(/once Stripe puts it in a payout/)).toBeNull();
      expect(screen.queryByText(/^(Lands|Paid out) /)).toBeNull();
      unmount();
    }
  });

  it("shows no payout line for cash, a refund or a shop order", () => {
    for (const o of [
      { paymentMethod: "cash" },
      { type: "refund", amountCents: -60000 },
      { type: "store_order" },
    ] as Partial<LedgerEntry>[]) {
      const { unmount } = render(
        <PaymentSheet
          payment={readPayment(entry(o), now, ZONE)}
          onClose={() => {}}
        />
      );
      expect(screen.queryByLabelText("Payout to your bank")).toBeNull();
      unmount();
    }
  });
});
