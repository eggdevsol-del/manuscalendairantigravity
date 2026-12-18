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
  /** Starts the server would take; null: every quarter hour, so the rules here decide. */
  serverStarts: null as number[] | null,
  serverBusy: [] as any[],
  serverError: null as any,
  freeInputs: [] as any[],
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
  const calendar = (input: any, opts: any) => ({ input, opts, kind: "cal" });
  const free = (input: any, opts: any) => ({ input, opts, kind: "free" });
  const board = (input: any, opts: any) => ({ input, opts, kind: "board" });
  const answer = ({ input, opts, kind }: any) => {
    if (opts?.enabled === false) return undefined;
    if (kind === "board") return { items: [] };
    if (kind === "free") {
      m.freeInputs.push(input);
      if (m.serverError) return undefined;
      const slots: { start: string; end: string }[] = [];
      for (let t = +input.from; t < +input.to; t += 15 * 60000)
        if (!m.serverStarts || m.serverStarts.includes(t))
          slots.push({
            start: new Date(t).toISOString(),
            end: new Date(t + input.minutes * 60000).toISOString(),
          });
      return { timeZone: ZONE, slots, busy: m.serverBusy };
    }
    return m.appointments.filter(
      a =>
        new Date(a.startTime) >= input.startDate &&
        new Date(a.startTime) < input.endDate
    );
  };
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
      billing: { subscriptionStatus: query(() => ({ tier: "free" })) },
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
            freeSlots: free,
          },
          sessionPlans: { artistBoard: board },
        }).map((q: any) => ({
          data: answer(q),
          dataUpdatedAt: 1,
          isLoading: false,
          error:
            q.kind === "free" && q.opts?.enabled !== false
              ? m.serverError
              : null,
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
  m.serverStarts = null;
  m.serverBusy = [];
  m.serverError = null;
  m.freeInputs = [];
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

  it("glows only the starts the server would take, for the sitting being moved", () => {
    m.appointments = [];
    m.serverStarts = [at(17, 14).getTime(), at(24, 10).getTime()];
    render(
      <CalendarPick
        open
        minutes={60}
        excludeAppointmentId={7}
        onPick={() => {}}
        onClose={() => {}}
      />
    );
    const sheet = screen.getByRole("dialog", { name: "Move to" });
    const thursday = within(sheet).getByRole("group", {
      name: "Thursday 17 December",
    });
    expect(
      within(thursday)
        .getAllByRole("button")
        .map(b => b.textContent)
    ).toEqual(["2:00 pm"]);
    // asked for the visible days, 56 at a time, for this length, leaving the moving sitting out
    expect(m.freeInputs[0]).toMatchObject({
      minutes: 60,
      excludeAppointmentId: 7,
    });
    expect(
      m.freeInputs.every((q: any) => +q.to - +q.from <= 56 * 86400000 + 3600000)
    ).toBe(true);
  });

  it("draws a time held for a move request as a landmark, and offers nothing under it", () => {
    m.appointments = [];
    m.serverBusy = [
      {
        kind: "hold",
        appointmentId: 30,
        start: at(17, 14).toISOString(),
        end: at(17, 16).toISOString(),
        expiresAt: at(16, 18).toISOString(),
      },
    ];
    render(
      <CalendarPick open minutes={60} onPick={() => {}} onClose={() => {}} />
    );
    const thursday = within(
      screen.getByRole("dialog", { name: "Pick a time" })
    ).getByRole("group", { name: "Thursday 17 December" });
    expect(within(thursday).getByText("Held until Today 6:00 pm")).toBeTruthy();
    expect(within(thursday).getByText(/A move request/)).toBeTruthy();
    for (const more of within(thursday).queryAllByRole("button", {
      name: /Show \d+ more/,
    }))
      fireEvent.click(more);
    const times = within(thursday)
      .getAllByRole("button")
      .map(b => b.textContent);
    // the hour before the break, then nothing until the hold lets go at 4 pm
    expect(times).toEqual([
      "10:00 am",
      "10:30 am",
      "11:00 am",
      "11:30 am",
      "12:00 pm",
      "4:00 pm",
      "4:30 pm",
      "5:00 pm",
    ]);
  });

  it("says to set working hours when the server has none, and lights nothing", () => {
    m.serverError = {
      message: "Set your working hours first",
      data: { code: "PRECONDITION_FAILED" },
    };
    render(
      <CalendarPick open minutes={60} onPick={() => {}} onClose={() => {}} />
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "Set your working hours first, in Settings, to see free times."
    );
    expect(document.querySelectorAll(".tf-cal-slot")).toHaveLength(0);
  });

  it("still lights the times the rules allow when the server cannot say, and says so", () => {
    // the practice preview answers this way for a read it does not know
    m.serverError = {
      message: "This control is not connected to practice",
      data: { code: "BAD_REQUEST" },
    };
    render(
      <CalendarPick open minutes={120} onPick={() => {}} onClose={() => {}} />
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Held times could not be checked just now, so a time here may still be taken. It is checked again before anything is sent."
    );
    expect(screen.queryByRole("alert")).toBeNull();
    // the rules here still hold: Thursday 17 has no room between Theo, the break and Mia
    expect(
      screen.getByRole("group", {
        name: "Thursday 17 December, No room for 2 h",
      })
    ).toBeTruthy();
    const next = screen.getByRole("group", { name: "Thursday 24 December" });
    const slots = within(next).getAllByRole("button");
    expect(slots[0].textContent).toBe("10:00 am");
    expect(slots.map(b => b.textContent)).not.toContain("11:30 am");
  });
});
