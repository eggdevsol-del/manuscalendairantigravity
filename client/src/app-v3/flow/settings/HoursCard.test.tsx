import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queries: {} as Record<string, { data?: unknown }>,
  upsert: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "qa-artist", role: "artist" } }),
}));
// every query answers from mocks.queries by its path; every mutation is the upsert spy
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
import { ToastHost, resetToasts } from "../Toast";
import { flushHeld } from "../useConfirmed";
import { HoursCard } from "./HoursCard";

const names = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];
/** Every day a tattooing day, so the card opens on today whatever day the test runs. */
const week = (breaks: object[] = []) =>
  JSON.stringify(
    Object.fromEntries(
      names.map(day => [
        day,
        {
          day,
          enabled: true,
          start: "09:00",
          end: "17:00",
          startTime: "09:00",
          endTime: "17:00",
          type: "work",
          breaks,
        },
      ])
    )
  );
const saves = () =>
  mocks.upsert.mock.calls.filter(([name]) => name === "artistSettings.upsert");
const breakSwitch = () =>
  screen
    .getAllByRole("switch")
    .find(s =>
      document
        .getElementById(s.getAttribute("aria-labelledby") ?? "")
        ?.textContent?.startsWith("Break")
    )!;

function mount() {
  return render(
    <>
      <HoursCard />
      <ToastHost />
    </>
  );
}

beforeEach(() => {
  mocks.upsert.mockReset();
  mocks.upsert.mockResolvedValue({});
  mocks.queries = {
    "artistSettings.get": {
      data: { workSchedule: week(), timeZone: "Australia/Brisbane" },
    },
    "appointments.getArtistCalendar": { data: [] },
  };
});
afterEach(() => {
  flushHeld();
  act(() => resetToasts());
});

describe("HoursCard: the server's checks", () => {
  it("saves a break the shared checks accept", async () => {
    mount();
    await act(async () => {
      fireEvent.click(breakSwitch());
    });
    expect(saves()).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the server's refusal of the hours beside them", async () => {
    mocks.upsert.mockRejectedValue(
      Object.assign(new Error("Two breaks on Monday overlap. Move one."), {
        data: { code: "BAD_REQUEST" },
      })
    );
    mount();
    await act(async () => {
      fireEvent.click(breakSwitch());
    });
    expect(saves()).toHaveLength(1);
    expect(
      screen
        .getAllByRole("alert")
        .some(a => a.textContent === "Two breaks on Monday overlap. Move one.")
    ).toBe(true);
  });

  it("never blames a change for a problem the saved week already had", async () => {
    // every day saved with a break outside its hours, before the server checked
    mocks.queries["artistSettings.get"] = {
      data: {
        workSchedule: week([{ start: "08:00", end: "08:30" }]),
        timeZone: "Australia/Brisbane",
      },
    };
    mount();
    // turning today's break off sends the week; the other days' old breaks go back as they came
    await act(async () => {
      fireEvent.click(breakSwitch());
    });
    expect(screen.queryByText(/within its working hours/)).toBeNull();
    expect(saves()).toHaveLength(1);
  });
});
