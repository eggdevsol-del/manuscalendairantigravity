import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { openSheetCount } from "@/app-v3/flow/sheetStack";
import { SheetShell } from "./sheet-shell";

const head = (dialog: HTMLElement) =>
  dialog.querySelector<HTMLElement>(".tf-sheet-head")!;
/** Drag a sheet by its head, as a finger would. */
function drag(dialog: HTMLElement, to: number) {
  const at = (type: string, clientY: number) => {
    const event = new MouseEvent(type, { bubbles: true, clientY });
    fireEvent(head(dialog), event);
  };
  at("pointerdown", 100);
  at("pointermove", 100 + to);
  at("pointerup", 100 + to);
}
const depth = () => window.history.state?.tfSheet as number | undefined;
/** The browser steps through its history a moment after it is asked to. */
const settled = () => act(() => new Promise<void>(r => setTimeout(r, 60)));

function Order({ busy = false }: { busy?: boolean }) {
  const [open, setOpen] = useState(false);
  const [inner, setInner] = useState(false);
  const elsewhere = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button onClick={() => setOpen(true)}>Order supplies</button>
      <SheetShell
        isOpen={open}
        onClose={() => !busy && setOpen(false)}
        title="Order from Ink Co"
        description="Check the address first."
        footer={<button>Pay</button>}
      >
        <button onClick={() => setInner(true)}>Change address</button>
        <button ref={elsewhere}>Elsewhere</button>
        <SheetShell
          isOpen={inner}
          onClose={() => setInner(false)}
          title="Address"
          onCloseAutoFocus={event => {
            event.preventDefault();
            elsewhere.current?.focus();
          }}
        >
          <button>Save</button>
        </SheetShell>
      </SheetShell>
    </>
  );
}
const start = () => {
  const button = screen.getByRole("button", { name: "Order supplies" });
  button.focus();
  fireEvent.click(button);
  return button;
};

describe("the older screens' sheet", () => {
  afterEach(settled);

  it("is the Flow sheet, with its description, content and foot", () => {
    render(<Order />);
    expect(screen.queryByRole("dialog")).toBeNull();
    start();
    const dialog = screen.getByRole("dialog", { name: "Order from Ink Co" });
    expect(dialog).toHaveClass("tf-sheet");
    expect(dialog).toHaveAccessibleDescription("Check the address first.");
    // what is inside keeps the older styles
    const inside = screen.getByRole("button", { name: "Change address" });
    expect(inside.closest(".tf-legacy")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Pay" }).closest(".tf-sheet-foot")
    ).toBeTruthy();
  });

  it("closes by dragging its head down, and stays for a short drag", () => {
    render(<Order />);
    start();
    const dialog = screen.getByRole("dialog", { name: "Order from Ink Co" });
    drag(dialog, 20);
    expect(openSheetCount()).toBe(1);
    drag(dialog, 160);
    expect(openSheetCount()).toBe(0);
  });

  it("closes one sheet at a time on Back and stays on the page, with focus put back", async () => {
    render(<Order />);
    const from = window.location.href;
    const opener = start();
    fireEvent.click(screen.getByRole("button", { name: "Change address" }));
    expect(depth()).toBe(2);
    window.history.back();
    await waitFor(() => expect(openSheetCount()).toBe(1));
    // the caller chose where focus goes
    expect(screen.getByText("Elsewhere")).toHaveFocus();
    window.history.back();
    await waitFor(() => expect(openSheetCount()).toBe(0));
    await waitFor(() => expect(opener).toHaveFocus());
    expect(window.location.href).toBe(from);
    expect(depth()).toBeUndefined();
  });

  it("asks again on every Back while it is too busy to close", async () => {
    const { rerender } = render(<Order busy />);
    start();
    for (let i = 0; i < 2; i++) {
      window.history.back();
      await settled();
      expect(openSheetCount()).toBe(1);
      // it has its entry again, so Back never leaves the page under it
      expect(depth()).toBe(1);
    }
    rerender(<Order />);
    window.history.back();
    await waitFor(() => expect(openSheetCount()).toBe(0));
  });

  it("leaves no dead Back behind when one sheet takes another's place", async () => {
    function Steps() {
      const [step, setStep] = useState(0);
      return (
        <>
          <button onClick={() => setStep(1)}>Begin</button>
          {step === 1 && (
            <SheetShell isOpen onClose={() => setStep(0)} title="Details">
              <button onClick={() => setStep(2)}>Next</button>
            </SheetShell>
          )}
          {step === 2 && (
            <SheetShell isOpen onClose={() => setStep(0)} title="Payment">
              <p>Card</p>
            </SheetShell>
          )}
        </>
      );
    }
    render(<Steps />);
    fireEvent.click(screen.getByRole("button", { name: "Begin" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await settled();
    expect(screen.getByRole("dialog", { name: "Payment" })).toBeTruthy();
    expect(depth()).toBe(1);
    window.history.back();
    await waitFor(() => expect(openSheetCount()).toBe(0));
    expect(depth()).toBeUndefined();
  });

  it("leaves no dead Back behind when nested sheets close together, or a link leaves from one", async () => {
    function Both() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Begin</button>
          <SheetShell isOpen={open} onClose={() => setOpen(false)} title="One">
            <SheetShell
              isOpen={open}
              onClose={() => setOpen(false)}
              title="Two"
            >
              <button onClick={() => setOpen(false)}>Finish</button>
              <button
                onClick={() => {
                  window.history.pushState(null, "", "/elsewhere");
                  setOpen(false);
                }}
              >
                Leave
              </button>
            </SheetShell>
          </SheetShell>
        </>
      );
    }
    render(<Both />);
    const from = window.location.pathname;
    fireEvent.click(screen.getByRole("button", { name: "Begin" }));
    expect(depth()).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    await waitFor(() => expect(depth()).toBeUndefined());

    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Begin" }));
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    await settled();
    expect(window.location.pathname).toBe("/elsewhere");
    window.history.back();
    await waitFor(() => {
      expect(window.location.pathname).toBe(from);
      expect(depth()).toBeUndefined();
    });
  });
});
