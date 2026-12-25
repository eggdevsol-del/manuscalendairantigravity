// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Each select answers with the next queued rows, whatever joins and filters it asks for. */
const mocks = vi.hoisted(() => ({
  answers: [] as unknown[][],
  portfolios: [] as Record<string, unknown>[],
}));
const chain = (rows: unknown[]): any =>
  new Proxy(() => undefined, {
    get: (_t, key) =>
      key === "then"
        ? (done: (rows: unknown[]) => unknown) =>
            Promise.resolve(rows).then(done)
        : () => chain(rows),
  });
vi.mock("../db", () => ({
  getDb: async () => ({
    select: () => chain(mocks.answers.shift() ?? []),
    query: { portfolios: { findMany: async () => mocks.portfolios } },
  }),
}));

import { feedRouter } from "./feed";

const client = () =>
  feedRouter.createCaller({
    user: { id: "client", role: "client" },
    req: {},
    res: {},
  } as any);
const row = (id: number, funnelEnabled: number | null) => ({
  id,
  artistId: `artist-${id}`,
  artistSlug: `artist-${id}`,
  funnelEnabled,
  keywords: "",
  tags: null,
  isLiked: 0,
  mediaType: "image",
  cdnUrl: null,
});

beforeEach(() => {
  mocks.answers = [];
  mocks.portfolios = [];
});

describe("Discover knows who has paused bookings", () => {
  it("sends the paused state with each feed card", async () => {
    mocks.answers = [[row(3, 1), row(2, 0), row(1, null)]];
    const { cards } = await client().getDiscoverFeed({});
    expect(cards.map(card => card.bookingEnabled)).toEqual([
      true,
      false,
      false,
    ]);
    expect(cards[0]).not.toHaveProperty("funnelEnabled");
  });

  it("sends it with one artist's work", async () => {
    mocks.answers = [[{ userId: "mia", name: "Mia", funnelEnabled: 0 }]];
    mocks.portfolios = [{ id: 1, likes: [], tags: null }];
    const { cards } = await client().getArtistFeed({ artistId: "mia" });
    expect(cards[0].bookingEnabled).toBe(false);
  });

  it("sends the artist's city with their work only while they show it", async () => {
    mocks.portfolios = [{ id: 1, likes: [], tags: null }];
    const cityWith = async (showCity: number) => {
      mocks.answers = [[{ userId: "mia", name: "Mia", city: "Hobart", showCity }]];
      const { cards } = await client().getArtistFeed({ artistId: "mia" });
      return cards[0].artistCity;
    };
    expect(await cityWith(1)).toBe("Hobart");
    expect(await cityWith(0)).toBeNull();
  });

  it("sends it with the profile, and the services without a hidden price", async () => {
    mocks.answers = [
      [
        {
          id: "mia",
          name: "Mia",
          funnelEnabled: 0,
          services: JSON.stringify([
            { name: "Sleeve", description: "", duration: 360, price: 1200 },
          ]),
        },
      ],
      [],
      [{ count: 0 }],
    ];
    const page = await client().getArtistPublicProfile({ artistId: "mia" });
    expect(page.bookingEnabled).toBe(false);
    expect(page.services).toEqual([{ name: "Sleeve", description: "" }]);
    expect(JSON.stringify(page)).not.toContain("1200");
  });
});
