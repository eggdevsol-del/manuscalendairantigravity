import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router, useRoute } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/** feed.getPublicArtistProfile's query cache, by slug, as the host page reads it. */
const cache = vi.hoisted(() => new Map<string, unknown>());

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        if (key === "useQuery") return () => ({ data: undefined });
        if (key === "useMutation")
          return () => ({ mutateAsync: vi.fn(), isPending: false });
        if (key === "useUtils") return () => node([]);
        if (key === "then") return undefined;
        if (path.join(".") === "feed.getPublicArtistProfile") {
          if (key === "getData")
            return ({ slug }: { slug: string }) => cache.get(slug);
          if (key === "setData")
            return (
              { slug }: { slug: string },
              next: (now: unknown) => unknown
            ) => cache.set(slug, next(cache.get(slug)));
        }
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});

import { ArtistPage, movedPath, type PublicArtistProfile } from "./ArtistPage";

const artist: PublicArtistProfile = {
  id: "artist-mia",
  displayName: "Mia Rossi",
  avatar: null,
  slug: "mia-tattoo",
  city: null,
  bio: null,
  showCity: false,
  bookingEnabled: true,
  services: [{ name: "Flash", description: "" }],
  keywords: [],
  portfolio: [],
};

function mount(
  path: string,
  profile: PublicArtistProfile,
  onBack?: () => void
) {
  const location = memoryLocation({ path, record: true });
  render(
    <Router hook={location.hook}>
      <ArtistPage
        artist={profile}
        viewer={null}
        slug={path.split("/").pop()!}
        onBack={onBack}
      />
    </Router>
  );
  return location;
}

describe("a page opened by an old link name", () => {
  it("swaps only the link name in the address", () => {
    expect(movedPath("/mia-rossi", "mia-tattoo")).toBe("/mia-tattoo");
    expect(movedPath("/book/mia-rossi", "mia-tattoo")).toBe("/book/mia-tattoo");
    expect(movedPath("/start/mia-rossi/", "mia-tattoo")).toBe(
      "/start/mia-tattoo/"
    );
  });

  it("moves the address to the artist's link now, in place of the old one", () => {
    const location = mount("/book/mia-rossi", {
      ...artist,
      movedTo: "mia-tattoo",
    });
    expect(location.history).toEqual(["/book/mia-tattoo"]);
    expect(screen.getByRole("heading", { name: "Mia Rossi" })).toBeVisible();
  });

  it("leaves the address alone when the page is laid over Discover", () => {
    const location = mount(
      "/discover",
      { ...artist, movedTo: "mia-tattoo" },
      () => {}
    );
    expect(location.history).toEqual(["/discover"]);
    expect(screen.getByRole("heading", { name: "Mia Rossi" })).toBeVisible();
  });

  it("stays where it is at the current link", () => {
    const location = mount("/mia-tattoo", artist);
    expect(location.history).toEqual(["/mia-tattoo"]);
  });
});

/**
 * A stand-in for pages/PublicArtist: the profile comes from the query cache for the slug in the
 * address, and the page drops to its loading card while that slug has nothing loaded.
 */
function Host({ seen }: { seen: string[] }) {
  const [, params] = useRoute("/book/:slug");
  const slug = params?.slug ?? "";
  const profile = cache.get(slug) as PublicArtistProfile | undefined;
  seen.push(profile ? `page ${slug}` : `loading ${slug}`);
  if (!profile) return <p>Loading your artist’s page…</p>;
  return (
    <ArtistPage
      key={profile.id}
      artist={profile}
      viewer={null}
      slug={slug}
      openRequest
    />
  );
}

describe("following an old link name inside the real page", () => {
  beforeEach(() => cache.clear());

  it("keeps the page and its open request up while the address changes", async () => {
    cache.set("mia-rossi", { ...artist, movedTo: "mia-tattoo" });
    const location = memoryLocation({ path: "/book/mia-rossi", record: true });
    const seen: string[] = [];
    render(
      <Router hook={location.hook}>
        <Host seen={seen} />
      </Router>
    );
    await act(async () => {});
    expect(location.history).toEqual(["/book/mia-tattoo"]);
    // the new address found the page already there: it never fell back to loading
    expect(seen).not.toContain("loading mia-tattoo");
    expect(seen).toContain("page mia-tattoo");
    expect(cache.get("mia-tattoo")).not.toHaveProperty("movedTo");
    expect(screen.queryByText("Loading your artist’s page…")).toBeNull();
    expect(screen.getByRole("heading", { name: "Mia Rossi" })).toBeVisible();
    expect(screen.getAllByRole("dialog").length).toBeGreaterThan(0);
  });

  it("leaves a page already loaded for the new name as it is", async () => {
    const fresh = { ...artist, bio: "Fine line in Fitzroy" };
    cache.set("mia-rossi", { ...artist, movedTo: "mia-tattoo" });
    cache.set("mia-tattoo", fresh);
    const location = memoryLocation({ path: "/book/mia-rossi", record: true });
    render(
      <Router hook={location.hook}>
        <Host seen={[]} />
      </Router>
    );
    await act(async () => {});
    expect(location.history).toEqual(["/book/mia-tattoo"]);
    expect(cache.get("mia-tattoo")).toBe(fresh);
  });
});
