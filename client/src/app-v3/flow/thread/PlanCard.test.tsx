import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  plan: null as any,
  sessions: [] as any[],
}));
vi.mock("@/lib/trpc", () => {
  const mutation = (path: string) => ({
    useMutation: () => ({
      isPending: false,
      mutateAsync: async (input: any) => {
        m.calls.push({ path, input });
        return { success: true };
      },
    }),
  });
  const query = (read: () => unknown) => ({
    useQuery: () => ({
      data: read(),
      isLoading: false,
      error: null,
      refetch: () => {},
    }),
  });
  return {
    trpc: {
      useUtils: () => ({ messages: { list: { invalidate: () => {} } } }),
      sessionPlans: {
        getById: query(() => m.plan),
        decline: mutation("sessionPlans.decline"),
        withdraw: mutation("sessionPlans.withdraw"),
      },
      projects: {
        summary: query(() => ({ sessions: m.sessions, location: null })),
      },
      auth: { me: query(() => ({ id: "client-sam" })) },
    },
  };
});
vi.mock("../../pages/Checkout", () => ({
  SessionPlanCheckoutSheet: ({ sessionPlanId }: { sessionPlanId: number }) => (
    <div role="dialog" aria-label={`Checkout for plan ${sessionPlanId}`} />
  ),
}));

import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import { PlanCard } from "./PlanCard";

const item = (i: number) => ({
  id: i,
  sessionIndex: i,
  sessionPlanId: 5,
  appointmentId: null,
  startsAt: `2026-12-${20 + i * 3} 23:00:00`,
  durationMinutes: 180,
  estimateCents: 80000,
  depositCents: 20000,
  createdAt: null,
});
const pending = () => ({
  id: 5,
  status: "pending",
  clientId: "client-sam",
  artistId: "artist-kai",
  projectName: "Koi and waves sleeve",
  totalEstimateCents: 160000,
  depositTotalCents: 40000,
  platformFeeCents: 1360,
  requiresDeposit: true,
  paymentState: null,
  depositRecorded: false,
  offerSummary: null,
  message: {
    metadata: JSON.stringify({ scheduling: { timeZone: "Australia/Sydney" } }),
  },
  items: [item(1), item(2)],
  artist: { name: "Kai Nakamura" },
});

function show(side: "client" | "artist" = "client") {
  render(
    <Router hook={memoryLocation({ path: "/chat/102" }).hook}>
      <div className="tf-root">
        <PlanCard
          id={5}
          conversationId={102}
          side={side}
          otherName={side === "client" ? "Kai Nakamura" : "Sam Carter"}
        />
      </div>
      <ToastHost />
    </Router>
  );
}

beforeEach(() => {
  m.calls = [];
  m.sessions = [];
  m.plan = pending();
});
afterEach(() => {
  act(() => {
    resetHeld();
    resetToasts();
  });
  vi.useRealTimers();
});

describe("a quote in the thread", () => {
  it("is the shared proposal drawing, with what is paid today and what it is", () => {
    show();
    expect(
      screen.getByRole("heading", { name: "Koi and waves sleeve" })
    ).toBeInTheDocument();
    expect(
      screen.getByText("Includes the A$13.60 booking fee")
    ).toBeInTheDocument();
    expect(
      screen.getByText("A$400.00 deposit plus the A$13.60 booking fee")
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Review and pay A$413.60" })
    );
    expect(
      screen.getByRole("dialog", { name: "Checkout for plan 5" })
    ).toBeInTheDocument();
  });

  it("says confirming, never paid, while the deposit is on its way", () => {
    m.plan = {
      ...pending(),
      requiresDeposit: false,
      paymentState: "succeeded",
    };
    show();
    expect(
      screen.getByText("Payment confirming. Please don’t pay again.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Review and pay/ })).toBeNull();
    expect(screen.queryByText(/Deposit paid/)).toBeNull();
  });

  it("never calls an unpaid duplicate quote paid", () => {
    m.plan = {
      ...pending(),
      requiresDeposit: false,
      depositRecorded: false,
      paymentState: null,
    };
    show();
    expect(
      screen.getByText("Already sent in another quote")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Deposit recorded|Deposit paid/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Review and/ })).toBeNull();
  });

  it("says a recorded deposit only when the server has one", () => {
    m.plan = {
      ...pending(),
      requiresDeposit: false,
      depositRecorded: true,
    };
    show("artist");
    expect(screen.getByText("Deposit recorded")).toBeInTheDocument();
  });

  it("books with nothing charged when a voucher covers the deposit", () => {
    m.plan = { ...pending(), depositTotalCents: 0, platformFeeCents: 0 };
    show();
    expect(
      screen.getByText(
        "Your voucher covers the deposit. Nothing is charged to a card."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/A\$0\.00 deposit/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review and book" }));
    expect(
      screen.getByRole("dialog", { name: "Checkout for plan 5" })
    ).toBeInTheDocument();
  });

  it("holds a decline for Undo before anything is sent", () => {
    vi.useFakeTimers();
    show();
    fireEvent.click(screen.getByRole("button", { name: "Decline the quote" }));
    expect(screen.getByText("Declining the quote")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    act(() => {
      vi.advanceTimersByTime(UNDO_MS + 100);
    });
    expect(m.calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Decline the quote" }));
    act(() => {
      vi.advanceTimersByTime(UNDO_MS + 100);
    });
    expect(m.calls).toEqual([
      { path: "sessionPlans.decline", input: { sessionPlanId: 5 } },
    ]);
  });

  it("lets the artist withdraw, and never pay", () => {
    show("artist");
    expect(screen.getByText("Sam pays today")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Review and pay/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Withdraw" })
    ).toBeInTheDocument();
  });

  it("is a calm list once booked, with the server's balance", () => {
    m.plan = {
      ...pending(),
      status: "accepted",
      requiresDeposit: false,
      depositRecorded: true,
    };
    m.sessions = [
      {
        id: 501,
        sessionPlanId: 5,
        sessionIndex: 1,
        status: "confirmed",
        startsAt: "2026-12-23T23:00:00Z",
        endsAt: "2026-12-24T02:00:00Z",
        timeZone: "Australia/Sydney",
        estimateCents: 80000,
        paidCents: 20000,
        remainingCents: 60000,
        projectName: "Koi and waves sleeve",
      },
    ];
    show();
    expect(
      screen.getByText("Deposit paid, sittings booked")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Balance still to pay").nextSibling
    ).toHaveTextContent("A$600.00");
    expect(screen.queryByRole("button", { name: /Decline/ })).toBeNull();
  });
});
