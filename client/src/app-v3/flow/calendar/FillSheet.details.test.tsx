import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  serverBusy: [] as any[],
  inputs: [] as any[],
  offer: vi.fn(),
  refetch: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist", role: "artist" } }),
}));
vi.mock("../../data/useSavedDays", () => ({
  useSavedDays: () => ({
    days: {},
    get: () => null,
    save: async () => {},
    forget: async () => {},
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    funnel: {
      getLeads: {
        useQuery: () => ({ data: { leads: [] }, error: null }),
      },
    },
    consultations: {
      list: { useQuery: () => ({ data: [], error: null }) },
    },
    waitlist: {
      offer: { useMutation: () => ({ mutateAsync: m.offer }) },
      offerMany: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      withdrawOffer: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
    useQueries: (build: any) =>
      build({
        appointments: {
          freeSlots: (input: any, opts: any) => ({ input, opts }),
        },
      }).map(({ input, opts }: any) => {
        if (opts?.enabled === false)
          return { data: undefined, error: null, refetch: m.refetch };
        m.inputs.push(input);
        return {
          data: { timeZone: ZONE, slots: [], busy: m.serverBusy },
          error: null,
          dataUpdatedAt: 1,
          isLoading: false,
          refetch: m.refetch,
        };
      }),
  },
}));

import { FillSheet, waitedFor, waitlistDetails } from "./FillSheet";
import { buildDay } from "./riverDays";
import * as scheduling from "../scheduling";

const ZONE = "Australia/Brisbane";
const THU = "2026-12-17";
const at = (h: number, min = 0) =>
  scheduling.instantAt(THU, h * 60 + min, ZONE);
const NOW = scheduling.instantAt("2026-12-16", 8 * 60, ZONE);
const services = [{ name: "Half day", duration: 240, price: 800 }];
const day = buildDay({
  key: THU,
  zone: ZONE,
  now: NOW,
  workSchedule: {
    thursday: { enabled: true, type: "work", start: "10:00", end: "18:00" },
  },
  services,
  sittings: [],
  busy: [],
  offers: [],
  own: true,
  horizon: "2027-03-01",
});
const mount = (waitlist: any[]) => {
  const location = memoryLocation({ path: "/calendar" });
  return render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <div className="tf-root">
        <FillSheet
          open
          onClose={() => {}}
          day={day}
          dayKey={THU}
          zone={ZONE}
          now={NOW}
          services={services}
          tier="free"
          depositPct={25}
          offers={[]}
          waitlist={waitlist}
          sittings={[]}
          onBook={() => {}}
          onOffered={() => {}}
          onConflict={() => {}}
        />
      </div>
    </Router>
  );
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  m.serverBusy = [];
  m.inputs = [];
  m.offer.mockReset();
  m.refetch.mockReset();
});
afterEach(() => vi.useRealTimers());

const weeksAgo = (weeks: number) =>
  new Date(NOW - weeks * 7 * 24 * 3600000).toISOString();

describe("who is waiting, in Fill this day", () => {
  it("shows each person's service, length, joined date and a ring for how long they have waited", async () => {
    mount([
      {
        id: 5,
        conversationId: 9,
        name: "Ben Ito",
        status: "waiting",
        note: "Weekdays after 2",
        serviceName: "Half day",
        durationHint: 240,
        createdAt: weeksAgo(3),
        clientId: "client-ben",
        clientAvatar: null,
      },
    ]);
    await act(async () => {});
    const person = screen.getByRole("radio", { name: /Ben Ito/ });
    expect(within(person).getByText("Weekdays after 2")).toBeTruthy();
    expect(
      within(person).getByText("Half day · 4 h · Joined Wed 25 Nov")
    ).toBeTruthy();
    expect(
      within(person).getByRole("img", { name: "Ben Ito, waiting 3 weeks" })
    ).toBeTruthy();
  });

  it("shows an older entry, with none of these details, as before", async () => {
    mount([{ id: 5, conversationId: 9, name: "Ben Ito", status: "waiting" }]);
    await act(async () => {});
    const person = screen.getByRole("radio", { name: /Ben Ito/ });
    expect(within(person).getByText("On your waitlist")).toBeTruthy();
    expect(within(person).queryByText(/Joined/)).toBeNull();
    expect(within(person).getByRole("img", { name: "Ben Ito" })).toBeTruthy();
  });
});

describe("waiting words", () => {
  it("counts days, then weeks, and fills the ring over eight weeks", () => {
    expect(waitedFor(null, NOW)).toBeNull();
    expect(waitedFor("not a date", NOW)).toBeNull();
    expect(waitedFor(new Date(NOW - 3600000).toISOString(), NOW)).toEqual({
      fraction: 0.03,
      words: "joined today",
    });
    expect(waitedFor(weeksAgo(1 / 7), NOW)?.words).toBe("waiting 1 day");
    expect(waitedFor(weeksAgo(1), NOW)?.words).toBe("waiting 7 days");
    expect(waitedFor(weeksAgo(4), NOW)).toEqual({
      fraction: 0.5,
      words: "waiting 4 weeks",
    });
    expect(waitedFor(weeksAgo(20), NOW)?.fraction).toBe(1);
  });

  it("joins only the details an entry has", () => {
    expect(waitlistDetails({}, ZONE, NOW)).toBeNull();
    expect(waitlistDetails({ serviceName: "  " }, ZONE, NOW)).toBeNull();
    expect(waitlistDetails({ durationHint: 90 }, ZONE, NOW)).toBe(
      "1\u00a0h\u00a030\u00a0m"
    );
    expect(
      waitlistDetails({ createdAt: new Date(NOW).toISOString() }, ZONE, NOW)
    ).toBe("Joined today");
  });
});
