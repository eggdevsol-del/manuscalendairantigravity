import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Link, Router, useLocation, useSearch } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { NavProvider } from "./nav";
import {
  FlowSheet,
  SheetFoot,
  SheetHost,
  registerSheet,
  useSheet,
  useSheets,
  type RoutedSheetProps,
} from "./Sheet";
import { openSheetCount } from "./sheetStack";

function Local({ trapBack = false }: { trapBack?: boolean }) {
  const [open, setOpen] = useState(false);
  const [inner, setInner] = useState(false);
  const [why, setWhy] = useState("");
  return (
    <div>
      <button onClick={() => setOpen(true)}>Open quote</button>
      <p data-testid="why">{why}</p>
      <FlowSheet
        open={open}
        trapBack={trapBack}
        title="Quote for Rory"
        onClose={reason => {
          setWhy(reason ?? "closed from inside");
          setOpen(false);
        }}
      >
        <input aria-label="Price" />
        <button onClick={() => setInner(true)}>Other day</button>
        <SheetFoot>
          <button>Send</button>
        </SheetFoot>
        <FlowSheet
          open={inner}
          trapBack={trapBack}
          bare
          label="Pick a day"
          onClose={() => setInner(false)}
        >
          <button>Thursday</button>
        </FlowSheet>
      </FlowSheet>
    </div>
  );
}

const dialogs = () => screen.queryAllByRole("dialog");
const fall = () =>
  act(() => {
    vi.advanceTimersByTime(400);
  });

describe("FlowSheet", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rises as a labelled modal dialog with a grabber, a title and a close button", () => {
    render(<Local />);
    expect(dialogs()).toHaveLength(0);
    fireEvent.click(screen.getByText("Open quote"));
    const dialog = screen.getByRole("dialog", { name: "Quote for Rory" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("data-tour-surface", "Quote for Rory");
    expect(dialog.closest(".tf-sheet-layer")).toHaveClass("is-open");
    expect(dialog.closest(".tf-root")).toHaveClass("tf-sheets");
    expect(dialog.querySelector(".tf-grabber")).not.toBeNull();
    expect(dialog.querySelector(".tf-scrim")).toBeNull();
    expect(document.querySelector(".tf-scrim")).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Quote for Rory" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(dialog.querySelector(".tf-sheet-foot")).toHaveTextContent("Send");
  });

  it("moves focus in, keeps Tab inside, and returns focus on close", () => {
    render(<Local />);
    const opener = screen.getByText("Open quote");
    opener.focus();
    fireEvent.click(opener);
    act(() => {
      vi.advanceTimersByTime(30);
    });
    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(dialog);
    const send = screen.getByText("Send");
    const close = screen.getByRole("button", { name: "Close" });
    // forward from the last control wraps to the first, and back again
    send.focus();
    fireEvent.keyDown(send, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(send);
    // focus that lands behind the sheet is brought back
    act(() => opener.focus());
    expect(document.activeElement).toBe(dialog);
    fireEvent.click(close);
    expect(document.activeElement).toBe(opener);
    expect(screen.getByTestId("why")).toHaveTextContent("button");
    fall();
    expect(dialogs()).toHaveLength(0);
  });

  it("closes on Escape and on the scrim", () => {
    render(<Local />);
    fireEvent.click(screen.getByText("Open quote"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.getByTestId("why")).toHaveTextContent("escape");
    expect(screen.getByRole("dialog").closest(".tf-sheet-layer")).toHaveClass(
      "is-closing"
    );
    fall();
    expect(dialogs()).toHaveLength(0);
    fireEvent.click(screen.getByText("Open quote"));
    fireEvent.click(document.querySelector(".tf-scrim")!);
    expect(screen.getByTestId("why")).toHaveTextContent("scrim");
  });

  it("closes when its head is dragged down far enough, and springs back when it is not", () => {
    vi.setSystemTime(new Date("2026-01-14T10:00:00"));
    render(<Local />);
    fireEvent.click(screen.getByText("Open quote"));
    const dialog = screen.getByRole("dialog");
    const head = dialog.querySelector(".tf-sheet-head")!;
    fireEvent.pointerDown(head, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(head, { clientY: 160, pointerId: 1 });
    expect(dialog.style.getPropertyValue("--drag")).toBe("60px");
    expect(dialog.closest(".tf-sheet-layer")).toHaveClass("is-dragging");
    vi.advanceTimersByTime(900);
    fireEvent.pointerUp(head, { clientY: 160, pointerId: 1 });
    expect(dialog.style.getPropertyValue("--drag")).toBe("");
    expect(screen.getByTestId("why")).toHaveTextContent("");
    fireEvent.pointerDown(head, { clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(head, { clientY: 230, pointerId: 2 });
    vi.advanceTimersByTime(900);
    fireEvent.pointerUp(head, { clientY: 230, pointerId: 2 });
    expect(screen.getByTestId("why")).toHaveTextContent("drag");
  });

  it("closes on a quick flick down, and never drags from the close button", () => {
    vi.setSystemTime(new Date("2026-01-14T10:00:00"));
    render(<Local />);
    fireEvent.click(screen.getByText("Open quote"));
    const dialog = screen.getByRole("dialog");
    const head = dialog.querySelector(".tf-sheet-head")!;
    const close = screen.getByRole("button", { name: "Close" });
    fireEvent.pointerDown(close, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(head, { clientY: 400, pointerId: 1 });
    fireEvent.pointerUp(head, { clientY: 400, pointerId: 1 });
    expect(screen.getByTestId("why")).toHaveTextContent("");
    fireEvent.pointerDown(head, { clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(head, { clientY: 150, pointerId: 2 });
    vi.advanceTimersByTime(60);
    fireEvent.pointerUp(head, { clientY: 150, pointerId: 2 });
    expect(screen.getByTestId("why")).toHaveTextContent("drag");
  });

  it("stacks: Escape closes only the top sheet", () => {
    render(<Local />);
    fireEvent.click(screen.getByText("Open quote"));
    fireEvent.click(screen.getByText("Other day"));
    expect(dialogs()).toHaveLength(2);
    expect(openSheetCount()).toBe(2);
    expect(screen.getByRole("dialog", { name: "Pick a day" })).toBeTruthy();
    // a bare sheet has no title row but still its close button
    expect(
      screen
        .getByRole("dialog", { name: "Pick a day" })
        .querySelector(".tf-sheet-title")
    ).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    fall();
    expect(dialogs()).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "Quote for Rory" })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Escape" });
    fall();
    expect(dialogs()).toHaveLength(0);
    expect(openSheetCount()).toBe(0);
  });

  it("closes on the browser's Back button, and hands its history entry back otherwise", async () => {
    vi.useRealTimers();
    // the browser steps through its history a moment after it is asked to
    const depth = (n: number | undefined) =>
      waitFor(() => expect(window.history.state?.tfSheet).toBe(n));
    render(<Local trapBack />);
    const before = window.history.length;
    fireEvent.click(screen.getByText("Open quote"));
    expect(window.history.length).toBe(before + 1);
    expect(window.history.state).toMatchObject({ tfSheet: 1 });
    window.history.back();
    await waitFor(() =>
      expect(screen.getByTestId("why")).toHaveTextContent("back")
    );
    expect(window.history.state?.tfSheet).toBeUndefined();

    // closed by its button: the entry it added is stepped back over
    fireEvent.click(screen.getByText("Open quote"));
    expect(window.history.state).toMatchObject({ tfSheet: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await depth(undefined);
    expect(screen.getByTestId("why")).toHaveTextContent("button");

    // two sheets: Back closes one at a time
    fireEvent.click(screen.getByText("Open quote"));
    fireEvent.click(screen.getByText("Other day"));
    expect(window.history.state).toMatchObject({ tfSheet: 2 });
    window.history.back();
    await waitFor(() => expect(openSheetCount()).toBe(1));
    expect(window.history.state).toMatchObject({ tfSheet: 1 });
    window.history.back();
    await waitFor(() => expect(openSheetCount()).toBe(0));
  }, 20000);
});

/* ---------------------------------------------------------------- sheets by address */

function SittingSheet({ params, close }: RoutedSheetProps) {
  const sheet = useSheet();
  return (
    <div>
      <p>Sitting number {params.id}</p>
      <button onClick={close}>Done</button>
      <button onClick={() => sheet?.setTitle("Hana, Thursday")}>Name it</button>
    </div>
  );
}

function Page() {
  const sheets = useSheets();
  const [path] = useLocation();
  const search = useSearch();
  return (
    <div>
      <p data-testid="at">{search ? `${path}?${search}` : path}</p>
      <button onClick={() => sheets.open("sitting", { id: 42 })}>
        Open sitting
      </button>
      <button onClick={() => sheets.open("nothing")}>Open unknown</button>
      <Link href="/money">Money</Link>
    </div>
  );
}

function mountRouted(path: string) {
  const location = memoryLocation({ path, record: true });
  const view = render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <NavProvider home="/dashboard">
        <Page />
        <SheetHost />
      </NavProvider>
    </Router>
  );
  return { ...view, location };
}

describe("sheets by address, with a router kept in memory", () => {
  let unregister = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    unregister = registerSheet("sitting", {
      component: SittingSheet,
      title: "Sitting",
    });
  });
  afterEach(() => {
    unregister();
    vi.useRealTimers();
  });

  it("opens the named sheet with its ids in the address", () => {
    mountRouted("/calendar?week=3");
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.click(screen.getByText("Open sitting"));
    // what the page already had in its address stays under the sheet
    expect(screen.getByTestId("at")).toHaveTextContent(
      "/calendar?week=3&sheet=sitting&id=42"
    );
    expect(screen.getByRole("dialog", { name: "Sitting" })).toBeTruthy();
    expect(screen.getByText("Sitting number 42")).toBeTruthy();
    fireEvent.click(screen.getByText("Name it"));
    expect(screen.getByRole("dialog", { name: "Hana, Thursday" })).toBeTruthy();
  });

  it("closing steps back to the page it was opened from", () => {
    const { location } = mountRouted("/calendar?week=3");
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.click(screen.getByText("Open sitting"));
    fireEvent.click(screen.getByText("Done"));
    expect(screen.getByTestId("at")).toHaveTextContent("/calendar?week=3");
    expect(location.history).toEqual(["/calendar?week=3", "/calendar?week=3"]);
    fall();
    expect(dialogs()).toHaveLength(0);
    // Escape closes it the same way
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.click(screen.getByText("Open sitting"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.getByTestId("at")).toHaveTextContent("/calendar?week=3");
  });

  it("opens from a link straight to it, and closing leaves the page without the sheet", () => {
    mountRouted("/calendar?sheet=sitting&id=7");
    expect(screen.getByText("Sitting number 7")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByTestId("at")).toHaveTextContent("/calendar");
    expect(screen.getByTestId("at")).not.toHaveTextContent("sheet");
  });

  it("drops the sheet when the page changes, and draws nothing for a name it does not know", () => {
    mountRouted("/calendar");
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.click(screen.getByText("Open sitting"));
    fireEvent.click(screen.getByText("Money"));
    expect(screen.getByTestId("at")).toHaveTextContent("/money");
    fall();
    expect(dialogs()).toHaveLength(0);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.click(screen.getByText("Open unknown"));
    expect(screen.getByTestId("at")).toHaveTextContent("/money?sheet=nothing");
    expect(dialogs()).toHaveLength(0);
  });
});
