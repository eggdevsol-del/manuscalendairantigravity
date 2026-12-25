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

describe("Payment sheet", () => {
  it("shows where the client's money went, from the ledger row", () => {
    mount(entry());
    expect(screen.getByText("Jack paid")).toBeTruthy();
    expect(screen.getByText("A$620.40")).toBeTruthy();
    expect(screen.getByText("Artist fee, 2% on Free")).toBeTruthy();
    expect(screen.getAllByText("A$588.00").length).toBeGreaterThan(0);
  });

  it("refunds the previewed amount once, with no Undo, and says Stripe has not finished", async () => {
    mount(entry());
    fireEvent.click(screen.getByRole("button", { name: "Review a refund" }));
    expect(screen.getByText(/cannot be taken back/)).toBeTruthy();
    slide();
    await settle();
    expect(m.calls).toEqual([
      {
        path: "payouts.refundTransaction",
        input: { ledgerId: 500, expectedAmountCents: 62040 },
      },
    ]);
    expect(screen.getByText("Refund pending at Stripe")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
  });

  it("says plainly when Stripe turned the refund down, and lets the artist check again", async () => {
    m.status = "failed";
    mount(entry());
    fireEvent.click(screen.getByRole("button", { name: "Review a refund" }));
    slide();
    await settle();
    expect(
      screen.getByText(
        "Stripe did not refund this payment. Nothing was sent back."
      )
    ).toBeTruthy();
    expect(screen.queryByText(/when Stripe confirms/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(m.refetches).toBe(1);
    m.status = "pending";
    slide();
    await settle();
    // nothing was sent the first time, so a second send is allowed
    expect(m.calls).toHaveLength(2);
  });

  it("says the client's bank must confirm when Stripe needs an action", async () => {
    m.status = "requires_action";
    mount(entry());
    fireEvent.click(screen.getByRole("button", { name: "Review a refund" }));
    slide();
    await settle();
    expect(
      screen.getByText(/Stripe needs the client’s bank to confirm/)
    ).toBeTruthy();
  });

  it("sends one refund when the sheet is closed and opened again", async () => {
    const view = mount(entry());
    fireEvent.click(screen.getByRole("button", { name: "Review a refund" }));
    slide();
    await settle();
    view.unmount();
    mount(entry());
    fireEvent.click(screen.getByRole("button", { name: "Review a refund" }));
    slide();
    await settle();
    expect(m.calls).toHaveLength(1);
    expect(screen.getByText(/already been sent/)).toBeTruthy();
  });

  it("names every sitting a bundled deposit covers", () => {
    m.preview = { amountCents: 62040, currency: "aud", sessionCount: 3 };
    mount(entry());
    fireEvent.click(screen.getByRole("button", { name: "Review a refund" }));
    expect(
      screen.getByText(/covers the deposits of all 3 sittings paid together/)
    ).toBeTruthy();
  });

  it("shows the server's words and lets the artist try again after a refused refund", async () => {
    m.fail = new Error(
      "The refundable amount changed. Review the latest amount before continuing."
    );
    mount(entry());
    fireEvent.click(screen.getByRole("button", { name: "Review a refund" }));
    slide();
    await settle();
    expect(screen.getByText(/refundable amount changed/)).toBeTruthy();
    m.fail = null;
    slide();
    await settle();
    expect(m.calls).toHaveLength(2);
  });

  it("offers no refund on cash", () => {
    mount(
      entry({
        type: "balance",
        platformFeeCents: 0,
        artistFeeCents: 0,
        netCents: 60000,
        paymentMethod: "cash",
        stripePaymentId: "manual_1",
      })
    );
    expect(
      screen.queryByRole("button", { name: "Review a refund" })
    ).toBeNull();
    expect(screen.getByText(/nothing to refund here/)).toBeTruthy();
  });
});
