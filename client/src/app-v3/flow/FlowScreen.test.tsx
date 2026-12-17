import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Link,
  Redirect,
  Route,
  Router,
  Switch,
  useLocation,
  useSearch,
} from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { FlowScreen, TopBar } from "./FlowScreen";
import { NavProvider, useNav } from "./nav";
import { FlowSheet } from "./Sheet";

function Home() {
  return (
    <FlowScreen name="home" tourTitle="Home">
      <TopBar right={<Link href="/settings">Settings</Link>} />
      <Link href="/calendar">Calendar</Link>
      <Link href="/money">Money</Link>
    </FlowScreen>
  );
}
function Calendar() {
  const [sheet, setSheet] = useState(false);
  return (
    <FlowScreen name="calendar">
      <TopBar title="Calendar" back />
      <Link href="/money">Money</Link>
      <button onClick={() => setSheet(true)}>Open sitting</button>
      <FlowSheet
        open={sheet}
        trapBack={false}
        title="Sitting"
        onClose={() => setSheet(false)}
      >
        <p>Hana, 2 of 4</p>
      </FlowSheet>
    </FlowScreen>
  );
}
function Money() {
  return (
    <FlowScreen name="money">
      <TopBar title="Money" back="/calendar" titleAs="h2" />
    </FlowScreen>
  );
}
function SettingsPage() {
  const search = useSearch();
  return (
    <FlowScreen name="settings">
      <TopBar title="Settings" back="/settings" />
      <p data-testid="search">{search || "no section"}</p>
    </FlowScreen>
  );
}
function Depth() {
  const nav = useNav();
  const [path] = useLocation();
  return (
    <p data-testid="at">
      {path} depth {nav?.depth()} {nav?.direction()}
    </p>
  );
}
function Routes() {
  return (
    <>
      <Switch>
        <Route path="/">
          <Redirect to="/dashboard" />
        </Route>
        <Route path="/dashboard" component={Home} />
        <Route path="/calendar" component={Calendar} />
        <Route path="/money" component={Money} />
        <Route path="/settings" component={SettingsPage} />
      </Switch>
      <Depth />
    </>
  );
}

const at = () => screen.getByTestId("at").textContent;
const screenEl = () => document.querySelector<HTMLElement>(".tf-screen")!;
/** Time passes between one tap and the next. */
const pause = () =>
  act(() => {
    vi.advanceTimersByTime(200);
  });
function go(name: string) {
  pause();
  fireEvent.click(screen.getByText(name));
}

describe("FlowScreen, TopBar and Back with a router kept in memory", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  function mount(path = "/dashboard") {
    const location = memoryLocation({ path });
    return render(
      <Router hook={location.hook} searchHook={location.searchHook}>
        <NavProvider home="/dashboard">
          <Routes />
        </NavProvider>
      </Router>
    );
  }

  it("is the kit's scrolling column, named for the tour, with no cog and no tab bar", () => {
    mount();
    const el = screenEl();
    expect(el.tagName).toBe("SECTION");
    expect(el).toHaveClass("tf-root", "tf-screen", "tf-screen--home");
    expect(el).toHaveAttribute("data-tour-surface", "Home");
    // the first screen of a visit does not slide in
    expect(el).not.toHaveAttribute("data-enter");
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Settings" })).not.toBeNull();
  });

  it("slides forward going in and back coming out, and inner screens carry Back but no settings cog", () => {
    mount();
    go("Calendar");
    expect(at()).toBe("/calendar depth 1 forward");
    expect(screenEl()).toHaveClass("tf-screen--calendar");
    expect(screenEl()).toHaveAttribute("data-enter", "forward");
    expect(
      screen.getByRole("heading", { level: 1, name: "Calendar" })
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
    pause();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(at()).toBe("/dashboard depth 0 back");
    expect(screenEl()).toHaveClass("tf-screen--home");
    expect(screenEl()).toHaveAttribute("data-enter", "back");
  });

  it("steps back through the pages visited, one at a time", () => {
    mount();
    go("Calendar");
    go("Money");
    expect(at()).toBe("/money depth 2 forward");
    expect(
      screen.getByRole("heading", { level: 2, name: "Money" })
    ).toBeTruthy();
    pause();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(at()).toBe("/calendar depth 1 back");
    pause();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(at()).toBe("/dashboard depth 0 back");
  });

  it("falls back to the role's landing, or the path given, when there is nothing behind", () => {
    const first = mount("/calendar");
    expect(at()).toBe("/calendar depth 0 none");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(at()).toBe("/dashboard depth 0 back");
    expect(screenEl()).toHaveAttribute("data-enter", "back");
    first.unmount();
    mount("/money");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(at()).toBe("/calendar depth 0 back");
  });

  it("goes back to the fallback from a link to one of its sections, with nothing behind", () => {
    mount("/settings?section=travel");
    expect(screen.getByTestId("search").textContent).toBe("section=travel");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByTestId("search").textContent).toBe("no section");
    // the same page with another section does not slide
    expect(at()).toBe("/settings depth 0 none");
  });

  it("closes an open sheet before it leaves the page", () => {
    mount();
    go("Calendar");
    fireEvent.click(screen.getByText("Open sitting"));
    expect(screen.getByRole("dialog", { name: "Sitting" })).toBeTruthy();
    pause();
    fireEvent.click(screen.getAllByRole("button", { name: "Back" })[0]);
    expect(at()).toBe("/calendar depth 1 forward");
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(at()).toBe("/dashboard depth 0 back");
  });

  it("does not count a redirect as a page to go back to", () => {
    mount("/");
    expect(at()).toBe("/dashboard depth 0 forward");
    go("Calendar");
    pause();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(at()).toBe("/dashboard depth 0 back");
  });

  it("returns to where a page was scrolled when it is come back to, not when it is opened afresh", () => {
    mount();
    const home = screenEl();
    home.scrollTop = 340;
    fireEvent.scroll(home);
    go("Calendar");
    expect(screenEl().scrollTop).toBe(0);
    pause();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screenEl()).toHaveClass("tf-screen--home");
    expect(screenEl().scrollTop).toBe(340);
    // a page opened afresh starts at the top, even if it was scrolled on an earlier visit
    go("Calendar");
    const calendar = screenEl();
    calendar.scrollTop = 120;
    fireEvent.scroll(calendar);
    pause();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    go("Calendar");
    expect(screenEl().scrollTop).toBe(0);
  });
});

describe("one screen shown for two paths", () => {
  function Thread({ id }: { id: string }) {
    return (
      <FlowScreen name="thread">
        <TopBar title={`Thread ${id}`} back />
        <Link href="/chat/2">Next thread</Link>
      </FlowScreen>
    );
  }
  it("slides and starts at the top again when the path changes under it", () => {
    vi.useFakeTimers();
    const location = memoryLocation({ path: "/chat/1" });
    render(
      <Router hook={location.hook}>
        <NavProvider home="/dashboard">
          <Route path="/chat/:id">{params => <Thread id={params.id} />}</Route>
        </NavProvider>
      </Router>
    );
    const el = screenEl();
    expect(el).not.toHaveAttribute("data-enter");
    el.scrollTop = 200;
    fireEvent.scroll(el);
    go("Next thread");
    // the same element, shown again for the new path
    expect(screenEl()).toBe(el);
    expect(el).toHaveAttribute("data-enter", "forward");
    expect(el.scrollTop).toBe(0);
    pause();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(el).toHaveAttribute("data-enter", "back");
    expect(el.scrollTop).toBe(200);
    vi.useRealTimers();
  });
});

describe("Back with the browser's router", () => {
  // the browser steps through its history a moment after it is asked to
  const shows = (text: string) => waitFor(() => expect(at()).toBe(text));
  beforeEach(() => {
    window.history.replaceState(null, "", "/dashboard");
  });

  it("uses the browser's own history, and follows its Back and Forward buttons", async () => {
    render(
      <NavProvider home="/dashboard">
        <Routes />
      </NavProvider>
    );
    expect(at()).toBe("/dashboard depth 0 none");
    fireEvent.click(screen.getByText("Calendar"));
    expect(at()).toBe("/calendar depth 1 forward");
    fireEvent.click(screen.getByText("Money"));
    expect(at()).toBe("/money depth 2 forward");
    const length = window.history.length;
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await shows("/calendar depth 1 back");
    expect(screenEl()).toHaveAttribute("data-enter", "back");
    // a step back, not a new entry
    expect(window.history.length).toBe(length);
    window.history.forward();
    await shows("/money depth 2 forward");
    window.history.back();
    await shows("/calendar depth 1 back");
    window.history.back();
    await shows("/dashboard depth 0 back");
  }, 20000);

  it("replaces the page with the landing when it was opened directly", async () => {
    window.history.replaceState(null, "", "/calendar");
    render(
      <NavProvider home="/dashboard">
        <Routes />
      </NavProvider>
    );
    const length = window.history.length;
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await shows("/dashboard depth 0 back");
    expect(window.history.length).toBe(length);
  });
});
