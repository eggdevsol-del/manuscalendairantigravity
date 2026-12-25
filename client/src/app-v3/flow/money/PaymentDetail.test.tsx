import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ opened: [] as unknown[] }));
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
vi.mock("../sitting", () => ({
  openSitting: (ref: unknown) => m.opened.push(ref),
}));

import { PaymentRow, PaymentSheet } from "./Payments";
import { readPayments, type LedgerEntry, type PaymentView } from "./moneyData";

const entry = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: 500,
  type: "deposit",
  amountCents: 60000,
  platformFeeCents: 2040,
  artistFeeCents: 1200,
  payoutStatus: "pending",
  paymentMethod: "card",
  createdAt: "2026-12-16 04:00:00",
  stripePaymentId: "pi_1",
  clientName: "Jack Thompson",
  bookingId: 41,
  bookingIds: [41],
  ...o,
});

function Screen({
  payments,
  first,
}: {
  payments: PaymentView[];
  first: PaymentView;
}) {
  const [shown, setShown] = useState<PaymentView | null>(first);
  return (
    <div className="tf-root">
      <p data-testid="shown">{shown?.what ?? "closed"}</p>
      <PaymentSheet
        payment={shown}
        onClose={() => setShown(null)}
        payments={payments}
        onOpenPayment={setShown}
      />
    </div>
  );
}

beforeEach(() => {
  m.opened = [];
});

describe("Payment detail sheet", () => {
  it("opens a refund's first payment in the same sheet", () => {
    const payments = readPayments(
      [
        entry(),
        entry({
          id: 501,
          type: "refund",
          amountCents: -60000,
          createdAt: "2026-12-17 04:00:00",
          originalLedgerId: 500,
        }),
      ],
      Date.now(),
      "Australia/Brisbane"
    );
    render(
      <Screen payments={payments} first={payments.find(p => p.isRefund)!} />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "See the first payment" })
    );
    expect(screen.getByTestId("shown").textContent).toBe("Deposit");
  });

  it("keeps the plain words when the first payment is not loaded", () => {
    const payments = readPayments(
      [
        entry({
          id: 501,
          type: "refund",
          amountCents: -60000,
          originalLedgerId: 400,
        }),
      ],
      Date.now(),
      "Australia/Brisbane"
    );
    render(<Screen payments={payments} first={payments[0]} />);
    expect(
      screen.queryByRole("button", { name: "See the first payment" })
    ).toBeNull();
    expect(
      screen.getByText(/The payment it came from is listed separately/)
    ).toBeTruthy();
  });

  it("opens the sitting a payment was for", () => {
    const payments = readPayments([entry()], Date.now(), "Australia/Brisbane");
    render(<Screen payments={payments} first={payments[0]} />);
    fireEvent.click(
      screen.getByRole("button", { name: "What it was for: open the sitting" })
    );
    expect(m.opened).toEqual([{ appointmentId: 41 }]);
    expect(screen.getByTestId("shown").textContent).toBe("closed");
  });

  it("lists each sitting a plan deposit paid for", () => {
    const payments = readPayments(
      [entry({ bookingId: null, bookingIds: [41, 42, 43] })],
      Date.now(),
      "Australia/Brisbane"
    );
    render(<Screen payments={payments} first={payments[0]} />);
    expect(screen.getByText("What it was for: paid together")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: "What it was for: open sitting 3 of 3",
      })
    );
    expect(m.opened).toEqual([{ appointmentId: 43 }]);
  });

  it("says nothing about a sitting for a shop order", () => {
    const payments = readPayments(
      [entry({ type: "store_order", bookingId: null, bookingIds: [] })],
      Date.now(),
      "Australia/Brisbane"
    );
    render(<Screen payments={payments} first={payments[0]} />);
    expect(screen.queryByText(/What it was for/)).toBeNull();
  });

  it("never says a disputed payment was received, and opens the payment it is about", () => {
    const dispute = (state: string, amountCents: number) =>
      entry({
        id: 502,
        type: "dispute",
        amountCents,
        platformFeeCents: 0,
        artistFeeCents: 0,
        netCents: state === "taken" ? amountCents : 0,
        originalLedgerId: 500,
        dispute: { state, cents: 58800, disputedCents: 62040 },
      });
    for (const [state, amount, words, shown] of [
      ["held", 58800, "Held while the bank decides", "A$588.00"],
      ["taken", -58800, "Taken back", "-A$588.00"],
    ] as const) {
      const payments = readPayments(
        [entry(), dispute(state, amount)],
        Date.now(),
        "Australia/Brisbane"
      );
      const p = payments.find(x => x.dispute)!;
      const row = render(<PaymentRow p={p} onOpen={() => {}} />);
      expect(row.container.textContent).toContain(shown);
      expect(row.container.innerHTML).not.toMatch(/to you|received/i);
      row.unmount();
      const view = render(<Screen payments={payments} first={p} />);
      expect(screen.getAllByText(words).length).toBeGreaterThan(0);
      expect(screen.queryByText("You received")).toBeNull();
      expect(screen.getByText("A$620.40")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "See the payment" }));
      expect(screen.getByTestId("shown").textContent).toBe("Deposit");
      view.unmount();
    }
  });
});
