import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/** A refusal as the tRPC client gives it: the server's words and its code. */
const refused = (code: string, message: string) =>
  Object.assign(new Error(message), { data: { code } });

const state = vi.hoisted(() => ({
  request: null as Record<string, unknown> | null,
  createRequest: vi.fn(),
  deposit: null as Record<string, unknown> | null,
  depositError: null as unknown,
  balanceError: null as unknown,
  claimDeposit: vi.fn(),
}));
const h = vi.hoisted(() => ({
  query: (data: () => unknown, error: () => unknown = () => null) => ({
    useQuery: () => ({
      data: data(),
      isLoading: false,
      isFetching: false,
      error: error(),
      refetch: vi.fn(),
    }),
  }),
  mutation: (fn?: (...a: unknown[]) => unknown) => ({
    useMutation: () => ({
      mutate: vi.fn(),
      mutateAsync: fn ?? vi.fn(),
      reset: vi.fn(),
      isPending: false,
    }),
  }),
}));

vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/features/onboarding/ArtistSetupContext", () => ({
  useArtistSetup: () => null,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    // the page tells the server a payable link was opened (funnel.markPaymentRequestSeen)
    useUtils: () => ({
      client: {
        funnel: {
          markPaymentRequestSeen: { mutate: async () => ({ ok: true }) },
        },
      },
    }),
    offers: {
      list: h.query(() => ({ enabled: false })),
      balanceQuote: h.query(() => undefined),
      balanceCheckout: h.mutation(),
      cancelBalanceCheckout: h.mutation(),
    },
    funnel: {
      getPaymentRequestInfo: h.query(() => state.request),
      createPaymentRequestCheckout: h.mutation((...a) =>
        state.createRequest(...a)
      ),
      getDepositInfo: h.query(
        () => state.deposit,
        () => state.depositError
      ),
      getBalanceInfo: h.query(
        () => null,
        () => state.balanceError
      ),
      createDepositCheckout: h.mutation(),
      createBalanceCheckout: h.mutation(),
      confirmDeposit: h.mutation((...a) => state.claimDeposit(...a)),
      confirmBalance: h.mutation(),
    },
  },
}));
vi.mock("@/components/ui/ssot/DotsCheckout", () => ({
  DotsCheckout: () => <div data-testid="stripe" />,
}));

import { PaymentLinkPage, PaymentRequestPage } from "./PaymentLinks";
import { payMarkKey, writePayMark } from "../flow/pay/usePay";

const at = (path: string, ui: ReactElement) => {
  const { hook } = memoryLocation({ path });
  return render(<Router hook={hook}>{ui}</Router>);
};
const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};
const deposit = {
  proposalId: 72,
  artistName: "Fine Line Rooms",
  projectType: "Small script, inner wrist",
  selectedDate: "TBC",
  depositAmount: 10000,
  clientTotalCents: 10500,
  platformFeeCents: 500,
  status: "deposit_requested",
  paymentMethods: { stripe: true, paypal: false, bank: true, cash: true },
  bankDetails: {
    bankName: "Artist Bank",
    accountName: "Fine Line Rooms",
    bsb: "063-182",
    accountNumber: "1029 4471",
  },
};

beforeEach(() => {
  window.sessionStorage.clear();
  state.request = {
    requestId: 41,
    appointmentId: 501,
    amountCents: 60000,
    status: "pending",
    fees: { platformFeeCents: 2040, clientTotalCents: 62040 },
    artistName: "Harbour Street Tattoo",
    clientName: "Sam",
    sessionDate: "2026-12-24 00:00:00",
    sessionTimeZone: "Australia/Brisbane",
    serviceName: "Japanese sleeve",
    totalPriceCents: 80000,
    paidSoFarCents: 20000,
  };
  state.createRequest = vi.fn();
  state.deposit = null;
  state.depositError = null;
  state.balanceError = null;
  state.claimDeposit = vi.fn(async () => ({ success: true }));
});

describe("a link the server refuses", () => {
  it("shows the server's words when a balance link's booking is not found", () => {
    state.balanceError = refused(
      "NOT_FOUND",
      "This booking could not be found."
    );
    render(<PaymentLinkPage kind="balance" token="" bookingId={3} />);
    expect(
      screen.getByText("This booking could not be found.")
    ).toBeInTheDocument();
  });

  it("keeps the calm words for a server fault", () => {
    state.balanceError = refused(
      "INTERNAL_SERVER_ERROR",
      "Something couldn’t be saved or loaded. Please try again."
    );
    render(<PaymentLinkPage kind="balance" token="" bookingId={3} />);
    expect(
      screen.getByText(/It may have expired, or the booking may have changed/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/couldn’t be saved/)).toBeNull();
  });

  it("says a deposit is already paid in the server's words", async () => {
    state.deposit = deposit;
    state.claimDeposit = vi.fn(async () => {
      throw refused("CONFLICT", "This deposit is no longer awaiting payment.");
    });
    render(<PaymentLinkPage kind="deposit" token="dep_x" />);
    fireEvent.click(
      screen.getByRole("button", { name: "Report a cash payment" })
    );
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This deposit is no longer awaiting payment."
    );
  });

  it("says the artist's setup is missing when the server says so", async () => {
    state.deposit = deposit;
    state.claimDeposit = vi.fn(async () => {
      throw refused("PRECONDITION_FAILED", "");
    });
    render(<PaymentLinkPage kind="deposit" token="dep_x" />);
    fireEvent.click(
      screen.getByRole("button", { name: "Report a cash payment" })
    );
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your artist has not finished setting up card payments yet."
    );
  });

  it("a /pay/ link that lapsed while open says so, and never opens a checkout", async () => {
    state.createRequest = vi.fn(async () => ({ error: "expired" }));
    at("/pay/pr_x", <PaymentRequestPage />);
    fireEvent.keyDown(screen.getByRole("button", { name: /Press Enter/ }), {
      key: "Enter",
    });
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This payment link has lapsed. Nothing was charged."
    );
    expect(screen.queryByTestId("stripe")).toBeNull();
  });
});

describe("a /pay/ payment sent just before the link's 48 hours", () => {
  it("stays confirming when the server reads the link as expired before the payment lands", () => {
    // the client's card payment was sent from this tab; the next read is past the expiry
    writePayMark(payMarkKey.request("pr_x"), 62040);
    state.request = { error: "expired" };
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(screen.getByText("Confirming")).toBeInTheDocument();
    expect(
      screen.getByText(/A\$620\.40, waiting for Stripe/)
    ).toBeInTheDocument();
    expect(screen.queryByText("This payment link has expired")).toBeNull();
    expect(screen.queryByText(/Nothing was charged/)).toBeNull();
  });

  it("says the link expired when nothing was sent from here", () => {
    state.request = { error: "expired" };
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(
      screen.getByText("This payment link has expired")
    ).toBeInTheDocument();
  });
});
