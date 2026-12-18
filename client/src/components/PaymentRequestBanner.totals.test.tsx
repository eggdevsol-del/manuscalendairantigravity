import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({ requests: [] as any[] }));

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u_client", role: "client" } }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    clientProfile: {
      getMyPaymentRequests: { useQuery: () => ({ data: m.requests }) },
    },
  },
}));

import {
  PaymentRequestBanner,
  paymentRequestAmount,
  paymentRequestLapsed,
} from "./PaymentRequestBanner";

const request = (over: Record<string, unknown> = {}) => ({
  id: 9,
  appointmentId: 501,
  amountCents: 60000,
  bookingFeeCents: 2040,
  clientTotalCents: 62040,
  currency: "aud" as const,
  token: "pr_kai_balance",
  createdAt: null,
  expiresAt: new Date(Date.now() + 3600000).toISOString(),
  sessionDate: null,
  serviceName: "Japanese sleeve",
  artistName: "Kai Nakamura",
  ...over,
});

const mount = () =>
  render(
    <Router hook={memoryLocation({ path: "/home" }).hook}>
      <PaymentRequestBanner />
    </Router>
  );

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

describe("the payment request notice, with the server's total", () => {
  it("names the exact total the client pays, booking fee included", () => {
    m.requests = [request()];
    mount();
    expect(
      screen.getByText("Kai Nakamura · A$620.40 incl. booking fee")
    ).toBeTruthy();
    expect(screen.queryByText(/A\$600\.00/)).toBeNull();
  });

  it("does not show a link that has lapsed since the list was read", () => {
    m.requests = [
      request({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
    ];
    mount();
    expect(screen.queryByText("Payment requested")).toBeNull();
  });

  it("moves on to the next open link when the first has lapsed", () => {
    m.requests = [
      request({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
      request({
        id: 10,
        token: "pr_10",
        artistName: "Mia Lee",
        clientTotalCents: 10500,
        expiresAt: null,
      }),
    ];
    mount();
    expect(
      screen.getByText("Mia Lee · A$105.00 incl. booking fee")
    ).toBeTruthy();
  });
});

describe("payment request words", () => {
  it("falls back to the balance when there is no total", () => {
    expect(paymentRequestAmount({ amountCents: 60000 })).toBe(
      "A$600.00 balance"
    );
    expect(
      paymentRequestAmount({ amountCents: 60000, clientTotalCents: 62040 })
    ).toBe("A$620.40 incl. booking fee");
  });

  it("reads a missing or unreadable expiry as open", () => {
    expect(paymentRequestLapsed({ expiresAt: null })).toBe(false);
    expect(paymentRequestLapsed({ expiresAt: "soon" })).toBe(false);
    expect(paymentRequestLapsed({ expiresAt: "2000-01-01T00:00:00Z" })).toBe(
      true
    );
  });
});
