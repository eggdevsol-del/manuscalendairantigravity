import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

// People reads days and times on the artist's saved clock, whatever zone a sitting was booked in.
const m = vi.hoisted(() => ({
  settings: {} as { data?: { timeZone: string }; isLoading: boolean },
  calendarAsked: [] as { startDate: Date; endDate: Date; enabled: boolean }[],
}));
vi.mock("../flow/quote", () => ({ openQuote: vi.fn() }));
vi.mock("../flow/sitting", () => ({ openSitting: vi.fn() }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist-1", role: "artist" } }),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return (input: any, options?: { enabled?: boolean }) => {
            if (name === "artistSettings.get") return m.settings;
            if (name === "conversations.getClients")
              return {
                data: [{ id: "c1", name: "Mara Lind", hasUpcoming: true }],
                isLoading: false,
              };
            if (name === "appointments.getArtistCalendar") {
              const enabled = options?.enabled !== false;
              m.calendarAsked.push({ ...input, enabled });
              return {
                data: enabled
                  ? [
                      {
                        id: 41,
                        clientId: "c1",
                        clientName: "Mara Lind",
                        serviceName: "Fern",
                        status: "confirmed",
                        // booked while the artist worked in Brisbane: 10 am there, 11 am in Sydney
                        startTime: "2027-01-09 00:00:00",
                        endTime: "2027-01-09 03:00:00",
                        timeZone: "Australia/Brisbane",
                      },
                    ]
                  : undefined,
                error: null,
              };
            }
            return { data: undefined, isLoading: false };
          };
        if (key === "useMutation")
          return () => ({ mutateAsync: vi.fn(), isPending: false });
        if (key === "useUtils") return () => node([]);
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});

import Clients, { resetPeople } from "./Clients";

function mount() {
  const location = memoryLocation({ path: "/clients" });
  render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <Clients />
    </Router>
  );
}

beforeEach(() => {
  // half past midnight on Saturday 9 January in Sydney; still Friday night in Brisbane
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2027, 0, 8, 13, 30));
  m.calendarAsked = [];
  m.settings = { data: { timeZone: "Australia/Sydney" }, isLoading: false };
});
afterEach(() => {
  resetPeople();
  vi.useRealTimers();
});

describe("People on the artist's saved clock", () => {
  it("says a Brisbane sitting's day and time in Sydney, daylight saving included", () => {
    mount();
    const orb = screen.getByRole("button", {
      name: "Mara Lind, Fern, next sitting Today 11:00 am",
    });
    expect(orb).toHaveTextContent("Today");
    expect(orb).toHaveTextContent("11:00 am");
  });

  it("reads the calendar from midnight in Sydney", () => {
    mount();
    const { startDate } = m.calendarAsked.at(-1)!;
    expect(startDate.getTime()).toBe(
      Date.UTC(2027, 0, 8, 13) - 540 * 24 * 3600000
    );
  });

  it("waits for the saved zone before reading the calendar or showing anyone", () => {
    m.settings = { isLoading: true };
    mount();
    expect(m.calendarAsked.every(asked => !asked.enabled)).toBe(true);
    expect(screen.getByText("Loading your people")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mara Lind/ })).toBeNull();
  });
});
