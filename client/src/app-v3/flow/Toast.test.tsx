import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ToastHost,
  UNDO_MS,
  dismissToast,
  resetToasts,
  toast,
  undoPill,
} from "./Toast";

const pill = () =>
  document.querySelector<HTMLElement>(".tf-toast--undo:not(.is-out)");
const shown = () =>
  Array.from(document.querySelectorAll(".tf-toast:not(.is-out)"));

describe("ToastHost", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    render(<ToastHost />);
  });
  afterEach(() => {
    act(() => resetToasts());
    vi.useRealTimers();
  });

  it("shows one toast at a time in a polite live region, then takes it away", () => {
    const region = screen.getByRole("status");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveClass("tf-root", "tf-toasts");
    act(() => toast("Saved"));
    act(() => toast("Hours copied to every day", { tone: "paid" }));
    expect(shown()).toHaveLength(1);
    expect(shown()[0]).toHaveTextContent("Hours copied to every day");
    expect(shown()[0].querySelector(".tf-dot--paid")).not.toBeNull();
    expect(document.documentElement).toHaveClass("tf-has-toast");
    act(() => {
      vi.advanceTimersByTime(2800);
    });
    expect(shown()).toHaveLength(0);
    expect(document.documentElement).not.toHaveClass("tf-has-toast");
  });

  it("sits above an open sheet's foot, so the Undo pill never covers the sheet's own button", async () => {
    const region = screen.getByRole("status");
    act(() => {
      undoPill("Nitrile gloves added to your tray", () => {});
    });
    // no sheet: the toast keeps its place at the foot of the screen
    expect(region.style.bottom).toBe("");
    // a sheet springs up while the pill is showing
    const layer = document.createElement("div");
    layer.className = "tf-sheet-layer";
    const foot = document.createElement("div");
    foot.className = "tf-sheet-foot";
    Object.defineProperty(foot, "offsetHeight", { value: 110 });
    layer.appendChild(foot);
    document.body.appendChild(layer);
    await act(async () => {
      layer.className = "tf-sheet-layer is-open";
      await Promise.resolve();
    });
    expect(region.style.bottom).toBe("118px");
    // the sheet closes: back down
    await act(async () => {
      layer.className = "tf-sheet-layer is-closing";
      await Promise.resolve();
    });
    expect(region.style.bottom).toBe("");
    layer.remove();
  });

  it("gives a plain toast no way to take a tap, and the pill a real Undo button", () => {
    act(() => toast("Saved"));
    expect(shown()[0]).not.toHaveClass("tf-toast--undo");
    expect(screen.queryByRole("button")).toBeNull();
    act(() => {
      undoPill("Sending the quote to Theo", () => {});
    });
    expect(pill()).not.toBeNull();
    expect(screen.getByRole("button", { name: "Undo" })).toHaveAttribute(
      "type",
      "button"
    );
  });

  it("keeps the Undo pill for 8 seconds and says why it left", () => {
    const onUndo = vi.fn();
    const onEnd = vi.fn();
    act(() => {
      undoPill("Moving Hana to Thursday", onUndo, { onEnd });
    });
    expect(UNDO_MS).toBe(8000);
    act(() => {
      vi.advanceTimersByTime(7999);
    });
    expect(pill()).not.toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(pill()).toBeNull();
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith("expired");
    expect(onUndo).not.toHaveBeenCalled();
  });

  it("runs the undo once, says so, and never calls it after", () => {
    const onUndo = vi.fn();
    const onEnd = vi.fn();
    act(() => {
      undoPill("Moving Hana to Thursday", onUndo, {
        undone: "Hana stays on Tuesday",
        onEnd,
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith("undone");
    expect(pill()).toBeNull();
    expect(shown()[0]).toHaveTextContent("Hana stays on Tuesday");
    act(() => {
      vi.advanceTimersByTime(UNDO_MS * 2);
    });
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("shows the reason when the undo could not be done", () => {
    act(() => {
      undoPill("Moving Hana", () => ({ ok: false, error: "Already sent" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(shown()[0]).toHaveTextContent("Already sent");
    expect(shown()[0].querySelector(".tf-dot--attention")).not.toBeNull();
  });

  it("pauses the countdown while a finger rests on the pill", () => {
    const onEnd = vi.fn();
    act(() => {
      undoPill("Moving Hana", () => {}, { onEnd });
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    fireEvent.pointerDown(pill()!);
    expect(pill()).toHaveClass("is-held");
    act(() => {
      vi.advanceTimersByTime(60000);
    });
    expect(pill()).not.toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    fireEvent.pointerUp(pill()!);
    expect(pill()).not.toHaveClass("is-held");
    // 3 seconds were left
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(pill()).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(pill()).toBeNull();
    expect(onEnd).toHaveBeenCalledWith("expired");
  });

  it("always leaves a moment to press Undo after a late hold", () => {
    act(() => {
      undoPill("Moving Hana", () => {});
    });
    act(() => {
      vi.advanceTimersByTime(7900);
    });
    fireEvent.pointerDown(pill()!);
    fireEvent.pointerLeave(pill()!);
    act(() => {
      vi.advanceTimersByTime(599);
    });
    expect(pill()).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(pill()).toBeNull();
  });

  it("tells a pill that another message took its place", () => {
    const onEnd = vi.fn();
    act(() => {
      undoPill("Moving Hana", () => {}, { onEnd });
    });
    act(() => toast("Saved"));
    expect(onEnd).toHaveBeenCalledWith("replaced");
    expect(pill()).toBeNull();
    const again = vi.fn();
    act(() => {
      undoPill("Moving Kenji", () => {}, { onEnd: again });
    });
    act(() => dismissToast());
    expect(again).toHaveBeenCalledWith("dismissed");
  });

  it("shows a message once even if a second host is mounted", () => {
    render(<ToastHost />);
    act(() => toast("Saved"));
    expect(document.querySelectorAll(".tf-toast")).toHaveLength(1);
  });

  it("undoes with Ctrl+Z, but not while typing", () => {
    const onUndo = vi.fn();
    act(() => {
      undoPill("Moving Hana", onUndo);
    });
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(onUndo).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(onUndo).toHaveBeenCalledTimes(1);
    input.remove();
  });
});
