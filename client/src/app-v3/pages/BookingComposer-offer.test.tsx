import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ToastHost, resetToasts } from "../flow/Toast";
import { resetHeld } from "../flow/useConfirmed";
import type { QuoteMocks } from "../flow/quote/quoteTestKit";

const m = vi.hoisted(() => ({}) as QuoteMocks);
vi.mock("@/lib/trpc", async () =>
  (await import("../flow/quote/quoteTestKit")).trpcModule(m)
);
vi.mock("../data/useSavedDays", async () =>
  (await import("../flow/quote/quoteTestKit")).savedDaysModule(m)
);
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist-1" } }),
}));
vi.mock("../flow/calendar/CalendarPick", () => ({ CalendarPick: () => null }));

import { NOW, ZONE, at, freshMocks } from "../flow/quote/quoteTestKit";
import { BookingComposer } from "./BookingComposer";

const offer = {
  id: 7,
  rules: {
    name: "April offer",
    description: "",
    kind: "discount" as const,
    valueType: "percentage" as const,
    value: 15,
    currency: "AUD" as const,
    eligibility: "any" as const,
    expiresAt: null,
    sittingMonths: ["2026-04"],
    sittingFrom: null,
    sittingUntil: null,
    backgroundImageUrl: "",
  },
  remainingValue: 15,
  issuedAt: "2026-01-01T00:00:00Z",
  requestedAt: "2026-01-01T00:00:00Z",
  status: "discussing",
  planId: null,
};
function mount() {
  const location = memoryLocation({ path: "/chat/9" });
  render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <ToastHost />
      <BookingComposer
        conversationId={9}
        offer={offer as never}
        onSuccess={() => {}}
      />
    </Router>
  );
}
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  freshMocks(m);
});
afterEach(() => {
  act(() => {
    resetHeld();
    resetToasts();
  });
  vi.useRealTimers();
});

describe("a quote booked with an offer", () => {
  it("offers only free times inside the offer's months, priced with the offer", () => {
    mount();
    expect(screen.getByText("April offer · 15% off")).toBeTruthy();
    const times = screen.getByRole("group", { name: "Suggested times" });
    const days = [...times.querySelectorAll("button")].map(b => b.textContent);
    expect(days).toEqual([
      "Fri 3 Apr10:00 am",
      "Tue 7 Apr10:00 am",
      "Fri 10 Apr10:00 am",
    ]);
    expect(
      screen.getByText(/Promotion discount of A\$60\.00 on A\$400\.00/)
    ).toBeTruthy();
    expect(m.check).not.toHaveBeenCalled();
  });

  it("checks every rhythm with the server and offers only the ones that fit", async () => {
    const fridays = ["2026-04-03", "2026-04-10", "2026-04-17", "2026-04-24"];
    m.check.mockImplementation(async (input: { frequency: string }) => {
      if (input.frequency !== "weekly")
        throw { data: { code: "PRECONDITION_FAILED" } };
      return { dates: fridays.map(d => new Date(at(d, 10))), totalCost: 0 };
    });
    mount();
    fireEvent.click(screen.getByRole("button", { name: /Half sleeve/ }));
    await settle();
    expect(m.check).toHaveBeenCalledTimes(4);
    expect(m.check.mock.calls[0][0]).toMatchObject({
      offerId: 7,
      sittings: 4,
      serviceDuration: 240,
      artistId: "artist-1",
      conversationId: 9,
      timeZone: ZONE,
    });
    const rhythm = screen.getByRole("group", { name: "Rhythm" });
    expect(
      [...rhythm.querySelectorAll("button")].map(b => b.textContent)
    ).toEqual(["Weekly"]);
    fireEvent.click(
      screen.getByRole("button", { name: "See or change each date" })
    );
    const list = screen.getByRole("list", { name: "Every sitting" });
    expect(list.querySelectorAll("li")).toHaveLength(4);
    expect(list.textContent).toContain("Fri 24 Apr");
  });
});
