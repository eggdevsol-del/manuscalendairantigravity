// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  found: vi.fn(),
  tier: vi.fn(),
  shareStudio: vi.fn(),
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
const policy = vi.hoisted(() => ({ row: undefined as any, log: vi.fn() }));
vi.mock("../services/policyService", () => ({
  getPolicyByType: async () => policy.row,
}));
vi.mock("../services/systemLogService", () => ({
  sysLogger: { info: policy.log },
  createLog: async () => {},
}));
vi.mock("../db", () => ({ getDb: async () => fakeDb }));
vi.mock("../services/publicSlug", () => ({ findArtistBySlug: mocks.found }));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: mocks.tier,
}));
vi.mock("../services/core", () => ({ getDb: async () => null }));
vi.mock("../services/userService", () => ({
  shareStudio: mocks.shareStudio,
}));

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
  mocks.shareStudio.mockResolvedValue(false);
  mocks.users = [
    { id: "artist", name: "Mia R", avatar: null, city: "Melbourne", bio: "" },
  ];
  mocks.portfolio = [];
});

describe("the public artist page: the cancellation policy", () => {
  it("sends the artist's own words, or the standard line, for Book now", async () => {
    policy.row = undefined;
    expect((await open()).cancellationPolicy).toEqual({
      text: "Deposits are non-refundable.",
      custom: false,
    });
    policy.row = { content: "A week's notice, please.", enabled: 1 };
    expect((await open()).cancellationPolicy).toEqual({
      text: "A week's notice, please.",
      custom: true,
    });
    policy.row = undefined;
  });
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

  it("offers Book now only while the artist can take card payments", async () => {
    const services = JSON.stringify([{ ...priced, bookNowLive: true }]);
    const flash = async (patch: Record<string, unknown>) =>
      (await open({ services, ...patch })).services[0];
    // skipped bank setup, or started it and not finished
    for (const patch of [
      {},
      { stripeConnectAccountId: null, stripeConnectOnboardingComplete: 0 },
      { stripeConnectAccountId: "acct_1", stripeConnectOnboardingComplete: 0 },
    ]) {
      const service = await flash(patch);
      expect(service).not.toHaveProperty("bookNow");
      expect(service.priceCents).toBe(40000);
    }
    expect(
      await flash({
        stripeConnectAccountId: "acct_1",
        stripeConnectOnboardingComplete: 1,
      })
    ).toMatchObject({ name: "Flash", bookNow: true });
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

describe("the public artist page: wallpaper", () => {
  const as = (id: string) =>
    feedRouter.createCaller({
      user: { id, role: id === "artist" ? "artist" : "client" },
      req: {},
      res: {},
    } as any);
  const page = (
    patch: Record<string, unknown>,
    caller = visitor()
  ): Promise<{ wallpaper?: string | null }> => {
    mocks.found.mockResolvedValue({ settings: settings(patch), movedTo: null });
    return caller.getPublicArtistProfile({ slug: "mia" });
  };

  it("sends none until the artist shares it", async () => {
    expect((await page({ wallpaper: "ocean" })).wallpaper).toBeNull();
    expect(
      (await page({ wallpaper: "ocean", shareWallpaper: 0 }, as("sam")))
        .wallpaper
    ).toBeNull();
    expect((await page({})).wallpaper).toBeNull();
  });

  it("follows the share switch", async () => {
    expect(
      (await page({ wallpaper: "ocean", shareWallpaper: 1 })).wallpaper
    ).toBe("ocean");
    expect(
      (await page({ wallpaper: "ocean", shareWallpaper: 1 }, as("sam")))
        .wallpaper
    ).toBe("ocean");
    expect(
      (await page({ wallpaper: null, shareWallpaper: 1 })).wallpaper
    ).toBeNull();
    for (const flag of [null, undefined, "1", true, 2])
      expect(
        (await page({ wallpaper: "ocean", shareWallpaper: flag })).wallpaper
      ).toBeNull();
  });

  it("never passes on a stored value that is not a wallpaper", async () => {
    expect(
      (await page({ wallpaper: "<b>x</b>", shareWallpaper: 1 })).wallpaper
    ).toBeNull();
    expect(
      (await page({ wallpaper: "<b>x</b>" }, as("artist"))).wallpaper
    ).toBeNull();
  });

  it("shows the artist their own, shared or not, without asking about a studio", async () => {
    expect((await page({ wallpaper: "ocean" }, as("artist"))).wallpaper).toBe(
      "ocean"
    );
    expect(mocks.shareStudio).not.toHaveBeenCalled();
  });

  it("shows a member of the same studio the saved one", async () => {
    mocks.shareStudio.mockResolvedValue(true);
    expect((await page({ wallpaper: "ocean" }, as("kai"))).wallpaper).toBe(
      "ocean"
    );
    expect(mocks.shareStudio).toHaveBeenCalledWith(fakeDb, "kai", "artist");
  });

  it("asks about a studio only for a signed-in viewer with something to show", async () => {
    await page({ wallpaper: "ocean" });
    await page({ wallpaper: null }, as("kai"));
    await page({ wallpaper: "ocean", shareWallpaper: 1 }, as("kai"));
    expect(mocks.shareStudio).not.toHaveBeenCalled();
  });

  it("sends none, and still answers, when the studio lookup fails", async () => {
    mocks.shareStudio.mockRejectedValue(new Error("lost connection"));
    const result = await page({ wallpaper: "ocean" }, as("kai"));
    expect(result.wallpaper).toBeNull();
  });
});
