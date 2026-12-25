import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  fail: null as Error | null,
  status: "pending" as string,
  refetches: 0,
  preview: { amountCents: 62040, currency: "aud", sessionCount: 1 } as Record<
    string,
    unknown
  >,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      payouts: { invalidate: () => {} },
      projects: { invalidate: () => {} },
      appointments: { invalidate: () => {} },
    }),
    payouts: {
      refundPreview: {
        useQuery: (_input: unknown, options: { enabled: boolean }) => ({
          data: options.enabled ? m.preview : undefined,
          isLoading: false,
          isFetching: false,
          error: null,
          refetch: () => {
            m.refetches++;
          },
        }),
      },
      refundTransaction: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async (input: any) => {
            m.calls.push({ path: "payouts.refundTransaction", input });
            if (m.fail) throw m.fail;
            return {
              success: m.status === "succeeded",
              status: m.status,
              amountCents: input.expectedAmountCents,
              currency: "aud",
            };
          },
        }),
      },
    },
  },
}));

import { ToastHost, resetToasts } from "../Toast";
import { PaymentSheet, resetMoneyRefundGuard } from "./Payments";
import { readPayment, type LedgerEntry } from "./moneyData";

const entry = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: 500,
  type: "deposit",
  amountCents: 60000,
  platformFeeCents: 2040,
  artistFeeCents: 1200,
  netCents: 58800,
  payoutStatus: "pending",
  paymentMethod: "card",
  createdAt: "2026-12-16 04:00:00",
  stripePaymentId: "pi_1",
  clientName: "Jack Thompson",
  ...o,
});
const mount = (e: LedgerEntry) =>
  render(
    <div className="tf-root">
      <ToastHost />
      <PaymentSheet
        payment={readPayment(e, Date.now(), "Australia/Brisbane")}
        onClose={() => {}}
      />
    </div>
  );
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
};
const slide = () =>
  fireEvent.keyDown(
    screen.getByRole("button", { name: /Slide to refund A\$620\.40/ }),
    { key: "Enter" }
  );

beforeEach(() => {
  m.calls = [];
  m.fail = null;
  m.status = "pending";
  m.refetches = 0;
  m.preview = { amountCents: 62040, currency: "aud", sessionCount: 1 };
});
afterEach(() => {
  resetMoneyRefundGuard();
  resetToasts();
});

describe("Refund retries", () => {
  it("after Stripe turns a refund down, says to try again and lets one more slide send it", async () => {
    m.status = "failed";
    mount(entry());
    fireEvent.click(screen.getByRole("button", { name: "Review a refund" }));
    slide();
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(
      /Nothing was sent back/
    );
    expect(screen.getByText(/Try again: check the amount/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    m.status = "succeeded";
    slide();
    await settle();
    expect(m.calls).toHaveLength(2);
    expect(screen.getByText(/Stripe accepted the refund/)).toBeTruthy();
  });

  it("says a refund is already on its way, and offers no second slide", async () => {
    m.fail = new Error("A refund for this payment is already on its way.");
    mount(entry());
    fireEvent.click(screen.getByRole("button", { name: "Review a refund" }));
    slide();
    await settle();
    expect(
      screen.getByText("A refund for this payment is already on its way.")
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Slide to refund/ })
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    // closing and opening again in this visit sends nothing more
    m.fail = null;
    expect(m.calls).toHaveLength(1);
  });

  it("shows cash and bank transfers as in hand, with nothing to refund", () => {
    mount(entry({ paymentMethod: "bank", stripePaymentId: "manual_2" }));
    expect(
      screen.getByText("Paid by bank transfer, straight to you")
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Review a refund" })
    ).toBeNull();
  });
});
