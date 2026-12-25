import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  requests: [] as any[],
  /** What appointments.getClientBookings answers with. */
  bookings: {} as Record<string, unknown>,
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    appointments: {
      getClientBookings: { useQuery: () => m.bookings },
    },
    clientProfile: {
      getMyPaymentRequests: { useQuery: () => ({ data: m.requests }) },
    },
  },
}));

import { UpcomingWidget } from "./UpcomingWidget";

/* As clientProfile.getUpcoming sends it: an instant, and no zone. */
const sitting = {
  id: 501,
  date: "2027-01-09T00:00:00.000Z",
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

const booked = (timeZone: string) => ({
  data: { appointments: [{ id: 501, timeZone }] },
  isLoading: false,
});
const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-07T20:00:00Z"));
  m.requests = [];
  m.bookings = booked(device);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("when the upcoming sitting is", () => {
  it("is on the sitting's own clock, named for a reader elsewhere", () => {
    const [zone, name, words] =
      device === "Pacific/Auckland"
        ? ["Australia/Perth", "Perth", "Sat 9 Jan, 8:00 am"]
        : ["Pacific/Auckland", "Auckland", "Sat 9 Jan, 1:00 pm"];
    m.bookings = booked(zone);
    mount();
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.getByText(`Times are in ${name} time.`)).toBeTruthy();
    // Fri 8 Jan there already: the sitting is tomorrow
    expect(screen.getByText("In 1 day")).toBeTruthy();
  });

  it("names no clock when the reader is on the same one", () => {
    mount();
    expect(screen.queryByText(/Times are in/)).toBeNull();
  });

  it("gives no time it cannot place: while the bookings load, or if they fail", () => {
    m.bookings = { data: undefined, isLoading: true };
    mount();
    expect(screen.getByText("Loading the time")).toBeTruthy();
    cleanup();
    m.bookings = { data: undefined, isLoading: false };
    mount();
    expect(screen.getByText("Open your bookings to see the time")).toBeTruthy();
    expect(screen.queryByText(/ (am|pm)/)).toBeNull();
  });
});

describe("the upcoming sitting's payment request", () => {
  it("names the total with the booking fee", () => {
    m.requests = [request()];
    mount();
    expect(
      screen.getByRole("button", {
        name: /Payment requested · A\$620\.40, including the A\$20\.40 booking fee/,
      })
    ).toBeTruthy();
  });

  it("offers the balance instead once the link has lapsed", () => {
    m.requests = [request({ expiresAt: "2000-01-01T00:00:00.000Z" })];
    mount();
    expect(screen.queryByText(/Payment requested/)).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Pay balance: A$620.40, including the A$20.40 booking fee",
      })
    ).toBeTruthy();
  });
});
