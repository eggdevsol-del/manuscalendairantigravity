import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";
import { ClientFeedTab } from "./ClientFeedTab";

/** One artist as auth.listArtists sends it: the type check fails if a field here is not the server's. */
type ListedArtist =
  inferRouterOutputs<AppRouter>["auth"]["listArtists"][number];

const fixtures = vi.hoisted(() => ({
  user: { id: "client-1" } as { id: string } | null,
  navigate: vi.fn(),
  createChat: vi.fn(),
  invalidate: vi.fn(),
  toggleFavourite: vi.fn(),
  artist: {
    id: "ella",
    name: "Ella",
    avatar: null,
    bio: null,
    instagramUsername: null,
    city: "Brisbane",
    businessName: null,
    displayName: null,
    businessAddress: null,
    funnelBannerUrl: null,
    keywords: "Fine Line",
    publicSlug: "ella-ink",
    lat: null,
    lng: null,
    bookingEnabled: true,
    bookingCount: 0,
    distance: null,
  } as ListedArtist,
  page: undefined as unknown,
  pageError: null as unknown,
  pageInputs: [] as unknown[],
  refetchPage: vi.fn(),
}));

vi.mock("wouter", () => ({ useLocation: () => ["/home", fixtures.navigate] }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: fixtures.user }),
}));
vi.mock("@/features/client-profile/useFavourites", () => ({
  useFavourites: () => ({
    isFavourited: () => false,
    toggleFavourite: fixtures.toggleFavourite,
  }),
}));
vi.mock("@/features/client-profile/ArtistMapOverlay", () => ({
  ArtistMapOverlay: () => null,
}));
vi.mock("@/features/client-profile/PortfolioExpand", () => ({
  PortfolioExpand: ({ artistName }: { artistName: string }) => (
    <p>{artistName} artwork</p>
  ),
}));
vi.mock("@/app-v3/flow/public", () => ({
  RequestSheet: (props: {
    open: boolean;
    onClose: () => void;
    artist: { id: string; slug: string; bookingEnabled: boolean };
  }) =>
    props.open ? (
      <div role="dialog" aria-label="Request a tattoo">
        {JSON.stringify(props.artist)}
        <button onClick={props.onClose}>Close sheet</button>
      </div>
    ) : null,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    feed: {
      getArtistPublicProfile: {
        useQuery: (input: unknown, options: { enabled: boolean }) => {
          if (options.enabled) fixtures.pageInputs.push(input);
          return {
            data: options.enabled ? fixtures.page : undefined,
            error: options.enabled ? fixtures.pageError : null,
            isFetching: false,
            refetch: fixtures.refetchPage,
          };
        },
      },
    },
    useUtils: () => ({
      conversations: { list: { invalidate: fixtures.invalidate } },
    }),
    auth: {
      listArtists: {
        useQuery: () => ({ data: [fixtures.artist], isLoading: false }),
      },
    },
    conversations: {
      getOrCreate: {
        useMutation: () => ({ mutateAsync: fixtures.createChat }),
      },
    },
  },
}));

describe("Discover artist card controls in the Home feed", () => {
  beforeEach(() => {
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    fixtures.user = { id: "client-1" };
    fixtures.navigate.mockReset();
    fixtures.createChat.mockReset();
    fixtures.invalidate.mockReset().mockResolvedValue(undefined);
    fixtures.toggleFavourite.mockReset();
    fixtures.refetchPage.mockReset();
    fixtures.artist.bookingEnabled = true;
    fixtures.page = {
      displayName: "Ella",
      slug: "ella-ink",
      bookingEnabled: true,
      services: [],
    };
    fixtures.pageError = null;
    fixtures.pageInputs = [];
  });
  afterEach(() => vi.restoreAllMocks());

  it("keeps portfolio, favourite and consultation actions independent without nested buttons", async () => {
    const { container } = render(
      <ClientFeedTab conversations={[]} setIsShopExpanded={vi.fn()} />
    );
    expect(container.querySelector("button button")).toBeNull();
    const portfolio = screen.getByRole("button", {
      name: "View Ella's portfolio",
    });
    fireEvent.click(screen.getByRole("button", { name: "Add to favourites" }));
    expect(fixtures.toggleFavourite).toHaveBeenCalledWith("ella");
    expect(portfolio).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(
      screen.getByRole("button", { name: "Request consultation with Ella" })
    );
    expect(
      screen.getByRole("dialog", { name: "Request a tattoo" })
    ).toHaveTextContent('"slug":"ella-ink"');
    expect(fixtures.pageInputs).toContainEqual({ artistId: "ella" });
    expect(portfolio).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "Close sheet" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    fireEvent.click(portfolio);
    expect(screen.getByText("Ella artwork")).toBeInTheDocument();
    expect(portfolio).toHaveAttribute("aria-expanded", "true");
    expect(fixtures.createChat).not.toHaveBeenCalled();
    expect(fixtures.navigate).not.toHaveBeenCalled();
  });

  it("says bookings are paused on the card and passes it to the request sheet", () => {
    fixtures.artist.bookingEnabled = false;
    fixtures.page = {
      displayName: "Ella",
      slug: "ella-ink",
      bookingEnabled: false,
      services: [],
    };
    render(<ClientFeedTab conversations={[]} setIsShopExpanded={vi.fn()} />);
    // before any tap: the artist's page has not been asked for
    expect(screen.getByText("Bookings are paused")).toBeInTheDocument();
    expect(fixtures.pageInputs).toEqual([]);
    expect(
      screen.queryByRole("button", { name: /^Request consultation/ })
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Bookings are paused with Ella" })
    );
    expect(screen.getByRole("dialog")).toHaveTextContent(
      '"bookingEnabled":false'
    );
  });

  it("says why a request could not open and offers another try", () => {
    fixtures.page = undefined;
    fixtures.pageError = new Error("Artist not found");
    render(<ClientFeedTab conversations={[]} setIsShopExpanded={vi.fn()} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Request consultation with Ella" })
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Artist not found");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(fixtures.refetchPage).toHaveBeenCalledTimes(1);
  });

  it("keeps chat creation independent of expansion and provides a working retry", async () => {
    fixtures.createChat
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce({ id: 71 });
    render(<ClientFeedTab conversations={[]} setIsShopExpanded={vi.fn()} />);
    const portfolio = screen.getByRole("button", {
      name: "View Ella's portfolio",
    });
    fireEvent.click(screen.getByRole("button", { name: "Chat with Ella" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Chat couldn't open"
    );
    expect(portfolio).toHaveAttribute("aria-expanded", "false");
    expect(fixtures.navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry chat" }));
    await waitFor(() =>
      expect(fixtures.navigate).toHaveBeenCalledWith("/chat/71")
    );
    expect(fixtures.createChat).toHaveBeenCalledWith({
      artistId: "ella",
      clientId: "client-1",
    });
    expect(fixtures.invalidate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shares pending protection between the portfolio Message and header Chat controls", async () => {
    let resolveChat!: (conversation: { id: number }) => void;
    fixtures.createChat.mockReturnValue(
      new Promise(resolve => {
        resolveChat = resolve;
      })
    );
    render(<ClientFeedTab conversations={[]} setIsShopExpanded={vi.fn()} />);
    fireEvent.click(
      screen.getByRole("button", { name: "View Ella's portfolio" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Message Ella" }));
    const pendingControls = screen.getAllByRole("button", {
      name: /Opening chat/,
    });
    expect(pendingControls).toHaveLength(2);
    for (const control of pendingControls) {
      expect(control).toBeDisabled();
      fireEvent.click(control);
    }
    expect(fixtures.createChat).toHaveBeenCalledTimes(1);
    resolveChat({ id: 81 });
    await waitFor(() =>
      expect(fixtures.navigate).toHaveBeenCalledWith("/chat/81")
    );
  });
});
