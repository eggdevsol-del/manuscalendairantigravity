import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// An artist's last-minute slot offers come back from waitlist.list as one row per group ("12 people").
// They are a posted time, shown on the calendar, so the artist's waitlist lists only people who joined.
const m = vi.hoisted(() => ({
  role: "artist",
  zone: "Australia/Brisbane",
  rows: [] as unknown[],
  offer: vi.fn(),
  leave: vi.fn(),
  takeBack: vi.fn(),
  mutation: () => ({ mutate: () => {}, isPending: false, error: null }),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u", role: m.role } }),
}));
vi.mock("wouter", async original => ({
  ...(await original<typeof import("wouter")>()),
  useSearch: () => "",
  useLocation: () => ["/waitlist", () => {}],
}));
vi.mock("@/components/ui/overlays/sheet-shell", () => ({
  SheetShell: ({ isOpen, children }: any) =>
    isOpen ? <div role="dialog">{children}</div> : null,
}));
vi.mock("./Checkout", () => ({ SessionPlanCheckoutSheet: () => null }));
vi.mock("../components/OutsideHoursConfirm", () => ({
  OutsideHoursConfirm: () => null,
  useOutsideHours: () => ({
    refuse: () => false,
    reset: () => {},
    pending: [],
    confirmed: undefined,
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ waitlist: { list: { invalidate: vi.fn() } } }),
    useContext: () => ({ waitlist: { list: { invalidate: vi.fn() } } }),
    artistSettings: {
      get: { useQuery: () => ({ data: { timeZone: m.zone } }) },
    },
    conversations: {
      list: {
        useQuery: (_input: unknown, options?: { enabled?: boolean }) => ({
          data:
            options?.enabled === false
              ? undefined
              : [{ id: 11, artistTimeZone: m.zone }],
        }),
      },
    },
    waitlist: {
      list: {
        useQuery: () => ({
          data: m.rows,
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        }),
      },
      offer: {
        useMutation: () => ({
          mutate: m.offer,
          reset: () => {},
          isPending: false,
          error: null,
        }),
      },
      accept: { useMutation: m.mutation },
      leave: {
        useMutation: () => ({
          mutate: m.leave,
          reset: () => {},
          isPending: false,
          error: null,
        }),
      },
      withdrawOffer: {
        useMutation: () => ({
          mutate: m.takeBack,
          reset: () => {},
          isPending: false,
          error: null,
        }),
      },
    },
  },
}));

import Waitlist from "./Waitlist";

const row = (over: Record<string, unknown>) => ({
  id: 1,
  conversationId: 11,
  note: "",
  status: "waiting",
  startsAt: null,
  durationMinutes: null,
  estimateCents: null,
  depositCents: null,
  expiresAt: null,
  sessionPlanId: null,
  planStatus: null,
  createdAt: "2099-01-01T00:00:00.000Z",
  serviceName: null,
  durationHint: null,
  source: "waitlist",
  listEstimateCents: null,
  movedAppointmentId: null,
  name: "Ana Lee",
  avatar: null,
  expired: false,
  ...over,
});

beforeEach(() => {
  m.role = "artist";
  m.rows = [
    row({ id: 1, name: "Ana Lee" }),
    row({
      id: 2,
      name: "12 people",
      status: "offered",
      source: "slot_offer",
      startsAt: "2099-01-02 00:00:00",
      expiresAt: "2099-01-01 12:00:00",
    }),
  ];
});

describe("the artist's waitlist and last-minute slot offers", () => {
  it("lists the people who joined, never a slot offer group", () => {
    render(<Waitlist />);
    expect(screen.getByRole("heading", { name: "Ana Lee" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "12 people" })).toBeNull();
    expect(
      screen.getByRole("img", { name: "1 ready to come in sooner" })
    ).toBeTruthy();
  });

  it("says no one has joined when the only rows are slot offers", () => {
    m.rows = (m.rows as { source: string }[]).filter(
      r => r.source === "slot_offer"
    );
    render(<Waitlist />);
    expect(screen.getByText(/No one has joined yet/)).toBeTruthy();
  });
});

describe("taking an offer back, or taking someone off the list", () => {
  beforeEach(() => {
    m.leave.mockReset();
    m.takeBack.mockReset();
    m.rows = [
      row({
        id: 5,
        status: "offered",
        startsAt: "2099-01-02 00:00:00",
        expiresAt: "2099-01-01 12:00:00",
      }),
    ];
  });
  const press = (name: string, n = 0) =>
    fireEvent.click(screen.getAllByRole("button", { name })[n]);

  it("takes the offer back and keeps their place", () => {
    render(<Waitlist />);
    press("Take the offer back");
    expect(screen.getByRole("dialog").textContent).toContain(
      "Ana keeps their place on your waitlist"
    );
    press("Take it back");
    expect(m.takeBack).toHaveBeenCalledWith({ id: 5 });
    expect(m.leave).not.toHaveBeenCalled();
  });

  it("says someone removed loses their place and is not told", () => {
    render(<Waitlist />);
    press("Remove from waitlist");
    const words = screen.getByRole("dialog").textContent;
    expect(words).toContain(
      "Ana loses their place, and the offer you sent closes."
    );
    expect(words).toContain("They are not told");
    press("Remove from waitlist", 1);
    expect(m.leave).toHaveBeenCalledWith({ id: 5 });
    expect(m.takeBack).not.toHaveBeenCalled();
  });

  it("has no offer to take back from someone waiting, or once it has closed", () => {
    m.rows = [row({ id: 6 })];
    const { unmount } = render(<Waitlist />);
    expect(screen.queryByText("Take the offer back")).toBeNull();
    unmount();
    m.rows = [
      row({
        id: 6,
        status: "offered",
        startsAt: "2099-01-02 00:00:00",
        expired: true,
      }),
    ];
    render(<Waitlist />);
    expect(screen.queryByText("Take the offer back")).toBeNull();
    expect(screen.getByText("Remove from waitlist")).toBeTruthy();
  });

  it("offers a client only the way to leave", () => {
    m.role = "client";
    render(<Waitlist />);
    expect(screen.queryByText("Take the offer back")).toBeNull();
    expect(screen.getByText("Turn off earlier-time offers")).toBeTruthy();
  });

  it("sends a client with none to My booking, where Earlier time is", () => {
    m.role = "client";
    m.rows = [];
    render(<Waitlist />);
    expect(screen.getByText("Earlier-time offers")).toBeTruthy();
    expect(
      screen.getByText("Open My booking and turn on Earlier time.")
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Open My booking" }).getAttribute("href")
    ).toBe("/home");
  });
});

// 10 am on Saturday 9 January in Sydney, daylight saving time
const JANUARY = "2027-01-08 23:00:00";
describe("offered times are on the artist's clock", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 20));
    m.offer.mockReset();
  });
  afterEach(() => vi.useRealTimers());
  const offered = () =>
    row({ status: "offered", startsAt: JANUARY, expiresAt: JANUARY });

  it.each([
    ["Australia/Sydney", /9 Jan.*10:00 am/, "Times are in Sydney time."],
    ["Australia/Perth", /9 Jan.*7:00 am/, "Times are in Perth time."],
    ["Pacific/Auckland", /9 Jan.*12:00 pm/, "Times are in Auckland time."],
  ])("shows a client the offer in %s and names it", (zone, words, note) => {
    m.role = "client";
    m.zone = zone;
    m.rows = [offered()];
    render(<Waitlist />);
    expect(document.body.textContent).toMatch(words);
    if (Intl.DateTimeFormat().resolvedOptions().timeZone === zone)
      expect(screen.queryByText(note)).toBeNull();
    else expect(screen.getByText(note)).toBeTruthy();
  });

  it("sends the time an artist types as that time in their saved zone", () => {
    m.zone = "Australia/Sydney";
    m.rows = [row({})];
    render(<Waitlist />);
    fireEvent.click(screen.getByRole("button", { name: /offer/i }));
    fireEvent.change(document.querySelector('input[type="datetime-local"]')!, {
      target: { value: "2027-01-09T10:00" },
    });
    expect(screen.getByText("Sydney time")).toBeTruthy();
    const form = document.querySelector("form")!;
    for (const input of form.querySelectorAll<HTMLInputElement>("input"))
      if (!input.value) fireEvent.change(input, { target: { value: "100" } });
    fireEvent.submit(form);
    expect(m.offer).toHaveBeenCalledWith(
      expect.objectContaining({ startsAt: "2027-01-08T23:00:00.000Z" })
    );
  });

  it("says a five-digit year can't be read, stays open and sends nothing", () => {
    m.zone = "Australia/Sydney";
    m.rows = [row({})];
    render(<Waitlist />);
    fireEvent.click(screen.getByRole("button", { name: /offer/i }));
    const when = document.querySelector<HTMLInputElement>(
      'input[type="datetime-local"]'
    )!;
    expect(when.max).toBe("9999-12-31T23:59");
    fireEvent.change(when, { target: { value: "12027-01-09T10:00" } });
    expect(when.value).toBe("12027-01-09T10:00");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "use four digits for the year"
    );
    fireEvent.submit(document.querySelector("form")!);
    expect(m.offer).not.toHaveBeenCalled();
    fireEvent.change(when, { target: { value: "2027-01-09T10:00" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
