import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  offer: vi.fn(),
  offerMany: vi.fn(),
  withdraw: vi.fn(),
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
      getLeads: { useQuery: () => ({ data: { leads: [] }, error: null }) },
    },
    consultations: {
      list: { useQuery: () => ({ data: [], error: null }) },
    },
    waitlist: {
      offer: { useMutation: () => ({ mutateAsync: m.offer }) },
      offerMany: { useMutation: () => ({ mutateAsync: m.offerMany }) },
      withdrawOffer: { useMutation: () => ({ mutateAsync: m.withdraw }) },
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

import { FillSheet, peopleWords, takeBackOf } from "./FillSheet";
import { buildDay, readOffers, type WaitlistRow } from "./riverDays";
import * as scheduling from "../scheduling";
import { flushHeld, resetHeld } from "../useConfirmed";
import { resetToasts } from "../Toast";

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
const waiting = (id: number, name: string): WaitlistRow => ({
  id,
  conversationId: 100 + id,
  name,
  status: "waiting",
});

function mount(
  waitlist: WaitlistRow[],
  offers: ReturnType<typeof readOffers> = [],
  handlers: { onOffered?: () => void; onConflict?: () => void } = {}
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
          onConflict={handlers.onConflict ?? (() => {})}
        />
      </div>
    </Router>
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const fn of Object.values(m)) fn.mockReset();
});
afterEach(() => {
  act(() => {
    resetHeld();
    resetToasts();
  });
  vi.useRealTimers();
});

describe("offering one time to several people", () => {
  const three = [
    waiting(1, "Ana Lee"),
    waiting(2, "Ben Ito"),
    waiting(3, "Cy Hart"),
  ];

  it("keeps one person at a time until the artist asks for several", async () => {
    mount(three);
    await act(async () => {});
    expect(
      screen.getByRole("radiogroup", { name: "Who to offer it to" })
    ).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    const toggle = screen.getByRole("button", {
      name: "Offer to several people",
    });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(
      screen.getByRole("group", { name: "Who to offer it to, up to 20" })
    ).toBeTruthy();
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    expect(
      screen.getByRole("button", { name: "Offer to one person" })
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("sends one offer to everyone ticked, as one group", async () => {
    m.offerMany.mockResolvedValue({
      offerGroupId: "g1",
      offered: [1, 3],
      skipped: [],
    });
    const onOffered = vi.fn();
    mount(three, [], { onOffered });
    await act(async () => {});
    fireEvent.click(
      screen.getByRole("button", { name: "Offer to several people" })
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /Ana Lee/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Cy Hart/ }));
    expect(screen.getByRole("checkbox", { name: /Ana Lee/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    const slide = screen.getByRole("button", {
      name: /Slide to offer to Ana and Cy/,
    });
    await act(async () => {
      fireEvent.keyDown(slide, { key: "Enter" });
    });
    // held for Undo; nothing sent yet
    expect(m.offerMany).not.toHaveBeenCalled();
    expect(screen.getByText("Offering it to Ana and Cy")).toBeTruthy();
    await act(async () => {
      flushHeld();
    });
    expect(m.offer).not.toHaveBeenCalled();
    expect(m.offerMany).toHaveBeenCalledWith(
      expect.objectContaining({
        ids: [1, 3],
        startsAt: new Date(at(10)).toISOString(),
        durationMinutes: 240,
        estimateCents: 80000,
        depositCents: 20000,
        timeZone: ZONE,
      })
    );
    expect(onOffered).toHaveBeenCalled();
  });

  it("still sends a single offer for one person, as before", async () => {
    m.offer.mockResolvedValue({ offered: true, offerGroupId: "g1" });
    mount(three);
    await act(async () => {});
    fireEvent.click(screen.getByRole("radio", { name: /Ben Ito/ }));
    await act(async () => {
      fireEvent.keyDown(
        screen.getByRole("button", { name: /Slide to offer to Ben/ }),
        { key: "Enter" }
      );
    });
    await act(async () => {
      flushHeld();
    });
    expect(m.offerMany).not.toHaveBeenCalled();
    expect(m.offer).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }));
  });

  it("says when some people could not be sent it", async () => {
    m.offerMany.mockResolvedValue({
      offerGroupId: "g1",
      offered: [1],
      skipped: [{ id: 2, reason: "live_offer" }],
    });
    mount(three);
    await act(async () => {});
    fireEvent.click(
      screen.getByRole("button", { name: "Offer to several people" })
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /Ana Lee/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Ben Ito/ }));
    await act(async () => {
      fireEvent.keyDown(
        screen.getByRole("button", { name: /Slide to offer to Ana and Ben/ }),
        { key: "Enter" }
      );
    });
    await act(async () => {
      flushHeld();
    });
    expect(
      await screen.findByText(
        "One person could not be sent it: they already have an offer open or have left your waitlist."
      )
    ).toBeTruthy();
  });

  it("names up to three people, then counts them", () => {
    expect(peopleWords(["Ana"])).toBe("Ana");
    expect(peopleWords(["Ana", "Ben"])).toBe("Ana and Ben");
    expect(peopleWords(["Ana", "Ben", "Cy"])).toBe("Ana, Ben and Cy");
    expect(peopleWords(["Ana", "Ben", "Cy", "Dee"])).toBe("4 people");
  });
});

describe("taking an offer back", () => {
  const offered = (id: number, name: string, group: string | null) => ({
    id,
    conversationId: 100 + id,
    name,
    status: "offered",
    startsAt: new Date(at(10)).toISOString(),
    durationMinutes: 240,
    expiresAt: new Date(at(9)).toISOString(),
    expired: false,
    offerGroupId: group,
  });

  it("shows the group with its count and takes it back from everyone in one call", async () => {
    const rows = [
      offered(1, "Ana Lee", "g1"),
      offered(2, "Ben Ito", "g1"),
      offered(3, "Cy Hart", "g1"),
    ];
    m.withdraw.mockResolvedValue({ withdrawn: [1, 2, 3], stillPaying: 0 });
    const onOffered = vi.fn();
    const onConflict = vi.fn();
    // Dee waits too, so the offer card for the rest of the day is open beside it
    mount([...rows, waiting(4, "Dee Moss")], readOffers(rows, NOW), {
      onOffered,
      onConflict,
    });
    await act(async () => {});
    expect(screen.getByText("Offered to Ana, Ben and Cy")).toBeTruthy();
    expect(
      screen.getByText(
        "Sent to 3 people. The first deposit books it; the others stay on your waitlist."
      )
    ).toBeTruthy();
    const group = screen.getByRole("group", { name: "Take the offer back" });
    expect(
      within(group).getByRole("button", {
        name: "Take the offer back from Ben",
      })
    ).toBeTruthy();
    fireEvent.click(
      within(group).getByRole("button", {
        name: "Take the offer back from all 3 people",
      })
    );
    expect(m.withdraw).not.toHaveBeenCalled();
    await act(async () => {
      flushHeld();
    });
    expect(m.withdraw).toHaveBeenCalledTimes(1);
    expect(m.withdraw).toHaveBeenCalledWith({ offerGroupId: "g1" });
    expect(onOffered).toHaveBeenCalled();
    expect(onConflict).toHaveBeenCalled();
    // the server's free times are read again
    expect(m.refetch).toHaveBeenCalled();
  });

  it("takes it back from one person, and never from someone paying", async () => {
    const rows = [
      offered(1, "Ana Lee", "g1"),
      {
        ...offered(2, "Ben Ito", "g1"),
        status: "accepted",
        planStatus: "pending",
        sessionPlanId: 9,
      },
    ];
    m.withdraw.mockResolvedValue({ withdrawn: [1], stillPaying: 0 });
    mount(rows, readOffers(rows, NOW));
    await act(async () => {});
    expect(
      screen.queryByRole("button", { name: "Take the offer back from Ben" })
    ).toBeNull();
    // the server keeps the time for him while he pays
    expect(screen.getByText(/^Held for Ben while they pay\./)).toBeTruthy();
    expect(screen.queryByText(/stays open/)).toBeNull();
    expect(screen.queryByRole("button", { name: /from all/ })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Take the offer back from Ana" })
    );
    await act(async () => {
      flushHeld();
    });
    expect(m.withdraw).toHaveBeenCalledWith({ id: 1 });
  });

  it("takes back a single offer", async () => {
    const rows = [offered(1, "Ana Lee", "g1")];
    m.withdraw.mockResolvedValue({ withdrawn: [1], stillPaying: 0 });
    mount(rows, readOffers(rows, NOW));
    await act(async () => {});
    fireEvent.click(
      screen.getByRole("button", { name: "Take the offer back from Ana" })
    );
    await act(async () => {
      flushHeld();
    });
    expect(m.withdraw).toHaveBeenCalledWith({ id: 1 });
  });

  it("shows the server's refusal when the person has started paying meanwhile", async () => {
    const rows = [offered(1, "Ana Lee", "g1")];
    m.withdraw.mockRejectedValue({
      message:
        "They have started paying; withdraw the quote in the thread instead.",
    });
    mount(rows, readOffers(rows, NOW));
    await act(async () => {});
    fireEvent.click(
      screen.getByRole("button", { name: "Take the offer back from Ana" })
    );
    await act(async () => {
      flushHeld();
    });
    expect(
      await screen.findByText(
        "They have started paying; withdraw the quote in the thread instead."
      )
    ).toBeTruthy();
  });

  it("takes back older single offers for the same time one by one", () => {
    const rows = [offered(1, "Ana Lee", null), offered(2, "Ben Ito", "g2")];
    expect(
      takeBackOf(
        [
          { id: 1, first: "Ana" },
          { id: 2, first: "Ben" },
        ],
        rows
      )
    ).toEqual({ ids: [1, 2], firsts: ["Ana", "Ben"] });
  });
});
