// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/mysql-proxy";
import * as schema from "../../drizzle/schema";

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  parse: vi.fn(),
  getDb: vi.fn(),
  shareStudio: vi.fn(),
  hasBookingRelationship: vi.fn(),
  tier: vi.fn(),
  upsert: vi.fn(),
}));
vi.mock("../db", () => ({
  getArtistSettings: mocks.settings,
  upsertArtistSettings: mocks.upsert,
  getDb: mocks.getDb,
  // auth.listArtists reads the real artist list, over the database in mocks.getDb
  getArtists: async () =>
    (
      await vi.importActual<typeof import("../services/userService")>(
        "../services/userService"
      )
    ).getArtists(),
}));
vi.mock("../_core/auth-router", () => ({
  authRouter: { _def: { procedures: {} } },
}));
vi.mock("../services/artistSetup", () => ({
  getArtistSetupProgress: vi.fn(),
}));
vi.mock("../services/core", () => ({ getDb: mocks.getDb }));
vi.mock("../services/icalParser", () => ({
  parseExternalCalendar: mocks.parse,
}));
vi.mock("../services/userService", () => ({
  shareStudio: mocks.shareStudio,
  hasBookingRelationship: mocks.hasBookingRelationship,
}));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: mocks.tier,
}));
import { artistSettingsRouter } from "./artistSettings";
import { authRouter } from "./auth";

const caller = (role: string, id: string) =>
  artistSettingsRouter.createCaller({
    user: { id, role },
    req: {},
    res: {},
  } as any);

const database = { fake: "db" };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.getDb.mockResolvedValue(database);
  mocks.shareStudio.mockResolvedValue(false);
  mocks.hasBookingRelationship.mockResolvedValue(false);
  mocks.tier.mockResolvedValue("pro");
});

const services = [
  {
    name: "Flash",
    description: "From the sheet",
    duration: 60,
    price: 150,
    sittings: 1,
    showPrice: true,
    bookNow: true,
  },
  {
    name: "Custom sleeve",
    description: "By quote",
    duration: 360,
    price: 1200,
    sittings: 4,
  },
  { name: "Touch-up", price: 80, showPrice: "yes" },
  { name: "Private", price: 999, showPrice: true, showInFunnel: false },
];
const row = (patch: Record<string, unknown> = {}) => ({
  userId: "artist",
  businessName: "Ink Room",
  displayName: "Mia",
  businessAddress: "12 Smith St, Fitzroy",
  depositAmount: 100,
  depositPercentage: 40,
  rescheduleNoticePeriodHours: 48,
  services: JSON.stringify(services),
  businessCountry: "AU",
  autoSendDepositInfo: 1,
  travelDates: JSON.stringify([{ city: "Hobart", startDate: "2027-01-02" }]),
  bsb: "062000",
  accountNumber: "12345678",
  showStudioAddress: 0,
  ...patch,
});
const ask = (viewer: string, role = "client") =>
  caller(role, viewer).getPublicByArtistId({ artistId: "artist" });
const fullShape = {
  businessName: "Ink Room",
  displayName: "Mia",
  businessAddress: "12 Smith St, Fitzroy",
  depositAmount: 100,
  depositPercentage: 40,
  rescheduleNoticePeriodHours: 48,
  services: JSON.stringify(services),
  businessCountry: "AU",
  autoSendDepositInfo: 1,
  travelDates: row().travelDates,
  wallpaper: null,
};
const noBank = (result: unknown) => {
  expect(result).not.toHaveProperty("bsb");
  expect(result).not.toHaveProperty("accountNumber");
  expect(JSON.stringify(result)).not.toContain("062000");
  expect(JSON.stringify(result)).not.toContain("12345678");
};

describe("artist settings shown to other people", () => {
  it("never includes bank details", async () => {
    mocks.settings.mockResolvedValue({
      businessName: "Ink",
      bsb: "062000",
      accountNumber: "12345678",
      services: "[]",
    });
    const result = await caller("client", "stranger").getPublicByArtistId({
      artistId: "artist",
    });
    expect(result).toMatchObject({ businessName: "Ink", services: "[]" });
    expect(result).not.toHaveProperty("bsb");
    expect(result).not.toHaveProperty("accountNumber");
  });

  it("gives the artist their own full settings without asking the database", async () => {
    mocks.settings.mockResolvedValue(row());
    const result = await ask("artist", "artist");
    expect(result).toEqual(fullShape);
    expect(mocks.getDb).not.toHaveBeenCalled();
    noBank(result);
  });

  it("gives a member of the same studio the raw services", async () => {
    mocks.settings.mockResolvedValue(row());
    mocks.shareStudio.mockResolvedValue(true);
    const result = await ask("colleague", "artist");
    expect(result).toEqual(fullShape);
    expect(mocks.shareStudio).toHaveBeenCalledWith(
      database,
      "colleague",
      "artist"
    );
    noBank(result);
  });

  it("gives a client the artist has dealt with the address and notice, and only the public services", async () => {
    mocks.settings.mockResolvedValue(row());
    mocks.hasBookingRelationship.mockResolvedValue(true);
    const result = await ask("sam");
    expect(mocks.hasBookingRelationship).toHaveBeenCalledWith(
      database,
      "artist",
      "sam"
    );
    expect(result).toMatchObject({
      businessName: "Ink Room",
      businessAddress: "12 Smith St, Fitzroy",
      depositPercentage: 40,
      rescheduleNoticePeriodHours: 48,
      travelDates: row().travelDates,
    });
    expect(JSON.parse(result!.services!)).toEqual([
      {
        name: "Flash",
        description: "From the sheet",
        duration: 60,
        price: 150,
        sittings: 1,
      },
      { name: "Custom sleeve", description: "By quote" },
      { name: "Touch-up", description: "" },
    ]);
    noBank(result);
  });

  it("gives a stranger no address, hidden prices, travel dates or deposit amount", async () => {
    mocks.settings.mockResolvedValue(row());
    const result = await ask("stranger");
    expect(result).toEqual({
      businessName: "Ink Room",
      displayName: "Mia",
      businessAddress: null,
      depositPercentage: 40,
      services: JSON.stringify([
        {
          name: "Flash",
          description: "From the sheet",
          duration: 60,
          price: 150,
          sittings: 1,
        },
        { name: "Custom sleeve", description: "By quote" },
        { name: "Touch-up", description: "" },
      ]),
      wallpaper: null,
    });
    expect(result!.services).not.toContain("1200");
    expect(result!.services).not.toContain("Private");
    expect(result).not.toHaveProperty("travelDates");
    expect(result).not.toHaveProperty("depositAmount");
    noBank(result);
  });

  it("shows a stranger the studio address only when the artist turned it on", async () => {
    mocks.settings.mockResolvedValue(row({ showStudioAddress: 1 }));
    expect((await ask("stranger"))!.businessAddress).toBe(
      "12 Smith St, Fitzroy"
    );
  });

  it("gives a stranger no deposit percentage when no service shows a price", async () => {
    mocks.settings.mockResolvedValue(
      row({ services: JSON.stringify([services[1]]) })
    );
    const result = await ask("stranger");
    expect(result!.depositPercentage).toBeNull();
    expect(mocks.tier).not.toHaveBeenCalled();
  });

  it("gives a stranger the deposit checkout charges: Free is fixed at 25", async () => {
    mocks.settings.mockResolvedValue(row());
    mocks.tier.mockResolvedValue("free");
    expect((await ask("stranger"))!.depositPercentage).toBe(25);
  });

  it("treats everyone as a stranger when the database is unavailable", async () => {
    mocks.settings.mockResolvedValue(row());
    mocks.getDb.mockResolvedValue(null);
    const result = await ask("sam");
    expect(result).not.toHaveProperty("travelDates");
    expect(result!.businessAddress).toBeNull();
    expect(mocks.shareStudio).not.toHaveBeenCalled();
  });

  it("answers null for an artist with no settings", async () => {
    mocks.settings.mockResolvedValue(undefined);
    expect(await ask("stranger")).toBeNull();
  });
});

describe("saving the studio address switch", () => {
  it("saves 1 or 0 as sent", async () => {
    mocks.upsert.mockResolvedValue({});
    await caller("artist", "artist").upsert({ showStudioAddress: 1 });
    expect(mocks.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId: "artist", showStudioAddress: 1 })
    );
    await caller("artist", "artist").upsert({ showStudioAddress: 0 });
    expect(mocks.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ showStudioAddress: 0 })
    );
  });

  it("refuses anything but 0 or 1", async () => {
    for (const value of [2, -1, 0.5])
      await expect(
        caller("artist", "artist").upsert({ showStudioAddress: value })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

const ocean = (patch: Record<string, unknown> = {}) =>
  row({ wallpaper: "ocean", shareWallpaper: 0, ...patch });

describe("the artist's wallpaper", () => {
  it("is hidden from clients and strangers until the artist shares it", async () => {
    mocks.settings.mockResolvedValue(ocean());
    expect((await ask("stranger"))!.wallpaper).toBeNull();
    mocks.hasBookingRelationship.mockResolvedValue(true);
    expect((await ask("sam"))!.wallpaper).toBeNull();
  });

  it("goes to clients and strangers once shared", async () => {
    mocks.settings.mockResolvedValue(ocean({ shareWallpaper: 1 }));
    expect((await ask("stranger"))!.wallpaper).toBe("ocean");
    mocks.hasBookingRelationship.mockResolvedValue(true);
    expect((await ask("sam"))!.wallpaper).toBe("ocean");
  });

  it("is the artist's own, and their studio's, shared or not", async () => {
    mocks.settings.mockResolvedValue(ocean());
    expect((await ask("artist", "artist"))!.wallpaper).toBe("ocean");
    mocks.shareStudio.mockResolvedValue(true);
    expect((await ask("colleague", "artist"))!.wallpaper).toBe("ocean");
  });

  it("is null when none is saved, even when sharing is on", async () => {
    mocks.settings.mockResolvedValue(
      row({ wallpaper: null, shareWallpaper: 1 })
    );
    expect((await ask("stranger"))!.wallpaper).toBeNull();
  });

  it("never passes on a stored value that is not a wallpaper", async () => {
    mocks.settings.mockResolvedValue(
      row({ wallpaper: "<script>", shareWallpaper: 1 })
    );
    expect((await ask("stranger"))!.wallpaper).toBeNull();
    expect((await ask("artist", "artist"))!.wallpaper).toBeNull();
  });

  it("treats a studio member as a stranger when the database is unavailable", async () => {
    mocks.settings.mockResolvedValue(ocean());
    mocks.getDb.mockResolvedValue(null);
    mocks.shareStudio.mockResolvedValue(true);
    expect((await ask("colleague", "artist"))!.wallpaper).toBeNull();
  });

  it("treats a client as a stranger when the database is unavailable", async () => {
    mocks.settings.mockResolvedValue(ocean());
    mocks.getDb.mockResolvedValue(null);
    mocks.hasBookingRelationship.mockResolvedValue(true);
    const result = await ask("sam");
    expect(result!.wallpaper).toBeNull();
    expect(result).not.toHaveProperty("travelDates");
    // shared, the stranger's answer still carries it
    mocks.settings.mockResolvedValue(ocean({ shareWallpaper: 1 }));
    expect((await ask("sam"))!.wallpaper).toBe("ocean");
  });
});

describe("saving the wallpaper", () => {
  beforeEach(() => mocks.upsert.mockResolvedValue({}));
  const save = (input: Record<string, unknown>) =>
    caller("artist", "artist").upsert(input as any);

  it("saves a wallpaper from the list", async () => {
    for (const id of [
      "violet",
      "ocean",
      "sunset",
      "forest",
      "rose",
      "dawn",
      "graphite",
      "white",
    ]) {
      await save({ wallpaper: id });
      expect(mocks.upsert).toHaveBeenLastCalledWith(
        expect.objectContaining({ userId: "artist", wallpaper: id })
      );
    }
  });

  it("refuses an id that is not a wallpaper, and saves nothing", async () => {
    for (const value of ["", "Ocean", "midnight", "x".repeat(30), 3])
      await expect(save({ wallpaper: value })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("clears it with null, so each device keeps its own again", async () => {
    await save({ wallpaper: null });
    expect(mocks.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ wallpaper: null })
    );
  });

  it("leaves it alone when not sent", async () => {
    await save({ showCity: 1 });
    const sent = mocks.upsert.mock.lastCall![0];
    expect(sent.wallpaper).toBeUndefined();
    expect(sent.shareWallpaper).toBeUndefined();
  });

  it("stores the share switch as 1 or 0", async () => {
    await save({ shareWallpaper: true });
    expect(mocks.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ shareWallpaper: 1 })
    );
    await save({ shareWallpaper: false });
    expect(mocks.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ shareWallpaper: 0 })
    );
    await expect(save({ shareWallpaper: 1 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("answers the artist's own settings with both, off and unset by default", async () => {
    mocks.settings.mockResolvedValue(undefined);
    const fresh = await caller("artist", "artist").get();
    expect(fresh.wallpaper).toBeNull();
    expect(fresh.shareWallpaper).toBe(0);
    mocks.settings.mockResolvedValue(ocean({ shareWallpaper: 1 }));
    const saved = await caller("artist", "artist").get();
    expect(saved.wallpaper).toBe("ocean");
    expect(saved.shareWallpaper).toBe(1);
  });
});

describe("calendar link test", () => {
  it("does not echo why a fetch failed", async () => {
    mocks.parse.mockRejectedValue(
      new Error("connect ECONNREFUSED 10.0.0.5:6379")
    );
    const result = await caller("artist", "artist").testExternalCalendarUrl({
      url: "https://example.com/a.ics",
    });
    expect(result.success).toBe(false);
    expect(result.message).not.toContain("ECONNREFUSED");
    expect(result.message).not.toContain("10.0.0.5");
  });
});

type Row = Record<string, any>;

/**
 * Runs the real drizzle queries of hasBookingRelationship against rows in memory. Each
 * "column = ?" or "column <> ?" in the generated SQL is applied with its own parameter, so a query
 * that stops asking who wrote, or stops leaving out system lines, stops being filtered here too.
 */
function memoryDb(store: {
  appointments?: Row[];
  conversations?: Row[];
  messages?: Row[];
}) {
  const statements: string[] = [];
  const database = drizzle(
    async (query, params) => {
      statements.push(query);
      const from = /from `(\w+)`/.exec(query)![1];
      const where = query.slice(query.indexOf(" where "));
      const conditions = [
        ...where.matchAll(/(?:`(\w+)`\.)?`(\w+)` (=|<>) \?/g),
      ].map((m, i) => ({
        table: m[1] ?? from,
        column: m[2],
        op: m[3],
        value: params[i],
      }));
      const joined: Record<string, Row>[] =
        from === "messages"
          ? (store.messages ?? []).flatMap(message => {
              const conversation = (store.conversations ?? []).find(
                c => c.id === message.conversationId
              );
              return conversation
                ? [{ messages: message, conversations: conversation }]
                : [];
            })
          : (store.appointments ?? []).map(a => ({ appointments: a }));
      const rows = joined.filter(tables =>
        conditions.every(({ table, column, op, value }) => {
          const actual = tables[table]?.[column];
          return op === "=" ? actual === value : actual !== value;
        })
      );
      return { rows: rows.slice(0, 1).map(t => [t[from].id]) };
    },
    { schema, mode: "default" }
  );
  return { database, statements };
}

describe("hasBookingRelationship", () => {
  const real = () =>
    vi
      .importActual<
        typeof import("../services/userService")
      >("../services/userService")
      .then(m => m.hasBookingRelationship);
  const thread = { id: 7, artistId: "artist", clientId: "sam" };

  it("is false for a thread alone, which any client can open", async () => {
    const related = await real();
    const { database } = memoryDb({ conversations: [thread] });
    expect(await related(database, "artist", "sam")).toBe(false);
  });

  it("is false when only the client wrote, or the artist's id is only on a system line", async () => {
    const related = await real();
    const { database } = memoryDb({
      conversations: [thread],
      messages: [
        { id: 1, conversationId: 7, senderId: "sam", messageType: "text" },
        // an older request summary stays under the artist's id after a claim
        { id: 2, conversationId: 7, senderId: "artist", messageType: "system" },
      ],
    });
    expect(await related(database, "artist", "sam")).toBe(false);
  });

  it("is true once the artist wrote to the client in their thread", async () => {
    const related = await real();
    const { database } = memoryDb({
      conversations: [thread],
      messages: [
        { id: 1, conversationId: 7, senderId: "sam", messageType: "text" },
        { id: 2, conversationId: 7, senderId: "artist", messageType: "text" },
      ],
    });
    expect(await related(database, "artist", "sam")).toBe(true);
  });

  it("is true for a sitting the artist booked, even with no thread", async () => {
    const related = await real();
    const { database } = memoryDb({
      appointments: [{ id: 3, artistId: "artist", clientId: "sam" }],
    });
    expect(await related(database, "artist", "sam")).toBe(true);
  });

  it("does not count the artist writing to, or booking, someone else", async () => {
    const related = await real();
    const { database } = memoryDb({
      appointments: [{ id: 3, artistId: "artist", clientId: "kim" }],
      conversations: [thread, { id: 8, artistId: "artist", clientId: "kim" }],
      messages: [
        { id: 2, conversationId: 8, senderId: "artist", messageType: "text" },
      ],
    });
    expect(await related(database, "artist", "sam")).toBe(false);
  });

  it("never asks for oneself or a blank id", async () => {
    const related = await real();
    const { database, statements } = memoryDb({
      appointments: [{ id: 3, artistId: "artist", clientId: "artist" }],
    });
    expect(await related(database, "artist", "artist")).toBe(false);
    expect(await related(database, "artist", "")).toBe(false);
    expect(statements).toEqual([]);
  });
});

describe("getPublicByArtistId with the real relationship check", () => {
  it("gives a client who opened a thread and wrote in it the stranger shape", async () => {
    const actual = await vi.importActual<
      typeof import("../services/userService")
    >("../services/userService");
    mocks.hasBookingRelationship.mockImplementation(
      actual.hasBookingRelationship
    );
    const { database } = memoryDb({
      conversations: [{ id: 7, artistId: "artist", clientId: "sam" }],
      messages: [
        { id: 1, conversationId: 7, senderId: "sam", messageType: "text" },
      ],
    });
    mocks.getDb.mockResolvedValue(database);
    mocks.settings.mockResolvedValue(row());
    const result = await ask("sam");
    expect(result!.businessAddress).toBeNull();
    expect(result).not.toHaveProperty("travelDates");
    expect(result).not.toHaveProperty("depositAmount");
    expect(result).not.toHaveProperty("businessCountry");
  });
});

describe("the artist list every signed-in person can read", () => {
  const artists = [
    {
      id: "hidden",
      name: "Mia",
      city: "Melbourne",
      businessName: "Ink Room",
      businessAddress: "12 Smith St, Fitzroy",
      lat: "-37.7982345",
      lng: "144.9781234",
      showCity: 1,
      showStudioAddress: 0,
      funnelEnabled: 0,
    },
    {
      id: "shown",
      name: "Jo",
      city: "Hobart",
      businessName: "Salt Ink",
      businessAddress: "3 Elizabeth St, Hobart",
      lat: "-42.8821377",
      lng: "147.3271949",
      showCity: 1,
      showStudioAddress: 1,
      funnelEnabled: 1,
    },
    {
      id: "new",
      name: "Ari",
      lat: null,
      lng: null,
      showStudioAddress: null,
      funnelEnabled: null,
    },
  ];
  const listDb = (listed: Row[] = artists) => {
    const statements: string[] = [];
    const database = drizzle(
      async query => {
        statements.push(query);
        if (!/from `users`/.test(query)) return { rows: [] };
        // the columns in the order getArtists selects them
        const columns = [
          ...query
            .slice(0, query.indexOf(" from "))
            .matchAll(/`(\w+)`(?=,|$)/g),
        ].map(m => m[1]);
        return {
          rows: listed.map(a => columns.map(c => a[c] ?? null)),
        };
      },
      { schema, mode: "default" }
    );
    return { database, statements };
  };

  it("sends no studio address, and only a rough map point, for an artist who has not turned it on", async () => {
    const { database, statements } = listDb();
    mocks.getDb.mockResolvedValue(database);
    const list = (await authRouter
      .createCaller({
        user: { id: "client", role: "client" },
        req: {},
        res: {},
      } as any)
      .listArtists({ lat: -37.8, lng: 144.98, sortBy: "distance" })) as Row[];
    expect(statements[0]).toContain("`showStudioAddress`");
    const byId = new Map(list.map(a => [a.id, a]));
    const hidden = byId.get("hidden")!;
    expect(hidden.businessAddress).toBeNull();
    expect(hidden.lat).toBe("-37.80");
    expect(hidden.lng).toBe("144.98");
    expect(JSON.stringify(list)).not.toContain("Smith St");
    expect(JSON.stringify(list)).not.toContain("-37.7982345");
    expect(hidden).not.toHaveProperty("showStudioAddress");
    // still near enough to sort by: it is the closest
    expect(list[0].id).toBe("hidden");
    expect(hidden.distance).toBeLessThan(2);
    // the city still says where they work
    expect(hidden.city).toBe("Melbourne");
  });

  it("says who is taking requests, by the rule that refuses one, and never sends the raw switch", async () => {
    const { database, statements } = listDb();
    mocks.getDb.mockResolvedValue(database);
    const list = (await authRouter
      .createCaller({
        user: { id: "client", role: "client" },
        req: {},
        res: {},
      } as any)
      .listArtists()) as Row[];
    expect(statements[0]).toContain("`funnelEnabled`");
    expect(Object.fromEntries(list.map(a => [a.id, a.bookingEnabled]))).toEqual(
      { hidden: false, shown: true, new: false }
    );
    for (const artist of list)
      expect(artist).not.toHaveProperty("funnelEnabled");
  });

  it("sends the address and exact point for an artist who shows them, and nothing for one who has set no place", async () => {
    const { database } = listDb();
    mocks.getDb.mockResolvedValue(database);
    const list = (await authRouter
      .createCaller({
        user: { id: "client", role: "client" },
        req: {},
        res: {},
      } as any)
      .listArtists()) as Row[];
    const byId = new Map(list.map(a => [a.id, a]));
    expect(byId.get("shown")).toMatchObject({
      businessAddress: "3 Elizabeth St, Hobart",
      lat: "-42.8821377",
      lng: "147.3271949",
    });
    expect(byId.get("new")).toMatchObject({
      businessAddress: null,
      lat: null,
      lng: null,
    });
  });

  it("sends no city, and no map point or distance that gives it away, when Show city is off", async () => {
    const place = {
      city: "Hobart",
      businessAddress: "3 Elizabeth St, Hobart",
      lat: "-42.8821377",
      lng: "147.3271949",
      showCity: 0,
    };
    const { database } = listDb([
      { ...place, id: "away", name: "Rory", showStudioAddress: 0 },
      { ...place, id: "studio", name: "Jo", showStudioAddress: 1 },
    ]);
    mocks.getDb.mockResolvedValue(database);
    const list = (await authRouter
      .createCaller({
        user: { id: "client", role: "client" },
        req: {},
        res: {},
      } as any)
      .listArtists({ lat: -42.9, lng: 147.3, sortBy: "distance" })) as Row[];
    const byId = new Map(list.map(a => [a.id, a]));
    const away = byId.get("away")!;
    expect(away).toMatchObject({
      name: "Rory",
      city: null,
      businessAddress: null,
      lat: null,
      lng: null,
      distance: null,
    });
    expect(JSON.stringify(away)).not.toContain("Hobart");
    expect(away).not.toHaveProperty("showCity");
    // the studio address is its own switch: turned on, it still shows, and so does its place
    expect(byId.get("studio")).toMatchObject({
      city: null,
      businessAddress: "3 Elizabeth St, Hobart",
      lat: "-42.8821377",
    });
  });
});
