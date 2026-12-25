import { render, screen } from "@testing-library/react";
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
        useMutation: () => ({ isPending: false, mutateAsync: vi.fn() }),
      },
    },
  },
}));
vi.mock("../sitting", () => ({ openSitting: () => {} }));

import { PaymentSheet, refundedBySitting } from "./Payments";
import { readPayments, type LedgerEntry, type PaymentView } from "./moneyData";

/* A plan deposit of A$100 for sittings 5 (A$40) and 6 (A$60), and the refund of sitting 6 alone. */
const deposit = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: 500,
  type: "deposit",
  amountCents: 10000,
  platformFeeCents: 200,
  artistFeeCents: 100,
  payoutStatus: "pending",
  paymentMethod: "card",
  createdAt: "2026-12-16 04:00:00",
  stripePaymentId: "pi_plan",
  clientName: "Hana Sato",
  bookingId: null,
  bookingIds: [5, 6],
  ...o,
});
const refund = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
  ...deposit(),
  id: 501,
  type: "refund",
  amountCents: -6000,
  platformFeeCents: -120,
  artistFeeCents: -60,
  createdAt: "2026-12-17 04:00:00",
  // the server lists the sittings the refund landed on
  bookingIds: [6],
  originalLedgerId: 500,
  ...o,
});

const sheet = (shown: PaymentView, payments: PaymentView[]) =>
  render(
    <div className="tf-root">
      <PaymentSheet
        payment={shown}
        onClose={() => {}}
        payments={payments}
        onOpenPayment={() => {}}
      />
    </div>
  );

describe("partial refunds per sitting", () => {
  it("shows on the deposit which sitting was refunded, and how much", () => {
    const payments = readPayments(
      [deposit(), refund()],
      Date.now(),
      "Australia/Brisbane"
    );
    sheet(payments.find(p => !p.isRefund)!, payments);
    expect(
      screen.getByRole("button", {
        name: "What it was for: open sitting 2 of 2, A$60.00 refunded",
      })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "What it was for: open sitting 1 of 2",
      })
    ).toBeTruthy();
  });

  it("shows on the refund that it was only this sitting's share", () => {
    const payments = readPayments(
      [deposit(), refund()],
      Date.now(),
      "Australia/Brisbane"
    );
    sheet(payments.find(p => p.isRefund)!, payments);
    const row = screen.getByRole("button", {
      name: "What it was for: open the sitting, A$60.00 back for this sitting",
    });
    expect(row).toHaveTextContent("The sitting refunded");
    expect(row).toHaveTextContent("Only this sitting’s share of the deposit");
  });

  it("does not guess a split it was not given", () => {
    const payments = readPayments(
      [deposit(), refund({ amountCents: -5000, bookingIds: [5, 6] })],
      Date.now(),
      "Australia/Brisbane"
    );
    expect(
      refundedBySitting(payments.find(p => !p.isRefund)!, payments).size
    ).toBe(0);
    // with the split the history carries, each sitting gets its part
    const split = payments.map(p =>
      p.isRefund
        ? {
            ...p,
            sittingRefunds: [
              { appointmentId: 5, cents: 4000 },
              { appointmentId: 6, cents: 1000 },
            ],
          }
        : p
    );
    expect([
      ...refundedBySitting(split.find(p => !p.isRefund)!, split),
    ]).toEqual([
      [5, 4000],
      [6, 1000],
    ]);
  });
});
