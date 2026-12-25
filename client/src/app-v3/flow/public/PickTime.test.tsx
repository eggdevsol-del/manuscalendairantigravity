import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  user: null as any,
  openings: undefined as unknown,
  openingInputs: [] as unknown[],
  create: vi.fn(),
  plan: null as any,
  native: false,
  /** What the page asked to be read again, by its path. */
  invalidated: [] as string[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: m.user, loading: false }),
}));
vi.mock("@/lib/platform", () => ({ isNativeApp: () => m.native }));
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return (input: unknown, options: any) => {
            if (name === "booking.publicOpenings") {
              m.openingInputs.push(input);
              return {
                data: options?.enabled === false ? undefined : m.openings,
                isLoading: false,
                isError: false,
                refetch: vi.fn(),
              };
            }
            if (name === "sessionPlans.getById")
              return {
                data: m.plan,
                isLoading: false,
                isFetching: false,
                error: null,
                refetch: async () => ({}),
              };
            return {
              data: undefined,
              isLoading: false,
              refetch: async () => ({}),
            };
          };
        if (key === "useMutation")
          return () => ({
            mutateAsync:
              name === "sessionPlans.createFromService" ? m.create : vi.fn(),
            isPending: false,
          });
        if (key === "useUtils") return () => node([]);
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => {
        if (path.at(-1) === "invalidate") m.invalidated.push(path.join("."));
      },
    });
  return { trpc: node([]) };
});
// Stripe's form stands in as a labelled box with the amount it was opened for
vi.mock("../pay/PayParts", async original => ({
  ...(await original<typeof import("../pay/PayParts")>()),
  PayCard: (props: { amountCents: number; clientSecret: string }) => (
    <section aria-label="Card details">
      Card form for {props.amountCents} with {props.clientSecret}
    </section>
  ),
}));
vi.mock("../pay/OfferPick", () => ({ PlanOffers: () => null }));
vi.mock("../client/FormsSheet", () => ({ FormsSheet: () => null }));
vi.mock("../../components/ReportDialog", () => ({ ReportDialog: () => null }));

import { PickTime, returnPath, type BookNowService } from "./PickTime";
import { ArtistPage, type PublicArtistProfile } from "./ArtistPage";
import { PlanPay } from "../pay/PlanPay";

const ZONE = "Australia/Brisbane";
// Tuesday 2 March 2027, 9:00 and 9:30 am, and Wednesday 3 March, 1:00 pm, in Brisbane
const TUE_9 = "2027-03-01T23:00:00.000Z";
const TUE_930 = "2027-03-01T23:30:00.000Z";
const WED_1 = "2027-03-03T03:00:00.000Z";
const FLASH: BookNowService = { name: "Flash", priceCents: 20000, minutes: 60 };
const client = { id: "kai", role: "client", birthday: "1990-01-01" };

const openingsFor = (starts: string[]) => ({
  timeZone: ZONE,
  services: [
    { serviceName: "Flash", minutes: 60, nextOpening: starts[0] ?? null },
  ],
  starts,
});

function sheet(
  viewer: { id: string; role: string } | null,
  over: Partial<Parameters<typeof PickTime>[0]> = {}
) {
  const onSignIn = vi.fn();
  const onRequest = vi.fn();
  const onClose = vi.fn();
  render(
    <Router hook={memoryLocation({ path: "/mia" }).hook}>
      <PickTime
        open
        onClose={onClose}
        slug="mia"
        artistName="Mia Rossi"
        service={FLASH}
        depositPercent={25}
        viewer={viewer}
        onSignIn={onSignIn}
        onRequest={onRequest}
        {...over}
      />
    </Router>
  );
  return { onSignIn, onRequest, onClose };
}

const pickTime = (label: RegExp | string) =>
  fireEvent.click(screen.getByRole("button", { name: label }));
async function slide(name: RegExp) {
  const bar = screen.getByRole("button", { name });
  await act(async () => {
    fireEvent.keyDown(bar, { key: "Enter" });
  });
}
const tickTerms = () => fireEvent.click(screen.getByRole("checkbox"));

beforeEach(() => {
  m.user = client;
  m.openings = openingsFor([TUE_9, TUE_930, WED_1]);
  m.openingInputs = [];
  m.invalidated = [];
  m.create.mockReset();
  m.plan = null;
  m.native = false;
});
afterEach(() => {
  window.sessionStorage.clear();
});

describe("the Pick a time sheet", () => {
  it("asks for 12 starts at most, 3 a day, for the named service, and lists them by day on the artist's clock", () => {
    sheet(client);
    expect(m.openingInputs[0]).toEqual({
      slug: "mia",
      serviceName: "Flash",
      limit: 12,
      perDay: 3,
    });
    const tuesday = screen.getByRole("group", { name: /Times on Tue 2 Mar/ });
    expect(
      within(tuesday)
        .getAllByRole("button")
        .map(b => b.textContent)
    ).toEqual(["9:00 am", "9:30 am"]);
    expect(
      screen.getByRole("group", { name: /Times on Wed 3 Mar/ })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/A A\$50\.00 deposit and its booking fee book the time/)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pick a time" })).toBeDisabled();
  });

  it("sends a signed-out visitor to sign in with the time they picked", () => {
    const { onSignIn } = sheet(null);
    pickTime("9:30 am");
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in to book this time" })
    );
    expect(onSignIn).toHaveBeenCalledWith(TUE_930);
    expect(m.create).not.toHaveBeenCalled();
  });

  it("brings them back to the page with the service and time, as a path on this site only", () => {
    expect(returnPath("/mia", "Flash & lines", TUE_9)).toBe(
      `/mia?book=Flash+%26+lines&at=${encodeURIComponent(TUE_9)}`
    );
    expect(returnPath("//evil.example", "Flash", null)).toBe("/?book=Flash");
  });

  it("opens again on a time picked before signing in", () => {
    sheet(client, { initialStart: WED_1 });
    expect(
      screen.getByRole("button", { name: /^Book Wed 3 Mar, 1:00 pm/ })
    ).toBeEnabled();
  });

  it("says when there is nothing to book, and offers a request instead", () => {
    m.openings = openingsFor([]);
    const { onRequest } = sheet(client);
    expect(
      screen.getByText("No openings to book right now")
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Send a request instead" })
    );
    expect(onRequest).toHaveBeenCalled();
  });

  it("is only for client accounts", () => {
    sheet({ id: "ari", role: "artist" });
    pickTime("9:00 am");
    expect(
      screen.getByText("Use a client account to book.")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Book Tue 2 Mar/ })
    ).toBeDisabled();
  });
});

describe("paying for the time picked", () => {
  const toPay = () => {
    pickTime("9:00 am");
    fireEvent.click(screen.getByRole("button", { name: /^Book Tue 2 Mar/ }));
  };
  const booked = {
    sessionPlanId: 41,
    conversationId: 7,
    clientSecret: "secret_41",
    depositTotalCents: 5000,
    platformFeeCents: 500,
    totalCents: 5500,
    holdUntil: "2027-03-01T00:15:00.000Z",
  };
  const heldPlan = () => ({
    id: 41,
    status: "pending",
    source: "booknow",
    holdUntil: new Date(Date.now() + 15 * 60000).toISOString(),
    expiresAt: null,
    lapsed: false,
    requiresDeposit: true,
    paymentState: null,
    depositRecorded: false,
    totalEstimateCents: 20000,
    depositTotalCents: 5000,
    platformFeeCents: 500,
    offerSummary: null,
    message: { metadata: "{}" },
    items: [
      {
        id: 1,
        sessionIndex: 1,
        appointmentId: null,
        startsAt: TUE_9,
        durationMinutes: 60,
        estimateCents: 20000,
        depositCents: 5000,
      },
    ],
    artist: { name: "Mia Rossi" },
  });

  it("shows what it comes to, waits for the terms, then holds the time and opens the card form for the server's figure", async () => {
    m.create.mockResolvedValue(booked);
    m.plan = heldPlan();
    sheet(client);
    toPay();
    expect(screen.getAllByText("A$55.00").length).toBeGreaterThan(0);
    expect(
      screen.getByText(/Sliding holds this time for you for 15 minutes/)
    ).toBeInTheDocument();
    const bar = screen.getByRole("button", { name: /Slide to pay A\$55\.00/ });
    expect(bar).toBeDisabled();
    await slide(/Slide to pay A\$55\.00/);
    expect(m.create).not.toHaveBeenCalled();
    expect(screen.getByText("Agree to the terms to book.")).toBeInTheDocument();
    tickTerms();
    await slide(/Slide to pay A\$55\.00/);
    expect(m.create).toHaveBeenCalledTimes(1);
    const sent = m.create.mock.calls[0][0];
    expect(sent).toEqual({
      artistSlug: "mia",
      serviceName: "Flash",
      startsAt: TUE_9,
      expectedPriceCents: 20000,
      expectedMinutes: 60,
      requestId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      ),
      acceptedTerms: true,
    });
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Card details" })
      ).toHaveTextContent("Card form for 5500 with secret_41")
    );
  });

  it("shows the artist's cancellation policy before the slide, and sends it back", async () => {
    m.create.mockResolvedValue(booked);
    m.plan = heldPlan();
    sheet(client, {
      policy: { text: "A week's notice, please.", custom: true },
    });
    toPay();
    const box = screen.getByRole("region", { name: "Cancellation policy" });
    expect(box).toHaveTextContent("A week's notice, please.");
    expect(box).toHaveTextContent(
      "Your rights under consumer law still apply."
    );
    expect(document.body).not.toHaveTextContent(/booking terms/i);
    tickTerms();
    await slide(/Slide to pay A\$55\.00/);
    expect(m.create.mock.calls[0][0].policyShown).toBe(
      "A week's notice, please."
    );
  });

  it("never opens the card form for a figure the client did not agree to, and agrees to the new one on the next slide", async () => {
    m.create.mockResolvedValue({ ...booked, totalCents: 6000 });
    m.plan = heldPlan();
    sheet(client);
    toPay();
    tickTerms();
    await slide(/Slide to pay A\$55\.00/);
    expect(
      screen.getByText(/The amount changed to A\$60\.00/)
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Card details" })).toBeNull();
    await slide(/Slide to pay A\$60\.00/);
    // the same pick is sent with the same request id
    expect(m.create.mock.calls[1][0].requestId).toBe(
      m.create.mock.calls[0][0].requestId
    );
    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Card details" })
      ).toBeInTheDocument()
    );
  });

  it("asks for another time when it was just taken, with nothing charged", async () => {
    m.create.mockRejectedValue({
      message: "That time has just been taken. Pick another.",
      data: { code: "CONFLICT" },
    });
    sheet(client);
    toPay();
    tickTerms();
    await slide(/Slide to pay/);
    expect(
      screen.getByText(
        "That time has just been taken. Pick another. Nothing was charged."
      )
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pick another time" }));
    expect(
      screen.getByRole("group", { name: /Times on Tue 2 Mar/ })
    ).toBeInTheDocument();
  });

  it("points to a request when the service can no longer be booked now", async () => {
    m.create.mockRejectedValue({
      message:
        "This service can't be booked online right now. Send a request instead.",
      data: { code: "CONFLICT" },
    });
    const { onRequest } = sheet(client);
    toPay();
    tickTerms();
    await slide(/Slide to pay/);
    fireEvent.click(screen.getByRole("button", { name: "Send a request" }));
    expect(onRequest).toHaveBeenCalled();
  });

  it("reads the account again after a booking that gave a date of birth, and only then", async () => {
    m.create.mockResolvedValue(booked);
    m.plan = heldPlan();
    m.user = { ...client, birthday: null };
    sheet(client);
    toPay();
    tickTerms();
    fireEvent.change(screen.getByLabelText("Date of birth"), {
      target: { value: "1990-03-02" },
    });
    await slide(/Slide to pay/);
    expect(m.create.mock.calls[0][0].birthdate).toBe("1990-03-02");
    expect(m.invalidated).toContain("auth.me.invalidate");
    cleanup();
    m.invalidated = [];
    m.user = client;
    sheet(client);
    toPay();
    tickTerms();
    await slide(/Slide to pay/);
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(m.invalidated).not.toContain("auth.me.invalidate");
  });

  it("asks an account with no date of birth for one, and sends it", async () => {
    m.user = { ...client, birthday: null };
    m.create.mockRejectedValue({
      message: "Tattoo bookings are for people aged 18 or over.",
      data: { code: "BAD_REQUEST" },
    });
    sheet(client);
    toPay();
    tickTerms();
    expect(
      screen.getByText("Add your date of birth to book.")
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Date of birth"), {
      target: { value: "2009-03-02" },
    });
    await slide(/Slide to pay/);
    expect(m.create.mock.calls[0][0].birthdate).toBe("2009-03-02");
    expect(
      screen.getByText("Tattoo bookings are for people aged 18 or over.")
    ).toBeInTheDocument();
  });
});

describe("Book now on the artist's page", () => {
  const artist = (
    over: Partial<PublicArtistProfile> = {}
  ): PublicArtistProfile => ({
    id: "artist-mia",
    displayName: "Mia Rossi",
    avatar: null,
    slug: "mia",
    city: null,
    bio: null,
    showCity: false,
    bookingEnabled: true,
    depositPercent: 25,
    depositFixed: true,
    services: [
      {
        name: "Flash",
        description: "",
        priceCents: 20000,
        durationMinutes: 60,
        sittings: 1,
        bookNow: true,
      },
      { name: "Sleeve", description: "" },
    ],
    keywords: [],
    portfolio: [],
    ...over,
  });
  function page(
    profile = artist(),
    viewer: { id: string; role: string } | null = null,
    path = "/mia"
  ) {
    const location = memoryLocation({ path, record: true });
    window.history.replaceState(null, "", path);
    render(
      <Router hook={location.hook}>
        <ArtistPage artist={profile} viewer={viewer} slug="mia" />
      </Router>
    );
    return location;
  }

  it("shows only for a service the artist lets clients book now, with openings on", () => {
    page();
    expect(
      screen.getByRole("button", { name: "Book now" })
    ).toBeInTheDocument();
  });

  it.each([
    ["openings are off", () => ((m.openings = null), artist())],
    ["the page is paused", () => artist({ bookingEnabled: false })],
    [
      "the price is not shown",
      () =>
        artist({
          services: [{ name: "Flash", description: "", bookNow: true }],
        }),
    ],
    ["no deposit is shown", () => artist({ depositPercent: null })],
  ])("is not offered when %s", (_, make) => {
    page(make());
    expect(
      screen.queryByRole("button", { name: /^Book (now|Flash)/ })
    ).toBeNull();
  });

  it("is not offered to an artist", () => {
    page(artist(), { id: "ari", role: "artist" });
    expect(screen.queryByRole("button", { name: /Book now/ })).toBeNull();
  });

  it("is offered in the iPhone and Android apps, with the way back through sign in kept", () => {
    m.native = true;
    const location = page();
    fireEvent.click(screen.getByRole("button", { name: "Book now" }));
    pickTime("9:30 am");
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in to book this time" })
    );
    expect(window.sessionStorage.getItem("tattoi-return-to")).toBe(
      `/mia?book=Flash&at=${encodeURIComponent(TUE_930)}`
    );
    expect(location.history?.at(-1)).toBe("/login");
  });

  it("keeps the way back when a visitor goes to sign in, then opens on that time when they return", () => {
    const location = page();
    fireEvent.click(screen.getByRole("button", { name: "Book now" }));
    pickTime("9:30 am");
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in to book this time" })
    );
    expect(window.sessionStorage.getItem("tattoi-return-to")).toBe(
      `/mia?book=Flash&at=${encodeURIComponent(TUE_930)}`
    );
    expect(location.history?.at(-1)).toBe("/login");
  });

  it("opens the sheet on the service and time from the way back, and tidies the address", async () => {
    const location = page(
      artist(),
      client,
      `/mia?book=Flash&at=${encodeURIComponent(WED_1)}`
    );
    expect(
      await screen.findByRole("button", { name: /^Book Wed 3 Mar, 1:00 pm/ })
    ).toBeEnabled();
    expect(location.history?.at(-1)).toBe("/mia");
  });
});

describe("a book-now plan in its Pay sheet", () => {
  const plan = (over: Record<string, unknown> = {}) => ({
    id: 41,
    status: "pending",
    source: "booknow",
    holdUntil: new Date(Date.now() + 10 * 60000).toISOString(),
    expiresAt: null,
    lapsed: false,
    requiresDeposit: true,
    paymentState: null,
    depositRecorded: false,
    totalEstimateCents: 20000,
    depositTotalCents: 5000,
    platformFeeCents: 500,
    offerSummary: null,
    message: { metadata: "{}" },
    items: [
      {
        id: 1,
        sessionIndex: 1,
        appointmentId: null,
        startsAt: TUE_9,
        durationMinutes: 60,
        estimateCents: 20000,
        depositCents: 5000,
      },
    ],
    artist: { name: "Mia Rossi" },
    ...over,
  });
  const show = () =>
    render(
      <Router hook={memoryLocation({ path: "/pay" }).hook}>
        <PlanPay sessionPlanId={41} conversationId={7} onClose={() => {}} />
      </Router>
    );

  it("says how long the time is held while it can still be paid, and lets it go in its own words", () => {
    m.plan = plan();
    show();
    expect(screen.getByText(/Held for you until/)).toBeInTheDocument();
    expect(screen.queryByText(/Decline quote/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Let this time go" }));
    expect(
      screen.getByRole("group", { name: "Let this time go?" })
    ).toBeInTheDocument();
  });

  it("closes once its hold has ended, with nothing charged", () => {
    m.plan = plan({
      holdUntil: new Date(Date.now() - 60000).toISOString(),
    });
    show();
    expect(screen.getByText("This time is no longer held")).toBeInTheDocument();
    expect(screen.getByText(/Nothing was charged/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Slide to pay/ })).toBeNull();
  });

  it("is closed the same way once the sweep let it go", () => {
    m.plan = plan({ status: "withdrawn", requiresDeposit: false });
    show();
    expect(screen.getByText("This time is no longer held")).toBeInTheDocument();
    expect(screen.queryByText(/took this quote back/)).toBeNull();
  });

  it("still confirms a payment on its way after the hold ended, never saying it was let go", () => {
    m.plan = plan({
      holdUntil: new Date(Date.now() - 60000).toISOString(),
      paymentState: "processing",
    });
    show();
    expect(screen.queryByText("This time is no longer held")).toBeNull();
  });
});
