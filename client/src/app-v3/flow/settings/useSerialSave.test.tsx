import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAVE_SOON_MS, useSerialSave } from "./useSerialSave";

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((y, n) => {
    resolve = y;
    reject = n;
  });
  return { promise, resolve, reject };
}

describe("useSerialSave", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends one at a time, and only the newest of the values that waited", async () => {
    const calls: { value: string; done: ReturnType<typeof deferred> }[] = [];
    const send = vi.fn((value: string) => {
      const done = deferred();
      calls.push({ value, done });
      return done.promise;
    });
    const onSaved = vi.fn();
    const { result } = renderHook(() => useSerialSave({ send, onSaved }));
    act(() => result.current.save("a"));
    act(() => result.current.save("b"));
    act(() => result.current.save("c"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(true);
    await act(async () => calls[0].done.resolve());
    expect(send).toHaveBeenCalledTimes(2);
    expect(calls[1].value).toBe("c");
    // "a" was overtaken, so it is not reported as the saved value
    expect(onSaved).not.toHaveBeenCalled();
    await act(async () => calls[1].done.resolve());
    expect(onSaved).toHaveBeenCalledWith("c");
    expect(result.current.busy).toBe(false);
  });

  it("waits for a pause before a soon save, and sends it at once when the page is hidden", async () => {
    const send = vi.fn(() => Promise.resolve());
    const { result } = renderHook(() => useSerialSave({ send }));
    act(() => result.current.save("x", { soon: true }));
    act(() => result.current.save("y", { soon: true }));
    expect(send).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("y");
    act(() => result.current.save("z", { soon: true }));
    await act(async () => {
      vi.advanceTimersByTime(SAVE_SOON_MS);
    });
    expect(send).toHaveBeenLastCalledWith("z");
  });

  it("sends what is waiting when the card goes away", async () => {
    const send = vi.fn(() => Promise.resolve());
    const { result, unmount } = renderHook(() => useSerialSave({ send }));
    act(() => result.current.save("last", { soon: true }));
    unmount();
    expect(send).toHaveBeenCalledWith("last");
  });

  it("reports a refusal of the newest value", async () => {
    const onError = vi.fn();
    const send = vi.fn(() => Promise.reject(new Error("No")));
    const { result } = renderHook(() => useSerialSave({ send, onError }));
    await act(async () => result.current.save("v"));
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "v");
  });
});
