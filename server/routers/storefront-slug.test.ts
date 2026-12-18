// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// /shop/:slug and /events/:slug follow a link name the artist moved away from, as the booking page
// does: both look the artist up through findArtistBySlug (current name, then artist_slug_history).
const m = vi.hoisted(() => ({
  find: vi.fn(),
  seminarsFor: [] as string[],
  productsFor: [] as string[],
}));
vi.mock("../services/publicSlug", () => ({ findArtistBySlug: m.find }));
vi.mock("../db", () => ({
  getDb: async () => ({
    query: {
      seminars: {
        findMany: async () => {
          m.seminarsFor.push("called");
          return [{ id: 4, artistId: "mia", date: "2099-01-01" }];
        },
      },
      products: {
        findMany: async () => {
          m.productsFor.push("called");
          return [];
        },
      },
      artistSettings: {
        findFirst: async () => {
          throw new Error("looked the name up directly");
        },
      },
    },
  }),
}));

import { storefrontRouter } from "./storefront";

const caller = storefrontRouter.createCaller({
  user: null,
  req: {},
  res: {},
} as any);

beforeEach(() => {
  m.find.mockReset();
  m.seminarsFor = [];
  m.productsFor = [];
});

describe("shop and events links after a rename", () => {
  it("an old name's events link reaches the artist who moved", async () => {
    m.find.mockResolvedValue({
      settings: { userId: "mia", publicSlug: "mia-rossi" },
      movedTo: "mia-rossi",
    });
    const seminars = await caller.getPublicSeminars({ slug: "mia-ink" });
    expect(m.find).toHaveBeenCalledWith(expect.anything(), "mia-ink");
    expect(m.seminarsFor).toEqual(["called"]);
    expect(seminars).toHaveLength(1);
  });

  it("a name no one holds or held finds nothing", async () => {
    m.find.mockResolvedValue(null);
    await expect(caller.getPublicSeminars({ slug: "nobody" })).resolves.toEqual(
      []
    );
    await expect(
      caller.getArtistStorefront({ slug: "nobody" })
    ).resolves.toBeNull();
    expect(m.seminarsFor).toEqual([]);
    expect(m.productsFor).toEqual([]);
  });
});
