import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { FlowHost } from "./FlowHost";
import { useNav } from "./nav";
import { registerSheet, useSheets } from "./Sheet";

const role = vi.hoisted(() => ({ current: "artist" as string | undefined }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: role.current ? { role: role.current } : null }),
}));

function Probe({ name }: { name: string }) {
  const nav = useNav();
  const sheets = useSheets();
  return (
    <div>
      <p data-testid={`${name}-home`}>{nav?.home}</p>
      <button onClick={() => sheets.open("host-test", { id: 3 })}>
        Open from {name}
      </button>
    </div>
  );
}

describe("FlowHost", () => {
  let unregister = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/dashboard");
    unregister = registerSheet("host-test", {
      component: ({ params }) => <p>Sheet {params.id}</p>,
      title: "Sitting",
    });
  });
  afterEach(() => {
    unregister();
    role.current = "artist";
    vi.useRealTimers();
  });

  it("falls back to the landing of whoever is signed in", () => {
    role.current = "client";
    render(
      <FlowHost>
        <Probe name="app" />
      </FlowHost>
    );
    expect(screen.getByTestId("app-home")).toHaveTextContent("/home");
  });

  it("does nothing when mounted again under the same router", () => {
    render(
      <FlowHost>
        <FlowHost>
          <Probe name="app" />
        </FlowHost>
      </FlowHost>
    );
    expect(screen.getByTestId("app-home")).toHaveTextContent("/dashboard");
    fireEvent.click(screen.getByText("Open from app"));
    // one host, so the sheet is drawn once
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    act(() => {
      window.history.replaceState(null, "", "/dashboard");
    });
  });

  it("hosts a router kept in memory on its own, as the practice walkthrough needs", () => {
    const location = memoryLocation({ path: "/calendar" });
    render(
      <FlowHost>
        <Probe name="app" />
        <Router hook={location.hook} searchHook={location.searchHook}>
          <FlowHost>
            <Probe name="practice" />
          </FlowHost>
        </Router>
      </FlowHost>
    );
    fireEvent.click(screen.getByText("Open from practice"));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByText("Sheet 3")).toBeTruthy();
    // the sheet lives in the practice router's address, not the browser's
    expect(window.location.search).toBe("");
  });
});
