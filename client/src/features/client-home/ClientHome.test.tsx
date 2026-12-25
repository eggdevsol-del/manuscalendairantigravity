import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router, Switch, Route } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import type { ClientConversation, ListedArtist } from "./artistList";

/** One artist as auth.listArtists sends it: the type check fails if a field here is not the server's. */
const ella: ListedArtist = {
  id: "ella",
  name: "Ella Reid",
  avatar: null,
  bio: null,
  instagramUsername: null,
  city: "Brisbane",
  businessName: null,
  displayName: "Ella",
  businessAddress: null,
  funnelBannerUrl: null,
  keywords: "Fine Line, Botanical",
  publicSlug: "ella-ink",
  lat: "-27.47",
  lng: "153.03",
  bookingEnabled: true,
  bookingCount: 3,
  distance: null,
};
const rory: ListedArtist = {
  ...ella,
  id: "rory",
  name: "Rory Vale",
  displayName: null,
  city: "Hobart",
  keywords: "Japanese",
  publicSlug: null,
  lat: null,
  lng: null,
  bookingEnabled: false,
  bookingCount: 0,
};

const m = vi.hoisted(() => ({
  lists: {} as Record<string, unknown>,
  errors: {} as Record<string, unknown>,
  inputs: {} as Record<string, unknown[]>,
  refetch: vi.fn(),
  createChat: vi.fn(),
  toggle: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: "client-1", name: "Jo Bloggs", role: "client", avatar: null },
    loading: false,
  }),
}));
vi.mock("@/contexts/BottomNavContext", () => {
  const nav = { setBottomNavHidden: vi.fn() };
  return { useBottomNav: () => nav };
});
vi.mock("@/lib/trpc", () => {
  const query = (name: string) => (input: unknown) => {
    (m.inputs[name] ??= []).push(input);
    const data = m.lists[name];
    const error = m.errors[name] ?? null;
    return {
      data,
      error,
      isLoading: data === undefined && !error,
      isError: !!error,
      isFetchNextPageError: !!error && data !== undefined,
      refetch: () => m.refetch(name),
      fetchNextPage: () => m.refetch(`${name} next`),
      hasNextPage: false,
    };
  };
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery" || key === "useInfiniteQuery")
          return query(name);
        if (key === "useMutation")
          return () => ({
            mutateAsync: m.createChat,
            mutate: name === "favourites.toggle" ? m.toggle : vi.fn(),
            isPending: false,
          });
        if (key === "useUtils") return () => node([]);
        if (key === "invalidate") return m.invalidate;
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});
vi.mock("@/app-v3/components/Offers", () => ({ ClientOffers: () => null }));
vi.mock("@/app-v3/components/ReportDialog", () => ({
  ReportDialog: () => null,
}));
vi.mock("@/hooks/useVideoPool", () => ({
  useVideoPool: () => ({ isInView: false, containerRef: { current: null } }),
  setGlobalMuted: vi.fn(),
}));
// the tiles and pins need a real map; what is drawn over them does not
vi.mock("react-leaflet", () => ({
  MapContainer: () => <div>map tiles</div>,
  TileLayer: () => null,
  useMap: () => ({}),
  useMapEvents: () => null,
}));
globalThis.IntersectionObserver ||= class {
  observe() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;

import { NavProvider } from "@/app-v3/flow";
import ClientHome from "./ClientHome";

const card = {
  id: 7,
  artistId: "ella",
  artistName: "Ella",
  artistAvatar: null,
  artistCity: "Brisbane",
  artistSlug: "ella-ink",
  bookingEnabled: true,
  keywords: ["Fine Line"],
  tags: [],
  imageUrl: "/fern.jpg",
  description: "Fern",
  createdAt: null,
  likeCount: 0,
  isLiked: false,
  mediaType: "image",
  videoUrl: null,
};
const page = {
  id: "ella",
  displayName: "Ella",
  avatar: null,
  slug: "ella-ink",
  city: null,
  bio: null,
  showCity: false,
  bookingEnabled: true,
  services: [],
  keywords: [],
  portfolio: [],
};
const chat = (patch: Record<string, unknown> = {}) =>
  ({
    id: 42,
    unreadCount: 2,
    otherUser: {
      id: "ella",
      name: "Ella",
      avatar: null,
      publicSlug: "ella-ink",
    },
    ...patch,
  }) as unknown as ClientConversation;

function mount(path = "/discover?view=artists") {
  const location = memoryLocation({ path, record: true });
  render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <NavProvider home="/home">
        <Switch>
          <Route path="/discover" component={ClientHome} />
          <Route path="/home">The real home</Route>
          <Route>Somewhere else</Route>
        </Switch>
      </NavProvider>
    </Router>
  );
  return location;
}

beforeEach(() => {
  m.lists = {
    "auth.listArtists": [ella, rory],
    "conversations.list": [],
    "favourites.list": [],
    "feed.getDiscoverFeed": { pages: [{ cards: [card], nextCursor: null }] },
    "feed.getPublicArtistProfile": page,
    "feed.getArtistPublicProfile": { ...page, email: null },
    "feed.getArtistFeed": { cards: [card] },
  };
  m.errors = {};
  m.inputs = {};
  m.refetch.mockReset();
  m.createChat.mockReset();
  m.toggle.mockReset();
});

describe("Discover's bar", () => {
  it("goes home with Back and with the house, and has no second home of its own", () => {
    mount("/discover");
    expect(screen.getByRole("heading", { name: "Discover" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute(
      "href",
      "/home"
    );
    expect(screen.getByRole("link", { name: "Your profile" })).toHaveAttribute(
      "href",
      "/profile"
    );
    expect(
      screen.queryByRole("button", { name: "Your artists and bookings" })
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("The real home")).toBeVisible();
  });

  it("opens Find artists, and Back returns to the artwork", () => {
    mount("/discover");
    fireEvent.click(screen.getByRole("link", { name: "Find artists" }));
    expect(screen.getByRole("heading", { name: "Find artists" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { name: "Discover" })).toBeVisible();
  });
});

describe("the artwork feed", () => {
  it("opens the artist's page and returns straight to the feed", async () => {
    mount("/discover");
    fireEvent.click(screen.getByRole("button", { name: "View artist" }));
    expect(
      screen.getByRole("button", { name: "Request a tattoo" })
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Discover" }));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Ella’s page" })).toBeNull()
    );
    // no half-open artwork view left behind
    expect(document.querySelector(".artist-focus-pill")).toBeNull();
  });

  it("says when the feed did not load, and tries again", () => {
    delete m.lists["feed.getDiscoverFeed"];
    m.errors["feed.getDiscoverFeed"] = new Error("Offline");
    mount("/discover");
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Couldn’t load the latest work");
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(m.refetch).toHaveBeenCalledWith("feed.getDiscoverFeed");
  });

  it("keeps the work on screen when more of it fails to load", () => {
    m.errors["feed.getDiscoverFeed"] = new Error("Offline");
    mount("/discover");
    expect(screen.getByRole("button", { name: "View artist" })).toBeVisible();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Couldn’t load more work");
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(m.refetch).toHaveBeenCalledWith("feed.getDiscoverFeed next");
  });
});

describe("Find artists", () => {
  it("searches by name, style and place, and says when nothing matches", () => {
    mount();
    const search = screen.getByLabelText("Search artists");
    const open = () =>
      screen
        .queryAllByRole("button", { name: /^Open .+’s page$/ })
        .map(b => b.getAttribute("aria-label"));
    expect(open()).toEqual(["Open Ella’s page", "Open Rory Vale’s page"]);
    fireEvent.change(search, { target: { value: "hobart" } });
    expect(open()).toEqual(["Open Rory Vale’s page"]);
    fireEvent.change(search, { target: { value: "botanical" } });
    expect(open()).toEqual(["Open Ella’s page"]);
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Japanese" }));
    expect(open()).toEqual(["Open Rory Vale’s page"]);
    fireEvent.change(search, { target: { value: "ella" } });
    expect(screen.getByText("No artists match")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show all artists" }));
    expect(open()).toHaveLength(2);
  });

  it("says artists could not be loaded, never that none match, and tries again", () => {
    delete m.lists["auth.listArtists"];
    m.errors["auth.listArtists"] = new Error("Offline");
    mount();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Couldn’t load artists");
    expect(screen.queryByText("No artists match")).toBeNull();
    expect(screen.queryByText("No artists yet")).toBeNull();
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(m.refetch).toHaveBeenCalledWith("auth.listArtists");
  });

  it("tells loading and an empty list apart from a search with no matches", () => {
    delete m.lists["auth.listArtists"];
    mount();
    expect(screen.getByText("Loading artists…")).toBeVisible();
    expect(screen.queryByText("No artists yet")).toBeNull();
  });
  it("says so when there are no artists at all", () => {
    m.lists["auth.listArtists"] = [];
    mount();
    expect(screen.getByText("No artists yet")).toBeVisible();
  });

  it("keeps the artists you talk to and the ones you saved", async () => {
    m.lists["conversations.list"] = [chat()];
    m.lists["favourites.list"] = ["rory", "ella"];
    m.createChat.mockResolvedValue({ id: 42 });
    const location = mount();
    const mine = screen.getByRole("region", { name: "My artists" });
    expect(within(mine).getAllByRole("listitem")).toHaveLength(2);
    expect(
      within(mine).getByRole("button", { name: "Message Rory Vale" })
    ).toBeVisible();
    await act(async () => {
      fireEvent.click(
        within(mine).getByRole("button", { name: "Message Ella, 2 new" })
      );
    });
    expect(m.createChat).toHaveBeenCalledWith({
      artistId: "ella",
      clientId: "client-1",
    });
    expect(location.history?.at(-1)).toBe("/chat/42");
  });

  it("saves and messages an artist without opening their page", async () => {
    let answer!: (chat: { id: number }) => void;
    m.createChat.mockReturnValue(new Promise(resolve => (answer = resolve)));
    const location = mount();
    fireEvent.click(
      screen.getByRole("button", { name: "Save Ella to your artists" })
    );
    expect(m.toggle).toHaveBeenCalledWith({ artistId: "ella" });
    fireEvent.click(screen.getByRole("button", { name: "Message Ella" }));
    const busy = screen.getByRole("button", {
      name: "Opening your chat with Ella",
    });
    expect(busy).toBeDisabled();
    // one chat at a time
    fireEvent.click(screen.getByRole("button", { name: "Message Rory Vale" }));
    expect(m.createChat).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("region", { name: "Ella’s page" })).toBeNull();
    await act(async () => answer({ id: 71 }));
    expect(location.history?.at(-1)).toBe("/chat/71");
  });

  it("opens the same page for every artist, one with no link name included", () => {
    m.lists["feed.getArtistPublicProfile"] = {
      ...page,
      id: "rory",
      displayName: "Rory Vale",
      slug: null,
      bookingEnabled: false,
    };
    mount();
    expect(screen.getByText("Bookings are paused")).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", { name: "Open Rory Vale’s page" })
    );
    const opened = screen.getByRole("region", { name: "Rory Vale’s page" });
    expect(
      within(opened).getByRole("heading", { name: "Rory Vale" })
    ).toBeVisible();
    expect(
      within(opened).getByRole("button", { name: "Bookings are paused" })
    ).toBeDisabled();
    expect(within(opened).queryByText("Shopfront")).toBeNull();
  });

  it("goes back to the usual order and says why when it cannot tell where you are", () => {
    vi.stubGlobal("navigator", {
      ...window.navigator,
      geolocation: {
        getCurrentPosition: (_ok: unknown, fail: () => void) => fail(),
      },
    });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Near me" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your location isn’t available"
    );
    expect(screen.getByRole("button", { name: "All" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    vi.unstubAllGlobals();
  });

  it("sorts by distance from where the reader is", () => {
    vi.stubGlobal("navigator", {
      ...window.navigator,
      geolocation: {
        getCurrentPosition: (ok: (p: unknown) => void) =>
          ok({ coords: { latitude: -27.5, longitude: 153 } }),
      },
    });
    m.lists["auth.listArtists"] = [{ ...ella, distance: 2.44 }];
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Near me" }));
    expect(m.inputs["auth.listArtists"].at(-1)).toEqual({
      lat: -27.5,
      lng: 153,
      sortBy: "distance",
    });
    expect(screen.getByText(/2\.4 km away/)).toBeVisible();
    vi.unstubAllGlobals();
  });
});

describe("the artist map", () => {
  it("opens from Find artists and closes back to it", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Map" }));
    const map = screen.getByRole("dialog", { name: "Artist map" });
    expect(map).toHaveTextContent("1 artist");
    fireEvent.change(within(map).getByLabelText("Search artists on the map"), {
      target: { value: "japanese" },
    });
    expect(map).toHaveTextContent("0 artists");
    fireEvent.click(
      within(map).getByRole("button", { name: "Close artist map" })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByLabelText("Search artists")).toBeVisible();
  });

  it("says artists could not be loaded, and tries again", () => {
    m.lists["auth.listArtists"] = undefined;
    m.errors["auth.listArtists"] = new Error("Offline");
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Map" }));
    const map = screen.getByRole("dialog", { name: "Artist map" });
    expect(map).not.toHaveTextContent("0 artists");
    expect(within(map).getByRole("alert")).toHaveTextContent(
      "Couldn’t load artists"
    );
    fireEvent.click(within(map).getByRole("button", { name: "Try again" }));
    expect(m.refetch).toHaveBeenCalledWith("auth.listArtists");
  });
});
