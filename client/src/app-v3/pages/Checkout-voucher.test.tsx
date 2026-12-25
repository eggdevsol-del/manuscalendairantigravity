import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  credit: 10000,
  plan: {} as Record<string, unknown>,
  accept: vi.fn(),
  balance: null as Record<string, unknown> | null,
  createBalance: vi.fn(),
  offerCheckout: vi.fn(),
  readBalance: vi.fn(),
  offersOn: false,
  quote: { data: undefined } as Record<string, unknown>,
}));

const mutation = (fn?: (...a: unknown[]) => unknown) => ({
  mutate: vi.fn(),
  mutateAsync: fn ?? vi.fn(),
  reset: vi.fn(),
  isPending: false,
});

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    sessionPlans: {
      getById: {
        useQuery: () => ({
          data: state.plan,
          isLoading: false,
          isFetching: false,
          refetch: vi.fn(),
        }),
      },
      accept: { useMutation: () => mutation(state.accept) },
      decline: { useMutation: () => mutation() },
      setOffer: { useMutation: () => mutation() },
      cancelOfferCheckout: { useMutation: () => mutation() },
      // An unavailable offer-options read: the persisted plan must suffice.
      offerOptions: {
        useQuery: () => ({
          data: { applied: null, choices: [] },
          refetch: vi.fn(),
        }),
      },
    },
    offers: {
      list: {
        useQuery: () => ({
          data: { enabled: state.offersOn },
          isLoading: false,
        }),
      },
      balanceQuote: {
        useQuery: () => ({
          isLoading: false,
          isFetching: false,
          isPlaceholderData: false,
          error: null,
          refetch: vi.fn(),
          ...state.quote,
        }),
      },
      balanceCheckout: { useMutation: () => mutation(state.offerCheckout) },
      cancelBalanceCheckout: { useMutation: () => mutation() },
    },
    funnel: {
      getBalanceInfo: {
        useQuery: () => ({
          data: state.balance,
          isLoading: false,
          isFetching: false,
          refetch: state.readBalance,
        }),
      },
    },
    appointments: {
      createBalancePaymentIntent: {
        useMutation: () => mutation(state.createBalance),
      },
    },
  },
}));
vi.mock("@/components/ui/ssot/DotsCheckout", () => ({
  DotsCheckout: ({ amountCents }: { amountCents: number }) => (
    <div data-testid="stripe">Stripe form for {amountCents}</div>
  ),
}));
vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => null,
}));

import { BalanceCheckoutSheet, SessionPlanCheckoutSheet } from "./Checkout";

const pending = (over: Record<string, unknown> = {}) => ({
  id: 21,
  status: "pending",
  requiresDeposit: true,
  depositRecorded: false,
  paymentState: null,
  artist: { name: "QA Artist", avatar: null },
  projectName: "Botanical sleeve",
  items: [],
  totalEstimateCents: 120000,
  depositTotalCents: state.credit ? 20000 : 30000,
  platformFeeCents: 680,
  offerSummary: state.credit ? { creditCents: state.credit } : null,
  ...over,
});

const sheet = () =>
  render(
    <SessionPlanCheckoutSheet
      sessionPlanId={21}
      conversationId={681}
      onClose={() => {}}
    />
  );
const thumb = () => screen.getByRole("button", { name: /Press Enter/ });
const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

beforeEach(() => {
  window.sessionStorage.clear();
  state.offersOn = false;
  state.quote = { data: undefined };
  state.credit = 10000;
  state.plan = pending();
  state.accept = vi.fn();
  state.balance = null;
  state.createBalance = vi.fn();
  state.offerCheckout = vi.fn();
  state.readBalance = vi.fn();
});

describe("the deposit sheet", () => {
  it("counts persisted voucher credit once alongside the card amount, even without offer options", () => {
    sheet();
    expect(screen.getByText("Deposit, 25% of A$1,200")).toBeInTheDocument();
    expect(screen.getByText("Voucher credit")).toBeInTheDocument();
    expect(screen.getByText("\u2212A$100.00")).toBeInTheDocument();
    expect(screen.getByText("Total today")).toBeInTheDocument();
    // the deposit row is the voucher plus the card amount; the later days are not reduced twice
    expect(screen.getAllByText("A$300.00").length).toBeGreaterThan(0);
    expect(screen.getAllByText("A$206.80").length).toBeGreaterThan(0);
    expect(thumb()).toHaveAccessibleName(
      "Slide to pay A$206.80. Press Enter to confirm"
    );
  });

  it("keeps ordinary deposits unchanged", () => {
    state.credit = 0;
    state.plan = pending();
    sheet();
    expect(screen.getByText("Deposit, 25% of A$1,200")).toBeInTheDocument();
    expect(screen.queryByText("Voucher credit")).not.toBeInTheDocument();
    expect(screen.getByText("Booking fee, 3.4% (min A$5)")).toBeInTheDocument();
  });

  it("never says paid before the server does: a payment in flight is Confirming", () => {
    state.plan = pending({ paymentState: "succeeded", requiresDeposit: false });
    sheet();
    expect(screen.getByText("Confirming")).toBeInTheDocument();
    expect(screen.getByText(/Please don’t pay again/)).toBeInTheDocument();
    expect(screen.queryByText(/booked/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Press Enter/ })).toBeNull();
  });

  it("shows booked only once the server records the deposit", () => {
    state.plan = pending({ status: "accepted", depositRecorded: true });
    sheet();
    expect(screen.getByText("Date booked")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Next: Your booking/ })
    ).toHaveAttribute("href", "/projects/681");
  });

  it("slides once to the exact amount, then shows Stripe's form for the server's total", async () => {
    vi.useFakeTimers();
    state.credit = 0;
    state.plan = pending();
    state.accept = vi.fn(async () => ({
      clientSecret: "pi_1_secret",
      totalCents: 30680,
    }));
    sheet();
    fireEvent.keyDown(thumb(), { key: "Enter" });
    fireEvent.keyDown(thumb(), { key: "Enter" });
    await flush();
    expect(state.accept).toHaveBeenCalledTimes(1);
    expect(state.accept).toHaveBeenCalledWith({ sessionPlanId: 21 });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId("stripe")).toHaveTextContent("30680");
    vi.useRealTimers();
  });

  it("answers a refusal with the server's words and Refresh, not a dead end", async () => {
    state.credit = 0;
    state.plan = pending();
    state.accept = vi.fn(async () => {
      throw {
        message:
          "This sitting is no longer available. Ask your artist for another date before paying.",
        data: { code: "CONFLICT" },
      };
    });
    sheet();
    fireEvent.keyDown(thumb(), { key: "Enter" });
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This sitting is no longer available"
    );
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
  });

  it("explains a quote that can no longer be paid", () => {
    state.plan = pending({ status: "withdrawn" });
    sheet();
    expect(screen.getByText("QA took this quote back")).toBeInTheDocument();
    expect(screen.getByText(/Nothing was charged/)).toBeInTheDocument();
  });

  it("asks before declining, and Keep it steps back", () => {
    sheet();
    fireEvent.click(screen.getByRole("button", { name: "Decline quote" }));
    expect(screen.getByText("Decline this quote?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.queryByText("Decline this quote?")).toBeNull();
  });
});

describe("the deposit sheet, edge amounts", () => {
  it("a quote with no deposit books without a card, and charges no booking fee", () => {
    state.credit = 0;
    state.plan = pending({ depositTotalCents: 0, platformFeeCents: 500 });
    sheet();
    expect(thumb()).toHaveAccessibleName(
      "Slide to book. Press Enter to confirm"
    );
    expect(
      screen.getByText("No deposit is needed for these dates.")
    ).toBeInTheDocument();
    expect(screen.queryByText("A$5.00")).toBeNull();
  });

  it("never opens Stripe's form for an amount other than the one slid", async () => {
    vi.useFakeTimers();
    state.credit = 0;
    state.plan = pending();
    state.accept = vi.fn(async () => ({
      clientSecret: "pi_1_secret",
      totalCents: 31000,
    }));
    sheet();
    fireEvent.keyDown(thumb(), { key: "Enter" });
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByTestId("stripe")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The amount changed to A$310.00. Check it and slide again."
    );
    vi.useRealTimers();
  });
});

describe("the balance sheet", () => {
  const balance = (over: Record<string, unknown> = {}) => ({
    bookingId: 501,
    artistName: "Harbour Street Tattoo",
    remainingBalanceCents: 60000,
    platformFeeCents: 2040,
    clientTotalCents: 62040,
    status: "deposit_paid",
    selectedDate: "2026-12-24T00:00:00.000Z",
    paymentMethods: { stripe: true, paypal: false, bank: false, cash: false },
    ...over,
  });
  const open = () =>
    render(
      <BalanceCheckoutSheet
        open
        onClose={() => {}}
        appointmentId={501}
        artistName="Kai Nakamura"
        projectName="Japanese sleeve"
      />
    );

  it("shows the server's balance, fee and total", () => {
    state.balance = balance();
    open();
    expect(screen.getAllByText("Balance").length).toBeGreaterThan(0);
    expect(screen.getAllByText("A$620.40").length).toBeGreaterThan(0);
    expect(thumb()).toHaveAccessibleName(
      "Slide to pay A$620.40. Press Enter to confirm"
    );
  });

  it("shows the artist's cancellation policy before the balance is paid", () => {
    state.balance = balance({
      cancellationPolicy: { text: "A week's notice, please.", custom: true },
    });
    open();
    const box = screen.getByRole("region", { name: "Cancellation policy" });
    expect(box).toHaveTextContent("A week's notice, please.");
    expect(box).toHaveTextContent(
      "Your rights under consumer law still apply."
    );
  });

  it("a balance that has just changed asks for a refresh", async () => {
    state.balance = balance();
    state.createBalance = vi.fn(async () => {
      throw {
        message:
          "This balance has just changed. Refresh to see what is still owed.",
        data: { code: "CONFLICT" },
      };
    });
    open();
    fireEvent.keyDown(thumb(), { key: "Enter" });
    await flush();
    expect(state.createBalance).toHaveBeenCalledWith({ appointmentId: 501 });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This balance has just changed"
    );
  });

  it("a payment already going through says wait, never pay again", async () => {
    state.balance = balance();
    state.createBalance = vi.fn(async () => {
      throw {
        message:
          "A payment for this sitting is already going through. Check back in a minute before paying again.",
      };
    });
    open();
    fireEvent.keyDown(thumb(), { key: "Enter" });
    await flush();
    expect(
      screen.getByText(/already going through. Check back in a minute/)
    ).toBeInTheDocument();
  });

  it("reopened before the server shows it paid, it is still Confirming", () => {
    window.sessionStorage.setItem(
      "tf-pay-balance-501",
      JSON.stringify({ at: Date.now() - 5000, total: 62040 })
    );
    state.balance = balance();
    open();
    expect(screen.getByText("Confirming")).toBeInTheDocument();
    expect(
      screen.getByText("A$620.40, waiting for Stripe to confirm")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Press Enter/ })).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Close. Your bookings update once it is confirmed",
      })
    ).toBeInTheDocument();
  });

  it("an old note of a payment is forgotten, and paid clears it", () => {
    window.sessionStorage.setItem(
      "tf-pay-balance-501",
      JSON.stringify({ at: Date.now() - 11 * 60000, total: 62040 })
    );
    state.balance = balance();
    const { unmount } = open();
    expect(thumb()).toBeInTheDocument();
    unmount();
    window.sessionStorage.setItem(
      "tf-pay-balance-501",
      JSON.stringify({ at: Date.now(), total: 62040 })
    );
    state.balance = balance({ status: "fully_paid", remainingBalanceCents: 0 });
    open();
    expect(screen.getByText("Paid in full")).toBeInTheDocument();
    expect(window.sessionStorage.getItem("tf-pay-balance-501")).toBeNull();
  });

  const quote = {
    due: 60000,
    discountCents: 0,
    creditCents: 5000,
    cashCents: 55000,
    platformFeeCents: 1870,
    totalCents: 56870,
    offerId: 9,
  };
  const choices = [{ id: 9, name: "Gift voucher", reason: null }];

  it("while a new offer is priced, the chips and rows stay and the slide waits", () => {
    state.offersOn = true;
    state.balance = balance();
    state.quote = {
      data: { quote, choices, active: false },
      isPlaceholderData: true,
      isFetching: true,
    };
    open();
    expect(screen.getByText("Gift voucher")).toBeInTheDocument();
    expect(screen.getByText("Voucher credit")).toBeInTheDocument();
    expect(screen.queryByText("Checking your offers")).toBeNull();
    expect(thumb()).toBeDisabled();
  });

  it("offers that cannot be read leave a way to pay without one", async () => {
    state.offersOn = true;
    state.balance = balance();
    state.quote = {
      data: undefined,
      error: { message: "Offers are not available right now." },
    };
    state.createBalance = vi.fn(async () => ({
      clientSecret: "pi_2_secret",
      totalCents: 62040,
    }));
    open();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Offers are not available right now."
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Pay without an offer" })
    );
    expect(thumb()).toHaveAccessibleName(
      "Slide to pay A$620.40. Press Enter to confirm"
    );
    fireEvent.keyDown(thumb(), { key: "Enter" });
    await flush();
    expect(state.createBalance).toHaveBeenCalledWith({ appointmentId: 501 });
  });

  const policyChanged = {
    message:
      "The cancellation policy has just changed. Read it again before you pay. Nothing was charged.",
    data: { code: "CONFLICT" },
  };

  it.each([
    ["without offers", false],
    ["with an offer", true],
  ])(
    "%s, a policy that has just changed is shown again and can then be paid under",
    async (_how, offersOn) => {
      state.offersOn = offersOn;
      state.quote = {
        data: { quote: { ...quote, offerId: null }, choices, active: false },
      };
      state.balance = balance({
        cancellationPolicy: { text: "Full refund with a week.", custom: true },
      });
      const pay = vi.fn(async (_input: unknown): Promise<unknown> => {
        throw policyChanged;
      });
      state.createBalance = pay;
      state.offerCheckout = pay;
      // reading the balance again brings the artist's new words
      state.readBalance = vi.fn(() => {
        state.balance = balance({
          cancellationPolicy: { text: "No refunds.", custom: true },
        });
      });
      open();
      fireEvent.keyDown(thumb(), { key: "Enter" });
      await flush();
      expect(pay).toHaveBeenLastCalledWith(
        expect.objectContaining({ policyShown: "Full refund with a week." })
      );
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The cancellation policy has just changed."
      );
      expect(
        screen.getByRole("region", { name: "Cancellation policy" })
      ).toHaveTextContent("No refunds.");
      expect(screen.queryByTestId("stripe")).toBeNull();
      fireEvent.keyDown(thumb(), { key: "Enter" });
      await flush();
      expect(pay).toHaveBeenLastCalledWith(
        expect.objectContaining({ policyShown: "No refunds." })
      );
    }
  );

  it("paid in full only when the server says so", () => {
    state.balance = balance({ status: "fully_paid", remainingBalanceCents: 0 });
    open();
    expect(screen.getByText("Paid in full")).toBeInTheDocument();
  });
});
