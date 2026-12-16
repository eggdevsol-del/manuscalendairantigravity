import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const m = vi.hoisted(() => ({
  appointments: [] as any[],
  waitlist: [] as any[],
  waitlistError: null as Error | null,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist", role: "artist" } }),
}));
vi.mock("@/lib/trpc", () => {
  const query = (data: () => unknown) => ({
    useQuery: () => ({
      data: data(),
      error: null,
      isLoading: false,
      refetch: vi.fn(),
    }),
  });
  const calendar = (input: any, opts: any) => ({ input, opts });
  return {
    trpc: {
      artistSettings: {
        get: query(() => ({
          timeZone: ZONE,
          workSchedule: JSON.stringify([
            {
              day: "Thursday",
              enabled: true,
              start: "10:00",
              end: "18:00",
              breaks: [{ start: "13:00", end: "13:30" }],
            },
          ]),
          services: "[]",
        })),
      },
      waitlist: {
        list: {
          useQuery: () => ({
            data: m.waitlistError ? undefined : m.waitlist,
            error: m.waitlistError,
            isLoading: false,
            refetch: vi.fn(),
          }),
        },
      },
      useQueries: (build: any) =>
        build({
          appointments: {
            getArtistCalendar: calendar,
            getStudioCalendar: calendar,
          },
        }).map(({ input, opts }: any) => ({
          data:
            opts?.enabled === false
              ? undefined
              : m.appointments.filter(
                  a =>
                    new Date(a.startTime) >= input.startDate &&
                    new Date(a.startTime) < input.endDate
                ),
          dataUpdatedAt: 1,
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        })),
    },
  };
});
import { CalendarPick } from "./CalendarPick";

const at = (d: number, h: number, min = 0) => new Date(2026, 11, d, h, min);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at(16, 8, 40));
  m.waitlist = [];
  m.waitlistError = null;
  m.appointments = [
    {
      id: 7,
      artistId: "artist",
      clientName: "Theo Grant",
      startTime: at(17, 10).toISOString(),
      endTime: at(17, 12).toISOString(),
      status: "confirmed",
    },
    {
      id: 8,
      artistId: "artist",
      clientName: "Mia Chen",
      startTime: at(17, 15).toISOString(),
      endTime: at(17, 17).toISOString(),
      status: "confirmed",
    },
  ];
});
afterEach(() => vi.useRealTimers());

describe("the calendar in pick mode", () => {
  it("glows only the times a sitting fits, and hands the chosen start back", async () => {
    const onPick = vi.fn();
    const onClose = vi.fn();
    render(
      <CalendarPick
        open
        minutes={120}
        who="Ava"
        onPick={onPick}
        onClose={onClose}
      />
    );
    const sheet = screen.getByRole("dialog", { name: "Pick a time" });
    expect(
      within(sheet).getByText("2 h for Ava. Tap a glowing time")
    ).toBeTruthy();
    // today is a day off; Thursday has room only between Theo and the break, as Mia's sitting cuts the rest
    expect(
      within(sheet).getByRole("group", { name: "Wednesday 16 December" })
    ).toBeTruthy();
    expect(
      within(sheet).getByRole("group", {
        name: "Thursday 17 December, No room for 2 h",
      })
    ).toBeTruthy();
    const next = within(sheet).getByRole("group", {
      name: "Thursday 24 December",
    });
    const slots = within(next).getAllByRole("button");
    expect(slots[0].textContent).toBe("10:00 am");
    // nothing would run into the break
    expect(slots.map(s => s.textContent)).not.toContain("11:30 am");
    fireEvent.click(slots[0]);
    await waitFor(() =>
      expect(onPick).toHaveBeenCalledWith(at(24, 10).getTime())
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("frees the moving sitting's own time but never offers where it already is", () => {
    render(
      <CalendarPick
        open
        minutes={120}
        excludeAppointmentId={7}
        onPick={() => {}}
        onClose={() => {}}
      />
    );
    const sheet = screen.getByRole("dialog", { name: "Move to" });
    const thursday = within(sheet).getByRole("group", {
      name: "Thursday 17 December",
    });
    const times = within(thursday)
      .getAllByRole("button")
      .map(b => b.textContent);
    expect(times).toEqual(["10:30 am", "11:00 am"]);
    expect(
      within(thursday).getByText(/Moving this one, 10:00 am/)
    ).toBeTruthy();
  });

  it("shows every start of a long run on request, each one a time the rules allow", () => {
    m.appointments = [];
    render(
      <CalendarPick open minutes={60} onPick={() => {}} onClose={() => {}} />
    );
    const sheet = screen.getByRole("dialog", { name: "Pick a time" });
    const thursday = within(sheet).getByRole("group", {
      name: "Thursday 17 December",
    });
    const header = within(thursday).getByText(/\d+ times/).textContent;
    const total = Number(header?.split(" ")[0]);
    const more = within(thursday).getByRole("button", {
      name: /Show \d+ more times/,
    });
    fireEvent.click(more);
    const all = within(thursday)
      .getAllByRole("button")
      .map(b => b.textContent);
    // every counted start is now a chip, and none runs into the 1:00 pm break
    expect(all).toHaveLength(total);
    expect(all).toContain("10:30 am");
    expect(all).not.toContain("12:30 pm");
    expect(all).toContain("1:30 pm");
    expect(document.activeElement?.textContent).toBe("10:30 am");
  });

  it("says when the waitlist's offers did not load", () => {
    m.waitlistError = new Error("Network");
    render(
      <CalendarPick open minutes={120} onPick={() => {}} onClose={() => {}} />
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "Offers on your waitlist did not load. Close this and try again."
    );
  });
});
