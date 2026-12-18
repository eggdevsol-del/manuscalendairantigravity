// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  found: vi.fn(),
  tier: vi.fn(),
  users: [] as Record<string, unknown>[],
  portfolio: [] as Record<string, unknown>[],
}));

/** select().from().where() then limit() (the user) or orderBy() (the portfolio). */
const fakeDb = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => mocks.users,
        orderBy: async () => mocks.portfolio,
      }),
    }),
  }),
};
vi.mock("../db", () => ({ getDb: async () => fakeDb }));
vi.mock("../services/publicSlug", () => ({ findArtistBySlug: mocks.found }));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: mocks.tier,
}));
vi.mock("../services/core", () => ({ getDb: async () => null }));

import { feedRouter } from "./feed";

const visitor = () =>
  feedRouter.createCaller({ user: null, req: {}, res: {} } as any);

const priced = {
  name: "Flash",
  description: "From the sheet",
  duration: 180,
  price: 400,
  sittings: 1,
  showPrice: true,
};
const quoted = { name: "Sleeve", duration: 360, price: 1200, sittings: 4 };

const settings = (patch: Record<string, unknown> = {}) => ({
  userId: "artist",
  publicSlug: "mia",
  displayName: "Mia",
  businessName: "Ink Room",
  businessAddress: "12 Smith St, Fitzroy",
  bsb: "062000",
  accountNumber: "12345678",
  depositPercentage: 40,
  showCity: 1,
  funnelEnabled: 1,
  keywords: "",
  services: JSON.stringify([quoted]),
  showStudioAddress: 0,
  ...patch,
});
const open = (patch: Record<string, unknown> = {}) => {
  mocks.found.mockResolvedValue({ settings: settings(patch), movedTo: null });
  return visitor().getPublicArtistProfile({ slug: "mia" });
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tier.mockResolvedValue("pro");
  mocks.users = [
    { id: "artist", name: "Mia R", avatar: null, city: "Melbourne", bio: "" },
  ];
  mocks.portfolio = [];
});

describe("the public artist page: prices and studio", () => {
  it("sends no deposit, price or studio until the artist turns them on", async () => {
    const page = await open();
    expect(page.depositPercent).toBeNull();
    expect(page.depositFixed).toBeNull();
    expect(page.studio).toBeNull();
    expect(page.services).toEqual([{ name: "Sleeve", description: "" }]);
    expect(mocks.tier).not.toHaveBeenCalled();
    const text = JSON.stringify(page);
    for (const secret of ["12 Smith St", "Ink Room", "062000", "12345678"])
      expect(text).not.toContain(secret);
  });

  it("sends a shown price with the deposit checkout charges", async () => {
    const page = await open({ services: JSON.stringify([priced, quoted]) });
    expect(page.services).toEqual([
      {
        name: "Flash",
        description: "From the sheet",
        priceCents: 40000,
        durationMinutes: 180,
        sittings: 1,
      },
      { name: "Sleeve", description: "" },
    ]);
    expect(page.depositPercent).toBe(40);
    // Pro may set another percentage on a quote: 40 is only the usual one
    expect(page.depositFixed).toBe(false);
    expect(mocks.tier).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "artist" })
    );
  });

  it("gives Free its fixed 25% even when 40 is saved", async () => {
    mocks.tier.mockResolvedValue("free");
    const page = await open({ services: JSON.stringify([priced]) });
    expect(page.depositPercent).toBe(25);
    expect(page.depositFixed).toBe(true);
  });

  it("calls the Studio plan's deposit a usual one, not a fixed one", async () => {
    mocks.tier.mockResolvedValue("top");
    const page = await open({ services: JSON.stringify([priced]) });
    expect(page.depositPercent).toBe(40);
    expect(page.depositFixed).toBe(false);
  });

  it("sends the studio name and address only when the flag is on", async () => {
    expect((await open({ showStudioAddress: 1 })).studio).toEqual({
      name: "Ink Room",
      address: "12 Smith St, Fitzroy",
    });
    expect(
      (
        await open({
          showStudioAddress: 1,
          businessName: "",
          businessAddress: null,
        })
      ).studio
    ).toEqual({ name: null, address: null });
    for (const flag of [0, null, undefined, "1", true])
      expect((await open({ showStudioAddress: flag })).studio).toBeNull();
  });

  it("still says an unknown link is not found", async () => {
    mocks.found.mockResolvedValue(null);
    await expect(
      visitor().getPublicArtistProfile({ slug: "nobody" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
