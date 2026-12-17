import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

type Answer = { data?: unknown; error?: unknown; loading?: boolean };
const m = vi.hoisted(() => ({
  answers: {} as Record<string, Answer>,
  native: false,
  monday: 0,
}));
vi.mock("@/lib/platform", () => ({ isNativeApp: () => m.native }));
vi.mock("../sitting", () => ({ openSitting: vi.fn() }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "me", name: "Jess Hartley" } }),
}));
vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => null,
}));
vi.mock("../../pages/SubscriptionCheckout", () => ({
  SubscriptionCheckoutSheet: () => null,
}));
vi.mock("@/lib/trpc", () => {
  const answer = (key: string) => {
    const a = m.answers[key];
    return {
      data: a?.loading ? undefined : a?.data,
      error: a?.loading ? null : (a?.error ?? null),
      isLoading: !a || !!a.loading,
      isFetching: false,
      refetch: vi.fn(),
    };
  };
  const q = (key: string) => ({ useQuery: () => answer(key) });
  const mutation = () => ({
    useMutation: () => ({
      isPending: false,
      mutate: vi.fn(),
      mutateAsync: vi.fn(),
    }),
  });
  return {
    trpc: {
      appointments: {
        // the past range is the second call: finished sittings still owing
        getArtistCalendar: {
          useQuery: (input: { startDate: Date }) =>
            answer(
              input.startDate.getTime() < m.monday ? "before" : "calendar"
            ),
        },
      },
      payouts: {
        nextPayout: q("payout"),
        payoutHistory: q("history"),
        earningsBreakdown: q("earnings"),
        refundPreview: q("preview"),
        refundTransaction: mutation(),
      },
      billing: {
        subscriptionStatus: q("status"),
        artistOffer: q("offer"),
        createArtistCheckoutSession: mutation(),
        createArtistPortalSession: mutation(),
      },
      dashboard: {
        requestPayment: mutation(),
        recordManualPayment: mutation(),
      },
      useQueries: (build: (t: any) => unknown[]) =>
        build({ projects: { summary: () => "summary" } }).map(() =>
          answer("summary")
        ),
      useUtils: () => ({
        projects: { summary: { invalidate: async () => {} }, invalidate() {} },
        payouts: { invalidate() {} },
        appointments: { invalidate() {} },
      }),
    },
  };
});

import { resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import { mondayOf } from "./moneyData";
import { MoneyScreen } from "./MoneyScreen";

// Thursday 17 December 2026, 10 am
const NOW = new Date(2026, 11, 17, 10).getTime();
m.monday = mondayOf(NOW);
const iso = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();
const sitting = (o: Record<string, unknown>) => ({
  status: "confirmed",
  clientArrived: 0,
  sessionIndex: 1,
  sessionTotal: 1,
  serviceName: "Forearm piece",
  ...o,
});
const upcoming = sitting({
  id: 1,
  conversationId: 11,
  clientId: "hana",
  clientName: "Hana Sato",
  startTime: iso(22, 10),
  endTime: iso(22, 14),
  totalExpectedAmountCents: 100000,
  totalPaidAmountCents: 0,
  remainingBalanceCents: 100000,
});
const owing = sitting({
  id: 2,
  conversationId: 12,
  clientId: "liam",
  clientName: "Liam Walsh",
  status: "completed",
  startTime: iso(9, 10),
  endTime: iso(9, 13),
  totalExpectedAmountCents: 60000,
  totalPaidAmountCents: 15000,
  remainingBalanceCents: 45000,
});
const free = {
  tier: "free",
  tierLabel: "Free",
  renewalDate: null,
  cancelAtPeriodEnd: false,
  stripeSubscriptionId: null,
};
const answers = (): Record<string, Answer> => ({
  calendar: { data: [upcoming] },
  before: { data: [owing] },
  payout: {
    data: {
      connected: true,
      availableAmountCents: 34050,
      pendingAmountCents: 0,
      nextPayoutAmountCents: null,
      nextPayoutArrivalDate: null,
    },
  },
  history: { data: { entries: [], payouts: [], hasMore: false } },
  earnings: { data: { grossCents: 0, daily: [] } },
  status: { data: free },
  offer: { data: { amountCents: 9900 } },
  summary: { data: { sessions: [] } },
});

function mount() {
  const location = memoryLocation({ path: "/money" });
  return render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <div className="tf-root">
        <MoneyScreen />
      </div>
    </Router>
  );
}
const facts = () =>
  within(screen.getByRole("group", { name: "Money at a glance" }));
// an amount is written twice: once to see, rolling, and once for screen readers
const shows = (text: string | RegExp) =>
  facts().queryAllByText(text).length > 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  m.answers = answers();
  m.native = false;
});
afterEach(() => {
  resetHeld();
  resetToasts();
  vi.useRealTimers();
});

describe("Money screen facts", () => {
  it("shows Stripe's balance as ready to pay out when a bank is connected", () => {
    mount();
    expect(facts().getByText("Ready to pay out")).toBeTruthy();
    expect(shows("A$340.50")).toBe(true);
    expect(facts().queryByText("Not paid out yet")).toBeNull();
  });

  it("says Booked ahead is after the plan fee on Free, in words and when spoken", () => {
    mount();
    // A$1,000 booked, less the 2% plan fee
    expect(shows("A$980")).toBe(true);
    expect(facts().getByText(/after fees, to/)).toBeTruthy();
    expect(
      screen.getByRole("group", {
        name: /^Booked ahead, A\$980\.00 after the 2% plan fee, to/,
      })
    ).toBeTruthy();
  });

  it("leaves cash out of what is not paid out yet when no bank is connected", () => {
    m.answers.payout = {
      data: { connected: false, pendingAmountCents: 70000 },
    };
    m.answers.history = {
      data: {
        entries: [
          {
            id: 7,
            type: "balance",
            amountCents: 20000,
            platformFeeCents: 0,
            artistFeeCents: 0,
            netCents: 20000,
            payoutStatus: "pending",
            paymentMethod: "cash",
            createdAt: "2026-12-16 04:00:00",
            stripePaymentId: "manual_1",
            clientName: "Ava Rossi",
          },
        ],
        payouts: [],
        hasMore: false,
      },
    };
    mount();
    expect(facts().getByText("Not paid out yet")).toBeTruthy();
    expect(shows("A$500")).toBe(true);
    expect(facts().getByText(/Cash not included/)).toBeTruthy();
    expect(facts().getByRole("link", { name: "Connect bank" })).toBeTruthy();
  });

  it("does not say Connect bank or show A$0 while the balance loads or Stripe fails", () => {
    m.answers.payout = { loading: true };
    const view = mount();
    expect(facts().getByText("Ready to pay out")).toBeTruthy();
    expect(facts().queryByText("Connect bank")).toBeNull();
    view.unmount();
    m.answers.payout = {
      data: { connected: true, error: "Unable to fetch payout info" },
    };
    mount();
    expect(facts().getByText(/Stripe did not answer/)).toBeTruthy();
    expect(facts().queryByText("Not paid out yet")).toBeNull();
    expect(shows("A$0")).toBe(false);
    expect(facts().getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shows what is owed from the past range, and never 'All paid' while it loads", () => {
    const view = mount();
    expect(shows("A$450")).toBe(true);
    view.unmount();
    m.answers.before = { loading: true };
    mount();
    expect(facts().queryByText("All paid")).toBeNull();
    expect(screen.queryByText(/Every finished sitting is paid/)).toBeNull();
    expect(screen.getByText("Checking what is still owed")).toBeTruthy();
  });

  it("takes cash waiting on its Undo out of the fact and the section at once", () => {
    mount();
    expect(shows("A$450")).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: /Mark A\$450\.00 from Liam/ })
    );
    fireEvent.keyDown(
      screen.getByRole("button", { name: /Slide to mark A\$450 as cash/ }),
      { key: "Enter" }
    );
    // what a screen reader hears at once; the seen figure rolls down to it
    expect(facts().getByText("A$0", { selector: ".tf-sr" })).toBeTruthy();
    expect(facts().getByText("All paid")).toBeTruthy();
    expect(screen.getByText(/Every finished sitting is paid/)).toBeTruthy();
  });

  it("says when what is owed could not be checked", () => {
    m.answers.before = { error: new Error("down") };
    mount();
    expect(facts().getByText("Could not check")).toBeTruthy();
    expect(screen.queryByText(/Every finished sitting is paid/)).toBeNull();
    expect(
      screen.getByText("Could not check what is still owed.")
    ).toBeTruthy();
  });

  it("shows no booked money and no plan fee words when the plan could not be read", () => {
    m.answers.status = { error: new Error("billing down") };
    mount();
    expect(screen.queryByText(/plan fee/)).toBeNull();
    expect(screen.queryByText(/after fees, to/)).toBeNull();
    expect(shows("A$980")).toBe(false);
    expect(screen.getByText("Could not load all of your money.")).toBeTruthy();
  });
});

describe("Money screen in the native app", () => {
  it("shows the current plan only: no plan prices, costs or way to buy", () => {
    m.native = true;
    mount();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Current plan");
    expect(text).not.toMatch(
      /A\$99\b|A\$499\b|a month|upgrade|choose (pro|studio)|checkout|billing|subscribe|set up studio/i
    );
    expect(screen.queryByRole("radiogroup", { name: "Plans" })).toBeNull();
  });
});
