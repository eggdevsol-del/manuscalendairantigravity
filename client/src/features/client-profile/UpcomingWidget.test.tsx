import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({ requests: [] as any[] }));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    clientProfile: {
      getMyPaymentRequests: { useQuery: () => ({ data: m.requests }) },
    },
  },
}));

import { UpcomingWidget } from "./UpcomingWidget";

const sitting = {
  id: 501,
  date: new Date(Date.now() + 10 * 86400000).toISOString(),
  title: "Japanese sleeve",
  price: 1200,
  depositAmount: 300,
  remainingBalanceCents: 60000,
  paymentStatus: "deposit_paid",
};
const request = (over: Record<string, unknown> = {}) => ({
  id: 9,
  appointmentId: 501,
  amountCents: 60000,
  bookingFeeCents: 2040,
  clientTotalCents: 62040,
  currency: "aud",
  token: "pr_kai_balance",
  expiresAt: null,
  artistName: "Kai Nakamura",
  ...over,
});

const mount = () =>
  render(
    <Router hook={memoryLocation({ path: "/home" }).hook}>
      <UpcomingWidget upcoming={[sitting]} />
    </Router>
  );

afterEach(cleanup);

describe("the upcoming sitting's payment request", () => {
  it("names the total with the booking fee", () => {
    m.requests = [request()];
    mount();
    expect(
      screen.getByRole("button", {
        name: /Payment requested · A\$620\.40 incl\. booking fee/,
      })
    ).toBeTruthy();
  });

  it("offers the balance instead once the link has lapsed", () => {
    m.requests = [request({ expiresAt: "2000-01-01T00:00:00.000Z" })];
    mount();
    expect(screen.queryByText(/Payment requested/)).toBeNull();
    expect(screen.getByRole("button", { name: /Pay Balance/ })).toBeTruthy();
  });
});
