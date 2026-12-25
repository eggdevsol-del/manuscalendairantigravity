import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  plan: null as any,
  sessions: [] as any[],
  refuse: "",
}));
vi.mock("@/lib/trpc", () => {
  const mutation = (path: string) => ({
    useMutation: () => ({
      isPending: false,
      mutateAsync: async (input: any) => {
        m.calls.push({ path, input });
        if (m.refuse) throw new Error(m.refuse);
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
        remind: mutation("sessionPlans.remind"),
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
import { closeQuote, quoteStore } from "../quote/quoteStore";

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
  m.refuse = "";
  m.plan = pending();
});
afterEach(() => {
  act(() => {
    resetHeld();
    resetToasts();
    closeQuote();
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

describe("a quote that holds its dates", () => {
  const soon = (h: number) => new Date(Date.now() + h * 3600000).toISOString();

  it("tells the client to pay by the deadline, and the artist until when the dates are held", () => {
    m.plan = { ...pending(), expiresAt: soon(20) };
    show();
    expect(screen.getByText(/^Pay by /)).toBeInTheDocument();
    expect(screen.getByText(/to keep these dates/)).toBeInTheDocument();
  });

  it("says pay by on an itemised quote too (one made with an offer)", () => {
    m.plan = {
      ...pending(),
      expiresAt: soon(20),
      offerSummary: {
        originalTotalEstimateCents: 160000,
        discountCents: 0,
        creditCents: 0,
      },
    };
    show();
    expect(screen.getByText("Quote total")).toBeInTheDocument();
    expect(screen.getByText(/^Pay by /)).toBeInTheDocument();
    show("artist");
    expect(screen.getByText(/^Dates held until /)).toBeInTheDocument();
  });

  it("shows the artist the hold, the last reminder and Remind now, which asks the server", async () => {
    m.plan = {
      ...pending(),
      expiresAt: soon(20),
      nudgedAt: new Date(Date.now() - 13 * 3600000).toISOString(),
    };
    show("artist");
    expect(screen.getByText(/^Dates held until /)).toBeInTheDocument();
    expect(screen.getByText(/^Reminded /)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Remind Sam to pay the deposit" })
      );
    });
    expect(m.calls).toEqual([
      { path: "sessionPlans.remind", input: { sessionPlanId: 5 } },
    ]);
    expect(screen.getByText("Reminder sent to Sam")).toBeInTheDocument();
  });

  it("says no reminder was sent, never that one was, when the server could email nobody", async () => {
    m.plan = { ...pending(), expiresAt: soon(20) };
    m.refuse =
      "No reminder was sent: we could not email them again today. Contact them yourself.";
    show("artist");
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Remind Sam to pay the deposit" })
      );
    });
    expect(screen.getByText(m.refuse)).toBeInTheDocument();
    expect(screen.queryByText(/Reminder sent/)).toBeNull();
  });

  it("keeps Remind now closed within 12 hours of the last reminder", () => {
    m.plan = {
      ...pending(),
      expiresAt: soon(20),
      nudgedAt: new Date(Date.now() - 3600000).toISOString(),
    };
    show("artist");
    expect(
      screen.getByRole("button", {
        name: "Remind now. Sam was reminded in the last 12 hours",
      })
    ).toBeDisabled();
  });

  it("is never reminded by the client", () => {
    m.plan = { ...pending(), expiresAt: soon(20) };
    show();
    expect(screen.queryByRole("button", { name: /Remind/ })).toBeNull();
  });

  it("reads as lapsed once its hold ran out, with nothing to pay or remind", () => {
    m.plan = { ...pending(), expiresAt: soon(-1) };
    show();
    expect(
      screen.getByText("Lapsed, the dates are free again")
    ).toBeInTheDocument();
    expect(screen.getByText(/Nothing was charged/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Review and/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Decline/ })).toBeNull();
  });

  it("reads as lapsed when the server says so, even while this clock has time left", () => {
    m.plan = { ...pending(), expiresAt: soon(20), lapsed: true };
    show();
    expect(
      screen.getByText("Lapsed, the dates are free again")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "The deposit was not paid in time. Nothing was charged. Ask Kai for new dates."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Pay by/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Review and/ })).toBeNull();
  });

  it("never reads a quote whose deposit is recorded as lapsed", () => {
    m.plan = {
      ...pending(),
      expiresAt: soon(-1),
      requiresDeposit: false,
      depositRecorded: true,
    };
    show();
    expect(screen.queryByText(/Lapsed/)).toBeNull();
    expect(screen.getByText("Deposit recorded")).toBeInTheDocument();
  });

  it("keeps saying confirming when a payment is on its way, even past the hold", () => {
    m.plan = {
      ...pending(),
      expiresAt: soon(-1),
      requiresDeposit: false,
      paymentState: "processing",
    };
    show();
    expect(
      screen.getByText("Payment confirming. Please don’t pay again.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Lapsed/)).toBeNull();
  });

  it("shows a lapsed quote to the artist with no Remind now or Withdraw", () => {
    m.plan = { ...pending(), status: "lapsed", requiresDeposit: false };
    show("artist");
    expect(
      screen.getByText("Lapsed, the dates are free again")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Remind|Withdraw|Change the quote/ })
    ).toBeNull();
  });

  it("lets the artist change a waiting quote, opening the Quote sheet to replace this one", () => {
    show("artist");
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: /^Change the quote/ })
      );
    });
    expect(quoteStore.get()).toMatchObject({
      conversationId: 102,
      replacesPlanId: 5,
    });
    // nothing reaches the server until the new quote is sent from the sheet
    expect(m.calls).toEqual([]);
  });

  it("never offers the client a way to change the quote", () => {
    show("client");
    expect(
      screen.queryByRole("button", { name: /Change the quote/ })
    ).toBeNull();
  });

  it("says a quote replaced in one step was replaced, not withdrawn", () => {
    m.plan = {
      ...pending(),
      status: "withdrawn",
      requiresDeposit: false,
      replacedBy: 9,
    };
    show();
    expect(screen.getByText("Replaced by a new quote")).toBeInTheDocument();
    expect(screen.queryByText("Withdrawn")).toBeNull();
  });
});

describe("when two people paid for the same time", () => {
  const closedAs = (status: string, meta: Record<string, unknown>) => ({
    ...pending(),
    status,
    requiresDeposit: false,
    message: {
      metadata: JSON.stringify({
        scheduling: { timeZone: "Australia/Sydney" },
        ...meta,
      }),
    },
  });

  it("tells the client their deposit is being refunded because the time was taken", () => {
    m.plan = closedAs("refunded", {
      status: "refunded",
      refundReason: "slot_taken",
    });
    show();
    expect(
      screen.getByText("Refunded: the time was taken")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Nothing was booked. Everything you paid is on its way back to your card."
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Review and/ })).toBeNull();
    expect(screen.queryByText(/Deposit paid/)).toBeNull();
  });

  it("tells the artist the same refund in their words", () => {
    m.plan = closedAs("refunded", {
      status: "refunded",
      refundReason: "slot_taken",
    });
    show("artist");
    expect(
      screen.getByText(
        "Nothing was booked. Sam’s deposit is being refunded in full."
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remind now" })).toBeNull();
  });

  it("says a quote closed while being paid was refunded for that reason", () => {
    m.plan = closedAs("refunded", {
      status: "refunded",
      refundReason: "plan_closed",
    });
    show();
    expect(
      screen.getByText("Refunded: the quote had closed")
    ).toBeInTheDocument();
  });

  it("keeps the plain Refunded for a refund after the sittings were booked", () => {
    m.plan = {
      ...closedAs("refunded", { status: "refunded" }),
      items: [{ ...item(1), appointmentId: 70 }],
    };
    show();
    expect(screen.getByText("Refunded")).toBeInTheDocument();
  });

  it("says Booked by someone else for a quote whose time another deposit took", () => {
    m.plan = closedAs("withdrawn", { status: "taken" });
    show();
    expect(screen.getByText("Booked by someone else")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Nothing was charged. Another client’s deposit booked this time first."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText("Withdrawn")).toBeNull();
    expect(screen.queryByRole("button", { name: /Review and/ })).toBeNull();
  });

  it("still says Withdrawn when the artist took the quote back", () => {
    m.plan = closedAs("withdrawn", {});
    show();
    expect(screen.getByText("Withdrawn")).toBeInTheDocument();
  });
});
