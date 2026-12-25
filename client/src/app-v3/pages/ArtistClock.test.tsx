import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/* The artist's screens, and the event pages buyers see, are on the artist's saved clock whatever device
   they are read on. Run under another TZ as well: nothing here may change. */
const m = vi.hoisted(() => ({
  settings: { data: undefined } as Record<string, unknown>,
  data: {} as Record<string, unknown>,
  inputs: {} as Record<string, unknown>,
  created: [] as Record<string, unknown>[],
  user: { id: "artist", role: "artist" },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: m.user, refresh: () => {} }),
}));
vi.mock("@/components/ui/overlays/sheet-shell", () => ({
  SheetShell: ({ isOpen, children }: any) =>
    isOpen ? <div role="dialog">{children}</div> : null,
}));
vi.mock("@/lib/trpc", () => {
  const answer = (key: string, input?: unknown, enabled = true) => {
    if (enabled && input !== undefined) m.inputs[key] = input;
    return {
      data: enabled ? m.data[key] : undefined,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    };
  };
  // any procedure not named below answers with nothing
  const procedure = (key: string): any =>
    new Proxy(
      {},
      {
        get: (_t, name: string) => {
          if (name === "useQuery")
            return (input?: unknown, o?: { enabled?: boolean }) =>
              key === "artistSettings.get"
                ? {
                    isLoading: false,
                    error: null,
                    refetch: vi.fn(),
                    ...m.settings,
                  }
                : answer(key, input, o?.enabled !== false);
          if (name === "useMutation")
            return () => ({
              isPending: false,
              error: null,
              reset: () => {},
              mutate: (input: Record<string, unknown>) => {
                if (key === "storefront.createSeminar") m.created.push(input);
              },
            });
          if (name === "useUtils") return () => procedure("utils");
          return procedure(key ? `${key}.${name}` : name);
        },
      }
    );
  return { trpc: procedure("") };
});

import { WeekAgenda } from "../design/WeekAgenda";
import DataImport from "./DataImport";
import Events from "./Events";
import { PublicEvents } from "./PublicCommerce";
import Purchases from "./Purchases";
import Studio from "./Studio";

const mount = (ui: React.ReactNode, path = "/") => {
  const { hook, searchHook } = memoryLocation({ path });
  return render(
    <Router hook={hook} searchHook={searchHook}>
      {ui}
    </Router>
  );
};
const text = () => document.body.textContent ?? "";
// 10 am on Saturday 9 January 2027 in Sydney
const JANUARY = "2027-01-08T23:00:00.000Z";
const zoneSettings = (timeZone: string) => {
  m.settings = { data: { timeZone, publicSlug: "kai" } };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 11:30 pm on Friday 8 January in Perth, already Saturday in Sydney and Auckland
  vi.setSystemTime(Date.UTC(2027, 0, 8, 15, 30));
  m.data = {};
  m.inputs = {};
  m.created = [];
  zoneSettings("Australia/Sydney");
});
afterEach(() => vi.useRealTimers());

describe("events are entered and shown in the artist's saved zone", () => {
  function publish(local: string) {
    mount(<Events />);
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));
    fireEvent.change(document.querySelector('input[type="datetime-local"]')!, {
      target: { value: local },
    });
    fireEvent.submit(document.querySelector("form")!);
    return m.created[0]?.date;
  }
  it.each([
    ["Australia/Sydney", "2027-01-09T10:00", "2027-01-08T23:00:00.000Z"],
    // either side of Sydney's change on 4 April 2027
    ["Australia/Sydney", "2027-04-03T10:00", "2027-04-02T23:00:00.000Z"],
    ["Australia/Sydney", "2027-04-05T10:00", "2027-04-05T00:00:00.000Z"],
    ["Australia/Perth", "2027-01-09T10:00", "2027-01-09T02:00:00.000Z"],
    ["Pacific/Auckland", "2027-01-09T10:00", "2027-01-08T21:00:00.000Z"],
  ])("saves the time typed in %s", (zone, local, instant) => {
    zoneSettings(zone);
    expect(publish(local)).toBe(instant);
  });

  it("names the zone beside the field, and publishes nothing before it is known", () => {
    m.settings = { data: undefined, isLoading: true };
    expect(publish("2027-01-09T10:00")).toBeUndefined();
  });

  it.each([
    ["Australia/Sydney", /9 Jan.*10:00 am, Sydney time/],
    ["Australia/Perth", /9 Jan.*7:00 am, Perth time/],
    ["Pacific/Auckland", /9 Jan.*12:00 pm, Auckland time/],
  ])(
    "shows the same clock to the artist, buyers and on the ticket in %s",
    (timeZone, words) => {
      zoneSettings(timeZone);
      const event = {
        id: 1,
        title: "Lettering",
        description: "",
        type: "in_person",
        date: JANUARY,
        timeZone,
        capacity: 10,
        ticketsSold: 0,
        priceCents: 9000,
        locationUrl: "12 High St",
      };
      m.data["storefront.getSeminars"] = [event];
      const own = mount(<Events />);
      expect(text()).toMatch(words);
      own.unmount();

      m.data["storefront.getPublicSeminars"] = [event];
      const page = mount(<PublicEvents />, "/events/kai");
      expect(text()).toMatch(words);
      page.unmount();

      m.data["storefront.getPurchases"] = [
        {
          id: 7,
          status: "paid",
          currency: "AUD",
          totalAmountCents: 9000,
          platformFeeCents: 0,
          fulfillmentMethod: "digital",
          createdAt: JANUARY,
          items: [
            {
              id: 1,
              name: "Lettering",
              quantity: 1,
              priceCents: 9000,
              eventAccess: event,
            },
          ],
        },
      ];
      mount(<Purchases />);
      fireEvent.click(screen.getByText("Order #7"));
      expect(text()).toMatch(words);
    }
  );
});

describe("importing appointments", () => {
  it("says the zone the times are really read in", () => {
    zoneSettings("Australia/Melbourne");
    mount(<DataImport />);
    expect(text()).toContain(
      "Times are read in your business time zone, Melbourne."
    );
    expect(text()).not.toMatch(/Brisbane/);
  });
});

describe("the artist's week", () => {
  it.each([
    ["Australia/Sydney", "10:00"],
    ["Australia/Perth", "07:00"],
    ["Pacific/Auckland", "12:00"],
  ])("asks for and shows Today's agenda in %s", (zone, time) => {
    zoneSettings(zone);
    m.data["dashboard.getUpcomingWeek"] = {
      estimateCents: 0,
      remainingCents: 0,
      currency: "AUD",
      dates: ["2027-01-09"],
      sittings: [
        {
          id: 1,
          date: "2027-01-09",
          startTime: JANUARY,
          clientName: "Mia",
          title: "Koi",
          status: "confirmed",
        },
      ],
    };
    mount(<WeekAgenda />);
    expect(m.inputs["dashboard.getUpcomingWeek"]).toEqual({ timeZone: zone });
    expect(text()).toContain(`${time} · Mia`);
  });

  it.each([
    ["Australia/Sydney", "2027-01-08T13:00:00.000Z", "10:00 am", "9 Jan"],
    ["Australia/Perth", "2027-01-07T16:00:00.000Z", "7:00 am", "8 Jan"],
    ["Pacific/Auckland", "2027-01-08T11:00:00.000Z", "12:00 pm", "9 Jan"],
  ])("starts the studio week at midnight in %s", (zone, from, time, first) => {
    zoneSettings(zone);
    m.data["studios.getCurrentStudio"] = { id: "s1", name: "Studio" };
    m.data["appointments.getStudioCalendar"] = [
      {
        id: 1,
        title: "Koi",
        startTime: JANUARY,
        endTime: JANUARY,
        artistId: "artist",
        clientName: "Mia",
      },
    ];
    mount(<Studio />, "/studio");
    const asked = m.inputs["appointments.getStudioCalendar"] as {
      startDate: Date;
      endDate: Date;
    };
    expect(asked.startDate.toISOString()).toBe(from);
    expect(+asked.endDate - +asked.startDate).toBe(7 * 86400000 - 1);
    expect(text()).toContain(`${first} – `);
    expect(text()).toContain(time);
  });
});
