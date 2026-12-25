vi.mock("@/lib/pwa", () => ({ forceUpdate: vi.fn() }));
vi.mock("@/lib/version", () => ({ APP_VERSION: "practice-test" }));
import { UIDebugProvider } from "@/_core/contexts/UIDebugContext";
import React, { useRef, useState } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "@/contexts/ThemeContext";
import {
  seedPractice,
  startPractice,
  type PracticeState,
} from "@shared/practice";
import {
  mutatePracticeControl,
  queryPracticeControl,
} from "@shared/practiceControls";
vi.mock("@stripe/stripe-js/pure", () => ({ loadStripe: vi.fn() }));
vi.mock("@stripe/connect-js/pure", () => ({
  loadConnectAndInitialize: vi.fn(),
}));
import { PracticeControls } from "./PracticeControls";
import { PRACTICE_TOURS } from "@shared/practiceTours";
import { closeQuote } from "@/app-v3/flow/quote";
import { closeSitting } from "@/app-v3/flow/sitting";

/**
 * Every tutorial done from its first step to its last on the real screens, using only what its own
 * guide points at. A step whose words, button or saved action is no longer on screen stops here.
 */
let live: PracticeState;
let refused: string[];
function Harness({ chapter }: { chapter: string }) {
  const [state, setState] = useState(startPractice(seedPractice(), chapter));
  const ref = useRef(state);
  ref.current = state;
  live = state;
  return (
    <UIDebugProvider>
      <ThemeProvider>
        <PracticeControls
          state={state}
          onExit={() => {}}
          resolve={async (path, input, type) => {
            if (type === "query")
              return queryPracticeControl(ref.current, path, input);
            try {
              const result = mutatePracticeControl(ref.current, path, input);
              ref.current = result.state;
              setState(result.state);
              return result.data;
            } catch (error: any) {
              refused.push(`${path}: ${error.message}`);
              throw error;
            }
          }}
        />
      </ThemeProvider>
    </UIDebugProvider>
  );
}
const cursor = () => live.sandbox?.guide?.cursor ?? 0;
const pause = (ms: number) =>
  act(async () => {
    await new Promise(r => setTimeout(r, ms));
  });
const until = async (ready: () => unknown, ms: number) => {
  for (let waited = 0; waited < ms; waited += 40) {
    if (ready()) return true;
    await pause(40);
  }
  return !!ready();
};
const guideButton = (words: RegExp) =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      "[data-practice-guide] button"
    ),
  ].find(b => words.test(b.textContent ?? "") && !b.disabled);
const surface = () =>
  [...document.querySelectorAll<HTMLElement>("[data-practice-surface]")].at(
    -1
  ) ?? document.querySelector<HTMLElement>("[data-practice-app]")!;
const button = (words: RegExp) =>
  [...surface().querySelectorAll<HTMLElement>("button,a[href]")].find(b =>
    words.test(b.getAttribute("aria-label") || b.textContent?.trim() || "")
  );
/** What a person fills in themselves before the step's own button will work. */
const typed = (label: RegExp, value: string) => {
  const el = [
    ...surface().querySelectorAll<HTMLInputElement>("input,textarea"),
  ].find(i =>
    label.test(
      i.getAttribute("aria-label") || i.labels?.[0]?.textContent?.trim() || ""
    )
  );
  if (!el) throw new Error(`No field ${label}`);
  fireEvent.change(el, { target: { value } });
};
const reply = () => typed(/^Message$/, "Where would you like it, and how big?");
const before: Record<string, () => void | Promise<void>> = {
  "enquiry: Reply to the booking enquiry": reply,
  "messages: Send Alex a message": reply,
  "today: Send the follow-up": reply,
  "calendar-fill: Save the promotion": () => {
    typed(/^Name/, "December fill");
    typed(/^Percent/, "20");
  },
  "promo-reschedule: Send the change for approval": async () => {
    await until(() => button(/^Tue 5 Jan, 9:00 am/), 4000);
    fireEvent.click(button(/^Tue 5 Jan, 9:00 am/)!);
  },
  "clients: Save a private note": () =>
    typed(/^Add a note/, "Prefers a morning start."),
  "availability: Save the service": () => typed(/^Name/, "Touch up"),
  "waitlist: Send the offer": () => {
    typed(/^Offer date and time/, "2026-12-17T09:00");
    typed(/^Session estimate/, "600");
  },
  "profile: Save your public profile": () =>
    typed(/^Artist display name/, "Practice artist"),
  "shopfront: Save the product": () => {
    typed(/^Product name/, "Flash print");
    typed(/^Price/, "40");
    typed(/^Available quantity/, "5");
  },
  "studio: Create the studio": () => typed(/^Studio name/, "Practice studio"),
};

async function finishTour(chapter: string) {
  const { steps } = PRACTICE_TOURS[chapter];
  render(<Harness chapter={chapter} />);
  // the first page settles before anyone types on it
  await pause(500);
  while (cursor() < steps.length) {
    const at = cursor();
    const step = steps[at];
    const where = `${chapter} step ${at + 1}, ${step.title}`;
    const stuck = (why: string) =>
      new Error(
        `${where}: ${why}. Refused: ${refused.join("; ") || "nothing"}. On screen: ${[
          ...surface().querySelectorAll("button,a[href],h2,h3,label,input"),
        ]
          .map(e => e.getAttribute("aria-label") || e.textContent?.trim())
          .filter(Boolean)
          .slice(0, 60)
          .join(" | ")}`
      );
    await before[`${chapter}: ${step.title}`]?.();
    if (step.simulation) {
      if (!(await until(() => guideButton(/^Continue$/), 6000)))
        throw stuck("no Continue");
      fireEvent.click(guideButton(/^Continue$/)!);
    } else {
      const found = () =>
        document.querySelector<HTMLElement>(".practice-highlight");
      if (!(await until(found, 6000))) throw stuck("nothing to point at");
      await pause(60);
      if (step.review) {
        if (!(await until(() => guideButton(/reviewed/), 4000)))
          throw stuck("cannot be marked reviewed");
        fireEvent.click(guideButton(/reviewed/)!);
      } else {
        const el = found()!;
        if (el.matches("input,textarea,label"))
          // the field itself, whether the guide points at it or its label
          fireEvent.change(
            (el as HTMLLabelElement).control ??
              el.querySelector("input,textarea") ??
              el,
            { target: { value: "Where would you like it, and how big?" } }
          );
        else if (/^Slide to/.test(el.getAttribute("aria-label") ?? ""))
          fireEvent.keyDown(el, { key: "Enter" });
        else fireEvent.click(el);
        // a move outside an offer first shows its new terms, and is sent by sliding again
        if (
          chapter === "promo-reschedule" &&
          step.mutation &&
          !(await until(() => cursor() > at, 8000))
        )
          fireEvent.keyDown(button(/^Slide to send/)!, { key: "Enter" });
      }
    }
    if (!(await until(() => cursor() > at, 14000)))
      throw stuck("did not move on");
  }
}

beforeEach(() => {
  refused = [];
  // Monday 14 December 2026, 10 am in Brisbane: today's sitting has started
  vi.useFakeTimers({ now: new Date("2026-12-14T00:00:00Z"), toFake: ["Date"] });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("Unexpected live request")))
  );
});
afterEach(async () => {
  closeQuote();
  closeSitting();
  cleanup();
  // a sheet still open steps the page history back as it goes; let it finish before the next page
  await new Promise(r => setTimeout(r, 300));
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("every practice tutorial can be finished on today's screens", () => {
  it.each(Object.keys(PRACTICE_TOURS))(
    "finishes %s",
    async chapter => {
      await finishTour(chapter);
      expect(cursor()).toBe(PRACTICE_TOURS[chapter].steps.length);
      expect(fetch).not.toHaveBeenCalled();
    },
    120000
  );
});
