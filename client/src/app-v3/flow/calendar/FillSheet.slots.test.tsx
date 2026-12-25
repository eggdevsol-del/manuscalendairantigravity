import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  offerSlot: vi.fn(),
  withdraw: vi.fn(),
  refetch: vi.fn(),
  audience: [] as unknown[],
  reach: { count: 12, max: 50 } as { count: number; max: number },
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
      getLeads: { useQuery: () => ({ data: { leads: [] }, error: null }) },
    },
    consultations: {
      list: { useQuery: () => ({ data: [], error: null }) },
    },
    waitlist: {
      offer: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      offerMany: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      offerSlot: { useMutation: () => ({ mutateAsync: m.offerSlot }) },
      withdrawOffer: { useMutation: () => ({ mutateAsync: m.withdraw }) },
      slotAudience: {
        useQuery: (input: unknown) => {
          m.audience.push(input);
          return {
            data: m.reach,
            error: null,
            isFetching: false,
            refetch: m.refetch,
          };
        },
      },
    },
    useQueries: (build: any) =>
      build({
        appointments: {
          freeSlots: (input: any, opts: any) => ({ input, opts }),
        },
      }).map(({ opts }: any) =>
        opts?.enabled === false
          ? { data: undefined, error: null, refetch: m.refetch }
          : {
              data: { timeZone: ZONE, slots: [], busy: [] },
              error: null,
              dataUpdatedAt: 1,
              isLoading: false,
              refetch: m.refetch,
            }
      ),
  },
}));

import { FillSheet, fillOptions, lastMinuteFloor } from "./FillSheet";
import {
  buildDay,
  offerWords,
  readOffers,
  type WaitlistRow,
} from "./riverDays";
import * as scheduling from "../scheduling";
import { flushHeld, resetHeld } from "../useConfirmed";
import { resetToasts } from "../Toast";
import { PracticeContext } from "@/features/practice/PracticeContext";

const ZONE = "Australia/Brisbane";
const THU = "2026-12-17";
const at = (h: number, min = 0) =>
  scheduling.instantAt(THU, h * 60 + min, ZONE);
const NOW = scheduling.instantAt("2026-12-16", 8 * 60, ZONE);
const services = [{ name: "Half day", duration: 240, price: 800 }];
const day = (offers = [] as ReturnType<typeof readOffers>) =>
  buildDay({
    key: THU,
    zone: ZONE,
    now: NOW,
    workSchedule: {
      thursday: { enabled: true, type: "work", start: "10:00", end: "18:00" },
    },
    services,
    sittings: [],
    busy: [],
    offers,
    own: true,
    horizon: "2027-03-01",
  });

function mount(
  waitlist: WaitlistRow[] = [],
  offers: ReturnType<typeof readOffers> = [],
  handlers: { onOffered?: () => void } = {}
) {
  const location = memoryLocation({ path: "/calendar" });
  return render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <div className="tf-root">
        <FillSheet
          open
          onClose={() => {}}
          day={day(offers)}
          dayKey={THU}
          zone={ZONE}
          now={NOW}
          services={services}
          tier="free"
          depositPct={25}
          offers={offers}
          waitlist={waitlist}
          sittings={[]}
          onBook={() => {}}
          onOffered={handlers.onOffered ?? (() => {})}
          onConflict={() => {}}
        />
      </div>
    </Router>
  );
}

/** A slot offer row as waitlist.list sends it to the artist. */
const slotRow = (over: Partial<WaitlistRow> = {}): WaitlistRow => ({
  id: 7,
  conversationId: 107,
  name: "12 people",
  status: "offered",
  source: "slot_offer",
  offerGroupId: "slot-1",
  startsAt: new Date(at(10)).toISOString(),
  durationMinutes: 240,
  estimateCents: 64000,
  depositCents: 16000,
  expiresAt: new Date(at(9)).toISOString(),
  expired: false,
  slot: {
    count: 12,
    paying: 0,
    listEstimateCents: 80000,
    discountCents: 16000,
  },
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  m.offerSlot.mockReset();
  m.withdraw.mockReset();
  m.refetch.mockReset();
  m.audience = [];
  m.reach = { count: 12, max: 50 };
});
afterEach(() => {
  act(() => {
    resetHeld();
    resetToasts();
  });
  vi.useRealTimers();
});

describe("posting a last-minute time", () => {
  it("is a way of its own, after the usual ones, and sends nothing until the slide", async () => {
    mount();
    await act(async () => {});
    // the first way is the one it always was
    expect(screen.getByRole("button", { name: "New booking" })).toBeTruthy();
    // apart from the usual ways, and not counted among them
    expect(screen.getByText(/free\. One way to fill it\./)).toBeTruthy();
    expect(m.audience).toEqual([]);
    fireEvent.click(
      screen.getByRole("button", { name: "Or post it at a last-minute price" })
    );
    expect(m.audience[0]).toEqual({ hasUpcoming: false });
    expect(screen.getByText(/Goes to 12 people/)).toBeTruthy();
    expect(m.offerSlot).not.toHaveBeenCalled();
    // the price bar keeps its name for screen readers; the line under it says it on screen
    const bar = screen.getByRole("slider", { name: "Last-minute price" });
    expect(bar.closest(".tf-fill")?.textContent).not.toContain(
      "Last-minute price"
    );
  });

  it("posts at the reduced price to people with nothing booked, with the count shown", async () => {
    m.offerSlot.mockResolvedValue({ offerGroupId: "slot-1", count: 12 });
    const onOffered = vi.fn();
    mount([], [], { onOffered });
    await act(async () => {});
    fireEvent.click(
      screen.getByRole("button", { name: "Or post it at a last-minute price" })
    );
    const slide = screen.getByRole("button", {
      name: /Slide to post to 12 people/,
    });
    await act(async () => {
      fireEvent.keyDown(slide, { key: "Enter" });
    });
    expect(m.offerSlot).not.toHaveBeenCalled();
    await act(async () => {
      flushHeld();
    });
    expect(m.offerSlot).toHaveBeenCalledWith(
      expect.objectContaining({
        startsAt: new Date(at(10)).toISOString(),
        durationMinutes: 240,
        serviceName: "Half day",
        listEstimateCents: 80000,
        estimateCents: 64000,
        depositCents: 16000,
        audience: { hasUpcoming: false },
        expectedCount: 12,
        timeZone: ZONE,
      })
    );
    expect(onOffered).toHaveBeenCalled();
  });

  it("asks everyone only when the artist chooses it, and stops above the cap", async () => {
    mount();
    await act(async () => {});
    fireEvent.click(
      screen.getByRole("button", { name: "Or post it at a last-minute price" })
    );
    m.reach = { count: 80, max: 50 };
    fireEvent.click(screen.getByText("All your clients"));
    expect(m.audience[m.audience.length - 1]).toEqual({});
    expect(screen.getByText(/80 people match/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Slide to post to 80 people/ })
    ).toBeDisabled();
  });

  it("cannot be posted to no one", async () => {
    m.reach = { count: 0, max: 50 };
    mount();
    await act(async () => {});
    fireEvent.click(
      screen.getByRole("button", { name: "Or post it at a last-minute price" })
    );
    expect(screen.getByText(/No one matches yet/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^No one to post it to/ })
    ).toBeDisabled();
  });
});

describe("the practice preview", () => {
  it("offers the last-minute price too: the practice preview answers its audience and posting", async () => {
    const location = memoryLocation({ path: "/calendar" });
    render(
      <PracticeContext.Provider value={{ exit: () => {}, simulate: () => {} }}>
        <Router hook={location.hook} searchHook={location.searchHook}>
          <div className="tf-root">
            <FillSheet
              open
              onClose={() => {}}
              day={day()}
              dayKey={THU}
              zone={ZONE}
              now={NOW}
              services={services}
              tier="free"
              depositPct={25}
              offers={[]}
              waitlist={[]}
              sittings={[]}
              onBook={() => {}}
              onOffered={() => {}}
              onConflict={() => {}}
            />
          </div>
        </Router>
      </PracticeContext.Provider>
    );
    await act(async () => {});
    expect(screen.getByRole("button", { name: "New booking" })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Or post it at a last-minute price" })
    );
    expect(m.audience).toEqual([{ hasUpcoming: false }]);
  });
});

describe("a last-minute time already posted", () => {
  it("shows the count and the discount, and is taken back for everyone at once", async () => {
    m.withdraw.mockResolvedValue({ withdrawn: [7], stillPaying: 0 });
    const offers = readOffers([slotRow()], NOW);
    mount([slotRow()], offers);
    await act(async () => {});
    expect(screen.getByText("Last-minute, sent to 12 people")).toBeTruthy();
    expect(screen.getByText(/A\$160\.00 off the usual price/)).toBeTruthy();
    // the discount is named once on the card
    expect(screen.queryByText(/off the usual price\. A\$160 off/)).toBeNull();
    // it is not someone on the waitlist
    expect(screen.queryByRole("radio", { name: /12 people/ })).toBeNull();
    const group = screen.getByRole("group", { name: "Take the time back" });
    await act(async () => {
      fireEvent.click(within(group).getByRole("button"));
    });
    await act(async () => {
      flushHeld();
    });
    expect(m.withdraw).toHaveBeenCalledWith({ offerGroupId: "slot-1" });
  });
});

describe("slot offers on the river", () => {
  it("draws one row per slot, apart from waitlist offers at the same time", () => {
    const offers = readOffers(
      [
        slotRow(),
        {
          id: 1,
          conversationId: 101,
          name: "Ana Lee",
          status: "offered",
          startsAt: new Date(at(10)).toISOString(),
          durationMinutes: 240,
          expiresAt: new Date(at(9)).toISOString(),
          expired: false,
        },
      ],
      NOW
    );
    expect(offers.map(o => o.key)).toEqual(["offer:" + at(10), "slot:slot-1"]);
    const words = offerWords(offers[1], ZONE, NOW);
    expect(words.title).toBe("Last-minute, sent to 12 people");
    expect(words.sub).toMatch(/^A\$160 off\. Open until/);
  });

  it("names the person paying once someone accepts", () => {
    const [o] = readOffers(
      [
        slotRow({
          name: "Ben Ito",
          status: "accepted",
          planStatus: "pending",
          sessionPlanId: 9,
          slot: {
            count: 3,
            paying: 1,
            listEstimateCents: 80000,
            discountCents: 16000,
          },
        }),
      ],
      NOW
    );
    expect(offerWords(o, ZONE, NOW)).toEqual({
      title: "Ben said yes",
      sub: "A$160 off. Waiting for the deposit",
      open: "Waiting for a reply",
    });
    expect(o.people[0].planId).toBe(9);
  });
});

describe("pricing a last-minute time", () => {
  it("never goes below half the usual price", () => {
    expect(lastMinuteFloor(80000)).toBe(40000);
    expect(lastMinuteFloor(150)).toBe(100);
  });
  it("offers each priced service that fits, and the stretch itself", () => {
    expect(fillOptions(services, 480).map(o => o.id)).toEqual(["s0", "gap"]);
    expect(fillOptions(services, 120).map(o => o.id)).toEqual(["gap"]);
  });
});
