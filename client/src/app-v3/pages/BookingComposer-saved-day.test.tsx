import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ToastHost, UNDO_MS, resetToasts } from "../flow/Toast";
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

import { savedKeys } from "../design/calendarDays";
import { NOW, at, freshMocks } from "../flow/quote/quoteTestKit";
import { BookingComposer } from "./BookingComposer";

function mount(onSuccess = vi.fn(), initialDate?: Date) {
  const location = memoryLocation({ path: "/calendar" });
  render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <ToastHost />
      <BookingComposer
        conversationId={9}
        initialDate={initialDate}
        onSuccess={onSuccess}
      />
    </Router>
  );
  return onSuccess;
}
const chosen = () =>
  screen
    .getByRole("group", { name: "Suggested times" })
    .querySelector('[aria-pressed="true"]')?.textContent;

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

describe("the day saved from Fill this day", () => {
  it("is where the first sitting is put, inside the artist's hours", () => {
    for (const k of savedKeys("sam", 9)) m.saved[k] = "2026-03-06";
    mount();
    expect(screen.getByText("Using the day you saved")).toBeTruthy();
    expect(chosen()).toBe("Fri 6 Mar10:00 am");
  });

  it("can be forgotten, and the next free time is offered instead", () => {
    for (const k of savedKeys(null, 9)) m.saved[k] = "2026-03-06";
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Forget it" }));
    expect(m.saved).toEqual({});
  });

  it("is forgotten once the quote has gone", async () => {
    for (const k of savedKeys("sam")) m.saved[k] = "2026-03-06";
    const onSuccess = mount();
    fireEvent.keyDown(
      screen.getByRole("button", { name: /Press Enter to confirm$/ }),
      { key: "Enter" }
    );
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS);
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.forget).toHaveBeenCalledWith({ keys: savedKeys("sam", 9) });
    expect(onSuccess).toHaveBeenCalledWith(9);
  });
});

describe("the proposal preview", () => {
  it("shows what the client pays to book, from the shared fees", () => {
    mount();
    expect(screen.getByRole("heading", { name: "Flash piece" })).toBeTruthy();
    expect(screen.getByText("Sam pays today")).toBeTruthy();
    expect(screen.getByText(/Includes the A\$5\.00 booking fee/)).toBeTruthy();
  });
});

describe("a start from the calendar", () => {
  it("is used as the exact start on the artist's clock, even at the device's midnight", () => {
    // 11:00 am in Sydney is midnight on a device on UTC
    const start = at("2026-03-06", 11);
    expect(new Date(start).getUTCHours()).toBe(0);
    mount(vi.fn(), new Date(start));
    expect(chosen()).toBe("Fri 6 Mar11:00 am");
  });
});
