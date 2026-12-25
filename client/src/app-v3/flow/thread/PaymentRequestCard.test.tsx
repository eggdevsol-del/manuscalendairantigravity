import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  sessions: [] as any[],
  infoCalls: 0,
  resent: [] as unknown[],
  /** The next Send again fails this way (its answer lost), then sends go through. */
  failNext: null as Error | null,
}));
vi.mock("@/lib/trpc", () => {
  const query = (read: () => unknown) => ({
    useQuery: (_input: unknown, opts?: { enabled?: boolean }) => {
      if (opts?.enabled === false) return { data: undefined, isLoading: false };
      return { data: read(), isLoading: false, error: null, refetch: () => {} };
    },
  });
  return {
    trpc: {
      useUtils: () => ({
        projects: { summary: { invalidate: async () => {} } },
      }),
      dashboard: {
        resendPaymentRequest: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async (input: unknown) => {
              m.resent.push(input);
              if (m.failNext) {
                const error = m.failNext;
                m.failNext = null;
                throw error;
              }
              return { sendCount: 2 };
            },
          }),
        },
      },
      projects: {
        summary: query(() => ({
          sessions: m.sessions,
          artist: { name: "Kai Nakamura" },
          location: null,
        })),
      },
      funnel: {
        getBalanceInfo: query(() => {
          m.infoCalls++;
          return {
            clientTotalCents: 62040,
            remainingBalanceCents: 60000,
            platformFeeCents: 2040,
          };
        }),
      },
    },
  };
});
vi.mock("../../pages/Checkout", () => ({
  BalanceCheckoutSheet: () => (
    <div role="dialog" aria-label="Balance checkout" />
  ),
}));

import { PaymentRequestCard } from "./Cards";
import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";

const sitting = (over = {}) => ({
  id: 501,
  sessionIndex: 1,
  sessionTotal: 2,
  projectName: "Koi and waves sleeve",
  paymentStatus: "deposit_paid",
  remainingCents: 60000,
  startsAt: "2026-12-24T00:00:00Z",
  timeZone: "Australia/Sydney",
  pendingRequest: null,
  ...over,
});

function show(side: "client" | "artist" = "client") {
  const { hook } = memoryLocation({ path: "/chat/101" });
  return render(
    <Router hook={hook}>
      <ToastHost />
      <PaymentRequestCard
        conversationId={101}
        metadata={{ bookingId: 501, amountCents: 60000 }}
        readBy={null}
        side={side}
        clientId="client-sam"
        otherName="Kai Nakamura"
        current
      />
    </Router>
  );
}

beforeEach(() => {
  m.infoCalls = 0;
  m.resent = [];
  m.failNext = null;
});
afterEach(() => {
  resetHeld();
  resetToasts();
  vi.useRealTimers();
});

describe("Balance request card", () => {
  it("pays exactly what the artist asked for, on that request's own link", () => {
    m.sessions = [
      sitting({
        pendingRequest: {
          id: 9,
          token: "pr_kai",
          amountCents: 30000,
          expiresAt: null,
        },
      }),
    ];
    show();
    expect(
      screen.getByText(
        "including the A$10.20 booking fee. Kai asked for A$300.00 of the A$600.00 balance."
      )
    ).toBeTruthy();
    const pay = screen.getByRole("link", { name: "Review and pay A$310.20" });
    expect(pay.getAttribute("href")).toBe("/pay/pr_kai");
    expect(m.infoCalls).toBe(0);
  });

  it("offers the whole balance with its booking fee when no request is open", () => {
    m.sessions = [sitting()];
    show();
    expect(
      screen.getByRole("button", { name: "Review and pay A$620.40" })
    ).toBeTruthy();
    expect(screen.getByText("including the A$20.40 booking fee")).toBeTruthy();
    expect(screen.queryByText(/asked for/)).toBeNull();
  });

  it("shows nothing to pay once the sitting is paid", () => {
    m.sessions = [sitting({ paymentStatus: "fully_paid", remainingCents: 0 })];
    show();
    expect(screen.getByText("Paid in full")).toBeTruthy();
    expect(screen.queryByText(/Review and pay/)).toBeNull();
  });
});

describe("Balance request card, the artist's side", () => {
  // the words depend on the time of day ("2 h ago" turns into "yesterday" just after midnight)
  const atMidday = () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 15, 14, 0));
  };
  const ago = (minutes: number) =>
    new Date(Date.now() - minutes * 60000).toISOString();
  const tracked = (over = {}) => ({
    id: 9,
    token: "pr_kai",
    amountCents: 60000,
    expiresAt: new Date(Date.now() + 40 * 3600000).toISOString(),
    createdAt: ago(130),
    lastSentAt: ago(130),
    sendCount: 1,
    seenAt: null,
    ...over,
  });

  it("says when the link went and offers to send it again", () => {
    atMidday();
    m.sessions = [sitting({ pendingRequest: tracked() })];
    show("artist");
    expect(screen.getByText("Link sent 2 h ago")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Send the link again: send Kai a fresh payment link",
      })
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Sends a fresh link. The one you sent before stops working."
      )
    ).toBeTruthy();
    // the artist is never offered the client's pay button
    expect(screen.queryByText(/Review and pay/)).toBeNull();
  });

  it("moves to Seen when the client opened the link, even before the message is read", () => {
    atMidday();
    m.sessions = [sitting({ pendingRequest: tracked({ seenAt: ago(5) }) })];
    show("artist");
    expect(screen.getByText("Seen 5 min ago")).toBeTruthy();
    expect(screen.getByText("Kai has seen it")).toBeTruthy();
  });

  it("sends it again after the Undo window, for this request", async () => {
    vi.useFakeTimers();
    m.sessions = [sitting({ pendingRequest: tracked() })];
    show("artist");
    fireEvent.click(
      screen.getByRole("button", { name: /Send the link again/ })
    );
    expect(m.resent).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(m.resent).toEqual([{ requestId: 9, sendCount: 1 }]);
  });

  it("retries a send whose answer was lost with the count it was first tapped with", async () => {
    vi.useFakeTimers();
    m.sessions = [sitting({ pendingRequest: tracked() })];
    m.failNext = new Error("Failed to fetch");
    const view = show("artist");
    const tap = async () => {
      fireEvent.click(
        screen.getByRole("button", { name: /Send the link again/ })
      );
      await act(async () => {
        vi.advanceTimersByTime(UNDO_MS + 50);
      });
      await act(async () => {
        await Promise.resolve();
      });
    };
    await tap();
    expect(m.resent).toEqual([{ requestId: 9, sendCount: 1 }]);
    // the failed send went through: the refreshed summary already counts it
    m.sessions = [
      sitting({
        pendingRequest: tracked({ sendCount: 2, lastSentAt: ago(0) }),
      }),
    ];
    view.rerender(
      <Router hook={memoryLocation({ path: "/chat/101" }).hook}>
        <ToastHost />
        <PaymentRequestCard
          conversationId={101}
          metadata={{ bookingId: 501, amountCents: 60000 }}
          readBy={null}
          side="artist"
          clientId="client-sam"
          otherName="Kai Nakamura"
          current
        />
      </Router>
    );
    await tap();
    // the same count again, so the server can hand that send back rather than refuse it
    expect(m.resent[1]).toEqual({ requestId: 9, sendCount: 1 });
    // once a send goes through, the next tap carries the count on screen
    await tap();
    expect(m.resent[2]).toEqual({ requestId: 9, sendCount: 2 });
  });

  it("never borrows an older link's Paid while this balance is still owed", () => {
    m.sessions = [
      sitting({
        remainingCents: 20000,
        pendingRequest: null,
        // a part-payment link sent from Still to collect, paid before this request
        latestRequest: {
          id: 8,
          status: "paid",
          amountCents: 10000,
          createdAt: ago(600),
          paidAt: ago(500),
        },
      }),
    ];
    const view = show("artist");
    // no tracker line ("Paid" with a check), only the Sent / Seen / Paid steps
    expect(view.container.querySelector("[data-state]")).toBeNull();
    expect(screen.getAllByText("Paid")).toHaveLength(1);
    expect(screen.queryByText("Paid in full")).toBeNull();
    expect(screen.getByText(/Waiting for Kai to open it/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Send the link again/ })
    ).toBeNull();
  });

  it("never borrows an older link's Lapsed while this balance is still payable", () => {
    m.sessions = [
      sitting({
        pendingRequest: null,
        latestRequest: {
          id: 9,
          status: "expired",
          amountCents: 60000,
          expiresAt: ago(60),
        },
      }),
    ];
    const view = show("artist");
    expect(view.container.querySelector("[data-state]")).toBeNull();
    expect(screen.queryByText("Lapsed")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Send the link again/ })
    ).toBeNull();
  });

  it("shows the client no tracking and no Send again", () => {
    m.sessions = [
      sitting({
        pendingRequest: {
          id: 9,
          token: "pr_kai",
          amountCents: 30000,
          expiresAt: null,
        },
      }),
    ];
    show("client");
    expect(screen.queryByText(/Link sent/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Send the link again/ })
    ).toBeNull();
  });
});

it.each([
  ["cancelled", "Nothing to pay. This sitting is cancelled."],
  ["no-show", "Nothing to pay. This sitting was marked as a no-show."],
])("offers no payment on a %s sitting", (status, words) => {
  m.sessions = [sitting({ status })];
  show("client");
  expect(screen.getByText(words)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Review and pay/ })).toBeNull();
  expect(m.infoCalls).toBe(0);
});
