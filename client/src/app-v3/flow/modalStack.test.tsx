import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UIDebugProvider } from "@/_core/contexts/UIDebugContext";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { FlowSheet } from "./Sheet";
import { openSheetCount } from "./sheetStack";

/* An older modal (a Radix sheet, with its own focus trap) with a Flow sheet opened above it: the top one
   owns focus, Escape and Back; the lower one waits. */

function RadixSheet({
  isOpen,
  onClose,
  title,
  children,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <Sheet open={isOpen} onOpenChange={open => !open && onClose()}>
      <SheetContent side="bottom">
        <SheetTitle>{title}</SheetTitle>
        {children}
      </SheetContent>
    </Sheet>
  );
}

function OldThenFlow({ inTree = true }: { inTree?: boolean }) {
  const [old, setOld] = useState(true);
  const [move, setMove] = useState(false);
  const flow = (
    <FlowSheet
      open={move}
      trapBack={false}
      title="Move"
      onClose={() => setMove(false)}
    >
      <button>Thursday 10:00</button>
      <button>Friday 13:00</button>
    </FlowSheet>
  );
  return (
    <UIDebugProvider>
      <p data-testid="old">{old ? "old open" : "old closed"}</p>
      <RadixSheet isOpen={old} onClose={() => setOld(false)} title="Sitting 1">
        <button onClick={() => setMove(true)}>Move</button>
        <button>More</button>
        {inTree && flow}
      </RadixSheet>
      {!inTree && flow}
    </UIDebugProvider>
  );
}

const flowSheet = () =>
  document.querySelector<HTMLElement>(".tf-sheet-layer.is-open .tf-sheet");

describe("an older modal with a Flow sheet above it", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const inTree of [true, false]) {
    it(`keeps focus in the top sheet without a focus fight (${inTree ? "opened inside the old modal" : "drawn outside it"})`, async () => {
      const errors: unknown[] = [];
      const onError = (e: ErrorEvent) => errors.push(e.error ?? e.message);
      window.addEventListener("error", onError);
      const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
      try {
        render(<OldThenFlow inTree={inTree} />);
        const moveButton = await screen.findByRole("button", { name: "Move" });
        moveButton.focus();
        expect(document.activeElement).toBe(moveButton);

        fireEvent.click(moveButton);
        await waitFor(() => expect(openSheetCount()).toBe(1));
        await waitFor(() =>
          expect(flowSheet()?.contains(document.activeElement)).toBe(true)
        );
        // the top sheet is not hidden from assistive technology by the modal below
        expect(screen.getByRole("dialog", { name: "Move" })).toBeVisible();
        // the two traps did not trade focus back and forth
        const calls = focusSpy.mock.calls.length;
        expect(calls).toBeLessThan(10);

        // moving within the top sheet stays there
        const friday = screen.getByRole("button", { name: "Friday 13:00" });
        friday.focus();
        expect(document.activeElement).toBe(friday);
        // a tap in the top sheet is not a tap outside the modal below: it stays open
        fireEvent.pointerDown(friday);
        fireEvent.pointerUp(friday);
        fireEvent.click(friday);
        expect(screen.getByTestId("old")).toHaveTextContent("old open");

        // something below trying to take focus is sent back to the top sheet, once
        focusSpy.mockClear();
        screen.getByRole("button", { name: "More", hidden: true }).focus();
        expect(flowSheet()?.contains(document.activeElement)).toBe(true);
        expect(focusSpy.mock.calls.length).toBeLessThan(5);

        // Escape closes only the top sheet, and focus goes back to Move
        fireEvent.keyDown(document.activeElement!, { key: "Escape" });
        await waitFor(() => expect(openSheetCount()).toBe(0));
        expect(screen.getByTestId("old")).toHaveTextContent("old open");
        await waitFor(() => expect(document.activeElement).toBe(moveButton));

        // the old modal owns focus and Escape again
        fireEvent.keyDown(document.activeElement!, { key: "Escape" });
        await waitFor(() =>
          expect(screen.getByTestId("old")).toHaveTextContent("old closed")
        );
        expect(errors).toEqual([]);
      } finally {
        window.removeEventListener("error", onError);
      }
    });
  }

  it("a focus handler that moves focus does not recurse", async () => {
    // two guards that each pull focus to their own element: the Flow guard must not re-enter
    const other = document.createElement("button");
    other.textContent = "elsewhere";
    document.body.appendChild(other);
    let pulls = 0;
    const rival = (e: FocusEvent) => {
      if (e.target !== other && pulls < 50) {
        pulls++;
        other.focus();
      }
    };
    document.addEventListener("focusin", rival);
    try {
      function Lone() {
        const [open, setOpen] = useState(false);
        return (
          <>
            <button onClick={() => setOpen(true)}>Open</button>
            <FlowSheet
              open={open}
              trapBack={false}
              title="Lone"
              onClose={() => setOpen(false)}
            >
              <button>Inside</button>
            </FlowSheet>
          </>
        );
      }
      render(<Lone />);
      fireEvent.click(screen.getByRole("button", { name: "Open" }));
      await waitFor(() => expect(openSheetCount()).toBe(1));
      expect(() => other.focus()).not.toThrow();
      // the rival never saw focus land in the top sheet, so it never fought it
      expect(pulls).toBeLessThan(5);
    } finally {
      document.removeEventListener("focusin", rival);
      other.remove();
    }
  });

  it("a modal opened above a Flow sheet owns focus and Escape until it closes", async () => {
    function FlowThenOld() {
      const [flow, setFlow] = useState(true);
      const [dialog, setDialog] = useState(false);
      return (
        <UIDebugProvider>
          <p data-testid="flow">{flow ? "flow open" : "flow closed"}</p>
          <FlowSheet
            open={flow}
            trapBack={false}
            title="Sitting"
            onClose={() => setFlow(false)}
          >
            <button onClick={() => setDialog(true)}>Refund</button>
            <Dialog open={dialog} onOpenChange={setDialog}>
              <DialogContent>
                <DialogTitle>Refund this payment?</DialogTitle>
                <button>Refund $120</button>
              </DialogContent>
            </Dialog>
          </FlowSheet>
        </UIDebugProvider>
      );
    }
    render(<FlowThenOld />);
    await waitFor(() => expect(openSheetCount()).toBe(1));
    const refund = await screen.findByRole("button", { name: "Refund" });
    refund.focus();
    fireEvent.click(refund);
    const confirm = await screen.findByRole("button", { name: "Refund $120" });
    await waitFor(() =>
      expect(
        confirm.closest('[role="dialog"]')?.contains(document.activeElement)
      ).toBe(true)
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Refund $120" })).toBeNull()
    );
    expect(screen.getByTestId("flow")).toHaveTextContent("flow open");
    expect(openSheetCount()).toBe(1);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() =>
      expect(screen.getByTestId("flow")).toHaveTextContent("flow closed")
    );
  });

  /* The app's stylesheet, for the layers: the sheets' layer at 80, the Radix sheet and dialog at
     100 and 101 (as in components/ui/sheet.tsx and dialog.tsx). */
  function withLayers() {
    const style = document.createElement("style");
    style.textContent = `
      #tf-sheets { position: fixed; z-index: 80; }
      [data-slot="sheet-overlay"], [data-slot="dialog-overlay"] { position: fixed; z-index: 100; }
      [data-slot="sheet-content"] { position: fixed; z-index: 101; }
      [data-slot="dialog-content"] { position: fixed; z-index: 100; }`;
    document.head.appendChild(style);
    return () => style.remove();
  }
  const z = (el: Element | null) =>
    el ? parseInt(getComputedStyle(el).zIndex, 10) : NaN;
  const layerZ = () => z(document.getElementById("tf-sheets"));

  it("draws the top Flow sheet above the older modal, and a dialog opened from it above both", async () => {
    const unstyle = withLayers();
    try {
      function T() {
        const [move, setMove] = useState(false);
        const [dialog, setDialog] = useState(false);
        return (
          <UIDebugProvider>
            <RadixSheet isOpen onClose={() => {}} title="Sitting 1">
              <button onClick={() => setMove(true)}>Move</button>
              <FlowSheet
                open={move}
                trapBack={false}
                title="Move"
                onClose={() => setMove(false)}
              >
                <button onClick={() => setDialog(true)}>Refund</button>
                <Dialog open={dialog} onOpenChange={setDialog}>
                  <DialogContent>
                    <DialogTitle>Sure?</DialogTitle>
                    <button>Yes</button>
                  </DialogContent>
                </Dialog>
              </FlowSheet>
            </RadixSheet>
          </UIDebugProvider>
        );
      }
      render(<T />);
      const move = await screen.findByRole("button", { name: "Move" });
      const content = () =>
        document.querySelector('[data-slot="sheet-content"]');
      const overlay = () =>
        document.querySelector('[data-slot="sheet-overlay"]');
      expect(z(content())).toBe(101);
      move.focus();
      fireEvent.click(move);
      await waitFor(() => expect(openSheetCount()).toBe(1));
      // the older sheet and its overlay are drawn under the sheets' layer, in the same order
      expect(z(content())).toBeLessThan(layerZ());
      expect(z(overlay())).toBeLessThan(z(content()));
      // a dialog opened from the Flow sheet is still drawn above it
      fireEvent.click(await screen.findByRole("button", { name: "Refund" }));
      await screen.findByRole("button", { name: "Yes" });
      expect(
        z(document.querySelector('[data-slot="dialog-content"]'))
      ).toBeGreaterThan(layerZ());
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Yes" })).toBeNull()
      );
      expect(z(content())).toBeLessThan(layerZ());
      // the Flow sheet closes: the older sheet goes back to where it was drawn
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      await waitFor(() => expect(openSheetCount()).toBe(0));
      expect(z(content())).toBe(101);
      expect(z(overlay())).toBe(100);
      expect((content() as HTMLElement).style.zIndex).toBe("");
    } finally {
      unstyle();
    }
  });

  it("keeps a lower modal that re-mounts below the Flow sheet", async () => {
    const unstyle = withLayers();
    let remount: () => void = () => {};
    try {
      function T() {
        const [k, setK] = useState(0);
        remount = () => setK(x => x + 1);
        const [a, setA] = useState(false);
        return (
          <UIDebugProvider>
            <RadixSheet key={k} isOpen onClose={() => {}} title="Sitting 1">
              <button onClick={() => setA(true)}>Move</button>
            </RadixSheet>
            <FlowSheet
              open={a}
              trapBack={false}
              title="A"
              onClose={() => setA(false)}
            >
              <button>One</button>
              <button>Two</button>
            </FlowSheet>
          </UIDebugProvider>
        );
      }
      render(<T />);
      const move = await screen.findByRole("button", { name: "Move" });
      move.focus();
      fireEvent.click(move);
      await waitFor(() => expect(openSheetCount()).toBe(1));
      await new Promise(r => setTimeout(r, 60));
      act(() => remount());
      await new Promise(r => setTimeout(r, 60));
      // the re-mounted sheet is still below: drawn under the layer, and the guard still holds
      expect(
        z(document.querySelector('[data-slot="sheet-content"]'))
      ).toBeLessThan(layerZ());
      const two = screen.getByRole("button", { name: "Two", hidden: true });
      two.focus();
      expect(document.activeElement).toBe(two);
      screen.getByRole("button", { name: "Move", hidden: true }).focus();
      expect(flowSheet()?.contains(document.activeElement)).toBe(true);
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      await waitFor(() => expect(openSheetCount()).toBe(0));
      expect(z(document.querySelector('[data-slot="sheet-content"]'))).toBe(
        101
      );
    } finally {
      unstyle();
    }
  });

  it("shows the Flow sheet to assistive technology again when a dialog above it closes", async () => {
    function T() {
      const [a, setA] = useState(false);
      const [d, setD] = useState(false);
      return (
        <UIDebugProvider>
          <RadixSheet isOpen onClose={() => {}} title="Sitting 1">
            <button onClick={() => setA(true)}>Move</button>
            <FlowSheet
              open={a}
              trapBack={false}
              title="A"
              onClose={() => setA(false)}
            >
              <button onClick={() => setD(true)}>Refund</button>
              <Dialog open={d} onOpenChange={setD}>
                <DialogContent>
                  <DialogTitle>Sure?</DialogTitle>
                  <button>Yes</button>
                </DialogContent>
              </Dialog>
            </FlowSheet>
          </RadixSheet>
        </UIDebugProvider>
      );
    }
    // the layer is already in the page when the Radix sheet opens, so the sheet hides it
    let layer = document.getElementById("tf-sheets");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "tf-sheets";
      layer.className = "tf-root tf-sheets";
      document.body.appendChild(layer);
    }
    render(<T />);
    const move = await screen.findByRole("button", { name: "Move" });
    await waitFor(() =>
      expect(layer!.getAttribute("aria-hidden")).toBe("true")
    );
    move.focus();
    fireEvent.click(move);
    await waitFor(() => expect(openSheetCount()).toBe(1));
    expect(layer.getAttribute("aria-hidden")).toBeNull();
    const refund = await screen.findByRole("button", { name: "Refund" });
    refund.focus();
    fireEvent.click(refund);
    await screen.findByRole("button", { name: "Yes" });
    await waitFor(() =>
      expect(layer!.getAttribute("aria-hidden")).toBe("true")
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Yes" })).toBeNull()
    );
    // the Flow sheet is on top again: it is not left hidden by the sheet below
    await waitFor(() => expect(layer!.getAttribute("aria-hidden")).toBeNull());
    expect(screen.getByRole("button", { name: "Refund" })).toBeTruthy();
    // closing it hands the attribute back to the sheet still open below
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(openSheetCount()).toBe(0));
    expect(layer.getAttribute("aria-hidden")).toBe("true");
  });
});
