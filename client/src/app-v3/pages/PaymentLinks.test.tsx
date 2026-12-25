import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const h = vi.hoisted(() => ({
  query: (data: () => unknown) => ({
    useQuery: () => ({
      data: data(),
      isLoading: false,
      isFetching: false,
      error: null,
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
const state = vi.hoisted(() => ({
  user: null as null | { role: string },
  request: null as Record<string, unknown> | null,
  createRequest: vi.fn(),
  markSeen: vi.fn(async (_input: { token: string }) => ({ ok: true })),
  invalidateMine: vi.fn(async () => {}),
  deposit: null as Record<string, unknown> | null,
  balance: null as Record<string, unknown> | null,
  claimDeposit: vi.fn(),
}));

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: state.user }),
}));
vi.mock("@/features/onboarding/ArtistSetupContext", () => ({
  useArtistSetup: () => null,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      clientProfile: {
        getMyPaymentRequests: { invalidate: state.invalidateMine },
      },
      client: {
        funnel: { markPaymentRequestSeen: { mutate: state.markSeen } },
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
      getDepositInfo: h.query(() => state.deposit),
      getBalanceInfo: h.query(() => state.balance),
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

const request = (over: Record<string, unknown> = {}) => ({
  requestId: 41,
  appointmentId: 501,
  amountCents: 60000,
  status: "pending",
  fees: { platformFeeCents: 2040, clientTotalCents: 62040 },
  artistName: "Harbour Street Tattoo",
  artistImage: undefined,
  clientName: "Sam",
  sessionDate: "2026-12-24 00:00:00",
  sessionTimeZone: "Australia/Brisbane",
  serviceName: "Japanese sleeve",
  totalPriceCents: 80000,
  paidSoFarCents: 20000,
  ...over,
});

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

beforeEach(() => {
  state.markSeen.mockClear();
  state.invalidateMine.mockClear();
  window.sessionStorage.clear();
  state.user = null;
  state.request = request();
  state.createRequest = vi.fn();
  state.deposit = null;
  state.balance = null;
  state.claimDeposit = vi.fn(async () => ({ success: true }));
});

describe("/pay/:token", () => {
  it("draws the request with its fee and the exact total to slide", () => {
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(screen.getByText("Requested payment")).toBeInTheDocument();
    expect(
      screen.getByText("Thu 24 Dec, 10:00 am", { exact: false })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Slide to pay A$620.40. Press Enter to confirm",
      })
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login"
    );
  });

  it("a closed link says nothing will be charged", () => {
    state.request = { error: "cancelled" };
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(
      screen.getByText(
        /Your artist closed this link, so nothing will be charged./
      )
    ).toBeInTheDocument();
  });

  it("an expired, an invalid and a paid link each say so calmly", () => {
    state.request = { error: "expired" };
    const a = at("/pay/pr_x", <PaymentRequestPage />);
    expect(
      screen.getByText("This payment link has expired")
    ).toBeInTheDocument();
    a.unmount();
    state.request = { error: "invalid" };
    const b = at("/pay/pr_x", <PaymentRequestPage />);
    expect(
      screen.getByText("This payment link isn’t available")
    ).toBeInTheDocument();
    b.unmount();
    state.request = { error: "already_paid" };
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(screen.getByText("Paid")).toBeInTheDocument();
  });

  it("booking_changed asks for a refresh and never opens a checkout", async () => {
    state.createRequest = vi.fn(async () => ({ error: "booking_changed" }));
    at("/pay/pr_x", <PaymentRequestPage />);
    fireEvent.keyDown(screen.getByRole("button", { name: /Press Enter/ }), {
      key: "Enter",
    });
    await flush();
    expect(state.createRequest).toHaveBeenCalledWith({ token: "pr_x" });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This payment has just changed. Refresh to see what is still owed."
    );
    expect(screen.queryByTestId("stripe")).toBeNull();
  });

  it("opened again while a payment is confirming, it says so and offers no second payment", () => {
    window.sessionStorage.setItem(
      "tf-pay-request-pr_x",
      JSON.stringify({ at: Date.now(), total: 62040 })
    );
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(screen.getByText("Confirming")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Press Enter/ })).toBeNull();
  });

  it("a paid link forgets the confirming note", () => {
    window.sessionStorage.setItem(
      "tf-pay-request-pr_x",
      JSON.stringify({ at: Date.now(), total: 62040 })
    );
    state.request = { error: "already_paid" };
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(screen.getByText("Paid")).toBeInTheDocument();
    expect(window.sessionStorage.getItem("tf-pay-request-pr_x")).toBeNull();
  });

  it("never opens Stripe's form for an amount other than the one slid", async () => {
    vi.useFakeTimers();
    state.createRequest = vi.fn(async () => ({
      clientSecret: "pi_3_secret",
      fees: { platformFeeCents: 2100, clientTotalCents: 63100 },
    }));
    at("/pay/pr_x", <PaymentRequestPage />);
    fireEvent.keyDown(screen.getByRole("button", { name: /Press Enter/ }), {
      key: "Enter",
    });
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByTestId("stripe")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The amount changed to A$631.00."
    );
    vi.useRealTimers();
  });

  it("back from Stripe it is Confirming, not paid", () => {
    at("/pay/pr_x?redirect_status=succeeded", <PaymentRequestPage />);
    expect(screen.getByText("Confirming")).toBeInTheDocument();
    expect(screen.queryByText("Paid")).toBeNull();
  });
});

describe("/pay/:token tells the artist it was opened", () => {
  it("marks the link seen once per load, with its own token", async () => {
    const page = at("/pay/pr_x", <PaymentRequestPage />);
    await flush();
    expect(state.markSeen).toHaveBeenCalledTimes(1);
    expect(state.markSeen).toHaveBeenCalledWith({ token: "pr_x" });
    // drawing again (a refetch, a re-render) does not mark it again
    page.rerender(
      <Router hook={memoryLocation({ path: "/pay/pr_x" }).hook}>
        <PaymentRequestPage />
      </Router>
    );
    await flush();
    expect(state.markSeen).toHaveBeenCalledTimes(1);
  });

  it("never marks a link that cannot be paid", async () => {
    for (const error of ["expired", "cancelled", "already_paid", "invalid"]) {
      state.request = { error };
      const page = at("/pay/pr_x", <PaymentRequestPage />);
      await flush();
      page.unmount();
    }
    expect(state.markSeen).not.toHaveBeenCalled();
  });

  it("still draws the link when the seen call fails", async () => {
    state.markSeen.mockRejectedValueOnce(new Error("offline"));
    at("/pay/pr_x", <PaymentRequestPage />);
    await flush();
    expect(screen.getByText("Requested payment")).toBeInTheDocument();
  });

  it("an old link asks for the newest one", () => {
    state.request = { error: "expired" };
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(
      screen.getByText(
        "Nothing was charged. Ask your artist for the newest link."
      )
    ).toBeInTheDocument();
  });

  it("a paid link leaves the client's payment requests", async () => {
    state.request = { error: "already_paid" };
    at("/pay/pr_x", <PaymentRequestPage />);
    await flush();
    expect(state.invalidateMine).toHaveBeenCalled();
  });

  it("reads an 11:00 Sydney sitting as 11:00 in Australia/Sydney, wherever the client is", () => {
    // 00:00 UTC on 24 December is 11:00 in Sydney (daylight time) and 10:00 in Brisbane
    state.request = request({
      sessionStartsAt: "2026-12-24T00:00:00Z",
      sessionDate: "2026-12-24T00:00:00Z",
      sessionTimeZone: "Australia/Sydney",
    });
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(
      screen.getByText("for your sitting on Thu 24 Dec, 11:00 am")
    ).toBeInTheDocument();
  });

  it("prefers sessionStartsAt, and falls back to sessionDate from an older server", () => {
    state.request = request({
      sessionStartsAt: "2026-12-24T03:30:00Z",
      sessionDate: "2026-12-20T00:00:00Z",
      sessionTimeZone: "Australia/Sydney",
    });
    const view = at("/pay/pr_x", <PaymentRequestPage />);
    expect(
      screen.getByText("for your sitting on Thu 24 Dec, 2:30 pm")
    ).toBeInTheDocument();
    view.unmount();
    state.request = request({
      sessionStartsAt: undefined,
      sessionDate: "2026-12-24T00:00:00Z",
      sessionTimeZone: "Australia/Sydney",
    });
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(
      screen.getByText("for your sitting on Thu 24 Dec, 11:00 am")
    ).toBeInTheDocument();
  });

  it("says only 'your appointment' when there is no sitting time", () => {
    state.request = request({ sessionStartsAt: null, sessionDate: null });
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(screen.getByText("for your appointment")).toBeInTheDocument();
  });

  it("reads the sitting time from the ISO form the server sends", () => {
    state.request = request({ sessionDate: "2026-12-24T00:00:00Z" });
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(
      screen.getByText("Thu 24 Dec, 10:00 am", { exact: false })
    ).toBeInTheDocument();
  });
});

describe("/deposit/:token", () => {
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

  it("keeps card, bank transfer and cash, and a cash report never marks it paid", async () => {
    state.deposit = deposit;
    render(<PaymentLinkPage kind="deposit" token="dep_x" />);
    expect(screen.getByText("Total by card")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Pay by bank transfer" })
    );
    expect(screen.getByText("063-182")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Report a cash payment" })
    );
    await flush();
    expect(state.claimDeposit).toHaveBeenCalledWith({
      token: "dep_x",
      paymentMethod: "cash",
    });
    expect(
      screen.getByText("Sent for your artist to check")
    ).toBeInTheDocument();
    expect(
      screen.getByText(/This report does not mark it paid/)
    ).toBeInTheDocument();
  });
});

describe("the cancellation policy on a payment link", () => {
  const cancellationPolicy = { text: "A week's notice, please.", custom: true };
  const box = () => screen.getByRole("region", { name: "Cancellation policy" });
  const link = {
    artistName: "Fine Line Rooms",
    selectedDate: "2027-01-10T13:30:00.000Z",
    clientTotalCents: 10500,
    platformFeeCents: 500,
    paymentMethods: { stripe: true, paypal: false, bank: false, cash: false },
  };

  it.each([
    [
      "a payment request",
      () => {
        state.request = request({ cancellationPolicy });
        return <PaymentRequestPage />;
      },
    ],
    [
      "a deposit",
      () => {
        state.deposit = {
          ...link,
          depositAmount: 10000,
          status: "deposit_requested",
          cancellationPolicy,
        };
        return <PaymentLinkPage kind="deposit" token="dep_x" />;
      },
    ],
    [
      "a balance",
      () => {
        state.balance = {
          ...link,
          remainingBalanceCents: 10000,
          status: "deposit_paid",
          sessionTimeZone: "Australia/Sydney",
          cancellationPolicy,
        };
        return <PaymentLinkPage kind="balance" token="bal_x" bookingId={3} />;
      },
    ],
  ])("is shown before %s is paid, with the consumer law line", (_what, ui) => {
    at("/pay/pr_x", ui());
    expect(box()).toHaveTextContent("A week's notice, please.");
    expect(box()).toHaveTextContent(
      "Your rights under consumer law still apply."
    );
    expect(document.body).not.toHaveTextContent(/booking terms/i);
  });

  it("says when the policy changed under a payment request", async () => {
    state.request = request({ cancellationPolicy });
    state.createRequest = vi.fn(async () => ({ error: "policy_changed" }));
    at("/pay/pr_x", <PaymentRequestPage />);
    fireEvent.keyDown(screen.getByRole("button", { name: /Press Enter/ }), {
      key: "Enter",
    });
    await flush();
    expect(state.createRequest).toHaveBeenCalledWith({
      token: "pr_x",
      policyShown: "A week's notice, please.",
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The cancellation policy has just changed."
    );
    expect(screen.queryByTestId("stripe")).toBeNull();
  });

  it("reads a balance's day on the sitting's own clock", () => {
    // half past midnight on Monday 11 January in Sydney, still Sunday in Brisbane
    state.balance = {
      ...link,
      remainingBalanceCents: 10000,
      status: "deposit_paid",
      sessionTimeZone: "Australia/Sydney",
    };
    at(
      "/balance/3",
      <PaymentLinkPage kind="balance" token="bal_x" bookingId={3} />
    );
    expect(screen.getByText(/the balance for Mon 11 Jan/)).toBeInTheDocument();
  });
});

describe("the way out of a payment page", () => {
  it.each([
    ["client", "My bookings", "/bookings"],
    ["artist", "Home", "/dashboard"],
    ["merchant", "Home", "/dashboard"],
  ])("a signed-in %s goes to a page they have", (role, name, href) => {
    state.user = { role };
    at("/pay/pr_x", <PaymentRequestPage />);
    expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
    if (role !== "client")
      expect(document.querySelector('a[href="/bookings"]')).toBeNull();
  });
});
