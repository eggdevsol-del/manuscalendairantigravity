import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQuoteDeadline } from "./payWords";

const NOW = new Date("2027-05-10T03:55:00Z");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe("useQuoteDeadline", () => {
  it("tells the Pay screen once, the moment a held quote runs out", () => {
    const onDeadline = vi.fn();
    // a database time, UTC without an offset: five minutes from now
    renderHook(() => useQuoteDeadline("2027-05-10 04:00:00", onDeadline));
    vi.advanceTimersByTime(4 * 60000 + 59000);
    expect(onDeadline).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(onDeadline).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60 * 60000);
    expect(onDeadline).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a quote without a hold, or one that has already run out", () => {
    const onDeadline = vi.fn();
    renderHook(() => useQuoteDeadline(null, onDeadline));
    renderHook(() => useQuoteDeadline("2027-05-10 03:00:00", onDeadline));
    vi.advanceTimersByTime(24 * 60 * 60000);
    expect(onDeadline).not.toHaveBeenCalled();
  });

  it("stops waiting once the screen closes", () => {
    const onDeadline = vi.fn();
    const view = renderHook(() =>
      useQuoteDeadline("2027-05-10T04:00:00Z", onDeadline)
    );
    view.unmount();
    vi.advanceTimersByTime(10 * 60000);
    expect(onDeadline).not.toHaveBeenCalled();
  });

  it("waits out a deadline further off than one browser timer can", () => {
    const onDeadline = vi.fn();
    const far = new Date(+NOW + 40 * 24 * 60 * 60000).toISOString();
    renderHook(() => useQuoteDeadline(far, onDeadline));
    vi.advanceTimersByTime(30 * 24 * 60 * 60000);
    expect(onDeadline).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10 * 24 * 60 * 60000);
    expect(onDeadline).toHaveBeenCalledTimes(1);
  });
});
