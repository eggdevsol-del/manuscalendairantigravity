import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Link, Route, Switch } from "wouter";
import { FlowHost } from "../flow/FlowHost";
import { FlowScreen, TopBar } from "../flow/FlowScreen";
import { Screen } from "./primitives";

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "a", role: "artist" } }),
}));
vi.mock("@/components/tooltip-tour/TourHelp", () => ({
  TourHelp: () => null,
}));

/** Settings is a new screen, Travel an older one that names Settings as its parent. */
const App = () => (
  <FlowHost>
    <Switch>
      <Route path="/dashboard">
        <Link href="/settings">Open settings</Link>
      </Route>
      <Route path="/settings">
        <FlowScreen name="Settings">
          <TopBar back title="Settings" />
          <Link href="/travel">Open travel</Link>
        </FlowScreen>
      </Route>
      <Route path="/travel">
        <Screen title="Travel" back="/settings">
          Trips
        </Screen>
      </Route>
    </Switch>
  </FlowHost>
);
const at = () => window.location.pathname;
const back = () => fireEvent.click(screen.getByLabelText("Back"));

describe("Back on an older page", () => {
  beforeEach(() => window.history.pushState(null, "", "/dashboard"));

  it("steps back out of Travel and Settings instead of bouncing between them", async () => {
    render(<App />);
    fireEvent.click(screen.getByText("Open settings"));
    fireEvent.click(screen.getByText("Open travel"));
    expect(at()).toBe("/travel");
    back();
    await waitFor(() => expect(at()).toBe("/settings"));
    await screen.findByText("Open travel");
    back();
    await waitFor(() => expect(at()).toBe("/dashboard"));
  });

  it("goes to the parent, then home, when the page was opened straight from a link", async () => {
    window.history.pushState(null, "", "/travel");
    render(<App />);
    back();
    await waitFor(() => expect(at()).toBe("/settings"));
    await screen.findByText("Open travel");
    back();
    await waitFor(() => expect(at()).toBe("/dashboard"));
  });
});
