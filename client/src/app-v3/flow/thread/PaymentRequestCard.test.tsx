import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({ sessions: [] as any[], infoCalls: 0 }));
vi.mock("@/lib/trpc", () => {
  const query = (read: () => unknown) => ({
    useQuery: (_input: unknown, opts?: { enabled?: boolean }) => {
      if (opts?.enabled === false) return { data: undefined, isLoading: false };
      return { data: read(), isLoading: false, error: null, refetch: () => {} };
    },
  });
  return {
    trpc: {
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

function show() {
  const { hook } = memoryLocation({ path: "/chat/101" });
  return render(
    <Router hook={hook}>
      <PaymentRequestCard
        conversationId={101}
        metadata={{ bookingId: 501, amountCents: 60000 }}
        readBy={null}
        side="client"
        clientId="client-sam"
        otherName="Kai Nakamura"
        current
      />
    </Router>
  );
}

beforeEach(() => {
  m.infoCalls = 0;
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
    expect(screen.getByText(/asked for/)).toBeTruthy();
    expect(
      screen.getByText(/of the A\$600\.00 balance, plus the booking fee/)
    ).toBeTruthy();
    const pay = screen.getByRole("link", { name: "Review and pay A$300.00" });
    expect(pay.getAttribute("href")).toBe("/pay/pr_kai");
    expect(m.infoCalls).toBe(0);
  });

  it("offers the whole balance with its booking fee when no request is open", () => {
    m.sessions = [sitting()];
    show();
    expect(
      screen.getByRole("button", { name: "Review and pay A$620.40" })
    ).toBeTruthy();
    expect(screen.queryByText(/asked for/)).toBeNull();
  });

  it("shows nothing to pay once the sitting is paid", () => {
    m.sessions = [sitting({ paymentStatus: "fully_paid", remainingCents: 0 })];
    show();
    expect(screen.getByText("Paid in full")).toBeTruthy();
    expect(screen.queryByText(/Review and pay/)).toBeNull();
  });
});
