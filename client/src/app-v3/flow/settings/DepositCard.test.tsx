import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { FILL_COMMIT_MS } from "../FillBar";
import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";

const mocks = vi.hoisted(() => ({
  native: false,
  settings: { depositPercentage: 25, subscriptionTier: "pro" } as any,
  settingsState: { isError: false, isFetched: true },
  plan: { tier: "pro" } as any,
  planLoading: false,
  upsert: vi.fn(),
  refetchSettings: vi.fn(),
  refetchPlan: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/lib/platform", () => ({ isNativeApp: () => mocks.native }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    artistSettings: {
      get: {
        useQuery: () => ({
          data: mocks.settings,
          ...mocks.settingsState,
          refetch: mocks.refetchSettings,
        }),
      },
      upsert: { useMutation: () => ({ mutateAsync: mocks.upsert }) },
    },
    billing: {
      subscriptionStatus: {
        useQuery: () => ({
          data: mocks.plan,
          isLoading: mocks.planLoading,
          refetch: mocks.refetchPlan,
        }),
      },
    },
    useUtils: () => ({
      artistSettings: {
        get: {
          setData: (_input: unknown, update: (old: any) => any) => {
            mocks.settings = update(mocks.settings);
          },
        },
        invalidate: mocks.invalidate,
      },
      feed: { invalidate: mocks.invalidate },
    }),
  },
}));
// the cancellation policy card under it has its own tests
vi.mock("./PolicyCard", () => ({ PolicyCard: () => null }));
import { DepositCard } from "./DepositCard";

function mount(props: { scrollIntoViewWhenReady?: boolean } = {}) {
  const location = memoryLocation({ path: "/settings" });
  const tree = () => (
    <Router hook={location.hook} searchHook={location.searchHook}>
      <ToastHost />
      <DepositCard {...props} />
    </Router>
  );
  const view = render(tree());
  return { ...view, again: () => view.rerender(tree()) };
}
/** The bar is 400 px wide, so 4 px is one per cent of the sitting. */
function bar() {
  const el = screen.getByRole("slider", { name: "Deposit" });
  el.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 400, height: 64 }) as DOMRect;
  return el;
}
function dragBy(px: number) {
  const el = bar();
  fireEvent.pointerDown(el, { clientX: 100, clientY: 20, pointerId: 1 });
  fireEvent.pointerMove(el, { clientX: 100 + px, clientY: 22, pointerId: 1 });
  return el;
}
const release = (el: HTMLElement) =>
  fireEvent.pointerUp(el, { clientX: 0, clientY: 22, pointerId: 1 });
const messages = () =>
  Array.from(document.querySelectorAll(".tf-toast:not(.is-out)")).map(
    t => t.querySelector("span")?.textContent
  );
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};
const figure = () =>
  document.querySelector(".tf-set-pay-fig .tf-sr")?.textContent;
const tick = () => document.querySelector(".tf-set-saved");

describe("DepositCard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.native = false;
    mocks.settings = { depositPercentage: 25, subscriptionTier: "pro" };
    mocks.settingsState = { isError: false, isFetched: true };
    mocks.plan = { tier: "pro" };
    mocks.planLoading = false;
    mocks.upsert.mockReset().mockResolvedValue({ success: true });
    mocks.refetchSettings.mockReset();
    mocks.refetchPlan.mockReset();
    mocks.invalidate.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    act(() => {
      resetHeld();
      resetToasts();
    });
    vi.useRealTimers();
  });

  it("shows what a client pays today for an A$800 sitting, from the shared fee rules", () => {
    mount();
    expect(screen.getByRole("heading", { name: "Deposit" })).toBeVisible();
    expect(figure()).toBe("A$206.80");
    expect(screen.getByText("to hold an A$800 sitting")).toBeVisible();
    expect(screen.getByText("Deposit, 25%")).toBeVisible();
    expect(screen.getByText("Booking fee, 3.4%")).toBeVisible();
    expect(screen.getByText("You keep from the deposit")).toBeVisible();
    expect(screen.queryByText(/Artist fee/)).toBeNull();
    const el = bar();
    expect(el).toHaveAttribute("aria-valuenow", "25");
    expect(el).toHaveAttribute(
      "aria-valuetext",
      "25% deposit, 75% on the day, client pays A$206.80 today"
    );
    expect(el.style.getPropertyValue("--p")).toBe("25%");
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
  });

  it("previews live under the finger and sends nothing until the Undo window ends", async () => {
    mount();
    const el = dragBy(40);
    expect(el).toHaveAttribute("aria-valuenow", "35");
    expect(figure()).toBe("A$289.52");
    expect(screen.getByText("Deposit, 35%")).toBeVisible();
    expect(messages()).toEqual([]);
    release(el);
    expect(messages()).toEqual(["Deposit going to 35%"]);
    expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(tick()).not.toHaveClass("is-on");
    act(() => {
      vi.advanceTimersByTime(UNDO_MS);
    });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledWith({ depositPercentage: 35 });
    await settle();
    expect(tick()).toHaveClass("is-on");
    expect(mocks.settings.depositPercentage).toBe(35);
    expect(bar()).toHaveAttribute("aria-valuenow", "35");
    expect(mocks.invalidate).toHaveBeenCalled();
  });

  it("Undo puts the deposit back and the server never hears of it", async () => {
    mount();
    release(dragBy(40));
    expect(bar()).toHaveAttribute("aria-valuenow", "35");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(bar()).toHaveAttribute("aria-valuenow", "25");
    expect(figure()).toBe("A$206.80");
    expect(messages()).toEqual(["Deposit left at 25%"]);
    act(() => {
      vi.advanceTimersByTime(UNDO_MS * 2);
    });
    await settle();
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(tick()).not.toHaveClass("is-on");
  });

  it("ignores a tap and a vertical scroll over the bar", () => {
    mount();
    const el = bar();
    fireEvent.pointerDown(el, { clientX: 300, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: 300, clientY: 20, pointerId: 1 });
    fireEvent.pointerDown(el, { clientX: 100, clientY: 20, pointerId: 2 });
    fireEvent.pointerMove(el, { clientX: 112, clientY: 90, pointerId: 2 });
    fireEvent.pointerUp(el, { clientX: 112, clientY: 90, pointerId: 2 });
    expect(el).toHaveAttribute("aria-valuenow", "25");
    expect(messages()).toEqual([]);
  });

  it("a second change inside the window replaces the first: only the last is sent", async () => {
    mount();
    release(dragBy(40));
    release(dragBy(20));
    expect(bar()).toHaveAttribute("aria-valuenow", "40");
    // the first change was replaced, not undone, so nothing says it was left
    expect(messages()).toEqual(["Deposit going to 40%"]);
    expect(screen.queryByText(/Deposit left/)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(UNDO_MS);
    });
    await settle();
    expect(mocks.upsert.mock.calls).toEqual([[{ depositPercentage: 40 }]]);
  });

  it("dragging back to the saved value inside the window sends nothing", async () => {
    mount();
    release(dragBy(40));
    release(dragBy(-40));
    expect(bar()).toHaveAttribute("aria-valuenow", "25");
    act(() => {
      vi.advanceTimersByTime(UNDO_MS * 2);
    });
    await settle();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  describe("while a change is on its way to the server", () => {
    let answer: (value: unknown) => void;
    beforeEach(() => {
      mocks.upsert.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            answer = resolve;
          })
      );
    });
    const sendFirst = () => {
      const view = mount();
      release(dragBy(100));
      act(() => {
        vi.advanceTimersByTime(UNDO_MS);
      });
      expect(mocks.upsert.mock.calls).toEqual([[{ depositPercentage: 50 }]]);
      return view;
    };
    const land = async (view: { again: () => void }) => {
      await act(async () => {
        answer({ success: true });
        await Promise.resolve();
        await Promise.resolve();
      });
      view.again();
    };

    it("going back to the old value is sent too, since the server is about to hold the new one", async () => {
      const view = sendFirst();
      release(dragBy(-100));
      expect(bar()).toHaveAttribute("aria-valuenow", "25");
      expect(messages()).toEqual(["Deposit going to 25%"]);
      await land(view);
      // the first answer does not take the bar away from the artist's last choice
      expect(bar()).toHaveAttribute("aria-valuenow", "25");
      act(() => {
        vi.advanceTimersByTime(UNDO_MS);
      });
      await settle();
      expect(mocks.upsert.mock.calls).toEqual([
        [{ depositPercentage: 50 }],
        [{ depositPercentage: 25 }],
      ]);
      view.again();
      expect(bar()).toHaveAttribute("aria-valuenow", "25");
    });

    it("Undo of a later change names the value on its way, not the old one", async () => {
      const view = sendFirst();
      release(dragBy(-40));
      expect(bar()).toHaveAttribute("aria-valuenow", "40");
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      expect(messages()).toEqual(["Deposit left at 50%"]);
      expect(bar()).toHaveAttribute("aria-valuenow", "50");
      await land(view);
      expect(bar()).toHaveAttribute("aria-valuenow", "50");
      act(() => {
        vi.advanceTimersByTime(UNDO_MS * 2);
      });
      expect(mocks.upsert).toHaveBeenCalledTimes(1);
    });
  });

  it("stays between 10% and 50% in steps of 5, by drag and by keys", () => {
    mount();
    const el = dragBy(390);
    expect(el).toHaveAttribute("aria-valuenow", "50");
    fireEvent.pointerMove(el, { clientX: -900, clientY: 22, pointerId: 1 });
    expect(el).toHaveAttribute("aria-valuenow", "10");
    expect(figure()).toBe("A$85.00");
    expect(screen.getByText("Booking fee, A$5 minimum")).toBeVisible();
    fireEvent.pointerCancel(el, { pointerId: 1 });
    // a cancelled touch is not a choice
    expect(el).toHaveAttribute("aria-valuenow", "25");
    expect(messages()).toEqual([]);
    fireEvent.keyDown(el, { key: "ArrowRight" });
    fireEvent.keyDown(el, { key: "ArrowUp" });
    expect(el).toHaveAttribute("aria-valuenow", "35");
    fireEvent.keyDown(el, { key: "End" });
    expect(el).toHaveAttribute("aria-valuenow", "50");
    fireEvent.keyDown(el, { key: "ArrowRight" });
    expect(el).toHaveAttribute("aria-valuenow", "50");
    fireEvent.keyDown(el, { key: "Home" });
    expect(el).toHaveAttribute("aria-valuenow", "10");
    expect(messages()).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(FILL_COMMIT_MS);
    });
    expect(messages()).toEqual(["Deposit going to 10%"]);
  });

  it("shows a saved value outside the range as it is, until the artist moves it", () => {
    mocks.settings = { depositPercentage: 62, subscriptionTier: "pro" };
    mount();
    const el = bar();
    expect(el).toHaveAttribute("aria-valuenow", "62");
    expect(el).toHaveAttribute("aria-valuemax", "62");
    expect(el.style.getPropertyValue("--p")).toBe("62%");
    expect(screen.getByText("Deposit, 62%")).toBeVisible();
    expect(figure()).toBe("A$512.86");
    expect(messages()).toEqual([]);
    fireEvent.keyDown(el, { key: "ArrowLeft" });
    expect(el).toHaveAttribute("aria-valuenow", "50");
    expect(el).toHaveAttribute("aria-valuemax", "50");
  });

  it("puts the screen back and says why when the server refuses", async () => {
    mocks.upsert.mockRejectedValue(new Error("Could not save your settings"));
    mount();
    release(dragBy(40));
    act(() => {
      vi.advanceTimersByTime(UNDO_MS);
    });
    await settle();
    expect(bar()).toHaveAttribute("aria-valuenow", "25");
    expect(messages()).toEqual(["Could not save your settings"]);
    expect(tick()).not.toHaveClass("is-on");
    expect(mocks.refetchPlan).toHaveBeenCalled();
  });

  it("brings itself into view once the bar is drawn, not while it is loading", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    mocks.plan = undefined;
    mocks.planLoading = true;
    const view = mount({ scrollIntoViewWhenReady: true });
    expect(screen.queryByRole("slider")).toBeNull();
    expect(scroll).not.toHaveBeenCalled();
    mocks.plan = { tier: "pro" };
    mocks.planLoading = false;
    view.again();
    expect(bar()).toBeVisible();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    expect(scroll.mock.contexts[0]).toBe(
      screen.getByRole("region", { name: "Deposit" })
    );
    // later changes to the card do not pull the page back
    release(dragBy(40));
    view.again();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("does not move the page when it was not asked to", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    mount();
    expect(scroll).not.toHaveBeenCalled();
  });

  it("sends a held change at once when the card goes away", () => {
    const view = mount();
    release(dragBy(40));
    expect(mocks.upsert).not.toHaveBeenCalled();
    view.unmount();
    expect(mocks.upsert).toHaveBeenCalledWith({ depositPercentage: 35 });
  });

  describe("on a plan with a fixed deposit", () => {
    beforeEach(() => {
      // a percentage saved before a downgrade is ignored, as the server ignores it
      mocks.settings = { depositPercentage: 40, subscriptionTier: "free" };
      mocks.plan = { tier: "free" };
    });

    it("shows the fixed split, the plan's fee, and does not move", () => {
      mount();
      const el = bar();
      expect(el).toHaveAttribute("aria-valuenow", "25");
      expect(el).toHaveAttribute("aria-disabled", "true");
      expect(el).toHaveAttribute(
        "aria-valuetext",
        "25% deposit, 75% on the day, fixed on your plan"
      );
      expect(el).toHaveAccessibleDescription(/Fixed at 25% on Free\./);
      expect(figure()).toBe("A$206.80");
      expect(screen.getByText("Artist fee on your plan, 2%")).toBeVisible();
      expect(document.querySelector(".tf-kv--total .tf-sr")?.textContent).toBe(
        "A$196.00"
      );
      release(dragBy(80));
      fireEvent.keyDown(el, { key: "ArrowRight" });
      act(() => {
        vi.advanceTimersByTime(UNDO_MS);
      });
      expect(el).toHaveAttribute("aria-valuenow", "25");
      expect(el).toHaveClass("is-shake");
      expect(messages()).toEqual([]);
      expect(mocks.upsert).not.toHaveBeenCalled();
    });

    it("lights the reason and reads it out when the bar is pressed, with or without motion", () => {
      mount();
      const el = bar();
      const note = document.querySelector(".tf-set-note")!;
      const status = () =>
        document.querySelector(".tf-set-dep-side [role='status']");
      expect(status()?.textContent).toBe("");
      fireEvent.pointerDown(el, { clientX: 100, clientY: 20, pointerId: 1 });
      expect(note).toHaveClass("is-pointed");
      expect(status()?.textContent).toBe("Fixed at 25% on Free.");
      expect(status()).toHaveAttribute("aria-live", "polite");
      act(() => {
        vi.advanceTimersByTime(1200);
      });
      expect(note).not.toHaveClass("is-pointed");
      expect(status()?.textContent).toBe("");
      fireEvent.keyDown(el, { key: "ArrowRight" });
      expect(note).toHaveClass("is-pointed");
      expect(status()?.textContent).toBe("Fixed at 25% on Free.");
    });

    it("links to the plans on the web", () => {
      mount();
      expect(
        screen.getByRole("link", { name: "Choose your own on Pro" })
      ).toHaveAttribute("href", "/subscriptions");
    });

    it("has no price, plan name or upgrade wording in the native app", () => {
      mocks.native = true;
      const { container } = mount();
      expect(
        screen.getByText("Your plan keeps the deposit at 25%.")
      ).toBeVisible();
      expect(screen.queryByRole("link")).toBeNull();
      expect(container.querySelector(".tf-set-note")?.textContent).not.toMatch(
        /pro|studio|upgrade|subscribe|month|choose/i
      );
    });
  });

  it("keeps the server's upgrade wording out of the native app when a save is refused", async () => {
    mocks.native = true;
    mocks.upsert.mockRejectedValue(
      Object.assign(
        new Error(
          "Your plan uses a fixed 25% deposit. Upgrade to Pro to choose your own."
        ),
        { data: { code: "FORBIDDEN" } }
      )
    );
    mount();
    release(dragBy(40));
    act(() => {
      vi.advanceTimersByTime(UNDO_MS);
    });
    await settle();
    expect(messages()).toEqual(["Your plan uses a fixed deposit"]);
  });

  it("stays locked until the plan is known, and offers a retry when settings fail", () => {
    mocks.plan = undefined;
    mocks.planLoading = true;
    const first = mount();
    expect(screen.getByText("Loading your deposit")).toBeVisible();
    expect(screen.queryByRole("slider")).toBeNull();
    first.unmount();
    mocks.plan = { tier: "pro" };
    mocks.planLoading = false;
    mocks.settings = undefined;
    mocks.settingsState = { isError: true, isFetched: true };
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.refetchSettings).toHaveBeenCalled();
  });
});
