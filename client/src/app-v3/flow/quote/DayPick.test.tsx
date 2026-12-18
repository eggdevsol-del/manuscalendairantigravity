import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  /** Starts the server would take; null: every quarter hour, so the rules here decide. */
  serverStarts: null as number[] | null,
  serverBusy: [] as any[],
  serverError: null as any,
  inputs: [] as any[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist", role: "artist" } }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useQueries: (build: any) =>
      build({
        appointments: {
          freeSlots: (input: any, opts: any) => ({ input, opts }),
        },
      }).map(({ input, opts }: any) => {
        if (opts?.enabled === false || m.serverError)
          return {
            data: undefined,
            error: opts?.enabled === false ? null : m.serverError,
            dataUpdatedAt: 0,
            isLoading: false,
            refetch: vi.fn(),
          };
        m.inputs.push(input);
        const slots: { start: string; end: string }[] = [];
        for (let t = +input.from; t < +input.to; t += 15 * 60000)
          if (!m.serverStarts || m.serverStarts.includes(t))
            slots.push({
              start: new Date(t).toISOString(),
              end: new Date(t + input.minutes * 60000).toISOString(),
            });
        return {
          data: { timeZone: ZONE, slots, busy: m.serverBusy },
          error: null,
          dataUpdatedAt: 1,
          isLoading: false,
          refetch: vi.fn(),
        };
      }),
  },
}));

import { DayPick, QuoteTimeContext } from "./DayPick";
import { instantAt, type ScheduleContext } from "../scheduling";

const ZONE = "Australia/Brisbane";
const at = (day: string, h: number, min = 0) =>
  instantAt(day, h * 60 + min, ZONE);
// Wednesday 16 December 2026, 8:00 am in Brisbane; Thursdays 10 to 6.
const NOW = at("2026-12-16", 8);
const THU = "2026-12-17";
const ctx: ScheduleContext = {
  workSchedule: {
    thursday: { enabled: true, type: "work", start: "10:00", end: "18:00" },
  },
  timeZone: ZONE,
  now: NOW,
  busy: [],
};
const pick = (props: Partial<Parameters<typeof DayPick>[0]> = {}) =>
  render(
    <div className="tf-root">
      <DayPick
        ctx={ctx}
        minutes={120}
        chosen={null}
        onChoose={() => {}}
        {...props}
      />
    </div>
  );
const times = () =>
  within(screen.getByRole("group", { name: /^Free times on/ }))
    .getAllByRole("button")
    .map(b => b.textContent);

beforeEach(() => {
  m.serverStarts = null;
  m.serverBusy = [];
  m.serverError = null;
  m.inputs = [];
});

describe("Other day", () => {
  it("lights only the starts the server returned, for the strip's eight weeks", () => {
    m.serverStarts = [at(THU, 11), at(THU, 15)];
    pick();
    expect(times()).toEqual(["11:00 am", "3:00 pm"]);
    expect(m.inputs[0]).toMatchObject({ minutes: 120 });
    expect(+m.inputs[0].from).toBe(at("2026-12-16", 0));
    expect(m.inputs.every((q: any) => +q.to - +q.from <= 56 * 86400000)).toBe(
      true
    );
  });

  it("asks without the quote it replaces", () => {
    render(
      <QuoteTimeContext.Provider value={{ excludePlanId: 42 }}>
        <DayPick ctx={ctx} minutes={120} chosen={null} onChoose={() => {}} />
      </QuoteTimeContext.Provider>
    );
    expect(m.inputs[0]).toMatchObject({ excludePlanId: 42 });
  });

  it("counts time the server holds as taken, for a time set by hand too", () => {
    m.serverBusy = [
      {
        kind: "hold",
        appointmentId: 3,
        start: new Date(at(THU, 10)).toISOString(),
        end: new Date(at(THU, 16)).toISOString(),
        expiresAt: new Date(at("2026-12-16", 18)).toISOString(),
      },
    ];
    const onChoose = vi.fn();
    pick({ onChoose });
    expect(times()).toEqual(["4:00 pm"]);
    fireEvent.click(screen.getByRole("button", { name: "Set another time" }));
    const bar = screen.getByRole("slider", { name: "Start" });
    // 10:00 am, inside the held time
    fireEvent.keyDown(bar, { key: "Home" });
    for (let i = 0; i < 8; i++) fireEvent.keyDown(bar, { key: "ArrowRight" });
    expect(screen.getByRole("status").textContent).toMatch(/already booked/);
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  });

  it("goes on with the rules here when the server cannot answer", () => {
    m.serverError = {
      message: "Network",
      data: { code: "INTERNAL_SERVER_ERROR" },
    };
    pick();
    expect(times()[0]).toBe("10:00 am");
  });
});
