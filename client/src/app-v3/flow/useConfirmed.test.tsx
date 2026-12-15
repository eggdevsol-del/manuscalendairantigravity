import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router, useLocation } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { FlowSheet } from "./Sheet";
import { ToastHost, UNDO_MS, resetToasts, toast } from "./Toast";
import {
  flushHeld,
  hasHeld,
  readableError,
  resetHeld,
  useConfirmed,
} from "./useConfirmed";

interface Probe {
  run: ReturnType<typeof vi.fn>;
  onUndo?: () => void;
  onError?: (e: unknown) => void;
  onDone?: () => void;
}

/** A quote that is "sent" on the screen at once, and for real when the hold ends. */
function Quote({ run, onUndo, onError, onDone }: Probe) {
  const [status, setStatus] = useState("draft");
  const [, navigate] = useLocation();
  const [sheet, setSheet] = useState(false);
  const send = useConfirmed<string>({
    run,
    optimistic: () => {
      setStatus("sent");
      return () => setStatus("draft");
    },
    text: who => `Sending the quote to ${who}`,
    doneText: who => `Quote sent to ${who}`,
    undoneText: "Quote not sent",
    onUndo,
    onError,
    onDone,
  });
  return (
    <div>
      <p data-testid="status">{status}</p>
      <p data-testid="state">{send.state}</p>
      <p data-testid="pending">{String(send.pending)}</p>
      <button onClick={() => send.confirm("Theo")}>Send to Theo</button>
      <button onClick={() => send.confirm("Ines")}>Send to Ines</button>
      <button onClick={send.flush}>Send now</button>
      <button onClick={send.undo}>Take back</button>
      <button onClick={send.discard}>Discard</button>
      <button onClick={() => navigate("/calendar")}>Calendar</button>
      <button onClick={() => navigate("/dashboard?sheet=quote")}>Search</button>
      <button onClick={() => setSheet(true)}>Open sheet</button>
      <FlowSheet open={sheet} onClose={() => setSheet(false)} title="A sheet">
        <button onClick={() => setSheet(false)}>Finish</button>
      </FlowSheet>
    </div>
  );
}

function mount(probe: Probe) {
  const location = memoryLocation({ path: "/dashboard" });
  return render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <ToastHost />
      <Quote {...probe} />
    </Router>
  );
}

const text = (id: string) => screen.getByTestId(id).textContent;
const messages = () =>
  Array.from(document.querySelectorAll(".tf-toast:not(.is-out)")).map(
    t => t.querySelector("span")?.textContent
  );
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe("useConfirmed", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    act(() => {
      resetHeld();
      resetToasts();
    });
    vi.useRealTimers();
  });

  it("changes the screen at once but sends nothing until the Undo window ends", async () => {
    const run = vi.fn().mockResolvedValue({ id: 7 });
    const onDone = vi.fn();
    mount({ run, onDone });
    fireEvent.click(screen.getByText("Send to Theo"));
    expect(text("status")).toBe("sent");
    expect(text("state")).toBe("held");
    expect(text("pending")).toBe("true");
    expect(hasHeld()).toBe(true);
    // the words say what is about to happen, not that it has
    expect(messages()).toEqual(["Sending the quote to Theo"]);
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(UNDO_MS - 1);
    });
    expect(run).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("Theo");
    expect(text("state")).toBe("sending");
    await settle();
    expect(text("state")).toBe("idle");
    expect(text("pending")).toBe("false");
    expect(hasHeld()).toBe(false);
    expect(onDone).toHaveBeenCalledWith({ id: 7 }, "Theo");
    expect(messages()).toEqual(["Quote sent to Theo"]);
    expect(text("status")).toBe("sent");
  });

  it("Undo puts the screen back and the action never reaches the server", async () => {
    const run = vi.fn().mockResolvedValue(null);
    const onUndo = vi.fn();
    mount({ run, onUndo });
    fireEvent.click(screen.getByText("Send to Theo"));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(text("status")).toBe("draft");
    expect(text("state")).toBe("idle");
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(messages()).toEqual(["Quote not sent"]);
    act(() => {
      vi.advanceTimersByTime(UNDO_MS * 3);
    });
    flushHeld();
    window.dispatchEvent(new Event("pagehide"));
    await settle();
    expect(run).not.toHaveBeenCalled();
  });

  it("can be taken back from code, as the Undo button does", () => {
    const run = vi.fn().mockResolvedValue(null);
    mount({ run });
    fireEvent.click(screen.getByText("Send to Theo"));
    fireEvent.click(screen.getByText("Take back"));
    expect(text("status")).toBe("draft");
    expect(messages()).toEqual(["Quote not sent"]);
    act(() => {
      vi.advanceTimersByTime(UNDO_MS * 2);
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("can be dropped without a word, for a change about to be replaced", () => {
    const run = vi.fn().mockResolvedValue(null);
    const onUndo = vi.fn();
    mount({ run, onUndo });
    fireEvent.click(screen.getByText("Send to Theo"));
    fireEvent.click(screen.getByText("Discard"));
    expect(text("status")).toBe("draft");
    expect(text("state")).toBe("idle");
    expect(messages()).toEqual([]);
    expect(onUndo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Send to Ines"));
    expect(messages()).toEqual(["Sending the quote to Ines"]);
    act(() => {
      vi.advanceTimersByTime(UNDO_MS);
    });
    expect(run.mock.calls).toEqual([["Ines"]]);
  });

  it("sends at once when the person moves to another page", async () => {
    const run = vi.fn().mockResolvedValue(null);
    mount({ run });
    fireEvent.click(screen.getByText("Send to Theo"));
    // opening something on the same page is not leaving it
    fireEvent.click(screen.getByText("Search"));
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Calendar"));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await settle();
    act(() => {
      vi.advanceTimersByTime(UNDO_MS * 2);
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("sends at once when the page is hidden or closed", () => {
    const run = vi.fn().mockResolvedValue(null);
    mount({ run });
    fireEvent.click(screen.getByText("Send to Theo"));
    window.dispatchEvent(new Event("pagehide"));
    expect(run).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("Send to Ines"));
    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    hidden.mockRestore();
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith("Ines");
  });

  it("sends at once when the person dismisses a sheet, but not when a sheet closes itself", () => {
    const run = vi.fn().mockResolvedValue(null);
    mount({ run });
    fireEvent.click(screen.getByText("Open sheet"));
    fireEvent.click(screen.getByText("Send to Theo"));
    // the sheet closing itself after the slide is part of the same act
    fireEvent.click(screen.getByText("Finish"));
    expect(run).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.click(screen.getByText("Open sheet"));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("holds one action at a time: a second sends the first", async () => {
    const run = vi.fn().mockResolvedValue(null);
    mount({ run });
    fireEvent.click(screen.getByText("Send to Theo"));
    fireEvent.click(screen.getByText("Send to Ines"));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("Theo");
    await settle();
    // the first one's "sent" message must not talk over the second one's Undo
    expect(messages()).toEqual(["Sending the quote to Ines"]);
    expect(text("state")).toBe("held");
    act(() => {
      vi.advanceTimersByTime(UNDO_MS);
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith("Ines");
  });

  it("sends when another message takes the pill's place, since Undo is no longer on offer", () => {
    const run = vi.fn().mockResolvedValue(null);
    mount({ run });
    fireEvent.click(screen.getByText("Send to Theo"));
    act(() => toast("Saved"));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("never sends twice, whatever ends the hold", async () => {
    const run = vi.fn().mockResolvedValue(null);
    mount({ run });
    fireEvent.click(screen.getByText("Send to Theo"));
    fireEvent.click(screen.getByText("Send now"));
    fireEvent.click(screen.getByText("Send now"));
    flushHeld();
    window.dispatchEvent(new Event("pagehide"));
    fireEvent.click(screen.getByText("Calendar"));
    act(() => {
      vi.advanceTimersByTime(UNDO_MS * 2);
    });
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    // and Undo after it has gone changes nothing
    fireEvent.click(screen.getByText("Take back"));
    expect(text("status")).toBe("sent");
  });

  it("on a failed send puts the screen back and shows a readable message", async () => {
    const run = vi
      .fn()
      .mockRejectedValue(new Error("That time has just been taken"));
    const onError = vi.fn();
    mount({ run, onError });
    fireEvent.click(screen.getByText("Send to Theo"));
    act(() => {
      vi.advanceTimersByTime(UNDO_MS);
    });
    await settle();
    expect(text("status")).toBe("draft");
    expect(text("state")).toBe("idle");
    expect(messages()).toEqual(["That time has just been taken"]);
    expect(
      document.querySelector(".tf-toast .tf-dot--attention")
    ).not.toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(hasHeld()).toBe(false);
  });

  it("treats a run that throws like one that rejects", async () => {
    const run = vi.fn(() => {
      throw new Error("Offline");
    });
    mount({ run });
    fireEvent.click(screen.getByText("Send to Theo"));
    fireEvent.click(screen.getByText("Send now"));
    await settle();
    expect(text("status")).toBe("draft");
    expect(messages()).toEqual(["Offline"]);
  });

  it("keeps the hold when the screen that started it goes away", async () => {
    const run = vi.fn().mockResolvedValue(null);
    const view = mount({ run });
    fireEvent.click(screen.getByText("Send to Theo"));
    view.unmount();
    expect(run).not.toHaveBeenCalled();
    expect(hasHeld()).toBe(true);
    act(() => {
      vi.advanceTimersByTime(UNDO_MS);
    });
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("turns errors into words fit to show", () => {
    expect(readableError(new Error("Card declined"))).toBe("Card declined");
    expect(readableError("No connection")).toBe("No connection");
    expect(readableError(null)).toBe("That did not go through. Try again");
    expect(readableError(new Error('{"code":"BAD_REQUEST"}'))).toBe(
      "That did not go through. Try again"
    );
    expect(readableError(new Error("x".repeat(200)))).toBe(
      "That did not go through. Try again"
    );
  });
});
