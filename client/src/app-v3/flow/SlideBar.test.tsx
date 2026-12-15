import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SlideBar, type SlideBarHandle, type SlideResult } from "./SlideBar";
import { ToastHost, resetToasts } from "./Toast";

/** The bar is 356 px wide, so the thumb has 300 px to travel. */
function widen() {
  const bar = document.querySelector<HTMLElement>(".tf-slide")!;
  Object.defineProperty(bar, "clientWidth", { value: 356 });
  return bar;
}
const thumb = () => screen.getByRole("button", { name: /Press Enter/ });
function slide(to: number, steps: number[] = []) {
  const el = thumb();
  fireEvent.pointerDown(el, { clientX: 20, pointerId: 1 });
  for (const x of [...steps, to])
    fireEvent.pointerMove(el, { clientX: 20 + x, pointerId: 1 });
  fireEvent.pointerUp(el, { clientX: 20 + to, pointerId: 1 });
}
const messages = () =>
  Array.from(document.querySelectorAll(".tf-toast:not(.is-out)")).map(
    t => t.textContent
  );
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe("SlideBar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-14T10:00:00"));
  });
  afterEach(() => {
    act(() => resetToasts());
    vi.useRealTimers();
  });

  it("is a real button that says what it does and how to confirm by key", () => {
    render(<SlideBar label="Slide to send to Theo" onConfirm={() => {}} />);
    expect(thumb()).toHaveAccessibleName(
      "Slide to send to Theo. Press Enter to confirm"
    );
    expect(thumb()).toHaveAttribute("type", "button");
    // "Slide to" is drawn quieter than what happens
    const label = document.querySelector(".tf-slide-label")!;
    expect(label.querySelector("em")).toHaveTextContent("Slide to");
    expect(label).toHaveTextContent("Slide to send to Theo");
    expect(label).toHaveAttribute("aria-hidden", "true");
  });

  it("confirms when let go three quarters of the way across", () => {
    const onConfirm = vi.fn();
    render(
      <SlideBar
        label="Slide to send"
        doneLabel="Sending"
        onConfirm={onConfirm}
      />
    );
    const bar = widen();
    const el = thumb();
    fireEvent.pointerDown(el, { clientX: 20, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 170, pointerId: 1 });
    // the fill follows the thumb
    expect(bar.style.getPropertyValue("--x")).toBe("150px");
    expect(bar.style.getPropertyValue("--k")).toBe("0.5");
    expect(bar).toHaveClass("is-dragging");
    vi.advanceTimersByTime(400);
    fireEvent.pointerMove(el, { clientX: 250, pointerId: 1 });
    vi.advanceTimersByTime(400);
    fireEvent.pointerUp(el, { clientX: 250, pointerId: 1 });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(bar).toHaveClass("is-done");
    expect(bar.style.getPropertyValue("--x")).toBe("300px");
    expect(screen.getByRole("status")).toHaveTextContent("Sending");
    expect(el).toBeDisabled();
  });

  it("does not confirm on a tap: it only nudges", () => {
    const onConfirm = vi.fn();
    render(<SlideBar label="Slide to send" onConfirm={onConfirm} />);
    const bar = widen();
    fireEvent.pointerDown(thumb(), { clientX: 20, pointerId: 1 });
    fireEvent.pointerUp(thumb(), { clientX: 20, pointerId: 1 });
    fireEvent.click(thumb());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(bar).toHaveClass("is-nudge");
    expect(bar).not.toHaveClass("is-short");
    expect(document.querySelector(".tf-slide-label")).toHaveTextContent(
      "Slide to send"
    );
  });

  it("says to slide all the way across after a short slow slide, then puts the label back", () => {
    const onConfirm = vi.fn();
    render(<SlideBar label="Slide to send" onConfirm={onConfirm} />);
    const bar = widen();
    const el = thumb();
    fireEvent.pointerDown(el, { clientX: 20, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 140, pointerId: 1 });
    vi.advanceTimersByTime(600);
    fireEvent.pointerUp(el, { clientX: 140, pointerId: 1 });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(bar.style.getPropertyValue("--x")).toBe("0px");
    expect(bar).toHaveClass("is-short");
    expect(document.querySelector(".tf-slide-label")).toHaveTextContent(
      "Slide all the way across"
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Slide all the way across"
    );
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(bar).not.toHaveClass("is-short");
    expect(document.querySelector(".tf-slide-label")).toHaveTextContent(
      "Slide to send"
    );
  });

  it("confirms on a quick flick from a third of the way", () => {
    const onConfirm = vi.fn();
    render(<SlideBar label="Slide to send" onConfirm={onConfirm} />);
    widen();
    const el = thumb();
    fireEvent.pointerDown(el, { clientX: 20, pointerId: 1 });
    vi.advanceTimersByTime(40);
    fireEvent.pointerMove(el, { clientX: 70, pointerId: 1 });
    vi.advanceTimersByTime(40);
    // 80 px in 40 ms, let go at 130 of 300
    fireEvent.pointerMove(el, { clientX: 150, pointerId: 1 });
    vi.advanceTimersByTime(10);
    fireEvent.pointerUp(el, { clientX: 150, pointerId: 1 });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("confirms with Enter and with Space, once, ignoring a held key", () => {
    const onConfirm = vi.fn();
    const { unmount } = render(
      <SlideBar label="Slide to send" onConfirm={onConfirm} />
    );
    fireEvent.keyDown(thumb(), { key: "a" });
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.keyDown(thumb(), { key: "Enter" });
    fireEvent.keyDown(thumb(), { key: "Enter", repeat: true });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    unmount();
    render(<SlideBar label="Slide to move" onConfirm={onConfirm} />);
    fireEvent.keyDown(thumb(), { key: " " });
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it("can never fire by pointer and by key for the same slide", async () => {
    let finish: (r: SlideResult) => void = () => {};
    const onConfirm = vi.fn(
      () => new Promise<SlideResult>(resolve => (finish = resolve))
    );
    render(<SlideBar label="Slide to pay" onConfirm={onConfirm} />);
    widen();
    const el = thumb();
    fireEvent.pointerDown(el, { clientX: 20, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 320, pointerId: 1 });
    // Enter lands while the finger is still down at the far end
    fireEvent.keyDown(el, { key: "Enter" });
    fireEvent.pointerUp(el, { clientX: 320, pointerId: 1 });
    fireEvent.keyDown(el, { key: " " });
    slide(300);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    finish({ ok: true });
    await settle();
    fireEvent.keyDown(el, { key: "Enter" });
    slide(300);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("stays busy while the action is out, then shows done and runs after", async () => {
    let finish: () => void = () => {};
    const after = vi.fn();
    render(
      <>
        <ToastHost />
        <SlideBar
          label="Slide to pay A$206.80"
          busyLabel="Paying"
          doneLabel="Paid"
          toast="Deposit paid"
          after={after}
          onConfirm={() => new Promise<void>(resolve => (finish = resolve))}
        />
      </>
    );
    const bar = widen();
    slide(300);
    expect(bar).toHaveClass("is-busy");
    expect(bar).toHaveAttribute("aria-busy", "true");
    expect(bar).not.toHaveClass("is-done");
    expect(bar.querySelector('[role="status"]')).toHaveTextContent("Paying");
    expect(thumb().querySelector(".tf-spin")).not.toBeNull();
    expect(messages()).toEqual([]);
    finish();
    await settle();
    expect(bar).toHaveClass("is-done");
    expect(bar).not.toHaveClass("is-busy");
    expect(bar.querySelector('[role="status"]')).toHaveTextContent("Paid");
    expect(messages()).toEqual(["Deposit paid"]);
    expect(after).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(520);
    });
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("goes back to the start with the reason when the action fails, and can be tried again", async () => {
    const onConfirm = vi
      .fn<() => SlideResult | Promise<SlideResult>>()
      .mockReturnValueOnce({ ok: false, error: "Pick a date first" })
      .mockRejectedValueOnce(new Error("Your card was declined"))
      .mockReturnValueOnce({ ok: false, error: "Not shown", quiet: true })
      .mockReturnValue({ ok: true });
    const after = vi.fn();
    render(
      <>
        <ToastHost />
        <SlideBar label="Slide to send" onConfirm={onConfirm} after={after} />
      </>
    );
    const bar = widen();
    slide(300);
    expect(bar).not.toHaveClass("is-done");
    expect(bar).toHaveClass("is-shake");
    expect(bar.style.getPropertyValue("--x")).toBe("0px");
    expect(messages()).toEqual(["Pick a date first"]);
    fireEvent.keyDown(thumb(), { key: "Enter" });
    expect(bar).toHaveClass("is-busy");
    await settle();
    expect(bar).not.toHaveClass("is-busy");
    expect(messages()).toEqual(["Your card was declined"]);
    act(() => resetToasts());
    slide(300);
    expect(messages()).toEqual([]);
    slide(300);
    expect(bar).toHaveClass("is-done");
    expect(onConfirm).toHaveBeenCalledTimes(4);
    act(() => {
      vi.advanceTimersByTime(520);
    });
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("does nothing while disabled", () => {
    const onConfirm = vi.fn();
    render(<SlideBar label="Slide to send" disabled onConfirm={onConfirm} />);
    const bar = widen();
    expect(bar).toHaveAttribute("aria-disabled", "true");
    expect(thumb()).toBeDisabled();
    slide(300);
    fireEvent.keyDown(thumb(), { key: "Enter" });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("can be put back after an Undo", () => {
    const onConfirm = vi.fn();
    const ref = createRef<SlideBarHandle>();
    render(<SlideBar ref={ref} label="Slide to send" onConfirm={onConfirm} />);
    const bar = widen();
    fireEvent.keyDown(thumb(), { key: "Enter" });
    expect(bar).toHaveClass("is-done");
    act(() => ref.current!.reset());
    expect(bar).not.toHaveClass("is-done");
    expect(bar.style.getPropertyValue("--x")).toBe("0px");
    fireEvent.keyDown(thumb(), { key: "Enter" });
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it("shows a clock, not a tick, while the confirmed action is only held", () => {
    const { rerender } = render(
      <SlideBar
        label="Slide to send"
        held
        doneLabel="Sending in a moment"
        onConfirm={() => {}}
      />
    );
    fireEvent.keyDown(thumb(), { key: "Enter" });
    const done = document.querySelector(".tf-slide-done")!;
    expect(done).toHaveTextContent("Sending in a moment");
    expect(done.querySelector(".tf-icon--clock")).not.toBeNull();
    rerender(
      <SlideBar label="Slide to send" doneLabel="Sent" onConfirm={() => {}} />
    );
    expect(done.querySelector(".tf-icon--clock")).toBeNull();
    expect(done).toHaveTextContent("Sent");
  });

  it("carries a hint and the danger look", () => {
    render(
      <SlideBar
        label="Slide to cancel the sitting"
        danger
        hint="Hana gets her deposit back"
        onConfirm={() => {}}
      />
    );
    expect(document.querySelector(".tf-slide")).toHaveClass("tf-slide--danger");
    expect(screen.getByText("Hana gets her deposit back")).toHaveClass(
      "tf-slide-hint"
    );
  });
});
