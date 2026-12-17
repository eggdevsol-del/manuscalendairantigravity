import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ArtistSetupContext } from "@/features/onboarding/ArtistSetupContext";
import type { ArtistSetupStep } from "@shared/artistSetup";

const mocks = vi.hoisted(() => ({
  queries: {} as Record<string, { data?: unknown }>,
  upsert: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "qa-artist", role: "artist" } }),
}));
vi.mock("@/components/tooltip-tour/TourHelp", () => ({ TourHelp: () => null }));
// every query answers from mocks.queries by its path; every mutation is artistSettings.upsert's spy
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return () => ({
            data: undefined,
            isLoading: false,
            isFetched: true,
            isError: false,
            refetch: vi.fn(),
            ...mocks.queries[name],
          });
        if (key === "useMutation")
          return () => ({
            mutate: vi.fn(),
            mutateAsync: (input: unknown) => mocks.upsert(name, input),
            reset: vi.fn(),
            isPending: false,
          });
        if (key === "useUtils") return () => node([]);
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});
import { ToastHost, UNDO_MS, resetToasts } from "../flow/Toast";
import { flushHeld } from "../flow/useConfirmed";
import WorkingHours from "./WorkingHours";

const services = JSON.stringify([
  {
    name: "Small piece",
    duration: 120,
    price: 400,
    description: "",
    sittings: 1,
    showInFunnel: true,
  },
]);
const week = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    monday: {
      enabled: true,
      start: "10:00",
      end: "18:00",
      type: "work",
      breaks: [
        { start: "12:00", end: "12:30" },
        { start: "15:00", end: "15:15", label: "Tea" },
      ],
      colour: "teal",
    },
    tuesday: { enabled: true, start: "10:00", end: "16:00", type: "personal" },
    note: "kept",
    ...over,
  });

function mount(step?: ArtistSetupStep, onSaved = vi.fn()) {
  const location = memoryLocation({ path: "/work-hours" });
  const page = (
    <Router hook={location.hook} searchHook={location.searchHook}>
      <WorkingHours />
      <ToastHost />
    </Router>
  );
  render(
    step ? (
      <ArtistSetupContext.Provider
        value={{ step, onSaved, progress: <p>Finish setup</p> }}
      >
        {page}
      </ArtistSetupContext.Provider>
    ) : (
      page
    )
  );
  return onSaved;
}
const sent = () =>
  mocks.upsert.mock.calls
    .filter(([name]) => name === "artistSettings.upsert")
    .map(([, input]) => input as Record<string, string>);
const depositRow = () => screen.queryByRole("link", { name: /^Deposit/ });

beforeEach(() => {
  mocks.upsert.mockReset();
  mocks.upsert.mockResolvedValue({});
  mocks.queries = {
    "artistSettings.get": {
      data: {
        subscriptionTier: "pro",
        depositPercentage: 35,
        services,
        workSchedule: week(),
      },
    },
    "billing.subscriptionStatus": { data: { tier: "pro" } },
    "appointments.getArtistCalendar": { data: [] },
  };
});
afterEach(() => {
  flushHeld();
  act(() => resetToasts());
  vi.useRealTimers();
});

describe("WorkingHours: hours and services on a page of their own", () => {
  it("shows the deposit in force and opens Settings at the deposit card", () => {
    mount();
    const row = depositRow();
    expect(row).toHaveAttribute("href", "/settings?show=deposit");
    expect(row).toHaveTextContent("35% of the price holds the date");
    expect(screen.getByRole("region", { name: "Hours" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Services" })).toBeVisible();
  });

  it("shows the plan's fixed deposit, as the server charges it, on a fixed plan", () => {
    mocks.queries["artistSettings.get"] = {
      data: {
        subscriptionTier: "free",
        depositPercentage: 40,
        services,
        workSchedule: week(),
      },
    };
    mount();
    expect(depositRow()).toHaveTextContent("25% of the price holds the date");
  });

  it("saves a moved closing time on top of the week as stored", async () => {
    vi.useFakeTimers();
    mount();
    const close = screen.getByRole("slider", { name: "Monday closes at" });
    expect(close).toHaveAttribute("aria-valuetext", "6:00 pm");
    fireEvent.keyDown(close, { key: "ArrowDown" });
    fireEvent.keyDown(close, { key: "ArrowDown" });
    expect(sent()).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(sent()).toHaveLength(1);
    const out = JSON.parse(sent()[0].workSchedule);
    expect(out.note).toBe("kept");
    expect(out.monday).toMatchObject({
      start: "10:00",
      end: "18:30",
      endTime: "18:30",
      colour: "teal",
    });
    expect(out.monday.breaks).toEqual([
      { start: "12:00", end: "12:30" },
      { start: "15:00", end: "15:15", label: "Tea" },
    ]);
    expect(out.tuesday).toMatchObject({ type: "personal", enabled: true });
  });

  it("holds closing a Tattoo day for Undo, and Undo sends nothing", async () => {
    vi.useFakeTimers();
    mount();
    const monday = screen.getByRole("button", {
      name: "Monday, tattooing. Change what it is for",
    });
    expect(monday).not.toHaveAttribute("aria-pressed");
    fireEvent.click(monday);
    expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(sent()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS * 2);
    });
    expect(sent()).toEqual([]);
    expect(
      screen.getByRole("button", {
        name: "Monday, tattooing. Change what it is for",
      })
    ).toBeVisible();
  });

  it("sends a closed Tattoo day when the Undo window ends, keeping its fields", async () => {
    vi.useFakeTimers();
    mount();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Monday, tattooing. Change what it is for",
      })
    );
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 100);
    });
    expect(sent()).toHaveLength(1);
    const out = JSON.parse(sent()[0].workSchedule);
    expect(out.monday).toMatchObject({
      type: "design",
      enabled: true,
      colour: "teal",
    });
    expect(out.monday.breaks).toHaveLength(2);
    expect(out.note).toBe("kept");
  });

  it("keeps a saved 24:00 close when only the opening moves", async () => {
    vi.useFakeTimers();
    mocks.queries["artistSettings.get"] = {
      data: {
        services,
        workSchedule: week({
          wednesday: {
            enabled: true,
            start: "16:00",
            end: "24:00",
            type: "work",
          },
        }),
      },
    };
    mount();
    fireEvent.keyDown(
      screen.getByRole("slider", { name: "Wednesday opens at" }),
      { key: "ArrowUp" }
    );
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    const out = JSON.parse(sent()[0].workSchedule);
    expect(out.wednesday).toMatchObject({
      start: "15:45",
      end: "24:00",
      endTime: "24:00",
    });
  });

  it("shows a week it cannot read, and does not offer to change it", () => {
    mocks.queries["artistSettings.get"] = {
      data: { services, workSchedule: "{not json" },
    };
    mount();
    expect(
      screen.getByText(
        "Your saved schedule could not be read. It has not been changed."
      )
    ).toBeVisible();
    expect(screen.queryByRole("slider", { name: /Monday/ })).toBeNull();
  });
});

describe("WorkingHours in artist setup", () => {
  it("keeps Save and continue, and needs one working day", async () => {
    mocks.queries["artistSettings.get"] = {
      data: {
        services,
        workSchedule: JSON.stringify({
          monday: { enabled: false, start: "09:00", end: "17:00" },
        }),
      },
    };
    const onSaved = mount("hours");
    expect(screen.queryByRole("region", { name: "Services" })).toBeNull();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Save and continue" })
      );
    });
    expect(
      screen.getByText("Choose at least one working day to continue.")
    ).toBeVisible();
    expect(sent()).toEqual([]);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("saves nothing until Save and continue, then the whole week once", async () => {
    vi.useFakeTimers();
    const onSaved = mount("hours");
    fireEvent.keyDown(screen.getByRole("slider", { name: "Monday opens at" }), {
      key: "ArrowUp",
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(sent()).toEqual([]);
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Save and continue" })
      );
    });
    expect(sent()).toHaveLength(1);
    const out = JSON.parse(sent()[0].workSchedule);
    expect(out.monday).toMatchObject({ start: "09:45", colour: "teal" });
    expect(out.monday.breaks).toHaveLength(2);
    expect(out.note).toBe("kept");
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("shows only the services in the services step, with no deposit row", () => {
    mount("services");
    expect(screen.getByRole("region", { name: "Services" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Hours" })).toBeNull();
    expect(screen.getAllByText("Small piece").length).toBeGreaterThan(0);
    expect(depositRow()).toBeNull();
  });
});
