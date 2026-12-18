import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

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
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});

import { ArtistPage, type PublicArtistProfile } from "./ArtistPage";

const artist: PublicArtistProfile = {
  id: "artist-kai",
  displayName: "Kai Nakamura",
  avatar: null,
  slug: "kai-ink",
  city: null,
  bio: null,
  showCity: false,
  bookingEnabled: true,
  services: [{ name: "Flash", description: "" }],
  keywords: [],
  portfolio: [],
};

function mount(profile: PublicArtistProfile) {
  const location = memoryLocation({ path: "/kai-ink" });
  return render(
    <Router hook={location.hook}>
      <ArtistPage artist={profile} viewer={null} slug="kai-ink" />
    </Router>
  );
}
const wall = () => document.documentElement.dataset.wall;

beforeEach(() => {
  localStorage.setItem("tattoi-wallpaper", "rose");
  document.documentElement.dataset.wall = "rose";
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  delete document.documentElement.dataset.wall;
});

describe("an artist's page and their shared wallpaper", () => {
  it("wears it while open, and the visitor's own after, never storing it", () => {
    const { unmount } = mount({ ...artist, wallpaper: "ocean" });
    expect(wall()).toBe("ocean");
    unmount();
    expect(wall()).toBe("rose");
    expect(localStorage.getItem("tattoi-wallpaper")).toBe("rose");
  });

  it("keeps the visitor's own when the artist does not share", () => {
    mount({ ...artist, wallpaper: null });
    expect(wall()).toBe("rose");
    cleanup();
    mount(artist);
    expect(wall()).toBe("rose");
  });
});
