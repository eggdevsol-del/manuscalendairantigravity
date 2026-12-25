import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  serverBusy: [] as any[],
  leads: [] as any[],
  consultations: [] as any[],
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
        useQuery: () => ({ data: { leads: m.leads }, error: null }),
      },
    },
    consultations: {
      list: { useQuery: () => ({ data: m.consultations, error: null }) },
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
import { provideQuoteOpener } from "./entryPoints";
import { buildDay } from "./riverDays";
import { closeQuote, quoteStore } from "../quote/quoteStore";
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
  const location = memoryLocation({ path: "/calendar", record: true });
  const view = render(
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
  return { ...view, location };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  m.serverBusy = [];
  m.leads = [];
  m.consultations = [];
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

describe("Fill this day, quoting a request", () => {
  // as consultations.list and funnel.getLeads send them
  const signedIn = {
    id: 6,
    leadId: null,
    conversationId: 77,
    clientId: "mia",
    client: { id: "mia", name: "Mia Lind" },
    subject: "Booking request from Mia Lind",
    description:
      "Size: Large\n\nDescription:\nA wren\nRequested service: Half day",
    status: "pending",
    viewed: 1,
    createdAt: "2026-12-15 02:00:00",
  };
  const lead = {
    id: 6,
    status: "new",
    clientName: "Alex Taylor",
    clientId: null,
    conversationId: 78,
    consultationId: 7,
    projectType: "tattoo",
    referenceImages: [],
    createdAt: "2026-12-14 02:00:00",
  };
  const asked = async () => {
    const view = mount();
    await act(async () => {});
    fireEvent.click(
      screen.getByRole("button", { name: /quote a request for this day/ })
    );
    return view;
  };
  beforeEach(() => {
    m.leads = [lead];
    // the form's request again, as its consultation
    m.consultations = [
      signedIn,
      { ...signedIn, id: 7, leadId: 6, conversationId: 78, client: null },
    ];
  });
  afterEach(() => act(() => closeQuote()));

  it("offers each request once and opens a signed-in client's by its own id", async () => {
    const opener = vi.fn();
    const undo = provideQuoteOpener(opener);
    await asked();
    expect(
      screen.getAllByRole("button", { name: /^Quote \w+ for this day/ })
    ).toHaveLength(2);
    fireEvent.click(
      screen.getByRole("button", { name: "Quote Mia for this day" })
    );
    expect(opener).not.toHaveBeenCalled();
    expect(quoteStore.get()).toMatchObject({
      conversationId: 77,
      consultationId: 6,
      day: THU,
      start: at(10),
      request: {
        projectDescription: "A wren\nRequested service: Half day",
        estimatedSize: "Large",
      },
    });
    expect(quoteStore.get()?.leadId).toBeUndefined();
    fireEvent.click(
      screen.getByRole("button", { name: "Quote Alex for this day" })
    );
    expect(opener).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 6, conversationId: 78 })
    );
    undo();
  });

  it("opens their conversation when no Quote sheet is on the page", async () => {
    const { location } = await asked();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Quote Mia for this day" })
      );
    });
    expect(location.history.at(-1)).toBe("/chat/77?consultationId=6");
  });
});
