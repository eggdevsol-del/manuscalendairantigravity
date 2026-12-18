import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  calls: [] as { proc: string; input: unknown }[],
  acceptResult: { sessionPlanId: 777 } as { sessionPlanId: number },
  sheets: [] as string[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "sam", name: "Sam Carter" } }),
}));
vi.mock("@/lib/trpc", () => {
  const q = (key: string) => ({
    useQuery: (input?: { tab?: string }) => ({
      data: m.data[input?.tab ? `${key}:${input.tab}` : key],
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    }),
  });
  const mut = (proc: string) => ({
    useMutation: (opts?: { onSuccess?: (d: unknown) => void }) => ({
      isPending: false,
      error: null,
      mutate: (input: unknown, more?: { onSuccess?: (d: unknown) => void }) => {
        m.calls.push({ proc, input });
        const out = proc === "waitlist.accept" ? m.acceptResult : {};
        opts?.onSuccess?.(out);
        more?.onSuccess?.(out);
      },
    }),
  });
  return {
    trpc: {
      appointments: { getClientBookings: q("bookings") },
      sessionPlans: { getByClient: q("plans") },
      conversations: { list: q("conversations") },
      waitlist: {
        list: q("waitlist"),
        join: mut("waitlist.join"),
        leave: mut("waitlist.leave"),
        accept: mut("waitlist.accept"),
      },
      clientProfile: { getConsentForms: q("consent") },
      aftercare: { getForBooking: q("aftercare") },
      artistSettings: { getPublicByArtistId: q("settings") },
    },
  };
});
// the sheets have their own tests; here only which one opens, and with what
vi.mock("./FormsSheet", () => ({
  FormsSheet: ({ open, appointmentId }: any) => {
    if (open) m.sheets.push(`forms:${appointmentId}`);
    return open ? <div role="dialog" aria-label="Forms sheet" /> : null;
  },
}));
vi.mock("./AftercareSheet", () => ({
  AftercareSheet: ({ open }: any) =>
    open ? <div role="dialog" aria-label="Aftercare sheet" /> : null,
}));
vi.mock("../../pages/Checkout", () => ({
  SessionPlanCheckoutSheet: ({ sessionPlanId }: any) => (
    <div role="dialog" aria-label={`Deposit sheet ${sessionPlanId}`} />
  ),
  BalanceCheckoutSheet: ({ appointmentId }: any) => (
    <div role="dialog" aria-label={`Balance sheet ${appointmentId}`} />
  ),
}));
globalThis.ResizeObserver ||= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

import { MyBooking } from "./MyBooking";
import { markBalancePaying } from "./payingMark";

const NOW = new Date("2026-12-18T00:00:00Z");
const day = (n: number, h = 0) =>
  new Date(+NOW + n * 864e5 + h * 36e5).toISOString();

function sitting(p: Record<string, unknown> = {}) {
  return {
    id: 501,
    sessionPlanId: 302,
    startsAt: day(5),
    endsAt: day(5, 4),
    timeZone: "Australia/Melbourne",
    status: "confirmed",
    title: null,
    projectName: "Half sleeve",
    sessionIndex: 1,
    sessionTotal: 1,
    serviceName: null,
    studioName: "Harbour Street Tattoo",
    artist: { id: "kai", name: "Kai Nakamura" },
    amountPaidCents: 15000,
    depositPaidCents: 15000,
    estimateCents: 75000,
    balanceDueCents: 60000,
    paymentStatus: "deposit_paid",
    paymentRequest: null as null | {
      id: number;
      amountCents: number;
      token: string;
    },
    pendingFormCount: 0,
    completedAt: null,
    conversationId: 102,
    ...p,
  };
}
const quote = {
  id: 301,
  status: "pending",
  conversationId: 101,
  projectName: "Peonies",
  totalEstimateCents: 150000,
  depositTotalCents: 37500,
  platformFeeCents: 1275,
  paymentState: null as string | null,
  requiresDeposit: true,
  items: [
    {
      id: 1,
      sessionIndex: 1,
      startsAt: day(20),
      durationMinutes: 240,
      estimateCents: 150000,
      depositCents: 37500,
    },
  ],
  artist: { id: "mia", name: "Mia Rossi" },
};
function given(p: {
  upcoming?: unknown[];
  past?: unknown[];
  plans?: unknown[];
  waitlist?: unknown[];
  requests?: unknown[];
}) {
  m.data = {
    "bookings:upcoming": {
      appointments: p.upcoming ?? [],
      pendingRequests: p.requests ?? [],
      pendingConsults: [],
    },
    "bookings:past": { appointments: p.past ?? [] },
    plans: p.plans ?? [],
    waitlist: p.waitlist ?? [],
    consent: [],
    conversations: [],
  };
}
const nextCard = () =>
  screen.getByRole("region", { name: "Next" }) as HTMLElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  m.calls = [];
  m.sheets = [];
  sessionStorage.clear();
  window.history.replaceState(null, "", "/home");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("My booking's Pay", () => {
  it("goes to the payment request's page when the artist sent one, with the booking fee", () => {
    given({
      upcoming: [
        sitting({
          paymentRequest: { id: 9, amountCents: 60000, token: "pr_kai" },
        }),
      ],
    });
    render(<MyBooking />);
    const pay = screen.getByRole("link", { name: "Pay A$620.40" });
    expect(pay.getAttribute("href")).toBe("/pay/pr_kai");
    expect(nextCard().textContent).toMatch(
      /A\$600\.00 balance plus A\$20\.40 booking fee/
    );
  });
  it("opens the balance checkout when there is no request", () => {
    given({
      upcoming: [sitting({ status: "completed", completedAt: day(-1) })],
    });
    render(<MyBooking />);
    fireEvent.click(screen.getByRole("button", { name: "Pay A$620.40" }));
    expect(
      screen.getByRole("dialog", { name: "Balance sheet 501" })
    ).toBeTruthy();
  });
  it("says Confirming, and never offers Pay, while a card payment from this device is confirmed", () => {
    const s = sitting({
      paymentRequest: { id: 9, amountCents: 60000, token: "pr_kai" },
    });
    given({ upcoming: [s] });
    markBalancePaying({
      appointmentId: 501,
      balanceDueCents: 60000,
      requestId: 9,
    });
    render(<MyBooking />);
    expect(screen.getByText("Confirming")).toBeTruthy();
    expect(screen.getByText(/Please do not pay again/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^Pay/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Check payment status" })
    ).toBeTruthy();
  });
  it("offers Pay again once the server's balance has changed", () => {
    given({
      upcoming: [
        sitting({
          balanceDueCents: 30000,
          paymentRequest: { id: 10, amountCents: 30000, token: "pr_2" },
        }),
      ],
    });
    markBalancePaying({
      appointmentId: 501,
      balanceDueCents: 60000,
      requestId: 9,
    });
    render(<MyBooking />);
    expect(screen.getByRole("link", { name: /^Pay A\$/ })).toBeTruthy();
    expect(sessionStorage.getItem("tf-balance-paying")).toBeNull();
  });
});

describe("a deposit", () => {
  it("opens the quote's checkout with the deposit and fee", () => {
    given({
      plans: [
        {
          ...quote,
          items: [
            { ...quote.items[0], estimateCents: 75000 },
            { ...quote.items[0], id: 2, estimateCents: 75000 },
          ],
        },
      ],
    });
    render(<MyBooking />);
    expect(nextCard().textContent).toMatch(
      /A\$375\.00 deposit plus A\$12\.75 booking fee\. The rest is paid on each sitting day/
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Pay deposit A$387.75" })
    );
    expect(
      screen.getByRole("dialog", { name: "Deposit sheet 301" })
    ).toBeTruthy();
  });
  it("says a pay-in-full quote pays for the whole booking", () => {
    given({
      plans: [{ ...quote, depositTotalCents: 150000, platformFeeCents: 5100 }],
    });
    render(<MyBooking />);
    expect(nextCard().textContent).toMatch(/This pays for the whole booking/);
    expect(nextCard().textContent).not.toMatch(/each sitting day/);
    expect(screen.queryByText("On the days")).toBeNull();
  });
  it("never offers Pay while it is being confirmed", () => {
    given({
      plans: [{ ...quote, paymentState: "succeeded", requiresDeposit: false }],
    });
    render(<MyBooking />);
    expect(nextCard().textContent).toMatch(/you do not need to pay again/);
    expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
  });
  it("is honest when the payment could not be checked", () => {
    given({
      plans: [{ ...quote, paymentState: "unverified", requiresDeposit: false }],
    });
    render(<MyBooking />);
    expect(nextCard().textContent).toMatch(/could not check this payment/);
    expect(nextCard().textContent).not.toMatch(/bank has the payment/);
    expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
  });
});

describe("a date the artist has not confirmed", () => {
  it("is not called held, and the next step is a message", () => {
    given({
      upcoming: [
        sitting({
          status: "pending",
          paymentStatus: "pending_deposit",
          depositPaidCents: 0,
          amountPaidCents: 0,
          balanceDueCents: 75000,
        }),
      ],
    });
    render(<MyBooking />);
    expect(document.body.textContent).toMatch(
      /Waiting for Kai to confirm this date/
    );
    expect(document.body.textContent).not.toMatch(
      /You are all set|everything is paid|date is held/
    );
    expect(
      screen.getByRole("link", { name: "Message Kai" }).getAttribute("href")
    ).toBe("/chat/102");
  });
});

describe("?action=forms", () => {
  it("opens the Forms sheet for the sitting in focus, once", () => {
    window.history.replaceState(null, "", "/home?action=forms");
    given({ upcoming: [sitting({ pendingFormCount: 2, balanceDueCents: 0 })] });
    const view = render(<MyBooking />);
    expect(screen.getByRole("dialog", { name: "Forms sheet" })).toBeTruthy();
    view.rerender(<MyBooking />);
    expect(new Set(m.sheets)).toEqual(new Set(["forms:501"]));
  });
});

describe("an earlier time", () => {
  const held = sitting({ balanceDueCents: 0 });
  it("joins and leaves the list with the server's own inputs", () => {
    given({ upcoming: [held] });
    render(<MyBooking />);
    fireEvent.click(screen.getByRole("button", { name: /Earlier time/ }));
    fireEvent.change(screen.getByLabelText("A note for Kai (optional)"), {
      target: { value: " Mornings " },
    });
    fireEvent.click(
      screen.getByRole("switch", { name: "Tell me if an earlier time opens" })
    );
    expect(m.calls).toEqual([
      {
        proc: "waitlist.join",
        input: { conversationId: 102, note: "Mornings" },
      },
    ]);
    cleanup();
    m.calls = [];
    given({
      upcoming: [held],
      waitlist: [
        {
          id: 44,
          conversationId: 102,
          note: null,
          status: "waiting",
          startsAt: null,
          durationMinutes: null,
          estimateCents: null,
          depositCents: null,
          expiresAt: null,
          sessionPlanId: null,
          planStatus: null,
          expired: false,
        },
      ],
    });
    render(<MyBooking />);
    fireEvent.click(screen.getByRole("button", { name: /Earlier time/ }));
    fireEvent.click(
      screen.getByRole("switch", { name: "Tell me if an earlier time opens" })
    );
    expect(m.calls).toEqual([{ proc: "waitlist.leave", input: { id: 44 } }]);
  });
  it("takes an offered time and goes straight to its deposit, keeping the held sitting", () => {
    given({
      upcoming: [
        sitting({
          paymentRequest: { id: 9, amountCents: 60000, token: "pr_kai" },
        }),
      ],
      waitlist: [
        {
          id: 45,
          conversationId: 102,
          note: null,
          status: "offered",
          startsAt: day(2),
          durationMinutes: 180,
          estimateCents: 60000,
          depositCents: 15000,
          expiresAt: day(1),
          sessionPlanId: null,
          planStatus: null,
          expired: false,
        },
      ],
    });
    render(<MyBooking />);
    const offer = screen.getByRole("region", {
      name: "An earlier time has opened",
    });
    expect(offer.textContent).toMatch(/sitting stays as it is/);
    expect(offer.textContent).not.toMatch(/Nothing is held/);
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Take it, review the deposit" })
      );
    });
    expect(m.calls).toEqual([{ proc: "waitlist.accept", input: { id: 45 } }]);
    expect(
      screen.getByRole("dialog", { name: "Deposit sheet 777" })
    ).toBeTruthy();
  });
});

describe("while loading", () => {
  it("shows no artist's orb until the bookings are in", async () => {
    given({ upcoming: [sitting()] });
    const trpc = (await import("@/lib/trpc")).trpc as any;
    const real = trpc.sessionPlans.getByClient.useQuery;
    trpc.sessionPlans.getByClient.useQuery = () => ({
      data: undefined,
      isLoading: true,
      error: null,
      refetch: vi.fn(),
    });
    try {
      render(<MyBooking />);
      expect(screen.getByText("Tattoi")).toBeTruthy();
      expect(screen.queryByRole("link", { name: /Kai Nakamura/ })).toBeNull();
    } finally {
      trpc.sessionPlans.getByClient.useQuery = real;
    }
  });
});
