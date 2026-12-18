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

import { FillSheet } from "./FillSheet";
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
const mount = () => {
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
          waitlist={[
            {
              id: 5,
              conversationId: 9,
              name: "Ben Ito",
              status: "waiting",
            },
          ]}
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

describe("Fill this day, offering to the waitlist", () => {
  it("asks the server about the offered time, for the offer's length", async () => {
    mount();
    await act(async () => {});
    expect(m.inputs[0]).toMatchObject({ minutes: 240 });
    expect(+m.inputs[0].from).toBe(at(10));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("will not offer a time the server holds for a move request, and says until when", async () => {
    m.serverBusy = [
      {
        kind: "hold",
        appointmentId: 3,
        start: new Date(at(11)).toISOString(),
        end: new Date(at(12)).toISOString(),
        expiresAt: new Date(at(9)).toISOString(),
      },
    ];
    mount();
    await act(async () => {});
    const card = screen
      .getByText("Offer it to someone on your waitlist")
      .closest(".tf-fill-card") as HTMLElement;
    expect(within(card).getByRole("alert").textContent).toBe(
      "Held until Tomorrow 9:00 am, 11:00 am to 12:00 pm. Choose a shorter offer or another time."
    );
    expect(
      within(card).getByRole("button", { name: /Slide to offer to Ben/ })
    ).toBeDisabled();
  });
});
