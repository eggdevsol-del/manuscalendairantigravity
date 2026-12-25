import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/* The project page on one clock. The sittings were saved while the artist's zone was Perth and they have
   since corrected it to Auckland: the artist reads Auckland all down the page, the client the sitting's own
   zone, named when their device is elsewhere. The hero, next panel, sittings and payments are the real ones. */
const m = vi.hoisted(() => ({
  user: {} as { id: string; role: string },
  zone: "Australia/Perth",
  formsSheet: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: m.user }) }));
vi.mock("@/lib/trpc", () => {
  const query = (data: () => unknown) => ({
    useQuery: () => ({
      data: data(),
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
  const sitting = (id: number, startsAt: string, endsAt: string) => ({
    id,
    timeZone: m.zone,
    projectName: "Half sleeve",
    startsAt,
    endsAt,
    status: "confirmed",
    completedAt: null,
    sessionPlanId: 5,
    sessionIndex: id,
    sessionTotal: 2,
    estimateCents: 80000,
    paidCents: 20000,
    remainingCents: 60000,
    pendingRequest: null,
    rescheduled: false,
  });
  return {
    trpc: {
      projects: {
        summary: query(() => ({
          conversationId: 11,
          client: { id: "hana", name: "Hana Sato" },
          artist: { id: "mara", name: "Mara Vale" },
          artistTimeZone: "Pacific/Auckland",
          location: null,
          sessions: [
            // 11 pm Thu 4 Feb in Perth, 4 am Fri 5 Feb in Auckland
            sitting(1, "2098-02-04T15:00:00Z", "2098-02-04T18:00:00Z"),
            sitting(2, "2098-03-04T15:00:00Z", "2098-03-04T18:00:00Z"),
          ],
          plans: [],
          forms: [],
          history: [
            {
              id: 8,
              type: "deposit",
              amountCents: 20000,
              method: "card",
              createdAt: "2098-01-10T15:00:00Z",
              projectKeys: ["plan:5"],
              sittingIds: [1],
            },
          ],
          briefs: [],
        })),
        setProjectName: mutation,
      },
      forms: { getPendingForms: query(() => []) },
      messages: { references: query(() => []) },
      aftercare: { getForBooking: query(() => null) },
      waitlist: { join: mutation },
    },
  };
});
vi.mock("../flow/sitting", () => ({ SittingContent: () => null }));
vi.mock("../components/SessionStage", () => ({
  SessionStage: ({ session }: any) => <p>Stage in {session.timeZone}</p>,
}));
vi.mock("./Checkout", () => ({
  SessionPlanCheckoutSheet: () => null,
  BalanceCheckoutSheet: () => null,
}));
vi.mock("./Thread", () => ({ Thread: () => null }));
vi.mock("../flow/client/FormsSheet", () => ({
  FormsSheet: (props: any) => {
    m.formsSheet(props);
    return null;
  },
}));
vi.mock("../flow/client/ClientAftercare", () => ({
  ClientAftercare: ({ caption }: any) => <p>{caption}</p>,
}));

import { UIDebugProvider } from "@/_core/contexts/UIDebugContext";
import { BookingProject } from "./Booking";

const mount = (path: string) => {
  const location = memoryLocation({ path });
  const { container } = render(
    <UIDebugProvider>
      <Router hook={location.hook} searchHook={location.searchHook}>
        <BookingProject
          projectId="plan:5"
          focused
          conversationId={11}
          embedded
        />
      </Router>
    </UIDebugProvider>
  );
  return container.textContent!.replace(/[\u202f\u00a0]/g, " ");
};
const hero = () =>
  within(screen.getByRole("list", { name: "Sittings" }))
    .getAllByRole("listitem")
    .map(li => li.textContent);

beforeEach(() => {
  m.zone = "Australia/Perth";
  m.formsSheet.mockClear();
});

describe("the artist's project page", () => {
  it("says every sitting on their saved zone", () => {
    m.user = { id: "mara", role: "artist" };
    const text = mount("/projects/11");
    expect(hero()).toEqual(["15 Feb", "25 Mar"]);
    // the next panel and the sitting's card
    expect(text.match(/5 Feb, 4:00 am/g)).toHaveLength(2);
    expect(text).toMatch(/5 Mar, 4:00 am/);
    expect(text).not.toMatch(/11:00 pm/);
  });
});

describe("the client's project page", () => {
  beforeEach(() => {
    m.user = { id: "hana", role: "client" };
  });
  it("says every sitting on its own zone, and names it for a device elsewhere", () => {
    const text = mount("/projects/11");
    expect(hero()).toEqual(["14 Feb", "24 Mar"]);
    expect(text.match(/4 Feb, 11:00 pm/g)).toHaveLength(2);
    expect(text).toContain("Times are in Perth time.");
    expect(text).toMatch(/4 Mar, 11:00 pm, Perth time/);
    expect(text).not.toMatch(/4:00 am/);
    expect(m.formsSheet.mock.lastCall![0].sittingLine).toMatch(
      /4 Feb, 11:00 pm, Perth time$/
    );
  });
  it("dates a payment on the artist's clock, named for a device elsewhere", () => {
    mount("/projects/11");
    fireEvent.click(screen.getByRole("button", { name: "Payments" }));
    const text = document.body.textContent!.replace(/[\u202f\u00a0]/g, " ");
    const elsewhere =
      Intl.DateTimeFormat().resolvedOptions().timeZone !== "Pacific/Auckland";
    expect(text).toMatch(/11 Jan, 4:00 am/);
    expect(text.includes("4:00 am, Auckland time")).toBe(elsewhere);
  });
  it("names no clock when it is the device's own", () => {
    m.zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(mount("/projects/11")).not.toMatch(
      /Times are in|\d [ap]m, \w+ time/
    );
  });
});
