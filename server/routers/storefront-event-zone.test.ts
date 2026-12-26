// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

// An event's date is an instant; every answer that carries one also says the artist's zone to read it in.
const DATE = "2099-01-08T23:00:00.000Z";
const seminar = {
  id: 4,
  artistId: "kai",
  title: "Lettering",
  type: "in_person",
  date: DATE,
  locationUrl: "12 High St",
};
const order = { id: 1, status: "paid", totalAmountCents: 9000 };
vi.mock("../services/publicSlug", () => ({
  findArtistBySlug: async () => ({
    settings: { userId: "kai", timeZone: "Australia/Sydney" },
  }),
}));
vi.mock("../db", () => ({
  getDb: async () => ({
    query: {
      seminars: { findMany: async () => [seminar] },
      merchants: { findFirst: async () => undefined },
      users: { findFirst: async () => undefined },
      artistSettings: {
        findFirst: async () => ({ displayName: "Kai" }),
        findMany: async () => [{ userId: "kai", timeZone: "Australia/Sydney" }],
      },
      orders: {
        findFirst: async () => order,
        findMany: async () => [
          {
            ...order,
            items: [
              { id: 1, quantity: 1, seminar },
              { id: 2, quantity: 1, seminar: null },
            ],
          },
        ],
      },
      orderItems: { findMany: async () => [{ seminar }] },
    },
  }),
}));
import { storefrontRouter } from "./storefront";

const caller = storefrontRouter.createCaller({
  user: { id: "kai", role: "artist" },
  req: {},
  res: {},
} as any);
const said = { date: DATE, timeZone: "Australia/Sydney" };

describe("the zone an event is said in", () => {
  it("is the artist's saved zone everywhere, with the stored date untouched", async () => {
    expect(await caller.getSeminars()).toEqual([expect.objectContaining(said)]);
    expect(await caller.getPublicSeminars({ slug: "kai" })).toEqual([
      expect.objectContaining(said),
    ]);
    const [bought] = await caller.getPurchases();
    expect(bought.items[0].eventAccess).toMatchObject(said);
    expect(bought.items[1].eventAccess).toBeNull();
    const status = await caller.getOrderStatus({
      orderId: 1,
      sessionId: "cs_order",
    });
    expect(status.eventAccess[0]).toMatchObject(said);
  });
});
