import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILL_COMMIT_MS, FillBar, snapToStep } from "./FillBar";

function Price({
  onInput,
  onChange,
  steps,
}: {
  onInput?: (v: number) => void;
  onChange?: (v: number) => void;
  steps?: boolean;
}) {
  const [value, setValue] = useState(400);
  return (
    <FillBar
      label="Price"
      value={value}
      min={100}
      max={1100}
      step={50}
      steps={steps}
      format={v => `A$${v}`}
      onInput={onInput}
      onChange={v => {
        setValue(v);
        onChange?.(v);
      }}
    />
  );
}

/** The bar is 500 px wide, so 1 px is 2 dollars of the 1000 dollar range. */
function bar() {
  const el = screen.getByRole("slider", { name: "Price" });
  el.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 500, height: 56 }) as DOMRect;
  return el;
}

describe("FillBar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is a labelled slider with its value in words", () => {
    render(<Price />);
    const el = bar();
    expect(el).toHaveAttribute("aria-valuemin", "100");
    expect(el).toHaveAttribute("aria-valuemax", "1100");
    expect(el).toHaveAttribute("aria-valuenow", "400");
    expect(el).toHaveAttribute("aria-valuetext", "A$400");
    expect(el).toHaveAttribute("tabindex", "0");
    expect(el.style.getPropertyValue("--p")).toBe("30%");
  });

  it("does not change on a tap, wherever the bar is pressed", () => {
    const onInput = vi.fn();
    const onChange = vi.fn();
    render(<Price onInput={onInput} onChange={onChange} />);
    const el = bar();
    fireEvent.pointerDown(el, { clientX: 450, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: 450, clientY: 20, pointerId: 1 });
    // a wobble under 8 px is still a tap
    fireEvent.pointerDown(el, { clientX: 20, clientY: 20, pointerId: 2 });
    fireEvent.pointerMove(el, { clientX: 27, clientY: 20, pointerId: 2 });
    fireEvent.pointerUp(el, { clientX: 27, clientY: 20, pointerId: 2 });
    expect(el).toHaveAttribute("aria-valuenow", "400");
    expect(onInput).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("follows a sideways drag by the distance dragged, live, and commits on release", () => {
    const onInput = vi.fn();
    const onChange = vi.fn();
    render(<Price onInput={onInput} onChange={onChange} />);
    const el = bar();
    // pressed far from the fill's edge: only the distance matters
    fireEvent.pointerDown(el, { clientX: 450, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 400, clientY: 22, pointerId: 1 });
    expect(el).toHaveAttribute("aria-valuenow", "300");
    expect(el).toHaveClass("is-dragging");
    fireEvent.pointerMove(el, { clientX: 350, clientY: 22, pointerId: 1 });
    expect(el).toHaveAttribute("aria-valuetext", "A$200");
    expect(onInput.mock.calls.map(c => c[0])).toEqual([300, 200]);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(el, { clientX: 350, clientY: 22, pointerId: 1 });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(200);
    expect(el).not.toHaveClass("is-dragging");
    expect(el).toHaveAttribute("aria-valuenow", "200");
  });

  it("leaves a mostly vertical move to the page scroll", () => {
    const onInput = vi.fn();
    render(<Price onInput={onInput} />);
    const el = bar();
    fireEvent.pointerDown(el, { clientX: 100, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 112, clientY: 80, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: 112, clientY: 80, pointerId: 1 });
    expect(onInput).not.toHaveBeenCalled();
  });

  it("stays inside min and max and on the step", () => {
    const onChange = vi.fn();
    render(<Price onChange={onChange} />);
    const el = bar();
    fireEvent.pointerDown(el, { clientX: 100, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 2000, clientY: 20, pointerId: 1 });
    expect(el).toHaveAttribute("aria-valuenow", "1100");
    fireEvent.pointerMove(el, { clientX: 113, clientY: 20, pointerId: 1 });
    // 13 px is 26 dollars: the nearest step is 50 away
    expect(el).toHaveAttribute("aria-valuenow", "450");
    fireEvent.pointerUp(el, { clientX: 113, clientY: 20, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith(450);
    expect(snapToStep(1003, 0, 600, 15)).toBe(600);
    expect(snapToStep(0.34, 0, 1, 0.1)).toBe(0.3);
  });

  it("steps with the arrow keys, by five with Page keys, and jumps with Home and End", () => {
    const onInput = vi.fn();
    const onChange = vi.fn();
    render(<Price onInput={onInput} onChange={onChange} />);
    const el = bar();
    fireEvent.keyDown(el, { key: "ArrowRight" });
    fireEvent.keyDown(el, { key: "ArrowUp" });
    expect(el).toHaveAttribute("aria-valuenow", "500");
    fireEvent.keyDown(el, { key: "ArrowLeft" });
    expect(el).toHaveAttribute("aria-valuenow", "450");
    fireEvent.keyDown(el, { key: "PageUp" });
    expect(el).toHaveAttribute("aria-valuenow", "700");
    fireEvent.keyDown(el, { key: "PageDown" });
    fireEvent.keyDown(el, { key: "End" });
    expect(el).toHaveAttribute("aria-valuenow", "1100");
    fireEvent.keyDown(el, { key: "ArrowRight" });
    expect(el).toHaveAttribute("aria-valuenow", "1100");
    fireEvent.keyDown(el, { key: "Home" });
    expect(el).toHaveAttribute("aria-valuenow", "100");
    // every change was live; nothing is committed until the keys pause
    expect(onInput).toHaveBeenCalledTimes(7);
    expect(onChange).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(FILL_COMMIT_MS);
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(100);
  });

  it("commits a keyboard change at once when focus leaves", () => {
    const onChange = vi.fn();
    render(<Price onChange={onChange} />);
    const el = bar();
    fireEvent.keyDown(el, { key: "ArrowRight" });
    fireEvent.blur(el);
    expect(onChange).toHaveBeenCalledWith(450);
    act(() => {
      vi.advanceTimersByTime(FILL_COMMIT_MS * 2);
    });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("has minus and plus buttons that move one step and stop at the ends", () => {
    const onChange = vi.fn();
    render(<Price steps onChange={onChange} />);
    const el = bar();
    const less = screen.getByRole("button", { name: "Less Price" });
    const more = screen.getByRole("button", { name: "More Price" });
    fireEvent.click(more);
    fireEvent.click(more);
    expect(el).toHaveAttribute("aria-valuenow", "500");
    act(() => {
      vi.advanceTimersByTime(FILL_COMMIT_MS);
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(500);
    fireEvent.keyDown(el, { key: "Home" });
    expect(less).toBeDisabled();
    expect(more).not.toBeDisabled();
    fireEvent.keyDown(el, { key: "End" });
    expect(more).toBeDisabled();
  });

  it("follows its value when the parent changes it", () => {
    const { rerender } = render(
      <FillBar label="Deposit" value={25} min={10} max={50} step={5} />
    );
    rerender(<FillBar label="Deposit" value={40} min={10} max={50} step={5} />);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "40");
  });

  it("when locked, shows a lock and its reason and answers to nothing", () => {
    const onInput = vi.fn();
    render(
      <FillBar
        label="Deposit"
        value={25}
        min={10}
        max={50}
        step={5}
        steps
        disabled
        disabledText="25%, fixed on Free"
        format={v => `${v}%`}
        onInput={onInput}
      />
    );
    const el = screen.getByRole("slider", { name: "Deposit" });
    el.getBoundingClientRect = () => ({ left: 0, width: 400 }) as DOMRect;
    expect(el).toHaveAttribute("aria-disabled", "true");
    expect(el).toHaveAttribute("tabindex", "-1");
    expect(el).toHaveAttribute("aria-valuetext", "25%, fixed on Free");
    expect(el.textContent).toContain("25%, fixed on Free");
    expect(el.querySelector(".tf-fill-val svg")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    fireEvent.pointerDown(el, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 300, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: 300, clientY: 10, pointerId: 1 });
    fireEvent.keyDown(el, { key: "End" });
    expect(onInput).not.toHaveBeenCalled();
    expect(el).toHaveAttribute("aria-valuenow", "25");
  });

  it("draws ticks at their place along the bar", () => {
    const { container } = render(
      <FillBar
        label="Price"
        value={400}
        min={100}
        max={1100}
        step={50}
        ticks={[{ value: 600, label: "Usual" }]}
      />
    );
    const tick = container.querySelector<HTMLElement>(".tf-fill-tick")!;
    expect(tick.style.left).toBe("50%");
    // the label is part of both drawings of the words, so it changes ink where the fill passes under it
    const labels =
      container.querySelectorAll<HTMLElement>(".tf-fill-ticklabel");
    expect(labels).toHaveLength(2);
    expect(labels[1]).toHaveTextContent("Usual");
    expect(labels[1].style.left).toBe("50%");
    expect(labels[1].closest(".tf-fill-text--on")).not.toBeNull();
  });
});
