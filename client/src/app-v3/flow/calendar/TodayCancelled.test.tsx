import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  inputs: [] as { input: any; opts: any }[],
  rows: [] as Record<string, unknown>[],
  role: "artist",
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist", role: m.role } }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useQueries: (build: any) =>
      build({
        appointments: {
          getArtistCalendar: (input: any, opts: any) => ({ input, opts }),
        },
      }).map(({ input, opts }: any) => {
        m.inputs.push({ input, opts });
        return { data: opts?.enabled === false ? undefined : m.rows };
      }),
  },
}));

import * as scheduling from "../scheduling";
import { TodayCancelled } from "./CalendarRiver";

const ZONE = "Australia/Perth";
const DAY = "2026-12-16";
const at = (h: number, min = 0) =>
  scheduling.instantAt(DAY, h * 60 + min, ZONE);
const iso = (h: number, min = 0) => new Date(at(h, min)).toISOString();

beforeEach(() => {
  m.inputs = [];
  m.rows = [];
  m.role = "artist";
});

describe("today's cancelled sittings in the river", () => {
  it("asks for today only, with today's cancellations, on the artist's clock", () => {
    render(<TodayCancelled dayKey={DAY} zone={ZONE} />);
    const { input, opts } = m.inputs[0];
    expect(input).toEqual({
      artistId: "artist",
      startDate: new Date(at(0)),
      endDate: new Date(scheduling.instantAt("2026-12-17", 0, ZONE)),
      includeCancelledSince: new Date(at(0)),
    });
    expect(opts).toEqual({ enabled: true });
  });

  it("says each cancelled sitting's time is open again, and nothing for sittings going ahead", () => {
    m.rows = [
      {
        id: 5,
        status: "cancelled",
        clientName: "Hana Sato",
        startTime: iso(10),
        endTime: iso(14),
        updatedAt: iso(8),
      },
      {
        id: 6,
        status: "confirmed",
        clientName: "Theo Park",
        startTime: iso(15),
        endTime: iso(16),
        updatedAt: iso(8),
      },
    ];
    render(<TodayCancelled dayKey={DAY} zone={ZONE} />);
    const group = screen.getByRole("group", { name: "Cancelled today" });
    expect(group).toHaveTextContent("Cancelled, the time is open again:");
    expect(group).toHaveTextContent("Hana, 10:00 am");
    expect(group).not.toHaveTextContent("Theo");
  });

  it("draws nothing when nothing was cancelled today", () => {
    const { container } = render(<TodayCancelled dayKey={DAY} zone={ZONE} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("asks nothing for someone who is not an artist", () => {
    m.role = "client";
    render(<TodayCancelled dayKey={DAY} zone={ZONE} />);
    expect(m.inputs[0].opts).toEqual({ enabled: false });
  });
});
