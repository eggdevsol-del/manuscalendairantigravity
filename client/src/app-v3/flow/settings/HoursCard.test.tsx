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

describe("HoursCard: exact times", () => {
  // the server gives back the week it was sent
  beforeEach(() => {
    mocks.upsert.mockImplementation(
      async (_name: string, input: { workSchedule: string }) => {
        mocks.queries["artistSettings.get"] = {
          data: { timeZone: "Australia/Brisbane", ...input },
        };
        return {};
      }
    );
  });
  const field = (name: "Opens" | "Closes") =>
    screen.getByLabelText(name) as HTMLInputElement;
  const type = async (name: "Opens" | "Closes", value: string) => {
    await act(async () => {
      field(name).focus();
      fireEvent.change(field(name), { target: { value } });
    });
  };
  const leave = (to: HTMLElement | null = null) =>
    act(async () => {
      if (to) to.focus();
      else (document.activeElement as HTMLElement | null)?.blur();
    });
  /** The hours last sent, for the day the card is open on. */
  const sent = () => {
    const now = names[(new Date().getDay() + 6) % 7];
    const [, input] = saves().at(-1)!;
    return JSON.parse((input as { workSchedule: string }).workSchedule)[now];
  };

  it("saves a close at midnight as the end of the day, and shows it back", async () => {
    mount();
    expect(field("Opens").value).toBe("09:00");
    expect(field("Closes").value).toBe("17:00");
    await type("Closes", "00:00");
    expect(saves()).toHaveLength(0);
    await leave();
    expect(saves()).toHaveLength(1);
    expect(sent()).toMatchObject({
      start: "09:00",
      end: "24:00",
      endTime: "24:00",
    });
    expect(field("Closes").value).toBe("00:00");
    expect(screen.getByText(/9:00 am to midnight, 15 h/)).toBeTruthy();
    // the bars now reach the end of the day
    expect(
      screen
        .getAllByRole("slider")
        .every(s => s.getAttribute("aria-valuemax") === "1440")
    ).toBe(true);
  });

  it("takes a time past 10 pm to the minute, with Enter", async () => {
    mount();
    await type("Closes", "22:40");
    await act(async () => {
      fireEvent.keyDown(field("Closes"), { key: "Enter" });
    });
    expect(sent()).toMatchObject({ start: "09:00", end: "22:40" });
  });

  it("lets both times move later without a warning in between", async () => {
    mount();
    await type("Opens", "18:00");
    await leave(field("Closes"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(saves()).toHaveLength(0);
    await type("Closes", "23:30");
    await leave();
    expect(saves()).toHaveLength(1);
    expect(sent()).toMatchObject({ start: "18:00", end: "23:30" });
  });

  it("says why times cannot be saved, and saves nothing", async () => {
    mount();
    await type("Closes", "08:00");
    await leave();
    expect(saves()).toHaveLength(0);
    expect(screen.getByRole("alert").textContent).toMatch(
      /^Choose an end time after the start on /
    );
    expect(field("Closes").value).toBe("08:00");
  });

  it("keeps a typed time when another day is picked, and drops one that makes no day", async () => {
    mount();
    const today = (new Date().getDay() + 6) % 7;
    const other = screen.getAllByRole("slider")[((today + 1) % 7) * 2];
    await type("Closes", "23:00");
    await act(async () => {
      fireEvent.focus(other);
    });
    expect(saves()).toHaveLength(1);
    expect(sent()).toMatchObject({ end: "23:00" });
    expect(field("Closes").value).toBe("17:00");
    await type("Closes", "01:00");
    await act(async () => {
      fireEvent.focus(screen.getAllByRole("slider")[today * 2]);
    });
    expect(saves()).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
