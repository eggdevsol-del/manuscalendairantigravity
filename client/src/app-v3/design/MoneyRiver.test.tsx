import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MoneyRiver, type RiverWeek } from "./MoneyRiver";

const weeks: RiverWeek[] = [-2, -1, 0, 1, 2].map(offset => ({
  offset,
  start: Date.UTC(2026, 11, 14 + offset * 7),
  earnedCents: offset <= 0 ? 100000 : 0,
  bookedCents: offset >= 0 ? 50000 : 0,
  spoken: `Week ${offset}`,
}));

describe("MoneyRiver", () => {
  it("is a slider over the weeks, moved with the arrow keys, Home and End", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MoneyRiver weeks={weeks} value={0} onChange={onChange} />
    );
    const slider = screen.getByRole("slider", {
      name: "Week on the money river",
    });
    expect(slider.getAttribute("aria-valuenow")).toBe("0");
    expect(slider.getAttribute("aria-valuetext")).toBe("Week 0");
    expect(slider.tabIndex).toBe(0);
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith(-1);
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith(1);
    fireEvent.keyDown(slider, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith(-2);
    fireEvent.keyDown(slider, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith(2);
    rerender(<MoneyRiver weeks={weeks} value={2} onChange={onChange} />);
    onChange.mockClear();
    // already at the last week: nothing to change
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("picks the week under a mouse tap and follows a drag, without selecting text", () => {
    const onChange = vi.fn();
    render(<MoneyRiver weeks={weeks} value={0} onChange={onChange} />);
    const slider = screen.getByRole("slider", {
      name: "Week on the money river",
    });
    // five weeks across 420 px, less 10 px of padding each side: 80 px a week
    slider.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 420,
        height: 182,
        right: 420,
        bottom: 182,
      }) as DOMRect;
    const down = fireEvent.pointerDown(slider, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 20,
    });
    expect(down).toBe(false);
    expect(onChange).toHaveBeenLastCalledWith(-2);
    expect(document.activeElement).toBe(slider);
    fireEvent.pointerMove(slider, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 400,
    });
    expect(onChange).toHaveBeenLastCalledWith(2);
    fireEvent.pointerUp(slider, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 400,
    });
    onChange.mockClear();
    // after the drag ends, moving the pointer changes nothing
    fireEvent.pointerMove(slider, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 100,
    });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("lets a vertical touch scroll the page, and a short touch tap pick its week", () => {
    const onChange = vi.fn();
    render(<MoneyRiver weeks={weeks} value={0} onChange={onChange} />);
    const slider = screen.getByRole("slider", {
      name: "Week on the money river",
    });
    slider.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 420,
        height: 182,
        right: 420,
        bottom: 182,
      }) as DOMRect;
    const touch = { pointerId: 2, pointerType: "touch", button: 0 };
    fireEvent.pointerDown(slider, { ...touch, clientX: 100, clientY: 50 });
    fireEvent.pointerMove(slider, { ...touch, clientX: 102, clientY: 90 });
    fireEvent.pointerUp(slider, { ...touch, clientX: 102, clientY: 90 });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerDown(slider, { ...touch, clientX: 100, clientY: 50 });
    fireEvent.pointerUp(slider, { ...touch, clientX: 101, clientY: 51 });
    expect(onChange).toHaveBeenLastCalledWith(-1);
  });
});
