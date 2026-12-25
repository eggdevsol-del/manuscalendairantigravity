import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

type Answer = { data?: unknown; error?: unknown };
const m = vi.hoisted(() => ({
  answers: {} as Record<string, { data?: unknown; error?: unknown }>,
  refetch: {} as Record<string, ReturnType<typeof vi.fn>>,
  inputs: {} as Record<string, unknown>,
  openQuote: vi.fn(),
  openSitting: vi.fn(),
}));
vi.mock("../flow/quote", () => ({ openQuote: m.openQuote }));
vi.mock("../flow/sitting", () => ({ openSitting: m.openSitting }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "me", name: "Jess Hartley", role: "artist" } }),
}));
vi.mock("@/lib/trpc", () => {
  const answer = (key: string) => {
    const a: Answer | undefined = m.answers[key];
    m.refetch[key] ||= vi.fn();
    return {
      data: a?.data,
      error: a?.error ?? null,
      isLoading: !a,
      refetch: m.refetch[key],
    };
  };
  const q = (key: string) => ({
    useQuery: (input?: unknown) => {
      m.inputs[key] = input;
      return answer(key);
    },
  });
  const mutation = () => ({
    useMutation: () => ({
      isPending: false,
      mutate: vi.fn(),
      mutateAsync: vi.fn(),
    }),
  });
  return {
    trpc: {
      appointments: { getArtistCalendar: q("calendar"), update: mutation() },
      artistSettings: { get: q("settings") },
      funnel: { getLeads: q("leads") },
      consultations: { list: q("consultations") },
      conversations: { list: q("conversations"), getClients: q("clients") },
      payouts: { nextPayout: q("payout"), earningsBreakdown: q("earnings") },
      suppliers: { getSuppliers: q("suppliers") },
      reschedules: { list: q("moves") },
      dashboard: {
        requestPayment: mutation(),
        recordManualPayment: mutation(),
      },
      useQueries: (
        build: (t: {
          projects: {
            summary: (input: { conversationId: number }) => string;
          };
        }) => string[]
      ) =>
        build({
          projects: {
            summary: input => `summary:${input.conversationId}`,
          },
        }).map(answer),
      useUtils: () => ({
        appointments: { getArtistCalendar: { invalidate: vi.fn() } },
        projects: { summary: { invalidate: vi.fn() } },
      }),
    },
  };
});
vi.mock("./SessionActions", () => ({ SessionActions: () => null }));

import { owedSince } from "../flow/home/homeData";
import LockHome from "./LockHome";

// Tuesday 15 December 2026, 8:40 am
const at = (h: number, m = 0, d = 15) => new Date(2026, 11, d, h, m);
const iso = (h: number, m = 0, d = 15) => at(h, m, d).toISOString();
const sitting = (o: Record<string, unknown>) => ({
  status: "confirmed",
  clientArrived: 0,
  sessionIndex: 1,
  sessionTotal: 1,
  ...o,
});
const week = JSON.stringify(
  ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].map(day => ({
    day,
    enabled: true,
    start: "09:00",
    end: "17:00",
  }))
);
const full = (): Record<string, Answer> => ({
  calendar: {
    data: [
      sitting({
        id: 1,
        conversationId: 11,
        clientId: "hana",
        clientName: "Hana Sato",
        serviceName: "Half sleeve",
        sessionIndex: 2,
        sessionTotal: 4,
        startTime: iso(10),
        endTime: iso(14),
        totalExpectedAmountCents: 80000,
        totalPaidAmountCents: 20000,
        remainingBalanceCents: 60000,
        imageUrl: "/hana.jpg",
      }),
      sitting({
        id: 2,
        conversationId: 12,
        clientId: "kenji",
        clientName: "Kenji Mori",
        serviceName: "Flash piece",
        startTime: iso(15),
        endTime: iso(17),
        totalExpectedAmountCents: 40000,
        totalPaidAmountCents: 10000,
        remainingBalanceCents: 30000,
      }),
      sitting({
        id: 5,
        conversationId: 15,
        clientId: "ava",
        clientName: "Ava Lindqvist",
        serviceName: "Touch-up",
        status: "completed",
        clientArrived: 1,
        startTime: iso(11, 0, 11),
        endTime: iso(12, 0, 11),
        totalExpectedAmountCents: 15000,
        totalPaidAmountCents: 3750,
        remainingBalanceCents: 11250,
      }),
      {
        id: -3,
        title: "Busy",
        startTime: iso(12, 0, 16),
        endTime: iso(13, 0, 16),
        isExternal: true,
      },
    ],
  },
  // the samples are written on the device's clock, so the artist's zone is the device's
  settings: {
    data: {
      workSchedule: week,
      subscriptionTier: "basic",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  },
  leads: {
    data: {
      leads: [
        {
          id: 21,
          status: "new",
          clientName: "Rory Vale",
          clientFirstName: "Rory",
          estimatedSize: "medium",
          preferredTimeframe: "within a month",
          referenceImages: ["/rory.jpg"],
          createdAt: iso(6, 40),
        },
      ],
    },
  },
  conversations: {
    data: [
      {
        id: 11,
        otherUser: { name: "Hana Sato" },
        unreadCount: 0,
        lastMessage: {
          content: "See you at ten",
          messageType: "text",
          senderId: "me",
          createdAt: iso(8),
        },
      },
      {
        id: 12,
        otherUser: { name: "Kenji Mori" },
        unreadCount: 3,
        lastMessage: {
          content: "Can I bring a friend?",
          messageType: "text",
          senderId: "kenji",
          createdAt: iso(8, 35),
        },
      },
    ],
  },
  clients: { data: [{ id: "hana", name: "Hana Sato" }] },
  payout: {
    data: {
      connected: true,
      nextPayoutAmountCents: 184300,
      // Stripe sends a bank date as midnight UTC of that date
      nextPayoutArrivalDate: "2026-12-17T00:00:00.000Z",
      currency: "aud",
    },
  },
  earnings: { data: { daily: [{ date: "2026-12-14", netCents: 64250 }] } },
  suppliers: {
    data: [{ id: 1, name: "Black Lantern Supply", merchantId: null }],
  },
  "summary:11": {
    data: {
      forms: [{ appointmentId: 1, status: "signed" }],
      sessions: [{ id: 1, pendingRequest: null }],
    },
  },
  "summary:12": {
    data: {
      forms: [{ appointmentId: 2, status: "pending" }],
      sessions: [{ id: 2, pendingRequest: null }],
    },
  },
});

function mount() {
  const location = memoryLocation({ path: "/dashboard", record: true });
  const view = render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <LockHome />
    </Router>
  );
  return { ...view, location };
}
const group = (title: string) =>
  Array.from(document.querySelectorAll(".tf-home-group-title"))
    .find(n => n.textContent === title)
    ?.closest("button") as HTMLButtonElement;
const summary = (title: string) =>
  group(title).querySelector(".tf-home-group-sum")?.textContent;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at(8, 40));
  m.answers = full();
  m.refetch = {};
  m.openQuote.mockReset();
  m.openSitting.mockReset();
  sessionStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe("artist Home", () => {
  it("leads with who is next, the three rings, the Now card and new requests", () => {
    mount();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "1\u00a0h\u00a020\u00a0m"
    );
    expect(screen.getByText("until Hana, 10:00 am to 2:00 pm.")).toBeTruthy();
    expect(screen.getByText("A$900 to collect today")).toBeTruthy();
    // settings are behind the avatar and nowhere else on Home
    expect(
      screen.getByRole("link", { name: "Settings" }).getAttribute("href")
    ).toBe("/settings");
    expect(
      screen.getByRole("link", { name: "Messages, 3 new" }).getAttribute("href")
    ).toBe("/conversations");

    const rings = screen.getByRole("group", { name: "Today at a glance" });
    expect(
      within(rings)
        .getByRole("link", {
          name: "Chair today, 6 h booked of 8 h working, 0 m done. Open the calendar",
        })
        .getAttribute("href")
    ).toBe("/calendar");
    // on Free the plan's 2% comes off each balance: 588 + 294
    expect(
      within(rings)
        .getByRole("link", {
          name: "Booked this week and the next 8 weeks, A$882 after fees. Open money",
        })
        .getAttribute("href")
    ).toBe("/money");
    expect(
      within(rings).getByRole("button", {
        name: "Needs you, 2 things. Show the list",
      })
    ).toBeTruthy();

    expect(
      screen.getByRole("region", { name: "Now: Hana, Next up, 10:00 am" })
    ).toBeTruthy();
    expect(screen.getByText(/Forms signed\. A\$600/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Open Hana’s sitting, to move or cancel it",
      })
    );
    expect(m.openSitting).toHaveBeenCalledWith(
      expect.objectContaining({
        appointmentId: expect.any(Number),
        row: expect.objectContaining({
          clientName: expect.stringMatching(/Hana/),
        }),
      })
    );

    const requests = screen.getByRole("region", { name: "Requests" });
    expect(within(requests).getByText("1 new")).toBeTruthy();
    fireEvent.click(
      within(requests).getByRole("button", {
        name: "Request from Rory Vale, medium, within a month, 2 h ago. Quote them",
      })
    );
    expect(m.openQuote).toHaveBeenCalledWith({ leadId: 21 });
    expect(screen.queryByText(/lapsed/i)).toBeNull();
  });

  it("shows a signed-in client's request too, once each, and opens their conversation", () => {
    const signedIn = {
      id: 21,
      leadId: null,
      conversationId: 77,
      clientId: "mia",
      client: { id: "mia", name: "Mia Lind" },
      subject: "Booking request from Mia Lind",
      // as consultations.create writes it
      description:
        "Style: Fine line\nPlacement: Forearm\nSize: Small\nTimeframe: This month\n\nDescription:\nA wren on a branch",
      status: "pending",
      // looked at in the chat, not answered: it still waits
      viewed: 1,
      createdAt: iso(7, 40),
    };
    m.answers.consultations = {
      data: [
        signedIn,
        // the public form's request again, as its consultation
        { ...signedIn, id: 90, leadId: 21, conversationId: 78, client: null },
      ],
    };
    const { location } = mount();
    const requests = screen.getByRole("region", { name: "Requests" });
    expect(within(requests).getByText("2 new")).toBeTruthy();
    expect(within(requests).getByText(/A wren on a branch/)).toBeTruthy();
    m.openQuote.mockClear();
    fireEvent.click(
      within(requests).getByRole("button", {
        name: "Request from Mia Lind, small, this month, 1 h ago. Open it",
      })
    );
    expect(m.openQuote).not.toHaveBeenCalled();
    expect(location.history.at(-1)).toBe("/chat/77?consultationId=21");
  });

  it("says some requests did not load when only one of the lists did", () => {
    m.answers.consultations = { error: new Error("offline") };
    mount();
    const requests = screen.getByRole("region", { name: "Requests" });
    expect(within(requests).getByText("1 new")).toBeTruthy();
    fireEvent.click(
      within(requests).getByRole("button", { name: "Try again" })
    );
    expect(m.refetch.consultations).toHaveBeenCalled();
  });

  it("asks for the calendar as far back as Money does, so a finished sitting that still owes is seen", () => {
    mount();
    const input = m.inputs.calendar as { startDate: Date; endDate: Date };
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // whole UTC days with one to spare, so the artist's 180 days are inside whatever their zone
    expect(input.startDate.getTime()).toBeLessThanOrEqual(
      owedSince(at(8, 40).getTime(), zone)
    );
    expect(input.startDate.getTime()).toBeGreaterThan(
      owedSince(at(8, 40).getTime(), zone) - 3 * 86400000
    );
    expect(input.endDate.getTime()).toBeGreaterThanOrEqual(
      new Date(2027, 1, 17).getTime()
    );
  });

  it("lists a balance finished 100 days ago, as Money does, and none past 180 days", () => {
    const ago = (id: number, name: string, days: number) => {
      const start = at(11).getTime() - days * 86400000;
      return sitting({
        id,
        conversationId: 60 + id,
        clientId: name,
        clientName: name,
        serviceName: "Flash piece",
        status: "completed",
        clientArrived: 1,
        startTime: new Date(start).toISOString(),
        endTime: new Date(start + 3600000).toISOString(),
        totalExpectedAmountCents: 30000,
        totalPaidAmountCents: 10000,
        remainingBalanceCents: 20000,
      });
    };
    m.answers.calendar = {
      data: [ago(61, "Olive", 100), ago(62, "Percy", 182)],
    };
    mount();
    expect(summary("Needs you")).toBe("Olive owes A$200");
  });

  it("writes the next payout in the currency the bank is paid in", () => {
    m.answers.payout = {
      data: {
        connected: true,
        nextPayoutAmountCents: 184300,
        nextPayoutArrivalDate: "2026-12-17T00:00:00.000Z",
        currency: "nzd",
      },
    };
    mount();
    expect(summary("Money")).toBe("NZ$1,843.00 pays out Thu 17 Dec");
    fireEvent.click(group("Money"));
    const money = within(
      document.getElementById("tf-home-group-money") as HTMLElement
    );
    expect(
      money.getByText("Pays out").closest(".tf-home-money")?.textContent
    ).toContain("NZ$1,843.00");
    // takings stay in Australian dollars
    expect(
      money.getByText("Received this week").closest(".tf-home-money")
        ?.textContent
    ).toContain("A$642.50");
  });

  it.each([
    // the sitting is 10 am in Sydney on 15 December, daylight saving time
    ["Australia/Sydney", "until Hana, 10:00 am to 2:00 pm."],
    ["Australia/Perth", "until Hana, 7:00 am to 11:00 am."],
    ["Pacific/Auckland", "until Hana, 12:00 pm to 4:00 pm."],
  ])(
    "says today's times on the saved clock in %s, whatever the phone",
    (timeZone, words) => {
      const start = Date.UTC(2026, 11, 14, 23);
      vi.setSystemTime(start - 80 * 60000);
      m.answers.settings = {
        data: { workSchedule: week, subscriptionTier: "basic", timeZone },
      };
      m.answers.calendar = {
        data: [
          sitting({
            id: 1,
            conversationId: 11,
            clientId: "hana",
            clientName: "Hana Sato",
            serviceName: "Half sleeve",
            startTime: new Date(start).toISOString(),
            endTime: new Date(start + 4 * 3600000).toISOString(),
            totalExpectedAmountCents: 80000,
            totalPaidAmountCents: 20000,
            remainingBalanceCents: 60000,
          }),
        ],
      };
      mount();
      expect(screen.getByText(words)).toBeTruthy();
      expect(summary("Calendar")).toBe("1 sitting today, A$800");
    }
  );

  it("lists the six groups in order, each with a one-line summary", () => {
    mount();
    expect(
      Array.from(document.querySelectorAll(".tf-home-group-title")).map(
        n => n.textContent
      )
    ).toEqual([
      "Needs you",
      "Calendar",
      "Messages",
      "Money",
      "People",
      "Supplies",
    ]);
    expect(summary("Needs you")).toBe("Ava owes A$112.50, Kenji’s forms");
    expect(summary("Calendar")).toBe("2 sittings today, A$1,200");
    expect(summary("Messages")).toBe("3 new messages");
    expect(summary("Money")).toBe("A$1,843.00 pays out Thu 17 Dec");
    expect(summary("People")).toBe("2 clients booked ahead");
    expect(summary("Supplies")).toBe("With Black Lantern Supply");
  });

  it("opens one group at a time, in place, and the Needs ring opens its list", () => {
    mount();
    const open = () =>
      Array.from(document.querySelectorAll(".tf-home-group.is-open")).map(n =>
        n.getAttribute("data-group")
      );
    expect(open()).toEqual([]);
    fireEvent.click(group("Calendar"));
    expect(open()).toEqual(["calendar"]);
    expect(group("Calendar").getAttribute("aria-expanded")).toBe("true");
    expect(
      document.querySelector(".tf-home-groups")?.classList.contains("has-open")
    ).toBe(true);
    fireEvent.click(group("Money"));
    expect(open()).toEqual(["money"]);
    expect(group("Calendar").getAttribute("aria-expanded")).toBe("false");
    // a closed group's body cannot be reached
    expect(
      document.getElementById("tf-home-group-calendar")?.hasAttribute("inert")
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: /^Needs you, 2 things/ })
    );
    expect(open()).toEqual(["needs"]);
    fireEvent.click(group("Needs you"));
    expect(open()).toEqual([]);
  });

  it("fills each group from real rows, with an Open link to its page", () => {
    mount();
    const body = (id: string) =>
      within(document.getElementById(`tf-home-group-${id}`) as HTMLElement);

    const needs = body("needs");
    expect(needs.getByText("Ava still owes A$112.50")).toBeTruthy();
    expect(needs.getByText("Kenji has not signed the forms")).toBeTruthy();
    fireEvent.click(
      needs.getByRole("button", {
        name: "Open: Ava still owes A$112.50",
        hidden: true,
      })
    );
    expect(m.openSitting).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: 5, conversationId: 15 })
    );
    expect(needs.queryByText(/Send again|Nudge/)).toBeNull();

    const calendar = body("calendar");
    expect(
      calendar
        .getByRole("link", {
          name: "Tuesday 15 December, 2 sittings, A$1,200, 2 h free. Open in the calendar",
          hidden: true,
        })
        .getAttribute("href")
    ).toBe("/calendar?date=2026-12-15T12:00");
    expect(
      calendar
        .getByText("Hana")
        .parentElement?.querySelector("img")
        ?.getAttribute("src")
    ).toBe("/hana.jpg");
    expect(
      calendar
        .getByRole("link", { name: "Open Calendar", hidden: true })
        .getAttribute("href")
    ).toBe("/calendar");

    const messages = body("messages");
    const rows = messages.getAllByRole("link", { hidden: true });
    expect(rows[0].getAttribute("aria-label")).toBe(
      "Kenji Mori, 3 unread. Can I bring a friend?"
    );
    expect(rows[0].getAttribute("href")).toBe("/chat/12");
    expect(rows[1].getAttribute("aria-label")).toBe(
      "Hana Sato. You: See you at ten"
    );

    const money = body("money");
    expect(
      money.getByText("Received this week").closest(".tf-home-money")
        ?.textContent
    ).toContain("A$642.50");
    expect(
      money.getByText("Pays out").closest(".tf-home-money")?.textContent
    ).toContain("arrives Thu 17 Dec");
    expect(
      money.getByText("Still to collect").closest(".tf-home-money")?.textContent
    ).toContain("from Ava");
    expect(
      money.getByText("A$882 booked this week and the next 8 weeks, after fees")
    ).toBeTruthy();

    const people = body("people");
    expect(
      people
        .getByRole("link", {
          name: "Hana Sato, Sitting 2 of 4, Today 10:00 am. Open their card",
          hidden: true,
        })
        .getAttribute("href")
    ).toBe("/clients?client=hana");

    expect(
      body("supplies")
        .getByRole("link", { name: /Black Lantern Supply/, hidden: true })
        .getAttribute("href")
    ).toBe("/supplies?supplier=1");
  });

  it("says it is loading, and never that there is nothing, while the answers are on their way", () => {
    m.answers = {};
    mount();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Loading your day"
    );
    for (const title of [
      "Needs you",
      "Calendar",
      "Messages",
      "Money",
      "People",
      "Supplies",
    ])
      expect(summary(title)).toBe("Loading");
    expect(
      screen.getByRole("button", { name: "Needs you, checking. Show the list" })
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(
      /All clear|Nothing booked|No conversations|No suppliers|No one|Nothing needs you|All paid/
    );
    expect(screen.queryByRole("region", { name: "Requests" })).toBeNull();
  });

  it("keeps Needs you at checking until the forms have been read", () => {
    delete m.answers["summary:12"];
    mount();
    expect(summary("Needs you")).toBe("Loading");
    expect(
      screen.getByRole("button", { name: "Needs you, checking. Show the list" })
    ).toBeTruthy();
  });

  it("waits for the working hours and the plan before it measures the day", () => {
    delete m.answers.settings;
    mount();
    const rings = screen.getByRole("group", { name: "Today at a glance" });
    expect(
      within(rings).getByRole("link", {
        name: "Chair today, loading. Open the calendar",
      })
    ).toBeTruthy();
    expect(
      within(rings).getByRole("link", {
        name: "Booked this week and the next 8 weeks, loading. Open money",
      })
    ).toBeTruthy();
    expect(summary("Calendar")).toBe("Loading");
    expect(summary("People")).toBe("Loading");
    expect(document.body.textContent).not.toMatch(
      /Not a working day|Day off|booked this week and the next 8 weeks/
    );
    // no time is said before the saved zone is known, so none is ever said on the phone's clock
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Loading your day"
    );
  });

  it("says the day did not load when the settings fail, and tries them again", () => {
    m.answers.settings = { error: new Error("offline") };
    mount();
    expect(summary("Calendar")).toBe("Could not load");
    expect(
      screen.getByRole("link", {
        name: "Chair today, not loaded. Open the calendar",
      })
    ).toBeTruthy();
    const calendar = within(
      document.getElementById("tf-home-group-calendar") as HTMLElement
    );
    fireEvent.click(
      calendar.getByRole("button", { name: "Try again", hidden: true })
    );
    expect(m.refetch.settings).toHaveBeenCalledTimes(1);
  });

  it("does not call it all clear when not every project's forms were checked", () => {
    const many = Array.from({ length: 9 }, (_, i) =>
      sitting({
        id: 100 + i,
        conversationId: 200 + i,
        clientId: `c${i}`,
        clientName: `Client ${i}`,
        serviceName: "Flash piece",
        startTime: iso(9 + i, 0, 16),
        endTime: iso(9 + i, 30, 16),
        totalExpectedAmountCents: 20000,
        totalPaidAmountCents: 20000,
        remainingBalanceCents: 0,
      })
    );
    m.answers.calendar = { data: many };
    for (let i = 0; i < 9; i++)
      m.answers[`summary:${200 + i}`] = {
        data: { forms: [], sessions: [{ id: 100 + i, pendingRequest: null }] },
      };
    mount();
    expect(summary("Needs you")).toBe("No one late, nothing overdue");
    expect(
      screen.getByRole("button", {
        name: "Needs you, none found. Show the list",
      })
    ).toBeTruthy();
    expect(
      within(
        document.getElementById("tf-home-group-needs") as HTMLElement
      ).getByText(
        "No one is late and no balance is overdue. Forms are checked for the next 8 projects."
      )
    ).toBeTruthy();
  });

  it("says what did not load and offers to try again, group by group", () => {
    m.answers = {
      ...full(),
      calendar: { error: new Error("offline") },
      conversations: { error: new Error("offline") },
    };
    mount();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Today did not load"
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[0]);
    expect(m.refetch.calendar).toHaveBeenCalledTimes(1);
    expect(summary("Calendar")).toBe("Could not load");
    expect(summary("Messages")).toBe("Could not load");
    expect(summary("Supplies")).toBe("With Black Lantern Supply");
    const messages = within(
      document.getElementById("tf-home-group-messages") as HTMLElement
    );
    expect(messages.getByText("Your messages did not load.")).toBeTruthy();
    fireEvent.click(
      messages.getByRole("button", { name: "Try again", hidden: true })
    );
    expect(m.refetch.conversations).toHaveBeenCalledTimes(1);
  });

  it("stays calm on an empty day", () => {
    m.answers = {
      ...full(),
      calendar: { data: [] },
      leads: { data: { leads: [] } },
      conversations: { data: [] },
      suppliers: { data: [] },
      payout: {
        data: {
          connected: false,
          nextPayoutAmountCents: null,
          nextPayoutArrivalDate: null,
        },
      },
      earnings: { data: { daily: [] } },
    };
    mount();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Nothing booked"
    );
    expect(summary("Needs you")).toBe("All clear");
    expect(summary("Calendar")).toBe("Nothing booked today");
    expect(summary("Messages")).toBe("No conversations yet");
    expect(summary("People")).toBe("No one booked ahead");
    expect(summary("Supplies")).toBe("No suppliers yet");
    expect(screen.queryByRole("region", { name: /^Now:/ })).toBeNull();
    expect(
      within(document.getElementById("tf-home-group-money") as HTMLElement)
        .getByRole("link", { name: "Set up payouts", hidden: true })
        .getAttribute("href")
    ).toBe("/bank-payouts");
  });

  it("counts a client waiting for an answer to their move in Needs you and the ring", () => {
    m.answers = {
      ...full(),
      calendar: { data: [] },
      moves: {
        data: [
          {
            id: 41,
            appointmentId: 9,
            conversationId: 19,
            initiator: "client",
            startsAt: iso(11, 0, 18),
            endsAt: iso(13, 0, 18),
            expiresAt: iso(20, 0, 15),
            oldStartsAt: iso(11, 0, 22),
            sessionIndex: 1,
            isClient: false,
            otherName: "Mia Chen",
          },
          // the artist's own proposal waits on the client, not on the artist
          {
            id: 42,
            appointmentId: 10,
            conversationId: 20,
            initiator: "artist",
            startsAt: iso(11, 0, 19),
            endsAt: iso(13, 0, 19),
            expiresAt: iso(20, 0, 15),
            oldStartsAt: iso(11, 0, 23),
            sessionIndex: 1,
            isClient: false,
            otherName: "Leo Park",
          },
        ],
      },
    };
    mount();
    expect(summary("Needs you")).toBe("Mia asked to move");
    expect(group("Needs you").textContent).toContain("1");
    expect(
      screen.getByRole("button", { name: /^Needs you, 1 thing/ })
    ).toBeTruthy();
  });
});
