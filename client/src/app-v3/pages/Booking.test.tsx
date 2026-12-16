import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  user: { id: "mara", role: "artist" } as { id: string; role: string },
  sitting: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: m.user }) }));
vi.mock("@/lib/trpc", () => {
  const query = (data: unknown) => ({
    useQuery: () => ({
      data,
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
        summary: query({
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
              status: "confirmed",
              sessionPlanId: 5,
              sessionIndex: 1,
              sessionTotal: 1,
              estimateCents: 80000,
              paidCents: 20000,
              remainingCents: 60000,
              pendingRequest: null,
              rescheduled: false,
            },
          ],
          plans: [],
          forms: [
            { id: 3, appointmentId: 1, title: "Consent", status: "pending" },
          ],
          history: [],
          briefs: [],
        }),
        setProjectName: mutation,
      },
      forms: { getPendingForms: query([]) },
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
vi.mock("@/features/booking/components/InlineFormSigning", () => ({
  InlineFormSigning: () => null,
}));
vi.mock("../components/SittingCard", () => ({
  SittingCard: ({ children, expanded, title }: any) => (
    <section aria-label={title}>{expanded ? children : null}</section>
  ),
}));

import { UIDebugProvider } from "@/_core/contexts/UIDebugContext";
import { BookingProject } from "./Booking";

function mount() {
  const location = memoryLocation({ path: "/projects/11?session=1" });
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
});
