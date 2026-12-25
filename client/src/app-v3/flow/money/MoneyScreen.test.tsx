import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

type Answer = { data?: unknown; error?: unknown; loading?: boolean };
const m = vi.hoisted(() => ({
  answers: {} as Record<string, Answer>,
  native: false,
  monday: 0,
  /** How far back the finished sittings still owing were asked for. */
  before: null as Date | null,
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  practice: null as null | { simulate: () => void },
  // payment history: the pages read so far, whether more are left, and what was asked for
  pages: [] as { entries: unknown[]; nextCursor: string | null }[],
  hasNext: false,
  ledgerInputs: [] as any[],
  ledgerOptions: [] as any[],
  fetchNext: vi.fn(),
  sampleEnabled: [] as boolean[],
}));
vi.mock("@/lib/platform", () => ({ isNativeApp: () => m.native }));
vi.mock("../sitting", () => ({ openSitting: vi.fn() }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "me", name: "Jess Hartley" } }),
}));
vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => m.practice,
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
      artistSettings: {
        get: {
          useQuery: () => ({ data: { timeZone: m.zone }, isLoading: false }),
        },
      },
      appointments: {
        // the past range is the second call: finished sittings still owing
        getArtistCalendar: {
          useQuery: (input: { startDate: Date }) => {
            if (input.startDate.getTime() >= m.monday)
              return answer("calendar");
            m.before = input.startDate;
            return answer("before");
          },
        },
      },
      payouts: {
        nextPayout: q("payout"),
        payoutHistory: {
          useQuery: (_input: unknown, opts?: { enabled?: boolean }) => {
            m.sampleEnabled.push(opts?.enabled !== false);
            return answer("history");
          },
        },
        ledgerHistory: {
          useInfiniteQuery: (input: unknown, opts: any) => {
            m.ledgerInputs.push(input);
            m.ledgerOptions.push(opts);
            const a = answer("ledger");
            // as the server does: rows before a start the screen asks for are not sent
            const from = (input as { from?: string }).from;
            const pages = from
              ? m.pages.map(page => ({
                  ...page,
                  entries: page.entries.filter(
                    (e: any) =>
                      new Date(e.createdAt.replace(" ", "T") + "Z") >=
                      new Date(from)
                  ),
                }))
              : m.pages;
            return {
              ...a,
              data: a.isLoading || a.error ? undefined : { pages },
              hasNextPage: m.hasNext,
              isFetchingNextPage: false,
              fetchNextPage: m.fetchNext,
            };
          },
        },
        earningsBreakdown: q("earnings"),
        refundPreview: q("preview"),
        refundTransaction: mutation(),
      },
      sessionPlans: { artistBoard: q("board") },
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
import { owedSince } from "../home/homeData";
import { mondayOf } from "./moneyData";
import { MoneyScreen } from "./MoneyScreen";

// Thursday 17 December 2026, 10 am
const NOW = new Date(2026, 11, 17, 10).getTime();
m.monday = mondayOf(NOW, m.zone);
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
  ledger: { data: true },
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
  m.practice = null;
  m.pages = [{ entries: [], nextCursor: null }];
  m.hasNext = false;
  m.ledgerInputs = [];
  m.ledgerOptions = [];
  m.sampleEnabled = [];
  m.fetchNext.mockClear();
});

const entry = (id: number, createdAt: string, o: object = {}) => ({
  id,
  type: "deposit",
  amountCents: 10000,
  platformFeeCents: 340,
  artistFeeCents: 200,
  netCents: 9800,
  payoutStatus: "pending",
  paymentMethod: "card",
  createdAt,
  stripePaymentId: `pi_${id}`,
  clientName: `Client ${id}`,
  ...o,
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
        name: /^Booked ahead, A\$980\.00 after the 2% artist fee, to/,
      })
    ).toBeTruthy();
  });

  it("shows the server's not paid out yet as it is, with cash already left out and shown in hand", () => {
    // the server leaves the A$200 cash out; the screen takes nothing more off
    m.answers.payout = {
      data: { connected: false, pendingAmountCents: 50000 },
    };
    m.pages = [
      {
        entries: [
          entry(7, "2026-12-16 04:00:00", {
            type: "balance",
            amountCents: 20000,
            platformFeeCents: 0,
            artistFeeCents: 0,
            netCents: 20000,
            paymentMethod: "cash",
            stripePaymentId: "manual_1",
            clientName: "Ava Rossi",
          }),
        ],
        nextCursor: null,
      },
    ];
    mount();
    expect(facts().getByText("Not paid out yet")).toBeTruthy();
    expect(shows("A$500")).toBe(true);
    expect(shows("A$300")).toBe(false);
    expect(facts().getByText(/Cash not included/)).toBeTruthy();
    expect(facts().getByRole("link", { name: "Connect bank" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Ava Rossi, Balance, .*In hand/ })
    ).toBeTruthy();
  });

  it("writes the balance and the next payout in the bank's currency, and takings in Australian dollars", () => {
    m.answers.payout = {
      data: {
        connected: true,
        availableAmountCents: 34050,
        pendingAmountCents: 0,
        nextPayoutAmountCents: 34050,
        nextPayoutArrivalDate: "2026-12-18T00:00:00.000Z",
        currency: "nzd",
      },
    };
    mount();
    expect(document.body.textContent).toMatch(/NZ\$340/);
    // "NZ$340" also ends in "$340": the Australian form must not appear at all
    expect(document.body.textContent).not.toMatch(/A\$340/);
    // what clients owe is still in Australian dollars
    expect(shows("A$450")).toBe(true);
  });

  it("looks for money still owed over the same 180 days as Home", () => {
    mount();
    expect(m.before?.getTime()).toBe(owedSince(NOW, m.zone));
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
    expect(screen.queryByText(/artist fee/)).toBeNull();
    expect(screen.queryByText(/after fees, to/)).toBeNull();
    expect(shows("A$980")).toBe(false);
    expect(screen.getByText("Could not load all of your money.")).toBeTruthy();
  });
});

describe("Money screen payment history", () => {
  it("reads the ledger up to the end of this week, in local time, and never the Stripe payout list", () => {
    mount();
    const input = m.ledgerInputs[0];
    // no start, so the pages walk back past the river's eight weeks
    expect(input.from).toBeUndefined();
    expect(new Date(input.to).getTime()).toBe(new Date(2026, 11, 21).getTime());
    expect(input.limit).toBe(50);
    expect(input.cursor).toBeUndefined();
    expect(m.ledgerOptions[0].enabled).toBe(true);
    expect(
      m.ledgerOptions[0].getNextPageParam({ entries: [], nextCursor: "abc" })
    ).toBe("abc");
    expect(
      m.ledgerOptions[0].getNextPageParam({ entries: [], nextCursor: null })
    ).toBeUndefined();
    expect(m.sampleEnabled.every(on => !on)).toBe(true);
  });

  it("opens the list with Show more, then reads the next page with the next Show more", () => {
    m.pages = [
      {
        entries: Array.from({ length: 8 }, (_, i) =>
          entry(20 - i, `2026-12-${String(16 - i).padStart(2, "0")} 01:00:00`)
        ),
        nextCursor: "page2",
      },
    ];
    m.hasNext = true;
    mount();
    const recent = () =>
      screen
        .getAllByRole("button", { name: /^Client \d+, Deposit/ })
        .filter(b =>
          b
            .closest(".tf-money-section")
            ?.textContent?.includes("Recent payments")
        );
    expect(recent()).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(recent()).toHaveLength(8);
    expect(m.fetchNext).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(m.fetchNext).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Show fewer" })).toBeTruthy();
  });

  it("lists a quiet artist's payments from before the river's eight weeks", () => {
    // the last payment was more than ten weeks ago
    m.pages = [
      {
        entries: [
          entry(4, "2026-10-01 01:00:00"),
          entry(3, "2026-09-20 01:00:00"),
        ],
        nextCursor: null,
      },
    ];
    mount();
    expect(screen.queryByText(/No payments yet/)).toBeNull();
    expect(screen.getByRole("button", { name: /^Client 4,/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Client 3,/ })).toBeTruthy();
  });

  it("appends the next page's rows to the list", () => {
    m.pages = [
      { entries: [entry(9, "2026-12-16 01:00:00")], nextCursor: "page2" },
      {
        entries: [
          entry(9, "2026-12-16 01:00:00"),
          entry(8, "2026-12-15 01:00:00"),
        ],
        nextCursor: null,
      },
    ];
    mount();
    expect(screen.getAllByRole("button", { name: /^Client 9,/ })).toHaveLength(
      1
    );
    expect(screen.getByRole("button", { name: /^Client 8,/ })).toBeTruthy();
  });

  it("offers older payments for a week the pages read so far do not reach", () => {
    m.pages = [
      { entries: [entry(9, "2026-12-16 01:00:00")], nextCursor: "page2" },
    ];
    m.hasNext = true;
    mount();
    // one week back on the river, from the keyboard
    fireEvent.keyDown(
      screen.getByRole("slider", { name: "Week on the money river" }),
      {
        key: "ArrowLeft",
      }
    );
    expect(
      screen.getByText("This week is older than the payments read so far.")
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Load older payments" })
    );
    expect(m.fetchNext).toHaveBeenCalledTimes(1);
  });

  it("says when payment history could not be read, and tries again", () => {
    m.answers.ledger = { error: new Error("down") };
    mount();
    expect(screen.getByText("Could not load your payments.")).toBeTruthy();
  });

  it("keeps practice on its sample payments", () => {
    m.practice = { simulate: vi.fn() };
    m.answers.history = {
      data: {
        entries: [entry(5, "2026-12-16 01:00:00")],
        payouts: [],
        hasMore: false,
      },
    };
    mount();
    expect(m.ledgerOptions[0].enabled).toBe(false);
    expect(m.sampleEnabled[0]).toBe(true);
    expect(screen.getByRole("button", { name: /^Client 5,/ })).toBeTruthy();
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
