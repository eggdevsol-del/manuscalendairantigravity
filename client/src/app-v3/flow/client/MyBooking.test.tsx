import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  calls: [] as { proc: string; input: unknown }[],
  acceptResult: { sessionPlanId: 777 } as { sessionPlanId: number },
  sheets: [] as string[],
  errors: {} as Record<string, { message: string }>,
  /** reschedules.freeStarts, and whether the screen asked for it. */
  freeAsked: [] as unknown[],
  /** What a mutation answers with, by procedure (default {}). */
  results: {} as Record<string, unknown>,
  toasts: [] as { text: string; tone?: string }[],
}));
vi.mock("../Toast", async importOriginal => ({
  ...(await importOriginal<typeof import("../Toast")>()),
  toast: (text: string, options?: { tone?: string }) =>
    m.toasts.push({ text, tone: options?.tone }),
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
      error: m.errors[proc] ?? null,
      mutate: (input: unknown, more?: { onSuccess?: (d: unknown) => void }) => {
        m.calls.push({ proc, input });
        if (m.errors[proc]) return;
        const out =
          proc === "waitlist.accept" ? m.acceptResult : (m.results[proc] ?? {});
        opts?.onSuccess?.(out);
        more?.onSuccess?.(out);
      },
    }),
  });
  return {
    trpc: {
      appointments: {
        getClientBookings: q("bookings"),
        update: mut("appointments.update"),
      },
      sessionPlans: { getByClient: q("plans") },
      conversations: { list: q("conversations") },
      waitlist: {
        list: q("waitlist"),
        join: mut("waitlist.join"),
        leave: mut("waitlist.leave"),
        accept: mut("waitlist.accept"),
        takeAsMove: mut("waitlist.takeAsMove"),
      },
      clientProfile: { getConsentForms: q("consent") },
      aftercare: { getForBooking: q("aftercare") },
      artistSettings: { getPublicByArtistId: q("settings") },
      reschedules: {
        list: q("moves"),
        freeStarts: {
          useQuery: (input: unknown, opts?: { enabled?: boolean }) => {
            if (opts?.enabled === false)
              return {
                data: undefined,
                isLoading: false,
                error: null,
                refetch: vi.fn(),
              };
            m.freeAsked.push(input);
            return {
              data: m.data.free,
              isLoading: false,
              error: null,
              refetch: vi.fn(),
            };
          },
        },
        ask: mut("reschedules.ask"),
        resolve: mut("reschedules.resolve"),
      },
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
  zones?: Record<string, string>;
}) {
  m.data = {
    "bookings:upcoming": {
      appointments: p.upcoming ?? [],
      pendingRequests: p.requests ?? [],
      pendingConsults: [],
      artistTimeZones: p.zones ?? {},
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
  m.errors = {};
  m.freeAsked = [];
  m.results = {};
  m.toasts = [];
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
  it("says the rest is paid on the day for a single sitting", () => {
    given({ plans: [{ ...quote, items: [quote.items[0]] }] });
    render(<MyBooking />);
    expect(nextCard().textContent).toMatch(/The rest is paid on the day, with its own booking fee/);
    expect(nextCard().textContent).not.toMatch(/each sitting day/);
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
    // a card payment waits on Stripe, not the bank: say only what is known
    expect(nextCard().textContent).toMatch(/Your payment was sent/);
    expect(nextCard().textContent).not.toMatch(/bank/);
    expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
  });
  it("is honest when the payment could not be checked", () => {
    given({
      plans: [{ ...quote, paymentState: "unverified", requiresDeposit: false }],
    });
    render(<MyBooking />);
    expect(nextCard().textContent).toMatch(/could not check this payment/);
    expect(nextCard().textContent).not.toMatch(/Your payment was sent/);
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

describe("?action=aftercare", () => {
  it("opens the aftercare plan of the sitting just finished, once", () => {
    window.history.replaceState(
      null,
      "",
      "/projects/102?session=501&action=aftercare"
    );
    given({
      upcoming: [
        sitting({
          status: "completed",
          completedAt: day(-2),
          balanceDueCents: 0,
        }),
      ],
    });
    render(<MyBooking />);
    expect(
      screen.getByRole("dialog", { name: "Aftercare sheet" })
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Forms sheet" })).toBeNull();
  });
  it("opens nothing without a finished sitting", () => {
    window.history.replaceState(null, "", "/home?action=aftercare");
    given({ upcoming: [sitting({ balanceDueCents: 0 })] });
    render(<MyBooking />);
    expect(
      screen.queryByRole("dialog", { name: "Aftercare sheet" })
    ).toBeNull();
  });
});

describe("the aftercare plan ahead of a confirmed sitting", () => {
  const plan = {
    template: {
      phases: [
        {
          id: -1,
          fromDay: 1,
          toDay: 2,
          label: "Fresh",
          instruction: "Keep the wrap on.",
        },
      ],
    },
    upcoming: true,
    daysSince: 0,
    totalDays: 42,
    isHealed: false,
  };
  it("lets the client read the plan before the day, with no healing day", () => {
    given({ upcoming: [sitting({ balanceDueCents: 0 })] });
    m.data.aftercare = plan;
    render(<MyBooking />);
    const tile = screen.getByRole("button", {
      name: "Healing, Read your plan",
    });
    expect(tile.textContent).not.toMatch(/Day 0/);
    fireEvent.click(tile);
    expect(
      screen.getByRole("dialog", { name: "Aftercare sheet" })
    ).toBeTruthy();
  });
  it("stays as before with no plan to read", () => {
    given({ upcoming: [sitting({ balanceDueCents: 0 })] });
    render(<MyBooking />);
    expect(screen.queryByRole("button", { name: /^Healing/ })).toBeNull();
    expect(screen.getByText("After your sitting")).toBeTruthy();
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

describe("Need to move?", () => {
  // Kai's sitting: Wed 23 Dec, 11:00 am in Melbourne
  const free = (p: Record<string, unknown> = {}) => ({
    timeZone: "Australia/Melbourne",
    canAsk: true,
    reason: null,
    noticeHours: 72,
    starts: [day(6), day(6, 2), day(8, 1)],
    ...p,
  });
  const openMove = () =>
    fireEvent.click(screen.getByRole("button", { name: /Need to move\?/ }));
  const group = () =>
    within(document.querySelector('[data-group="move"]') as HTMLElement);

  it("offers the artist's free starts by day and asks for the one chosen", () => {
    given({ upcoming: [sitting()] });
    m.data.free = free();
    m.data.moves = [];
    render(<MyBooking />);
    expect(m.freeAsked).toHaveLength(0);
    openMove();
    expect(m.freeAsked[0]).toEqual({ appointmentId: 501 });
    expect(screen.getByText(/Kai asks for 72 hours of notice/)).toBeTruthy();
    const days = screen.getByRole("group", { name: "Day" });
    expect(
      Array.from(days.querySelectorAll("button")).map(b => b.textContent)
    ).toEqual(["Thu 24 Dec2 times", "Sat 26 Dec1 time"]);
    const ask = screen.getByRole("button", { name: "Choose a time" });
    expect((ask as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "1:00 pm" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Ask for Thu 24 Dec, 1:00 pm" })
    );
    expect(m.calls).toEqual([
      {
        proc: "reschedules.ask",
        input: { appointmentId: 501, startsAt: day(6, 2) },
      },
    ]);
  });

  it("shows the server's refusal when the time was taken meanwhile", () => {
    given({ upcoming: [sitting()] });
    m.data.free = free();
    m.data.moves = [];
    m.errors["reschedules.ask"] = {
      message: "That time is no longer free. Choose another.",
    };
    render(<MyBooking />);
    openMove();
    fireEvent.click(screen.getByRole("button", { name: "11:00 am" }));
    fireEvent.click(screen.getByRole("button", { name: /^Ask for/ }));
    expect(screen.getByRole("alert").textContent).toBe(
      "That time is no longer free. Choose another."
    );
  });

  it("says why it cannot be moved inside the artist's notice, with the way to message", () => {
    given({ upcoming: [sitting()] });
    m.data.free = free({
      canAsk: false,
      starts: [],
      reason:
        "Your sitting is less than 72 hours away, so it can no longer be moved here. Message your artist instead.",
    });
    m.data.moves = [];
    render(<MyBooking />);
    openMove();
    expect(
      screen.getByText(/less than 72 hours away, so it can no longer be moved/)
    ).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Day" })).toBeNull();
    expect(
      group().getByRole("link", { name: "Message Kai" }).getAttribute("href")
    ).toBe("/chat/102");
  });

  it("waits for the artist with Withdraw while the ask is open", () => {
    given({ upcoming: [sitting()] });
    m.data.moves = [
      {
        id: 32,
        appointmentId: 501,
        initiator: "client",
        startsAt: day(6, 2),
        expiresAt: day(1),
      },
    ];
    render(<MyBooking />);
    expect(
      screen.getByText(/Asked for Thu 24 Dec, 1:00 pm, waiting for Kai/)
    ).toBeTruthy();
    openMove();
    // no free times are read while an ask waits
    expect(m.freeAsked).toHaveLength(0);
    expect(
      screen.getByText(/Kai has until Sat 19 Dec, 11:00 am to answer/)
    ).toBeTruthy();
    m.results["reschedules.resolve"] = { status: "withdrawn" };
    fireEvent.click(screen.getByRole("button", { name: "Withdraw request" }));
    expect(m.calls).toEqual([
      { proc: "reschedules.resolve", input: { id: 32, action: "withdraw" } },
    ]);
    expect(m.toasts).toEqual([
      { text: "Request withdrawn. Your sitting stays as it is" },
    ]);
  });

  it("says the sitting moved when the artist agreed just before Withdraw", () => {
    given({ upcoming: [sitting()] });
    m.data.moves = [
      {
        id: 32,
        appointmentId: 501,
        initiator: "client",
        startsAt: day(6, 2),
        expiresAt: day(1),
      },
    ];
    // the artist's Agree took the lock first: the withdraw reads the answer it left
    m.results["reschedules.resolve"] = { status: "accepted" };
    render(<MyBooking />);
    openMove();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw request" }));
    expect(m.toasts).toEqual([
      {
        text: "Kai had already agreed. Your sitting is now Thu 24 Dec, 1:00 pm",
        tone: "attention",
      },
    ]);
    expect(JSON.stringify(m.toasts)).not.toMatch(/stays as it is/);
  });

  it("says the request had already closed when it ran out or was declined", () => {
    given({ upcoming: [sitting()] });
    m.data.moves = [
      {
        id: 32,
        appointmentId: 501,
        initiator: "client",
        startsAt: day(6, 2),
        expiresAt: day(1),
      },
    ];
    m.results["reschedules.resolve"] = { status: "declined" };
    render(<MyBooking />);
    openMove();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw request" }));
    expect(m.toasts).toEqual([
      { text: "This request had already closed. Your sitting stays as it is" },
    ]);
  });

  it("sends the client to the thread to answer the artist's proposal", () => {
    given({ upcoming: [sitting()] });
    m.data.moves = [
      {
        id: 33,
        appointmentId: 501,
        initiator: "artist",
        startsAt: day(7),
        expiresAt: day(1),
      },
    ];
    render(<MyBooking />);
    openMove();
    expect(
      group().getByRole("button", { name: /Need to move/ }).textContent
    ).toMatch(/Kai proposed Fri 25 Dec, 11:00 am/);
    expect(
      group().getByText("Kai proposed Fri 25 Dec, 11:00 am", {
        selector: ".tf-status-line",
      })
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Answer in messages" })
        .getAttribute("href")
    ).toBe("/chat/102");
    expect(screen.queryByRole("button", { name: /Withdraw/ })).toBeNull();
  });

  it("says when there is no free time to choose", () => {
    given({ upcoming: [sitting()] });
    m.data.free = free({ starts: [] });
    m.data.moves = [];
    render(<MyBooking />);
    openMove();
    expect(screen.getByText(/no free time of this length/)).toBeTruthy();
  });
});

/* ---------------------------------------------------------------- batch 4: offers, moves, arriving */
const offeredEntry = (p: Record<string, unknown> = {}) => ({
  id: 45,
  conversationId: 102,
  note: null,
  status: "offered",
  startsAt: day(2),
  durationMinutes: 240,
  estimateCents: 60000,
  depositCents: 15000,
  expiresAt: day(1),
  sessionPlanId: null,
  planStatus: null,
  expired: false,
  ...p,
});

describe("an offered time is on the artist's clock", () => {
  it.each([
    // 10 am on 20 December in Sydney, daylight saving time
    ["Australia/Sydney", /20 Dec.*10:00 am/, "Sydney"],
    ["Australia/Perth", /20 Dec.*7:00 am/, "Perth"],
    ["Pacific/Auckland", /20 Dec.*12:00 pm/, "Auckland"],
  ])("in %s, named for a client elsewhere", (timeZone, words, place) => {
    given({
      upcoming: [sitting({ timeZone })],
      waitlist: [offeredEntry({ startsAt: "2026-12-19T23:00:00.000Z" })],
    });
    render(<MyBooking />);
    const card = screen.getByRole("region", {
      name: "An earlier time has opened",
    });
    expect(card.querySelector(".tf-mb-offer-when")?.textContent).toMatch(words);
    const elsewhere =
      Intl.DateTimeFormat().resolvedOptions().timeZone !== timeZone;
    expect(
      !!within(card).queryByText(`Times are in ${place} time.`)
    ).toBe(elsewhere);
  });
});

describe("how firmly an offered time is theirs", () => {
  const card = () =>
    screen.getByRole("region", {
      name: /An earlier time has opened|Earlier time you took/,
    }).textContent;

  it("says a personal offer is kept until it closes, before and after taking it", () => {
    const kept = { sharedOffer: false, keptUntil: day(1) };
    given({ waitlist: [offeredEntry(kept)], upcoming: [sitting({ endsAt: day(5, 3) })] });
    const { unmount } = render(<MyBooking />);
    expect(card()).toMatch(/This time is kept for you until/);
    unmount();
    given({
      waitlist: [
        offeredEntry({
          ...kept,
          status: "accepted",
          sessionPlanId: 7,
          planStatus: "pending",
        }),
      ],
      upcoming: [sitting({ endsAt: day(5, 3) })],
    });
    render(<MyBooking />);
    expect(card()).toMatch(/This time is kept for you until/);
    expect(card()).not.toMatch(/Others were offered/);
  });

  it("keeps the first deposit wording for a time sent to several people", () => {
    given({
      waitlist: [offeredEntry({ sharedOffer: true, keptUntil: null })],
      upcoming: [sitting({ endsAt: day(5, 3) })],
    });
    render(<MyBooking />);
    expect(card()).toMatch(
      /Others were offered this time too\. The first deposit paid books it\./
    );
    expect(card()).not.toMatch(/Nothing is held/);
  });
});

describe("a last-minute time", () => {
  it("shows the reduced price against the usual one and takes it like any offer", () => {
    given({
      upcoming: [sitting({ endsAt: day(5, 3) })],
      waitlist: [
        offeredEntry({
          source: "slot_offer",
          serviceName: "Flash",
          estimateCents: 45000,
          listEstimateCents: 60000,
        }),
      ],
    });
    render(<MyBooking />);
    const card = screen.getByRole("region", { name: "A last-minute time" });
    expect(card.textContent).toMatch(/Flash/);
    expect(card.textContent).toMatch(/usually/);
    act(() => {
      fireEvent.click(
        within(card).getByRole("button", {
          name: "Take it, review the deposit",
        })
      );
    });
    expect(m.calls).toEqual([{ proc: "waitlist.accept", input: { id: 45 } }]);
  });

  it("is never shown as a place on the waitlist", () => {
    given({
      upcoming: [sitting({ balanceDueCents: 0 })],
      waitlist: [offeredEntry({ source: "slot_offer" })],
    });
    render(<MyBooking />);
    fireEvent.click(screen.getByRole("button", { name: /Earlier time/ }));
    expect(
      screen
        .getByRole("switch", { name: "Tell me if an earlier time opens" })
        .getAttribute("aria-checked")
    ).toBe("false");
  });
});

describe("taking an earlier time instead of a booking", () => {
  it("offers the move when a later sitting is the same length, with no deposit to pay", () => {
    m.results["waitlist.takeAsMove"] = {
      moved: true,
      appointmentId: 501,
      startsAt: day(2),
    };
    given({
      upcoming: [sitting()],
      waitlist: [offeredEntry()],
    });
    render(<MyBooking />);
    const card = screen.getByRole("region", {
      name: "An earlier time has opened",
    });
    expect(card.textContent).toMatch(/nothing to pay now/);
    act(() => {
      fireEvent.click(
        within(card).getByRole("button", {
          name: "Take it instead of my booking",
        })
      );
    });
    expect(m.calls).toEqual([
      {
        proc: "waitlist.takeAsMove",
        input: { id: 45, appointmentId: 501 },
      },
    ]);
    expect(m.toasts[0].text).toMatch(/^Your booking moved to/);
    // the new-booking way is still there
    expect(
      within(card).getByRole("button", {
        name: "Take it as a new booking, review the deposit",
      })
    ).toBeTruthy();
  });

  it("does not offer the move for a sitting of another length", () => {
    given({
      upcoming: [sitting()],
      waitlist: [offeredEntry({ durationMinutes: 180 })],
    });
    render(<MyBooking />);
    expect(
      screen.queryByRole("button", { name: "Take it instead of my booking" })
    ).toBeNull();
  });

  it("shows the server's refusal and reads the offers again", () => {
    m.errors["waitlist.takeAsMove"] = {
      message: "This offer is for a different length; ask your artist",
    };
    given({ upcoming: [sitting()], waitlist: [offeredEntry()] });
    render(<MyBooking />);
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Take it instead of my booking" })
      );
    });
    expect(m.calls.map(c => c.proc)).toEqual(["waitlist.takeAsMove"]);
  });
});

describe("an offer that closed", () => {
  it("says the time was taken by someone else, and that they are still waiting", () => {
    given({
      upcoming: [sitting()],
      waitlist: [
        offeredEntry({
          status: "waiting",
          startsAt: null,
          expiresAt: null,
          news: {
            kind: "taken",
            at: day(0, -1),
            text: "This time has been taken; you are still on the waitlist",
          },
        }),
      ],
    });
    render(<MyBooking />);
    const card = screen.getByRole("region", {
      name: "An offered time has closed",
    });
    expect(card.textContent).toMatch(
      /taken by someone else\. You are still on the earlier-time list/
    );
  });

  it("says a deposit paid too late is being refunded in full, in the server's words", () => {
    for (const text of [
      "This time was taken just before your payment. Your deposit is being refunded in full.",
      "This quote was closed just before your payment. Your deposit is being refunded in full.",
    ]) {
      given({
        upcoming: [sitting()],
        waitlist: [
          offeredEntry({
            status: "waiting",
            news: { kind: "refunded", at: day(0, -2), text },
          }),
        ],
      });
      const { unmount } = render(<MyBooking />);
      // a quote closed just before payment is never told the time was taken
      expect(
        screen.getByRole("region", { name: "An offered time has closed" })
          .textContent
      ).toContain(text);
      unmount();
    }
  });

  it("forgets it after two days", () => {
    given({
      upcoming: [sitting()],
      waitlist: [
        offeredEntry({
          status: "waiting",
          news: { kind: "taken", at: day(-3), text: "taken" },
        }),
      ],
    });
    render(<MyBooking />);
    expect(
      screen.queryByRole("region", { name: "An offered time has closed" })
    ).toBeNull();
  });
});

describe("changing what they wait for", () => {
  it("saves a new note and service through join", () => {
    given({
      upcoming: [sitting({ balanceDueCents: 0 })],
      waitlist: [
        offeredEntry({
          id: 44,
          status: "waiting",
          note: "Mornings",
          serviceName: "Flash",
          startsAt: null,
        }),
      ],
    });
    m.data.settings = {
      services: JSON.stringify([
        { name: "Flash", duration: 120 },
        { name: "Day session", duration: 360 },
        { name: "Hidden", duration: 60, showInFunnel: false },
      ]),
    };
    render(<MyBooking />);
    fireEvent.click(screen.getByRole("button", { name: /Earlier time/ }));
    expect(screen.getByText("Waiting for: Flash")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Change note or service" })
    );
    const chips = screen.getByRole("group", {
      name: "What you are waiting for",
    });
    expect(within(chips).queryByText("Hidden")).toBeNull();
    fireEvent.click(within(chips).getByText("Day session"));
    fireEvent.change(screen.getByLabelText("Your note for Kai"), {
      target: { value: " Any weekday " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(m.calls).toEqual([
      {
        proc: "waitlist.join",
        input: {
          conversationId: 102,
          note: "Any weekday",
          serviceName: "Day session",
        },
      },
    ]);
  });
});

describe("changing only the note", () => {
  const waiting = (serviceName: string) =>
    given({
      upcoming: [sitting({ balanceDueCents: 0 })],
      waitlist: [
        offeredEntry({
          id: 44,
          status: "waiting",
          note: "Mornings",
          serviceName,
          startsAt: null,
        }),
      ],
    });
  const editNote = () => {
    render(<MyBooking />);
    fireEvent.click(screen.getByRole("button", { name: /Earlier time/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "Change note or service" })
    );
    fireEvent.change(screen.getByLabelText("Your note for Kai"), {
      target: { value: "Afternoons" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  };
  const saved = () => [
    {
      proc: "waitlist.join",
      input: { conversationId: 102, note: "Afternoons" },
    },
  ];

  it("keeps the service when the artist's services have not loaded", () => {
    waiting("Fine line");
    m.data.settings = undefined;
    editNote();
    expect(m.calls).toEqual(saved());
  });

  it("keeps a saved service the artist no longer lists", () => {
    waiting("Fine line");
    m.data.settings = {
      services: JSON.stringify([{ name: "Flash", duration: 120 }]),
    };
    editNote();
    expect(m.calls).toEqual(saved());
  });

  it("clears the service only when the client chooses Anything", () => {
    waiting("Flash");
    m.data.settings = {
      services: JSON.stringify([{ name: "Flash", duration: 120 }]),
    };
    render(<MyBooking />);
    fireEvent.click(screen.getByRole("button", { name: /Earlier time/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "Change note or service" })
    );
    const chips = screen.getByRole("group", {
      name: "What you are waiting for",
    });
    fireEvent.click(within(chips).getByText("Anything"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(m.calls).toEqual([
      {
        proc: "waitlist.join",
        input: { conversationId: 102, note: "Mornings", serviceName: null },
      },
    ]);
  });
});

describe("arriving", () => {
  it("checks in on the sitting's day and shows the server's refusal", () => {
    given({ upcoming: [sitting({ startsAt: day(0, 1), endsAt: day(0, 4) })] });
    m.errors["appointments.update"] = {
      message: "You can check in on the day of your sitting.",
    };
    render(<MyBooking />);
    fireEvent.click(screen.getByRole("button", { name: "I have arrived" }));
    expect(m.calls).toEqual([
      { proc: "appointments.update", input: { id: 501, clientArrived: 1 } },
    ]);
    expect(screen.getByRole("alert").textContent).toMatch(
      /check in on the day of your sitting/
    );
  });

  it("is not offered on another day", () => {
    given({ upcoming: [sitting()] });
    render(<MyBooking />);
    expect(screen.queryByRole("button", { name: "I have arrived" })).toBeNull();
  });

  it("says since when they have been in the chair", () => {
    given({
      upcoming: [
        sitting({
          startsAt: day(0, 1),
          endsAt: day(0, 4),
          arrivedAt: "2026-12-18T00:04:00.000Z",
        }),
      ],
    });
    render(<MyBooking />);
    expect(screen.getByRole("region", { name: "Arrived" }).textContent).toMatch(
      /In the chair since 11:04 am/
    );
    expect(screen.queryByRole("button", { name: "I have arrived" })).toBeNull();
  });
});

describe("in the chair", () => {
  const chair = (p: Record<string, unknown> = {}) =>
    sitting({
      startsAt: day(0, -1),
      endsAt: day(0, 3),
      arrived: true,
      startedAt: "2026-12-17T23:04:00Z",
      arrivedAt: "2026-12-17T23:04:00Z",
      ...p,
    });

  it("says the sitting is under way, since when, with nothing to do", () => {
    given({
      upcoming: [chair({ balanceDueCents: 0, amountPaidCents: 75000 })],
    });
    render(<MyBooking />);
    expect(screen.getAllByText("In the chair").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/since 10:04 am/).length).toBeGreaterThan(0);
    expect(nextCard().textContent).toMatch(/Enjoy your sitting/);
    expect(nextCard().textContent).toMatch(
      /Everything for this sitting is paid\./
    );
    expect(screen.getByRole("region", { name: "Arrived" }).textContent).toMatch(
      /In the chair since 10:04 am/
    );
    expect(screen.queryByRole("button", { name: "I have arrived" })).toBeNull();
  });

  it("does not say everything is paid for a sitting with no price yet", () => {
    given({
      upcoming: [
        chair({ balanceDueCents: 0, estimateCents: 0, amountPaidCents: 15000 }),
      ],
    });
    render(<MyBooking />);
    expect(nextCard().textContent).toMatch(/You are checked in with Kai\./);
    expect(nextCard().textContent).not.toMatch(/paid/);
    expect(document.body.textContent).not.toMatch(/everything is paid/);
  });

  it("lets the client check in again after the artist's late Undo", () => {
    // the start time stays after an Undo past the first minutes; the check-in does not
    given({ upcoming: [chair({ arrived: false })] });
    render(<MyBooking />);
    expect(screen.queryByText("In the chair")).toBeNull();
    expect(screen.queryByRole("region", { name: "Arrived" })).toBeNull();
    expect(screen.getByRole("button", { name: "I have arrived" })).toBeTruthy();
  });

  it("offers the balance, to pay now or after", () => {
    given({ upcoming: [chair()] });
    render(<MyBooking />);
    expect(nextCard().textContent).toMatch(/Pay now or after your sitting/);
    fireEvent.click(
      within(nextCard()).getByRole("button", { name: "Pay balance A$620.40" })
    );
    expect(
      screen.getByRole("dialog", { name: "Balance sheet 501" })
    ).toBeTruthy();
  });

  it("is not claimed for a sitting nobody checked in", () => {
    given({
      upcoming: [chair({ arrived: false, startedAt: null, arrivedAt: null })],
    });
    render(<MyBooking />);
    expect(screen.queryByText("In the chair")).toBeNull();
    expect(screen.getByRole("button", { name: "I have arrived" })).toBeTruthy();
  });
});

describe("a quote that holds its dates", () => {
  // Sat 19 Dec, 9:00 am in Perth
  const held = { ...quote, expiresAt: "2026-12-19T01:00:00Z" };

  it("says pay by when, on the artist's clock", () => {
    given({ plans: [held], zones: { mia: "Australia/Perth" } });
    render(<MyBooking />);
    expect(nextCard().textContent).toMatch(
      /Pay by Sat 19 Dec, 9:00 am to keep these dates\./
    );
    expect(
      within(nextCard()).getByRole("button", { name: /^Pay deposit A\$/ })
    ).toBeTruthy();
  });

  it("says it lapsed, offers no payment and asks the artist for new dates", () => {
    given({
      plans: [
        {
          ...held,
          status: "lapsed",
          requiresDeposit: false,
          lapsed: true,
          lapsedAt: "2026-12-17T23:00:00Z",
        },
      ],
      zones: { mia: "Australia/Perth" },
    });
    render(<MyBooking />);
    expect(screen.getByText("Lapsed")).toBeTruthy();
    expect(nextCard().textContent).toMatch(/Ask for new dates/);
    expect(nextCard().textContent).toMatch(/by Fri 18 Dec, 7:00 am/);
    const ask = within(nextCard()).getByRole("link", {
      name: "Message Mia",
    });
    expect(ask.getAttribute("href")).toBe("/chat/101");
    expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /My tattoo/ }));
    expect(screen.getByText("Let go")).toBeTruthy();
    // a payment that landed after the quote closed is refunded: nothing claims no charge was made
    expect(document.body.textContent).not.toMatch(/nothing was charged/i);
    expect(nextCard().textContent).toMatch(
      /If a payment went through after that, it is refunded\./
    );
    expect(screen.getByText(/these dates are not held/)).toBeTruthy();
  });

  it("lapses on the screen once the hold runs out", () => {
    vi.setSystemTime(new Date("2026-12-19T02:00:00Z"));
    given({ plans: [held], zones: { mia: "Australia/Perth" } });
    render(<MyBooking />);
    expect(screen.getByText("Lapsed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
  });
});

describe("requests", () => {
  it("shows each request the server sends, named as it names the artist", () => {
    given({
      upcoming: [
        sitting({ conversationId: 104, artist: { id: "noor", name: "Noor" } }),
      ],
      requests: [
        {
          id: 71,
          artistId: "noor",
          artistName: "Noor Ink",
          description: "A moth",
          status: "proposal_sent",
          conversationId: 104,
        },
      ],
      waitlist: [],
    });
    render(<MyBooking />);
    expect(
      screen.getByRole("button", {
        name: "Your request with Noor Ink, Request sent. Show this booking",
      })
    ).toBeTruthy();
  });
});

describe("the artist's shared wallpaper", () => {
  beforeEach(() => {
    localStorage.setItem("tattoi-wallpaper", "forest");
    document.documentElement.dataset.wall = "forest";
  });
  afterEach(() => {
    localStorage.removeItem("tattoi-wallpaper");
    delete document.documentElement.dataset.wall;
  });

  it("wears it while the booking is open, and the client's own after", () => {
    given({ upcoming: [sitting()] });
    m.data.settings = { wallpaper: "white" };
    const { unmount } = render(<MyBooking />);
    expect(document.documentElement.dataset.wall).toBe("white");
    unmount();
    expect(document.documentElement.dataset.wall).toBe("forest");
    expect(localStorage.getItem("tattoi-wallpaper")).toBe("forest");
  });

  it("keeps the client's own when the artist does not share", () => {
    given({ upcoming: [sitting()] });
    m.data.settings = { wallpaper: null };
    render(<MyBooking />);
    expect(document.documentElement.dataset.wall).toBe("forest");
  });

  it("wears nothing new with no booking open", () => {
    given({});
    // whatever the settings query holds, no artist is open
    m.data.settings = { wallpaper: "white" };
    render(<MyBooking />);
    expect(document.documentElement.dataset.wall).toBe("forest");
  });
});
