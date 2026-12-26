vi.mock("@/lib/pwa", () => ({ forceUpdate: vi.fn() }));
vi.mock("@/lib/version", () => ({ APP_VERSION: "practice-test" }));
import { UIDebugProvider } from "@/_core/contexts/UIDebugContext";
import React, { useRef, useState } from "react";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
  act,
  cleanup,
  configure,
} from "@testing-library/react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { seedPractice, startPractice } from "@shared/practice";
import {
  queryPracticeControl,
  mutatePracticeControl,
} from "@shared/practiceControls";
const providers = vi.hoisted(() => ({ stripe: vi.fn(), connect: vi.fn() }));
vi.mock("@stripe/stripe-js/pure", () => ({ loadStripe: providers.stripe }));
vi.mock("@stripe/connect-js/pure", () => ({
  loadConnectAndInitialize: providers.connect,
}));
import { PracticeControls } from "./PracticeControls";
import { PRACTICE_TOURS } from "@shared/practiceTours";
import { PRACTICE_SCREENS } from "./PracticeScreens";
import { closeQuote } from "@/app-v3/flow/quote";
import { closeSitting } from "@/app-v3/flow/sitting";
function Harness({
  chapter = "enquiry",
  initialRoute,
}: { chapter?: string; initialRoute?: string } = {}) {
  const [state, setState] = useState(startPractice(seedPractice(), chapter));
  const ref = useRef(state);
  ref.current = state;
  return (
    <UIDebugProvider>
      <ThemeProvider>
        <PracticeControls
          initialRoute={initialRoute}
          state={state}
          onExit={() => {}}
          resolve={async (path, input, type) => {
            if (type === "query")
              return queryPracticeControl(ref.current, path, input);
            const result = mutatePracticeControl(ref.current, path, input);
            ref.current = result.state;
            setState(result.state);
            return result.data;
          }}
        />
      </ThemeProvider>
    </UIDebugProvider>
  );
}
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  // the Quote and Sitting sheets are app-wide: one left open must not carry into the next test
  closeQuote();
  closeSitting();
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});
// these mount whole screens, which can take more than the usual second while every other test is running
configure({ asyncUtilTimeout: 15_000 });
describe("isolated artist screen controls", () => {
  it.each(Object.keys(PRACTICE_TOURS))(
    "starts the %s guide at a mounted actual app control",
    async chapter => {
      render(<Harness chapter={chapter} />);
      await waitFor(() =>
        expect(document.querySelector(".practice-highlight")).toBeTruthy()
      );
      expect(document.querySelector(".practice-spotlight-ring")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Choose another guide" })
      ).toBeNull();
      expect(document.body.textContent).not.toMatch(
        /Practice screen could not load|Unregistered practice query|not connected to practice/
      );
    }
  );

  it("opens full-size real pages with no tab bar and progresses only through actual actions", async () => {
    const fetch = vi.fn(() =>
      Promise.reject(new Error("Unexpected live request"))
    );
    vi.stubGlobal("fetch", fetch);
    render(<Harness />);
    await waitFor(() =>
      expect(document.querySelector('a[href="/chat/1"]')).toBeTruthy()
    );
    expect(
      screen.queryByRole("navigation", { name: "Main navigation" })
    ).toBeNull();
    expect(screen.queryByLabelText("Explore artist screen")).toBeNull();
    expect(screen.queryByText("Practise with app controls")).toBeNull();
    fireEvent.click(document.querySelector('a[href="/chat/1"]')!);
    await waitFor(() =>
      expect(screen.getByText("Write your reply")).toBeTruthy()
    );
    fireEvent.change(screen.getByPlaceholderText("Write a message…"), {
      target: { value: "What size would you like?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(screen.getByText("Alex shares a reference")).toBeTruthy()
    );
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(screen.getByText("Open the conversation tools")).toBeTruthy()
    );
    fireEvent.click(screen.getByRole("button", { name: "Conversation tools" }));
    await waitFor(() =>
      expect(screen.getByText("Book from this conversation")).toBeTruthy()
    );
    fireEvent.click(screen.getByRole("button", { name: "Book in" }));
    await waitFor(() =>
      expect(screen.getByText("Choose your saved service")).toBeTruthy()
    );
    // the Quote sheet's own service, not the Next sitting card on the list behind it
    const service = within(
      document.querySelector<HTMLElement>('[data-practice-surface="Quote"]')!
    )
      .getAllByText("Full-day tattoo")
      .find(el => el.closest("button"));
    fireEvent.click(service!.closest("button")!);
    await waitFor(() =>
      expect(screen.getByText("Choose a free time")).toBeTruthy()
    );
    // the Quote sheet suggests free times; today already has a full-day sitting booked
    const times = await waitFor(() =>
      within(
        screen.getByRole("group", { name: "Suggested times" })
      ).getAllByRole("button")
    );
    fireEvent.click(times[0]);
    await waitFor(() =>
      expect(screen.getByText("Check what Alex will see")).toBeTruthy()
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "I’ve reviewed this" })
          .hasAttribute("disabled")
      ).toBe(false)
    );
    fireEvent.click(screen.getByRole("button", { name: "I’ve reviewed this" }));
    await waitFor(() =>
      expect(screen.getByText("Send the quote")).toBeTruthy()
    );
    // the slide's keyboard path; sending is held for Undo before it goes
    fireEvent.keyDown(
      screen.getByRole("button", {
        name: /^Slide to send.*Press Enter to confirm$/,
      }),
      { key: "Enter" }
    );
    await waitFor(
      () =>
        expect(
          screen.getByText("Alex accepts and pays the deposit")
        ).toBeTruthy(),
      { timeout: 20000 }
    );
    await act(async () => {
      await new Promise(r => setTimeout(r, 100));
    });
    await waitFor(() =>
      expect(screen.getByText("Alex accepts and pays the deposit")).toBeTruthy()
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Continue" })
          .hasAttribute("disabled")
      ).toBe(false)
    );
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(screen.getByText("See the confirmed booking")).toBeTruthy()
    );
    // the walkthrough has moved to the calendar page itself: there is no tab to mark as current
    expect(
      document.querySelector('[data-tour-surface="Calendar"]')
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain(
      "Practice screen could not load"
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(providers.connect).not.toHaveBeenCalled();
    expect(providers.stripe).not.toHaveBeenCalled();
  });
  it.each([
    ["promotion", "Offer a discount"],
    ["voucher", "Sell a gift card"],
  ])(
    "guides %s through the actual client promotion form and issue action",
    async (chapter, choice) => {
      render(<Harness chapter={chapter} />);
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Conversation tools" })
        ).toBeTruthy()
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Conversation tools" })
      );
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Create promo" })
        ).toBeTruthy()
      );
      fireEvent.click(screen.getByRole("button", { name: "Create promo" }));
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: new RegExp(choice) })
        ).toBeTruthy()
      );
      fireEvent.click(screen.getByRole("button", { name: new RegExp(choice) }));
      await waitFor(() =>
        expect(screen.getByText("Edit the offer details")).toBeTruthy()
      );
      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: "I’ve reviewed this" })
            .hasAttribute("disabled")
        ).toBe(false)
      );
      fireEvent.click(
        screen.getByRole("button", { name: "I’ve reviewed this" })
      );
      fireEvent.click(screen.getByRole("button", { name: "Preview" }));
      fireEvent.click(screen.getByRole("button", { name: "Send to client" }));
      await waitFor(() =>
        expect(screen.getByText("Return to the conversation")).toBeTruthy()
      );
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: "Continue" })
            .hasAttribute("disabled")
        ).toBe(false)
      );
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      await act(async () => {
        await new Promise(r => setTimeout(r, 100));
      });
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Book with this offer" })
        ).toBeTruthy()
      );
      expect(screen.getByText("Book using the offer")).toBeTruthy();
      expect(providers.stripe).not.toHaveBeenCalled();
    }
  );
  it("uses the real bank page and advances after mock provider verification succeeds", async () => {
    render(<Harness chapter="bank" />);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Set up payments" })
      ).toBeTruthy()
    );
    fireEvent.click(screen.getByRole("button", { name: "Set up payments" }));
    await waitFor(() =>
      expect(screen.getByText("Complete verification")).toBeTruthy()
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Complete verification" })
    );
    await waitFor(() =>
      expect(screen.getByText("Review payout readiness")).toBeTruthy()
    );
    expect(screen.getByText("Payouts enabled")).toBeTruthy();
    expect(providers.connect).not.toHaveBeenCalled();
  });

  it("renders every artist screen with the closed mock adapter", async () => {
    const fetch = vi.fn(() =>
      Promise.reject(new Error("Unexpected live request"))
    );
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    for (const [, route] of PRACTICE_SCREENS) {
      render(<Harness initialRoute={route} />);
      await act(async () => {
        await new Promise(r => setTimeout(r, 100));
      });
      expect(document.body.textContent, route).not.toMatch(
        /Practice screen could not load|Something went wrong|Unregistered practice query|not connected to practice/
      );
      cleanup();
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(providers.stripe).not.toHaveBeenCalled();
    expect(providers.connect).not.toHaveBeenCalled();
    // Rendering every screen in turn is slow under a full parallel run.
  }, 60000);
});
