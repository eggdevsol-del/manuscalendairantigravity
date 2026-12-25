import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  user: { id: "mara", role: "artist" } as { id: string; role: string },
  sitting: vi.fn(),
  // per-test changes to the project: the sitting's status and the forms waiting to be signed
  status: "confirmed",
  pending: [] as unknown[],
  request: null as null | { token: string; amountCents: number },
  plans: [] as unknown[],
  history: [] as unknown[],
  formsSheet: vi.fn(),
  aftercare: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: m.user }) }));
vi.mock("@/lib/trpc", () => {
  const query = (data: unknown) => ({
    useQuery: () => ({
      data: typeof data === "function" ? data() : data,
      isLoading: false,
      error: null,
      refetch: async () => {},
    }),
  });
  const mutation = {
    useMutation: () => ({
      mutate: () => {},
      reset: () => {},
      isPending: false,
    }),
  };
  const iso = (d: number, h: number) =>
    new Date(Date.UTC(2027, 1, d, h - 10)).toISOString();
  return {
    trpc: {
      projects: {
        summary: query(() => ({
          conversationId: 11,
          client: { id: "hana", name: "Hana Sato" },
          artist: { id: "mara", name: "Mara Vale" },
          location: "12 Smith St, Fitzroy",
          sessions: [
            {
              id: 1,
              timeZone: "Australia/Brisbane",
              projectName: "Half sleeve",
              startsAt: iso(4, 10),
              endsAt: iso(4, 14),
              status: m.status,
              completedAt: m.status === "completed" ? iso(4, 14) : null,
              sessionPlanId: 5,
              sessionIndex: 1,
              sessionTotal: 1,
              estimateCents: 80000,
              paidCents: 20000,
              remainingCents: 60000,
              pendingRequest: m.request,
              rescheduled: false,
            },
          ],
          plans: m.plans,
          forms: [
            { id: 3, appointmentId: 1, title: "Consent", status: "pending" },
          ],
          history: m.history,
          briefs: [],
        })),
        setProjectName: mutation,
      },
      forms: { getPendingForms: query(() => m.pending) },
      messages: { references: query([]) },
      aftercare: { getForBooking: query(null) },
      waitlist: { join: mutation },
    },
  };
});
vi.mock("../flow/sitting", () => ({
  SittingContent: (props: any) => {
    m.sitting(props);
    return <p>Sitting content for appointment {props.sitting.appointmentId}</p>;
  },
}));
vi.mock("../components/SessionStage", () => ({
  SessionStage: () => <p>Client stage</p>,
}));
vi.mock("../components/ProjectHero", () => ({ ProjectHero: () => null }));
vi.mock("./Checkout", () => ({
  SessionPlanCheckoutSheet: () => null,
  BalanceCheckoutSheet: () => null,
}));
vi.mock("./Thread", () => ({ Thread: () => null }));
vi.mock("../flow/client/FormsSheet", () => ({
  FormsSheet: (props: any) => {
    m.formsSheet(props);
    return props.open ? <div role="dialog" aria-label="Forms sheet" /> : null;
  },
}));
vi.mock("../flow/client/ClientAftercare", () => ({
  ClientAftercare: (props: any) => {
    m.aftercare(props);
    return <p>Client aftercare for appointment {props.appointmentId}</p>;
  },
}));
vi.mock("../components/SittingCard", () => ({
  SittingCard: ({ children, expanded, title }: any) => (
    <section aria-label={title}>{expanded ? children : null}</section>
  ),
}));

import { UIDebugProvider } from "@/_core/contexts/UIDebugContext";
import { BookingProject } from "./Booking";
import { NavProvider } from "../flow/nav";

function mount(path = "/projects/11?session=1") {
  const location = memoryLocation({ path });
  return render(
    <UIDebugProvider>
      <Router hook={location.hook} searchHook={location.searchHook}>
        <BookingProject projectId="plan:5" focused />
      </Router>
    </UIDebugProvider>
  );
}

beforeEach(() => {
  m.sitting.mockClear();
  m.formsSheet.mockClear();
  m.aftercare.mockClear();
  m.history = [];
  m.status = "confirmed";
  m.pending = [];
  m.request = null;
  m.plans = [];
});

describe("Booking for the artist", () => {
  beforeEach(() => {
    m.user = { id: "mara", role: "artist" };
  });

  it("shows the same sitting content as the Sitting sheet, on its own page", () => {
    mount();
    expect(screen.getByText("Sitting content for appointment 1")).toBeTruthy();
    expect(m.sitting).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sitting: expect.objectContaining({
          appointmentId: 1,
          conversationId: 11,
        }),
        inPage: true,
        messageHref: "/projects/11?project=plan%3A5&session=1&view=Messages",
      })
    );
    expect(screen.getByText("12 Smith St, Fitzroy")).toBeTruthy();
  });

  it("leaves Move, cancel and no-show to the sitting content, without a second set of buttons", () => {
    mount();
    for (const name of [
      /Reschedule/,
      /Cancel session/,
      /Mark no-show/,
      /Finish session/,
    ])
      expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByText("Client stage")).toBeNull();
    expect(screen.queryByText("Session estimate")).toBeNull();
    // the sitting content carries Message
    expect(screen.queryByRole("link", { name: /Message Hana/ })).toBeNull();
  });
});

describe("Booking for the client", () => {
  beforeEach(() => {
    m.user = { id: "hana", role: "client" };
  });

  it("says an unsigned form is to sign, never awaiting confirmation", () => {
    mount();
    expect(screen.getByText("To sign")).toBeTruthy();
    expect(screen.queryByText("Awaiting confirmation")).toBeNull();
  });

  it("says a next sitting nobody has confirmed is not confirmed yet", () => {
    m.status = "pending";
    mount();
    expect(screen.getByText("Next sitting")).toBeTruthy();
    expect(screen.getByText("Not confirmed yet")).toBeTruthy();
  });

  it("calls no sitting next once its time has passed, even if it was never marked finished", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-02-06T00:00:00Z"));
    try {
      mount();
      expect(screen.queryByText("Next sitting")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is unchanged: the client's stage, forms and payment, and never the artist's sitting tools", () => {
    mount();
    expect(screen.queryByText(/Sitting content/)).toBeNull();
    expect(screen.getByText("Client stage")).toBeTruthy();
    expect(screen.getByText("Ready for the session")).toBeTruthy();
    expect(screen.getByText("Session estimate")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Message Mara Vale/ })
    ).toBeTruthy();
  });

  it("names the full card amount on the balance button", () => {
    mount();
    expect(
      screen.getByRole("button", {
        name: "Review balance: A$620.40, including the A$20.40 booking fee",
      })
    ).toBeTruthy();
  });

  it("names the full card amount on every link to a payment request", () => {
    m.request = { token: "pr_x", amountCents: 30000 };
    mount();
    const links = screen.getAllByRole("link", {
      name: /review request.* A\$310\.20, including the A\$10\.20 booking fee$/i,
    });
    expect(links).toHaveLength(2);
    for (const link of links)
      expect(link.getAttribute("href")).toBe("/pay/pr_x");
  });

  it("opens the Flow Forms sheet from ?action=forms for that sitting", () => {
    m.pending = [
      {
        id: 3,
        appointmentId: 1,
        formType: "procedure_consent",
        title: "Consent",
        content: "",
        status: "pending",
      },
    ];
    mount("/projects/11?session=1&action=forms");
    expect(screen.getByRole("dialog", { name: "Forms sheet" })).toBeTruthy();
    expect(m.formsSheet).toHaveBeenLastCalledWith(
      expect.objectContaining({
        open: true,
        appointmentId: 1,
        artistName: "Mara Vale",
      })
    );
  });

  it("shows the client's aftercare, from the artist's plan, once the sitting is finished", () => {
    m.status = "completed";
    mount();
    expect(screen.getByText("Client aftercare for appointment 1")).toBeTruthy();
    expect(m.aftercare).toHaveBeenLastCalledWith(
      expect.objectContaining({
        appointmentId: 1,
        conversationId: 11,
        artistName: "Mara Vale",
        openOnArrival: false,
      })
    );
  });

  it("shows the plan ahead for a confirmed sitting still to come (the server answers upcoming)", () => {
    m.status = "confirmed";
    mount();
    expect(m.aftercare).toHaveBeenLastCalledWith(
      expect.objectContaining({ appointmentId: 1, openOnArrival: false })
    );
  });

  it("shows no aftercare for a sitting that was cancelled", () => {
    m.status = "cancelled";
    mount();
    expect(m.aftercare).not.toHaveBeenCalled();
  });

  it("opens the aftercare plan from an aftercare check-in's link (?action=aftercare)", () => {
    m.status = "completed";
    mount("/projects/11?session=1&action=aftercare");
    expect(m.aftercare).toHaveBeenLastCalledWith(
      expect.objectContaining({ appointmentId: 1, openOnArrival: true })
    );
  });
});

describe("Booking's forms for the artist", () => {
  beforeEach(() => {
    m.user = { id: "mara", role: "artist" };
  });

  it("shows the client's forms as status only, with no sheet to open", () => {
    mount("/projects/11?session=1&action=forms");
    expect(screen.queryByRole("dialog", { name: "Forms sheet" })).toBeNull();
    expect(m.formsSheet).not.toHaveBeenCalled();
  });
});

describe("payment history", () => {
  const card = {
    id: 1,
    type: "deposit",
    method: "card",
    amountCents: 20000,
    platformFeeCents: 680,
    createdAt: "2027-01-05T00:00:00Z",
    sittingIds: [1],
    projectKeys: ["plan:5"],
  };
  const open = (user: { id: string; role: string }, over = {}) => {
    m.user = user;
    m.history = [{ ...card, ...over }];
    mount("/projects/11?session=1&view=Payments");
  };
  const client = { id: "hana", role: "client" };

  it("shows a client what their card was charged, naming the booking fee", async () => {
    open(client);
    expect(await screen.findByText("A$206.80")).toBeInTheDocument();
    expect(screen.getByText("includes A$6.80 booking fee")).toBeInTheDocument();
  });

  it("names no fee on cash", async () => {
    open(client, { method: "cash", platformFeeCents: 0 });
    expect(await screen.findByText("A$200.00")).toBeInTheDocument();
    expect(screen.queryByText(/booking fee/)).toBeNull();
  });

  it("leaves the artist's amounts as they were", async () => {
    open({ id: "mara", role: "artist" });
    expect(await screen.findByText("A$200.00")).toBeInTheDocument();
    expect(screen.queryByText(/includes A/)).toBeNull();
  });
});

describe("Messages over a booking", () => {
  beforeEach(() => {
    m.user = { id: "mara", role: "artist" };
  });
  const booking = "/projects/11?project=plan%3A5&session=1";
  const open = (from: string) => {
    window.history.replaceState(null, "", from);
    return render(
      <UIDebugProvider>
        <Router>
          <NavProvider>
            <BookingProject projectId="plan:5" focused />
          </NavProvider>
        </Router>
      </UIDebugProvider>
    );
  };
  const at = () => window.location.pathname + window.location.search;
  const sheet = () =>
    document.querySelector('.is-open [data-tour-surface="Project messages"]');

  it("steps back to the booking when closed, so Back does not open them again", async () => {
    open(booking);
    const before = window.history.length;
    act(() => window.history.pushState(null, "", `${booking}&view=Messages`));
    await waitFor(() => expect(sheet()).toBeTruthy());
    // the address is its history entry: no second one is added
    expect(window.history.length).toBe(before + 1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(at()).toBe(booking));
    await waitFor(() => expect(sheet()).toBeNull());
  });

  it("closes to the booking when opened by a link, with nothing behind it", async () => {
    open(`${booking}&view=Messages`);
    await waitFor(() => expect(sheet()).toBeTruthy());
    const before = window.history.length;
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(at()).toBe(booking));
    expect(window.history.length).toBe(before);
  });
});
