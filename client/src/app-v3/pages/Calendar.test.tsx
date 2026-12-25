import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { savedKeys } from "../design/calendarDays";
import { flushHeld } from "../flow";
import { resetHeld } from "../flow/useConfirmed";

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const m = vi.hoisted(() => ({
  go: vi.fn(),
  search: "",
  appointments: [] as any[],
  waitlist: [] as any[],
  board: [] as any[],
  saved: {} as Record<string, string>,
  offer: vi.fn(),
  calendarInputs: [] as any[],
  waitlistError: null as Error | null,
  waitlistRefetch: vi.fn(),
  openSitting: vi.fn(),
  openQuote: vi.fn(),
  host: true,
}));
// the Sitting sheet is its own lane: stub its door and host, keeping the real host line-up
vi.mock("../flow/sitting", async () => {
  const React = await import("react");
  const store = await import("../flow/sitting/sittingStore");
  return {
    openSitting: m.openSitting,
    SittingSheetHost: () => {
      React.useEffect(() => {
        if (!m.host) return;
        const id = store.joinHosts();
        return () => store.leaveHosts(id);
      }, []);
      return null;
    },
  };
});
vi.mock("../data/useSavedDays", () => ({
  useSavedDays: () => ({
    days: m.saved,
    get: (keys: string[]) => keys.map(k => m.saved[k]).find(Boolean) ?? null,
    save: async (keys: string[], day: string) => {
      for (const k of keys) m.saved[k] = day;
    },
    forget: async () => {},
  }),
}));
vi.mock("wouter", async original => ({
  ...(await original<typeof import("wouter")>()),
  useLocation: () => ["/calendar", m.go],
  useSearch: () => m.search,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist", role: "artist" } }),
}));
vi.mock("@/components/ui/overlays/sheet-shell", () => ({
  SheetShell: ({ isOpen, title, children }: any) =>
    isOpen ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
}));
vi.mock("../flow/quote", () => ({ openQuote: m.openQuote }));
vi.mock("./SessionActions", () => ({ SessionActions: () => null }));
vi.mock("@/lib/trpc", () => {
  const query = (data: () => unknown) => ({
    useQuery: () => ({
      data: data(),
      error: null,
      isLoading: false,
      refetch: vi.fn(async () => ({})),
    }),
  });
  const calendar = (input: any, opts: any) => ({ input, opts });
  return {
    trpc: {
      studios: {
        getCurrentStudio: query(() => null),
        getStudioMembers: query(() => []),
      },
      artistSettings: {
        get: query(() => ({
          timeZone: ZONE,
          subscriptionTier: "basic",
          workSchedule: JSON.stringify([
            { day: "Wednesday", enabled: true, start: "10:00", end: "18:00" },
            {
              day: "Thursday",
              enabled: true,
              start: "10:00",
              end: "18:00",
              breaks: [{ start: "13:00", end: "13:30" }],
            },
          ]),
          services: JSON.stringify([
            { name: "Day session", duration: 480, price: 1600 },
          ]),
        })),
      },
      waitlist: {
        list: {
          useQuery: () => ({
            data: m.waitlistError ? undefined : m.waitlist,
            error: m.waitlistError,
            isLoading: false,
            refetch: m.waitlistRefetch,
          }),
        },
        offer: {
          useMutation: () => ({ mutateAsync: m.offer, isPending: false }),
        },
        offerMany: {
          useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
        },
        withdrawOffer: {
          useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
        },
      },
      funnel: {
        getLeads: query(() => ({
          leads: [
            {
              id: 3,
              clientId: "sam",
              conversationId: 9,
              clientName: "Sam Rivers",
              projectType: "fine-line",
              budgetLabel: "$800–$1,200",
            },
          ],
        })),
      },
      consultations: { list: query(() => []) },
      projects: { summary: query(() => undefined) },
      billing: { subscriptionStatus: query(() => ({ tier: "free" })) },
      useQueries: (build: any) =>
        build({
          appointments: {
            getArtistCalendar: calendar,
            getStudioCalendar: calendar,
            freeSlots: (input: any, opts: any) => ({
              input,
              opts,
              kind: "free",
            }),
          },
          sessionPlans: {
            artistBoard: (input: any, opts: any) => ({
              input,
              opts,
              kind: "board",
            }),
          },
        }).map(({ input, opts, kind }: any) => {
          // quotes waiting for a deposit and held move requests: none in these tests
          if (kind)
            return {
              data:
                opts?.enabled === false
                  ? undefined
                  : kind === "board"
                    ? { items: m.board }
                    : { timeZone: ZONE, slots: [], busy: [] },
              dataUpdatedAt: 1,
              isLoading: false,
              error: null,
              refetch: vi.fn(),
            };
          if (opts?.enabled !== false) m.calendarInputs.push(input);
          return {
            data:
              opts?.enabled === false
                ? undefined
                : m.appointments.filter(
                    a =>
                      new Date(a.startTime) >= input.startDate &&
                      new Date(a.startTime) < input.endDate
                  ),
            dataUpdatedAt: m.appointments.length,
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          };
        }),
    },
  };
});
import { SittingSheetHost } from "../flow/sitting";
import CalendarScreen from "./Calendar";

// the artist routes mount the one Sitting sheet host beside every page
const Calendar = () => (
  <>
    <SittingSheetHost />
    <CalendarScreen />
  </>
);

const at = (d: number, h: number, min = 0) => new Date(2026, 10, d, h, min);
const iso = (d: number, h: number, min = 0) => at(d, h, min).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at(4, 9));
  m.board = [];
  m.saved = {};
  m.search = "";
  m.go.mockReset();
  m.offer.mockReset().mockResolvedValue({ offered: true });
  m.calendarInputs = [];
  m.waitlistError = null;
  m.waitlistRefetch.mockReset();
  m.openSitting.mockReset();
  m.openQuote.mockReset();
  m.host = true;
  m.waitlist = [
    {
      id: 21,
      conversationId: 31,
      name: "Olivia Park",
      note: "Any weekday",
      status: "waiting",
    },
    { id: 22, conversationId: 4, name: "Alex Moreno", status: "waiting" },
  ];
  m.appointments = [
    {
      id: 1,
      artistId: "artist",
      clientName: "Alex Moreno",
      projectName: "Botanical sleeve",
      sessionIndex: 2,
      sessionTotal: 3,
      startTime: iso(4, 10),
      endTime: iso(4, 13),
      status: "confirmed",
      depositPaid: true,
      totalExpectedAmountCents: 60000,
      totalPaidAmountCents: 15000,
      conversationId: 4,
    },
  ];
});
afterEach(() => {
  resetHeld();
  vi.useRealTimers();
});

const day = (label: string) => screen.getByRole("group", { name: label });

describe("the calendar river", () => {
  it("lays each day out in time order: sittings by length, free time with its worth, thin rows", () => {
    render(<Calendar />);
    const today = day("Wednesday 4 November");
    expect(within(today).getByText("Today")).toBeTruthy();
    const alex = within(today).getByRole("button", { name: /Alex Moreno/ });
    expect(alex.textContent).toContain("2 of 3, 10:00 am to 1:00 pm");
    expect(alex.style.getPropertyValue("--h")).toBe("120px");
    // the rest of the day is free, at the first service's rate: 5 h at A$200 an hour
    expect(
      within(today).getByRole("button", {
        name: /Fill Wed 4 Nov, 1:00 pm to 6:00 pm\. A\$1,000 open, 5 h free/,
      })
    ).toBeTruthy();
    expect(within(today).getByText("A$600")).toBeTruthy();
    // an empty working day is one free block, its break inside it: 7 h 30 m at A$200 an hour
    const thursday = day("Thursday 5 November");
    expect(
      within(thursday).getByRole("button", {
        name: /A\$1,500 open, 7 h 30 m free/,
      })
    ).toBeTruthy();
    // days off and past days with nothing on are thin rows
    expect(
      screen.getByRole("group", { name: "Tuesday 3 November, Day off" })
    ).toBeTruthy();
    expect(
      screen.getByRole("group", {
        name: "Wednesday 28 October, Nothing booked",
      })
    ).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "November"
    );
  });

  it("shows the break where it falls, and an open waitlist offer as its own row", () => {
    m.appointments.push({
      id: 2,
      artistId: "artist",
      clientName: "Kenji Mori",
      startTime: iso(5, 10),
      endTime: iso(5, 12),
      status: "confirmed",
      totalExpectedAmountCents: 40000,
    });
    m.waitlist.push({
      id: 23,
      conversationId: 33,
      name: "Ben Hughes",
      status: "offered",
      startsAt: iso(5, 14),
      durationMinutes: 120,
      expiresAt: iso(5, 13),
      expired: false,
    });
    render(<Calendar />);
    const thursday = day("Thursday 5 November");
    const pieces = [...thursday.querySelectorAll(".tf-cal-day-body > *")].map(
      el => el.textContent?.replace(/\s+/g, " ").trim()
    );
    expect(pieces).toEqual([
      expect.stringContaining("Kenji"),
      "1 h free, A$200",
      "Break",
      expect.stringContaining("30 m free"),
      expect.stringContaining("Offered to Ben"),
      expect.stringContaining("2 h free"),
    ]);
  });

  it("leaves a day free under a quote that holds nothing, and blocks it under one that does", () => {
    const quote = {
      planId: 4,
      conversationId: 9,
      clientName: "Olivia Hart",
      sessionIndex: 1,
      startsAt: iso(5, 14),
      durationMinutes: 120,
      status: "pending",
      expiresAt: null,
      holdsTime: false,
      bookNow: false,
    };
    m.board = [quote];
    const { unmount } = render(<Calendar />);
    let thursday = day("Thursday 5 November");
    expect(
      within(thursday).getByText("Quoted to Olivia, 2:00 to 4:00 pm, not held")
    ).toBeTruthy();
    expect(
      within(thursday).getByRole("button", { name: /7 h 30 m free/ })
    ).toBeTruthy();
    unmount();
    m.board = [{ ...quote, expiresAt: iso(5, 9), holdsTime: true }];
    render(<Calendar />);
    thursday = day("Thursday 5 November");
    expect(thursday.textContent).toContain("Olivia’s quote");
    expect(thursday.textContent).toContain("held until");
    expect(
      within(thursday).queryByRole("button", { name: /7 h 30 m free/ })
    ).toBeNull();
  });

  it("opens a sitting in the Sitting sheet, with what the calendar already holds", () => {
    render(<Calendar />);
    fireEvent.click(screen.getByRole("button", { name: /Alex Moreno/ }));
    expect(m.openSitting).toHaveBeenCalledTimes(1);
    expect(m.openSitting).toHaveBeenCalledWith({
      appointmentId: 1,
      conversationId: 4,
      row: expect.objectContaining({ id: 1, clientName: "Alex Moreno" }),
      onFill: expect.any(Function),
    });
    expect(screen.queryByRole("dialog", { name: "Booking" })).toBeNull();
  });

  it("fills a cancelled sitting's time here, from the Sitting sheet", () => {
    render(<Calendar />);
    fireEvent.click(screen.getByRole("button", { name: /Alex Moreno/ }));
    const { onFill } = m.openSitting.mock.calls[0][0];
    act(() => onFill(at(5, 10).getTime(), "2026-11-05"));
    expect(screen.getByRole("dialog", { name: "Fill Thu 5 Nov" })).toBeTruthy();
  });

  it("keeps the booking inspector when no Sitting sheet host is on the page", () => {
    m.host = false;
    // booked in another zone than the artist's saved one: read on the saved one, as the days are
    m.appointments = m.appointments.map(a => ({
      ...a,
      timeZone: "Pacific/Auckland",
    }));
    render(<Calendar />);
    fireEvent.click(screen.getByRole("button", { name: /Alex Moreno/ }));
    expect(m.openSitting).not.toHaveBeenCalled();
    const start = new Date(m.appointments.find(a => a.id === 1).startTime);
    expect(screen.getByRole("dialog", { name: "Booking" })).toHaveTextContent(
      `${String(start.getHours()).padStart(2, "0")}:00–`
    );
  });

  it("opens on the day a link asks for, and opens the linked booking", () => {
    m.search = "?date=2026-11-04T12:00&appointment=1";
    render(<Calendar />);
    expect(m.openSitting).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: 1 })
    );
    // the queries load four-week chunks around the opening day
    expect(m.calendarInputs[0].endDate - m.calendarInputs[0].startDate).toBe(
      28 * 86400000
    );
  });

  it("counts a month in the caption only once all of it is drawn", () => {
    render(<Calendar />);
    // the river opens three weeks back (14 Oct) and runs well past November: all of it is in
    expect(screen.getByText("2026, A$600 across 1 sitting")).toBeTruthy();
  });

  it("says when the waitlist did not load, rather than calling offered times free", () => {
    m.waitlistError = new Error("Network");
    render(<Calendar />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Your waitlist did not load, so times already offered may show as free."
    );
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(m.waitlistRefetch).toHaveBeenCalledTimes(1);
  });
});

describe("Fill this day", () => {
  const openThursday = () => {
    render(<Calendar />);
    fireEvent.click(
      within(day("Thursday 5 November")).getByRole("button", {
        name: /Fill Thu 5 Nov/,
      })
    );
    return screen.getByRole("dialog", { name: "Fill Thu 5 Nov" });
  };

  it("offers the time to one person on the waitlist, held for Undo, and says who cannot take it", async () => {
    const sheet = openThursday();
    expect(within(sheet).getAllByText("A$1,500").length).toBeGreaterThan(0);
    expect(
      within(sheet).getByText(/7 h 30 m free\. Three ways to fill it\./)
    ).toBeTruthy();
    // Alex is already booked before Thursday, so the offer is not for them
    const alex = within(sheet).getByRole("radio", { name: /Alex Moreno/ });
    expect((alex as HTMLButtonElement).disabled).toBe(true);
    expect(alex.textContent).toContain("Already booked sooner, Wed 4 Nov");
    fireEvent.click(within(sheet).getByRole("radio", { name: /Olivia Park/ }));
    // the 8 h day session is too long for 10:00 to 1:00, so the free time itself is offered at the rate
    expect(within(sheet).getByText("A$150.00")).toBeTruthy();
    fireEvent.keyDown(
      within(sheet).getByRole("button", {
        name: /Slide to offer to Olivia\. Press Enter/,
      }),
      { key: "Enter" }
    );
    expect(m.offer).not.toHaveBeenCalled();
    expect(within(sheet).getByText("Offering it to Olivia")).toBeTruthy();
    await act(async () => flushHeld());
    expect(m.offer).toHaveBeenCalledTimes(1);
    expect(m.offer).toHaveBeenCalledWith({
      id: 21,
      startsAt: at(5, 10).toISOString(),
      durationMinutes: 180,
      estimateCents: 60000,
      depositCents: 15000,
      expiresInHours: 25,
      confirmedOutsideHours: [],
      timeZone: ZONE,
    });
  });

  it("puts the offer back when the server refuses it, and never sends it twice", async () => {
    m.offer.mockRejectedValue(new Error("That time is already booked."));
    const sheet = openThursday();
    fireEvent.click(within(sheet).getByRole("radio", { name: /Olivia Park/ }));
    const slide = within(sheet).getByRole("button", {
      name: /Slide to offer to Olivia\. Press Enter/,
    });
    fireEvent.keyDown(slide, { key: "Enter" });
    fireEvent.keyDown(slide, { key: "Enter" });
    await act(async () => flushHeld());
    await act(async () => flushHeld());
    expect(m.offer).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        within(sheet).getByRole("radiogroup", { name: "Who to offer it to" })
      ).toBeTruthy()
    );
    expect(within(sheet).queryByText("Offering it to Olivia")).toBeNull();
  });

  it("chooses which free time, and offers only what fits it", () => {
    const sheet = openThursday();
    fireEvent.click(within(sheet).getByRole("button", { name: /1:30 pm/ }));
    expect(within(sheet).getByText(/1:30 pm to 6:00 pm\./)).toBeTruthy();
  });

  it("saves the day for a request and opens it, and can book the time directly", async () => {
    const sheet = openThursday();
    fireEvent.click(
      within(sheet).getByRole("button", { name: /quote a request/ })
    );
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Quote Sam for this day" })
    );
    await waitFor(() => expect(m.go).toHaveBeenCalledWith("/lead/3"));
    expect(m.saved[savedKeys(null, 9)[0]]).toBe("2026-11-05");

    fireEvent.click(
      within(sheet).getByRole("button", { name: /book someone yourself/ })
    );
    fireEvent.click(within(sheet).getByRole("button", { name: "New booking" }));
    // the Quote sheet asks who it is for, with this free time already chosen
    expect(m.openQuote).toHaveBeenCalledWith({
      day: "2026-11-05",
      start: at(5, 10).getTime(),
    });
  });

  it("says the waitlist did not load instead of calling it empty, and offers no waitlist way", () => {
    m.waitlistError = new Error("Network");
    const sheet = openThursday();
    expect(within(sheet).queryByText(/No one is on your waitlist/)).toBeNull();
    expect(
      within(sheet).queryByRole("radiogroup", { name: "Who to offer it to" })
    ).toBeNull();
    expect(within(sheet).queryByText(/offer it to someone/)).toBeNull();
    const alert = within(sheet).getByRole("alert");
    expect(alert.textContent).toContain("Your waitlist did not load.");
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(m.waitlistRefetch).toHaveBeenCalledTimes(1);
  });

  it("never offers today's time less than an hour ahead, and counts how long it stays open when sent", async () => {
    // 1:10 pm on Wednesday: Alex is done at 1:00, so 1:30 is free but under an hour away
    vi.setSystemTime(at(4, 13, 10));
    render(<Calendar />);
    fireEvent.click(
      within(day("Wednesday 4 November")).getByRole("button", {
        name: /Fill Wed 4 Nov/,
      })
    );
    const sheet = screen.getByRole("dialog", { name: "Fill Wed 4 Nov" });
    fireEvent.click(within(sheet).getByRole("radio", { name: /Olivia Park/ }));
    expect(within(sheet).getByText(/2:30 pm to/)).toBeTruthy();
    fireEvent.keyDown(
      within(sheet).getByRole("button", {
        name: /Slide to offer to Olivia\. Press Enter/,
      }),
      { key: "Enter" }
    );
    // the send goes out later than the slide: its open hours are counted then
    vi.setSystemTime(at(4, 13, 40));
    await act(async () => flushHeld());
    expect(m.offer).toHaveBeenCalledTimes(1);
    expect(m.offer.mock.calls[0][0]).toMatchObject({
      startsAt: at(4, 14, 30).toISOString(),
      expiresInHours: 1,
    });
  });

  it("opens for the opening day from ?fill=1", () => {
    m.search = "?date=2026-11-05T12:00&fill=1";
    render(<Calendar />);
    expect(screen.getByRole("dialog", { name: "Fill Thu 5 Nov" })).toBeTruthy();
  });
});
