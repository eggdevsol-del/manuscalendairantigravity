import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Router, Switch } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  profile: null as unknown,
  error: null as unknown,
  user: null as null | { id: string; name: string; role: string },
  getOrCreate: vi.fn(),
  activate: vi.fn(),
  report: vi.fn(),
}));
vi.mock("@/lib/trpc", () => {
  const mutation = (fn: (input: unknown) => unknown) => () => ({
    mutateAsync: fn,
    isPending: false,
    error: null,
  });
  return {
    trpc: {
      feed: {
        getPublicArtistProfile: {
          useQuery: () => ({
            data: m.profile,
            error: m.error,
            isLoading: false,
            refetch: vi.fn(),
          }),
        },
      },
      conversations: { getOrCreate: { useMutation: mutation(m.getOrCreate) } },
      booking: {
        publicOpenings: {
          useQuery: () => ({ data: null, isLoading: false, refetch: vi.fn() }),
        },
      },
      funnel: {
        submitPublicBooking: { useMutation: mutation(vi.fn()) },
        uploadPublicImage: { useMutation: mutation(vi.fn()) },
      },
      upload: { uploadImage: { useMutation: mutation(vi.fn()) } },
      consultations: { create: { useMutation: mutation(vi.fn()) } },
      auth: { claimLead: { useMutation: mutation(vi.fn()) } },
      useUtils: () => ({}),
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: m.user, loading: false }),
}));
vi.mock("@/lib/pwa", () => ({ activateWaitingSWForPublicPage: m.activate }));
vi.mock("@/lib/google-auth", () => ({ useGoogleAuthReady: () => false }));
vi.mock("@/components/auth/GoogleLoginButton", () => ({
  GoogleLoginButton: () => null,
}));
vi.mock("@/features/onboarding/ArtistSetupContext", () => ({
  useArtistSetup: () => null,
}));
vi.mock("../components/ReportDialog", () => ({
  ReportDialog: (p: { open: boolean; target: unknown }) => {
    m.report(p);
    return p.open ? <p>Report sheet</p> : null;
  },
}));

import { dropDraft } from "../flow/public/request";
import PublicArtist from "./PublicArtist";

const profile = (patch: Record<string, unknown> = {}) => ({
  id: "artist-mia",
  displayName: "Mia Rossi",
  avatar: null,
  slug: "mia-rossi",
  city: "Melbourne",
  bio: "Fine-line botanicals.",
  showCity: true,
  bookingEnabled: true,
  services: [{ name: "Fine-line piece", description: "One sitting." }],
  keywords: [],
  portfolio: [
    {
      id: 1,
      imageUrl: "https://cdn/peony.jpg",
      description: "Fine-line peony",
      sortOrder: 0,
      mediaType: "image",
      videoUrl: null,
    },
    {
      id: 2,
      imageUrl: "https://cdn/poster.jpg",
      description: "Process: dotwork shading",
      sortOrder: 1,
      mediaType: "video",
      videoUrl: "https://cdn/process.mp4",
    },
  ],
  postCount: 2,
  ...patch,
});

function mount(path: string) {
  const location = memoryLocation({ path, record: true });
  render(
    <Router hook={location.hook}>
      <Switch>
        <Route path="/book/:slug">
          <PublicArtist />
        </Route>
        <Route path="/chat/:id">
          <p>Chat open</p>
        </Route>
        <Route path="/:slug">
          <PublicArtist hub />
        </Route>
      </Switch>
    </Router>
  );
  return location;
}
const dialog = () => screen.queryByRole("dialog");

beforeEach(() => {
  m.profile = profile();
  m.error = null;
  m.user = null;
  m.getOrCreate.mockReset();
  m.report.mockReset();
  // a request draft lives for the page's life: start each test with none
  dropDraft("mia-rossi");
});

describe("the artist's page", () => {
  it("shows who they are, the honest facts and their services by quote", () => {
    mount("/mia-rossi");
    expect(m.activate).toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { level: 1, name: "Mia Rossi" })
    ).toBeInTheDocument();
    expect(screen.getByText("@mia-rossi")).toBeInTheDocument();
    expect(
      screen.getByText("Booking fee 3.4% (min A$5) on each payment")
    ).toBeInTheDocument();
    expect(screen.getByText("By quote")).toBeInTheDocument();
    expect(screen.queryByText(/From A\$/)).toBeNull();
    expect(screen.getByRole("link", { name: /Shopfront/ })).toHaveAttribute(
      "href",
      "/shop/mia-rossi"
    );
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      "/login"
    );
    expect(screen.queryByText("Report this profile")).toBeNull();
    expect(dialog()).toBeNull();
  });

  it("opens the request at once on /book/", () => {
    mount("/book/mia-rossi");
    expect(
      within(dialog()!).getByRole("heading", { name: "Request a tattoo" })
    ).toBeInTheDocument();
  });

  it("opens the request with a service from its row", () => {
    mount("/mia-rossi");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Request Fine-line piece, priced by quote",
      })
    );
    expect(within(dialog()!).getByText("Fine-line piece")).toBeInTheDocument();
  });

  it("shows work one at a time, keeps video, and starts a request from a piece", () => {
    mount("/mia-rossi");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Open video: Process: dotwork shading",
      })
    );
    const viewer = dialog()!;
    expect(within(viewer).getByText("2 of 2")).toBeInTheDocument();
    expect(viewer.querySelector("video")).toHaveAttribute(
      "src",
      "https://cdn/process.mp4"
    );
    fireEvent.click(within(viewer).getByRole("button", { name: "Previous" }));
    expect(within(viewer).getByText("1 of 2")).toBeInTheDocument();
    fireEvent.click(
      within(viewer).getByRole("button", { name: "I want something like this" })
    );
    expect(
      screen.getByRole("img", { name: "Mia’s work: Fine-line peony" })
    ).toHaveAttribute("src", "https://cdn/peony.jpg");
  });

  it("lets a signed-in viewer report the profile, and go back to their booking", () => {
    m.user = { id: "sam", name: "Sam Carter", role: "client" };
    mount("/mia-rossi");
    expect(screen.getByRole("link", { name: /My booking/ })).toHaveAttribute(
      "href",
      "/home"
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Report this profile" })
    );
    expect(screen.getByText("Report sheet")).toBeInTheDocument();
    expect(m.report).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: { reportedUserId: "artist-mia", artistSlug: "mia-rossi" },
      })
    );
  });

  it("never offers the artist a report of, or a request from, their own page", () => {
    m.user = { id: "artist-mia", name: "Mia Rossi", role: "artist" };
    mount("/book/mia-rossi");
    expect(screen.queryByText("Report this profile")).toBeNull();
    expect(dialog()).toBeNull();
    expect(
      screen.getByText("This is how clients see your page")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Request a tattoo" })
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Request Fine-line piece, priced by quote",
      })
    ).toBeNull();
    expect(screen.getByText("Fine-line piece")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Open photo: Fine-line peony" })
    );
    expect(
      within(dialog()!).queryByRole("button", {
        name: "I want something like this",
      })
    ).toBeNull();
  });

  it("sends an artist viewing someone else's page back to their dashboard", () => {
    m.user = { id: "artist-kai", name: "Kai Chen", role: "artist" };
    mount("/mia-rossi");
    expect(screen.getByRole("link", { name: /Home/ })).toHaveAttribute(
      "href",
      "/dashboard"
    );
  });

  it("moves through the work with the arrow keys from anywhere in the viewer", () => {
    mount("/mia-rossi");
    fireEvent.click(
      screen.getByRole("button", { name: "Open photo: Fine-line peony" })
    );
    const viewer = dialog()!;
    expect(within(viewer).getByText("1 of 2")).toBeInTheDocument();
    fireEvent.keyDown(viewer, { key: "ArrowRight" });
    expect(within(viewer).getByText("2 of 2")).toBeInTheDocument();
    fireEvent.keyDown(within(viewer).getByRole("button", { name: "Close" }), {
      key: "ArrowLeft",
    });
    expect(within(viewer).getByText("1 of 2")).toBeInTheDocument();
  });

  it("starts a request without a blank photo from a video that has no poster", () => {
    m.profile = profile({
      portfolio: [
        {
          id: 2,
          imageUrl: "",
          description: "Process: dotwork shading",
          sortOrder: 0,
          mediaType: "video",
          videoUrl: "https://cdn/process.mp4",
        },
      ],
    });
    mount("/mia-rossi");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Open video: Process: dotwork shading",
      })
    );
    fireEvent.click(
      within(dialog()!).getByRole("button", {
        name: "I want something like this",
      })
    );
    const sheet = screen
      .getByRole("heading", { name: "Request a tattoo" })
      .closest<HTMLElement>("[role='dialog']")!;
    expect(
      within(sheet).getByRole("heading", { name: "Request a tattoo" })
    ).toBeInTheDocument();
    expect(within(sheet).queryByRole("img")).toBeNull();
    expect(within(sheet).getByText("Optional")).toBeInTheDocument();
  });

  it("says bookings are paused, and lets a client message the artist", async () => {
    m.profile = profile({ bookingEnabled: false });
    m.user = { id: "sam", name: "Sam Carter", role: "client" };
    m.getOrCreate.mockResolvedValue({ id: 101 });
    mount("/book/mia-rossi");
    expect(dialog()).toBeNull();
    expect(
      screen.getByRole("button", { name: "Bookings are paused" })
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Message Mia" }));
    expect(await screen.findByText("Chat open")).toBeInTheDocument();
    expect(m.getOrCreate).toHaveBeenCalledWith({
      artistId: "artist-mia",
      clientId: "sam",
    });
  });

  it("says a missing page is unavailable, and offers a retry for other failures", () => {
    m.profile = undefined;
    m.error = { data: { code: "NOT_FOUND" }, message: "Artist not found" };
    m.user = { id: "sam", name: "Sam Carter", role: "client" };
    mount("/book/nobody");
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "This booking page is unavailable",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "This artist’s booking page is unavailable. Check the link with your artist."
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByText("This page didn’t load")).toBeNull();
    expect(screen.getByRole("link", { name: /My booking/ })).toHaveAttribute(
      "href",
      "/home"
    );
  });

  it("offers a retry, not the unavailable page, for a network error", () => {
    m.profile = undefined;
    // a fetch that never reached the server has no tRPC code
    m.error = { data: undefined, message: "Failed to fetch" };
    mount("/mia-rossi");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This page didn’t load"
    );
    expect(
      screen.getByRole("button", { name: "Try again" })
    ).toBeInTheDocument();
    expect(screen.queryByText("This booking page is unavailable")).toBeNull();
  });

  it("offers a retry when the page did not load", () => {
    m.profile = undefined;
    m.error = { data: { code: "INTERNAL_SERVER_ERROR" }, message: "x" };
    mount("/mia-rossi");
    expect(
      screen.getByRole("button", { name: "Try again" })
    ).toBeInTheDocument();
  });
});

describe("the artist's page: prices and studio the artist chose to show", () => {
  const priced = {
    name: "Flash",
    description: "From the sheet",
    priceCents: 40000,
    durationMinutes: 180,
    sittings: 1,
  };

  it("shows exactly today's page when nothing is shown", () => {
    m.profile = profile({ depositPercent: null, studio: null });
    mount("/mia-rossi");
    expect(screen.getByText("By quote")).toBeInTheDocument();
    expect(screen.queryByText(/A\$4/)).toBeNull();
    expect(screen.queryByText(/% deposit/)).toBeNull();
    expect(screen.getByText("A deposit holds your date")).toBeInTheDocument();
    expect(
      screen.getByText("Mia sends a price before you pay anything")
    ).toBeInTheDocument();
    expect(screen.queryByText("Studio")).toBeNull();
  });

  it("shows the price, length, sittings, deposit and size hint the server sent", () => {
    m.profile = profile({
      services: [
        priced,
        {
          name: "Sleeve",
          description: "",
          priceCents: 120000,
          durationMinutes: 360,
          sittings: 4,
        },
        { name: "Fine-line piece", description: "One sitting." },
      ],
      depositPercent: 25,
      depositFixed: true,
    });
    mount("/mia-rossi");
    expect(screen.getByText("From A$400")).toBeInTheDocument();
    expect(screen.getByText("3 h · 1 sitting")).toBeInTheDocument();
    // a sleeve's price is of one sitting, and the whole is that times the sittings, as the quote is
    expect(screen.getByText("From A$1,200 a sitting")).toBeInTheDocument();
    expect(
      screen.getByText("6 h each · 4 sittings · from A$4,800 in all")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Request Sleeve, from A$1,200 a sitting, 6 h each, 4 sittings, from A$4,800 in all",
      })
    ).toBeInTheDocument();
    expect(screen.getByText("By quote")).toBeInTheDocument();
    expect(
      screen.getByText("A 25% deposit holds your date")
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Usually a half day, from A$400. Mia sends a price before you pay anything"
      )
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Request Flash, from A$400, 3 h, 1 sitting",
      })
    );
    expect(within(dialog()!).getByText("Flash")).toBeInTheDocument();
  });

  it("calls the deposit the usual one where the plan lets a quote set another", () => {
    m.profile = profile({
      services: [priced],
      depositPercent: 30,
      depositFixed: false,
    });
    mount("/mia-rossi");
    expect(
      screen.getByText("Usually a 30% deposit holds your date")
    ).toBeInTheDocument();
    expect(screen.queryByText("A 30% deposit holds your date")).toBeNull();
  });

  it("does not state a percentage firmly when the server did not say the plan fixes it", () => {
    m.profile = profile({ services: [priced], depositPercent: 30 });
    mount("/mia-rossi");
    expect(
      screen.getByText("Usually a 30% deposit holds your date")
    ).toBeInTheDocument();
  });

  it("shows a price without a length, and no size hint", () => {
    m.profile = profile({
      services: [{ name: "Flash", description: "", priceCents: 15000 }],
      depositPercent: 30,
    });
    mount("/mia-rossi");
    expect(screen.getByText("From A$150")).toBeInTheDocument();
    expect(screen.queryByText(/^Usually .*, from A\$/)).toBeNull();
  });

  it("shows the studio line only when the server sent it", () => {
    m.profile = profile({
      studio: { name: "Ink Room", address: "12 Smith St, Fitzroy" },
    });
    mount("/mia-rossi");
    expect(screen.getByText("Ink Room")).toBeInTheDocument();
    expect(screen.getByText("12 Smith St, Fitzroy")).toBeInTheDocument();
  });
});
