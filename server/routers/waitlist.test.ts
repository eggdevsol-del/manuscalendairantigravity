// @vitest-environment node
import { beforeEach, describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  entry: null as any,
  insert: vi.fn(),
  settings: {
    stripeConnectAccountId: "acct_test",
    stripeConnectOnboardingComplete: 1,
    subscriptionTier: "basic",
  },
  conflicts: [] as any[],
  conversation: null as any,
  /** What a plain read sees: the transaction's earlier snapshot. */
  entries: [] as any[],
  /** What a locking read of the client's entries sees: the latest committed rows. */
  lockedEntries: [] as any[],
  affectedRows: 1,
  updates: [] as { values: any; where: unknown }[],
  listRows: [] as any[],
  artistNames: [] as any[],
  list: { fields: null as any, where: null as unknown, last: null as unknown },
  /** The thread's recent system lines, for a client's list. */
  newsRows: [] as any[],
  /** Set by a test that runs on the in-memory database instead of the fake above. */
  memory: null as null | { db: any },
}));
vi.mock("../services/artistPaymentReadiness", () => ({
  artistCanAcceptPayments: vi.fn(async () => true),
}));
vi.mock("../services/core", () => {
  const db = {
    query: {
      waitlistEntries: {
        findFirst: async () => mocks.entry,
        findMany: async () => mocks.entries,
      },
      artistSettings: {
        findFirst: async () => mocks.settings,
        findMany: async () => mocks.artistNames,
      },
      conversations: { findFirst: async () => mocks.conversation },
    },
    select: (fields: any) => {
      // waitlist.list: from, joins, where, order, limit; the rest: from, where, lock or limit
      const listing: any = {
        innerJoin: () => listing,
        leftJoin: () => listing,
        where: (where: unknown) => {
          // the first read of a list is the entries themselves; later reads add to them
          if (mocks.list.where == null) {
            mocks.list.fields = fields;
            mocks.list.where = where;
          }
          mocks.list.last = where;
          return listing;
        },
        orderBy: () => listing,
        limit: async () => mocks.listRows,
      };
      return {
        from: () => ({
          ...listing,
          where: (where: unknown) => ({
            ...listing.where(where),
            // join reads the client's entries in the conversation; offer and accept read one by id
            for: async () =>
              new MySqlDialect()
                .sqlToQuery(where as SQL)
                .sql.includes("`conversationId`")
                ? mocks.lockedEntries
                : [mocks.entry],
            limit: async () => mocks.conflicts,
            // an offer locks its entries in id order
            orderBy: () => ({
              for: async () => [mocks.entry],
              limit: async () =>
                fields && "content" in fields ? mocks.newsRows : mocks.listRows,
            }),
          }),
        }),
      };
    },
    insert: () => ({ values: mocks.insert }),
    update: () => ({
      set: (values: any) => ({
        where: async (where: unknown) => {
          mocks.updates.push({ values, where });
          return [{ affectedRows: mocks.affectedRows }];
        },
      }),
    }),
  };
  return {
    getDb: async () => mocks.memory?.db ?? db,
    withDatabaseTransaction: async (work: any) =>
      mocks.memory ? mocks.memory.db.transaction(work) : work(db),
  };
});
// busy time's raw SQL runs as its JavaScript twin on the in-memory database only
vi.mock("../services/busyTime", async original => {
  const real = await original<typeof import("../services/busyTime")>();
  const fake = await import("../services/testing/busyFake");
  return {
    ...real,
    firstBusyConflict: (...args: Parameters<typeof real.firstBusyConflict>) =>
      mocks.memory
        ? fake.firstBusyConflict(...(args as [any, any, any, any]))
        : real.firstBusyConflict(...args),
  };
});
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import { findWaitlistService, waitlistRouter } from "./waitlist";
import type { TrpcContext } from "../_core/context";
const caller = (id = "client-a", role = "client") =>
  waitlistRouter.createCaller({
    user: { id, role },
    req: {},
    res: {},
  } as TrpcContext);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.memory = null;
  mocks.entry = {
    id: 1,
    artistId: "artist-a",
    clientId: "client-a",
    conversationId: 3,
    status: "offered",
    startsAt: "2099-09-10 00:00:00",
    expiresAt: "2099-09-09 12:00:00",
    estimateCents: 20000,
    depositCents: 5000,
    durationMinutes: 60,
  };
  mocks.conflicts = [];
  mocks.conversation = {
    id: 3,
    artistId: "artist-a",
    clientId: "client-a",
  };
  mocks.entries = [];
  mocks.lockedEntries = [];
  mocks.affectedRows = 1;
  mocks.updates = [];
  mocks.listRows = [];
  mocks.list.where = null;
  mocks.newsRows = [];
  mocks.artistNames = [
    { userId: "artist-a", businessName: "Kai Ink", displayName: "Kai" },
    { userId: "artist-a", businessName: "Second row", displayName: null },
  ];
  mocks.list = { fields: null, where: null };
  delete (mocks.settings as any).services;
  mocks.insert.mockResolvedValue([{ insertId: 7 }]);
});
describe("waitlist acceptance", () => {
  it("denies another client before creating any records", async () => {
    await expect(caller("outsider").accept({ id: 1 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("rejects an expired offer and a newly conflicting appointment", async () => {
    mocks.entry.expiresAt = "2000-01-01 00:00:00";
    await expect(caller().accept({ id: 1 })).rejects.toThrow("expired");
    mocks.entry.expiresAt = "2099-09-09 12:00:00";
    mocks.conflicts = [{ id: 9 }];
    await expect(caller().accept({ id: 1 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("reuses the proposal on a repeated acceptance", async () => {
    mocks.entry.status = "accepted";
    mocks.entry.sessionPlanId = 42;
    expect(await caller().accept({ id: 1 })).toEqual({ sessionPlanId: 42 });
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("creates a pending proposal with integer cents, rather than a paid booking", async () => {
    expect(await caller().accept({ id: 1 })).toEqual({ sessionPlanId: 7 });
    expect(mocks.insert.mock.calls[0][0]).toMatchObject({
      depositTotalCents: 5000,
      totalEstimateCents: 20000,
      clientId: "client-a",
    });
    expect(mocks.insert.mock.calls).toHaveLength(3);
    expect(mocks.insert.mock.calls[0][0]).not.toHaveProperty("depositPaid");
  });
  it("keeps the artist's zone with the accepted offer", async () => {
    Object.assign(mocks.settings, { timeZone: "Pacific/Auckland" });
    await caller().accept({ id: 1 });
    const message = mocks.insert.mock.calls
      .map(call => call[0])
      .find(row => typeof row.metadata === "string");
    expect(JSON.parse(message.metadata).scheduling).toEqual({
      timeZone: "Pacific/Auckland",
    });
  });
  it("does not let clients issue offers", async () => {
    await expect(
      caller().offer({
        id: 1,
        startsAt: "2099-09-10T00:00:00Z",
        durationMinutes: 60,
        estimateCents: 10000,
        depositCents: 5000,
        expiresInHours: 24,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
describe("waitlist offer outside business hours", () => {
  // Thursday 2099-09-10, 10:00–11:00 am in Brisbane; the artist closes at 10:30 am.
  const offer = {
    id: 1,
    startsAt: "2099-09-10T00:00:00.000Z",
    durationMinutes: 60,
    estimateCents: 20000,
    depositCents: 5000,
    expiresInHours: 24,
  };
  const key = "2099-09-10T00:00:00.000Z/2099-09-10T01:00:00.000Z";
  beforeEach(() => {
    mocks.entry.status = "waiting";
    Object.assign(mocks.settings, {
      timeZone: "Australia/Brisbane",
      workSchedule: JSON.stringify({
        thursday: { enabled: true, start: "09:00", end: "10:30" },
      }),
    });
  });
  it("refuses an unconfirmed offer and says by how much it runs over", async () => {
    const error = await caller("artist-a", "artist")
      .offer(offer)
      .catch(e => e);
    expect(error).toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(error.cause.issues).toMatchObject([
      { key, reason: "hours", minutesAfter: 30 },
    ]);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("judges the hours in the artist's saved zone, wherever it is", async () => {
    // 10:00 to 11:00 am in Brisbane is noon to 1:00 pm in Auckland in September
    Object.assign(mocks.settings, {
      timeZone: "Pacific/Auckland",
      workSchedule: JSON.stringify({
        thursday: { enabled: true, start: "12:00", end: "24:00" },
      }),
    });
    expect(await caller("artist-a", "artist").offer(offer)).toMatchObject({
      offered: true,
    });
  });
  it("sends the offer once that time is confirmed, and only that time", async () => {
    await expect(
      caller("artist-a", "artist").offer({
        ...offer,
        durationMinutes: 90,
        confirmedOutsideHours: [key],
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(
      await caller("artist-a", "artist").offer({
        ...offer,
        confirmedOutsideHours: [key],
      })
    ).toMatchObject({ offered: true });
  });
  it("sends an offer inside hours without asking", async () => {
    expect(
      await caller("artist-a", "artist").offer({
        ...offer,
        durationMinutes: 30,
      })
    ).toMatchObject({ offered: true });
  });
});
describe("waitlist offer deposit and busy time", () => {
  const offer = {
    id: 1,
    startsAt: "2099-09-10T00:00:00.000Z",
    durationMinutes: 30,
    estimateCents: 20000,
    depositCents: 5000,
    expiresInHours: 24,
  };
  beforeEach(() => {
    mocks.entry.status = "waiting";
    Object.assign(mocks.settings, {
      timeZone: "Australia/Brisbane",
      workSchedule: JSON.stringify({
        thursday: { enabled: true, start: "09:00", end: "17:00" },
      }),
    });
  });
  it("holds a Free plan to 25% of the estimate with the shared rule, before writing", async () => {
    await expect(
      caller("artist-a", "artist").offer({ ...offer, depositCents: 6000 })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Free plan deposits are 25% of each sitting's estimate.",
    });
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("refuses a taken time with the shared words, before writing", async () => {
    mocks.conflicts = [
      {
        id: 4,
        appointmentId: 9,
        startsAt: "2099-09-10 00:00:00",
        endsAt: "2099-09-10 01:00:00",
        expiresAt: "2099-09-09 06:00:00",
      },
    ];
    const error = await caller("artist-a", "artist")
      .offer(offer)
      .catch(e => e);
    expect(error).toMatchObject({ code: "CONFLICT" });
    expect(error.message).toBe("This time is already booked.");
    expect(mocks.insert).not.toHaveBeenCalled();
  });
});

describe("the offer message in the thread", () => {
  // Thursday 2099-09-10, 10:00 am in Brisbane
  const offer = {
    id: 1,
    startsAt: "2099-09-10T00:00:00.000Z",
    durationMinutes: 30,
    estimateCents: 20000,
    depositCents: 5000,
    expiresInHours: 24,
  };
  beforeEach(() => {
    mocks.entry.status = "waiting";
    Object.assign(mocks.settings, {
      timeZone: "Australia/Brisbane",
      workSchedule: JSON.stringify({
        thursday: { enabled: true, start: "09:00", end: "17:00" },
      }),
    });
  });
  const offerMessage = () =>
    mocks.insert.mock.calls
      .map(([value]) => value)
      .find(
        value =>
          value?.messageType === "system" &&
          typeof value.metadata === "string" &&
          JSON.parse(value.metadata).type === "waitlist_offer"
      );

  it("reads the time on the artist's clock, never as a raw instant", async () => {
    await caller("artist-a", "artist").offer(offer);
    const message = offerMessage();
    expect(message).toMatchObject({ conversationId: 3, senderId: "artist-a" });
    // 10:00 am in Brisbane is midnight UTC: the UTC hour must not leak into the words
    expect(message.content).toContain("Thu 10 Sep, 10:00 am");
    expect(message.content).not.toMatch(/\d{4}-\d\d-\d\dT\d\d:\d\d/);
    expect(message.content).not.toMatch(/\dZ\b/);
    expect(message.content).not.toContain("12:00 am");
  });

  it("carries the offer's terms as ISO instants the card can read", async () => {
    await caller("artist-a", "artist").offer(offer);
    const metadata = JSON.parse(offerMessage().metadata);
    expect(metadata).toMatchObject({
      type: "waitlist_offer",
      entryId: 1,
      startsAt: "2099-09-10T00:00:00.000Z",
      endsAt: "2099-09-10T00:30:00.000Z",
      timeZone: "Australia/Brisbane",
      durationMinutes: 30,
      estimateCents: 20000,
      depositCents: 5000,
    });
    expect(typeof metadata.offerGroupId).toBe("string");
    expect(new Date(metadata.expiresAt).toISOString()).toBe(metadata.expiresAt);
  });
});

describe("the last-minute slot offer message in the thread", () => {
  it("carries the end and the zone its words are written in, as ISO instants", async () => {
    const { memoryDb } = await import("../services/testing/memoryDb");
    mocks.memory = memoryDb({
      users: [
        { id: "artist", name: "Kai" },
        { id: "ana", name: "Ana" },
      ],
      artistSettings: [
        {
          id: 1,
          userId: "artist",
          subscriptionTier: "basic",
          stripeConnectAccountId: "acct_artist",
          timeZone: "Australia/Brisbane",
          workSchedule: JSON.stringify({
            thursday: { enabled: true, start: "08:00", end: "20:00" },
          }),
        },
      ],
      conversations: [{ id: 100, artistId: "artist", clientId: "ana" }],
    }) as any;
    // Thursday 2099-09-10, 10:00 am in Brisbane, for two hours
    await caller("artist", "artist").offerSlot({
      startsAt: "2099-09-10T00:00:00.000Z",
      durationMinutes: 120,
      serviceName: "Flash",
      listEstimateCents: 40000,
      estimateCents: 30000,
      depositCents: 7500,
      expiresInHours: 12,
      audience: { hasUpcoming: false },
    });
    const [line] = ((mocks.memory as any).tables.messages ?? []).filter(
      (m: any) => m.messageType === "system"
    );
    expect(line.content).toContain("Thu 10 Sep, 10:00 am");
    expect(JSON.parse(line.metadata)).toMatchObject({
      type: "waitlist_offer",
      source: "slot_offer",
      startsAt: "2099-09-10T00:00:00.000Z",
      endsAt: "2099-09-10T02:00:00.000Z",
      timeZone: "Australia/Brisbane",
    });
  });
});

describe("joining the waitlist with a service", () => {
  const services = JSON.stringify([
    { name: "Fine line", duration: 120, price: 300 },
    { name: "Day session", duration: 360, price: 1200 },
    { name: "Private flash", duration: 90, price: 200, showInFunnel: false },
  ]);
  beforeEach(() => {
    (mocks.settings as any).services = services;
  });

  it("stores the service by the artist's own name and its length from the artist's services", async () => {
    expect(
      await caller().join({
        conversationId: 3,
        note: "Weekdays after 2",
        serviceName: "  fine LINE ",
      })
    ).toEqual({ id: 7, updated: true });
    expect(mocks.insert.mock.calls[0][0]).toMatchObject({
      artistId: "artist-a",
      clientId: "client-a",
      conversationId: 3,
      note: "Weekdays after 2",
      serviceName: "Fine line",
      durationHint: 120,
    });
  });

  it("takes no length from the client", async () => {
    await caller().join({
      conversationId: 3,
      serviceName: "Day session",
      durationHint: 15,
    } as any);
    expect(mocks.insert.mock.calls[0][0]).toMatchObject({
      serviceName: "Day session",
      durationHint: 360,
    });
  });

  it.each(["Full back", "Private flash"])(
    "refuses %s, which the artist does not offer to clients, before writing",
    async serviceName => {
      await expect(
        caller().join({ conversationId: 3, serviceName })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mocks.insert).not.toHaveBeenCalled();
      expect(mocks.updates).toHaveLength(0);
    }
  );

  it("joins without a service as before", async () => {
    expect(await caller().join({ conversationId: 3 })).toEqual({
      id: 7,
      updated: true,
    });
    expect(mocks.insert.mock.calls[0][0]).toMatchObject({
      note: "",
      serviceName: null,
      durationHint: null,
    });
  });

  it("updates a waiting entry's note and service instead of adding another", async () => {
    mocks.lockedEntries = [
      { id: 5, status: "waiting", note: "Old", serviceName: null },
    ];
    expect(
      await caller().join({
        conversationId: 3,
        note: "Any Monday",
        serviceName: "Day session",
      })
    ).toEqual({ id: 5, updated: true });
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.updates).toHaveLength(1);
    expect(mocks.updates[0].values).toEqual({
      note: "Any Monday",
      serviceName: "Day session",
      durationHint: 360,
    });
    // only a row still waiting is changed
    const where = new MySqlDialect().sqlToQuery(mocks.updates[0].where as SQL);
    expect(where.params).toEqual(expect.arrayContaining([5, "waiting"]));
  });

  it("keeps the note when a rejoin only changes the service, and clears the service on null", async () => {
    mocks.lockedEntries = [{ id: 5, status: "waiting", note: "Keep me" }];
    await caller().join({ conversationId: 3, serviceName: "Fine line" });
    expect(mocks.updates[0].values).toEqual({
      serviceName: "Fine line",
      durationHint: 120,
    });
    await caller().join({ conversationId: 3, serviceName: null });
    expect(mocks.updates[1].values).toEqual({
      serviceName: null,
      durationHint: null,
    });
  });

  it("is a no-op when a waiting client joins again with nothing new", async () => {
    mocks.lockedEntries = [{ id: 5, status: "waiting", note: "Keep me" }];
    expect(await caller().join({ conversationId: 3 })).toEqual({
      id: 5,
      updated: false,
    });
    expect(mocks.updates).toHaveLength(0);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("leaves a live offer exactly as it was sent", async () => {
    mocks.lockedEntries = [
      {
        id: 6,
        status: "offered",
        expiresAt: "2099-09-09 12:00:00",
        note: "Old",
      },
    ];
    expect(
      await caller().join({
        conversationId: 3,
        note: "New",
        serviceName: "Fine line",
      })
    ).toEqual({ id: 6, updated: false });
    expect(mocks.updates).toHaveLength(0);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("starts a new entry once an offer has lapsed", async () => {
    mocks.lockedEntries = [
      { id: 6, status: "offered", expiresAt: "2000-01-01 00:00:00" },
    ];
    expect(await caller().join({ conversationId: 3, note: "Again" })).toEqual({
      id: 7,
      updated: true,
    });
    expect(mocks.updates).toHaveLength(0);
  });

  describe("racing another write for the artist lock", () => {
    it("reads the client's entries with a lock, in this conversation only", async () => {
      await caller().join({ conversationId: 3, note: "Hi" });
      const read = new MySqlDialect().sqlToQuery(mocks.list.last as SQL);
      expect(read.sql).toContain("`conversationId`");
      expect(read.sql).toContain("`clientId`");
      expect(read.params).toEqual([3, "client-a"]);
    });

    it("keeps an offer sent while it waited, though its snapshot still showed waiting", async () => {
      mocks.entries = [{ id: 5, status: "waiting", note: "Old" }];
      mocks.lockedEntries = [
        { id: 5, status: "offered", expiresAt: "2099-09-09 12:00:00" },
      ];
      expect(
        await caller().join({ conversationId: 3, note: "New note" })
      ).toEqual({ id: 5, updated: false });
      expect(mocks.insert).not.toHaveBeenCalled();
      expect(mocks.updates).toHaveLength(0);
    });

    it("does not add a second entry when a double tap's first join committed while it waited", async () => {
      mocks.entries = [];
      mocks.lockedEntries = [{ id: 7, status: "waiting", note: "Hi" }];
      expect(await caller().join({ conversationId: 3, note: "Hi" })).toEqual({
        id: 7,
        updated: true,
      });
      expect(mocks.insert).not.toHaveBeenCalled();
    });

    it("returns the artist's new offer, not a new entry, when a lapsed offer was re-sent while it waited", async () => {
      mocks.entries = [
        { id: 6, status: "offered", expiresAt: "2000-01-01 00:00:00" },
      ];
      mocks.lockedEntries = [
        { id: 6, status: "offered", expiresAt: "2099-09-09 12:00:00" },
      ];
      expect(await caller().join({ conversationId: 3, note: "Again" })).toEqual(
        { id: 6, updated: false }
      );
      expect(mocks.insert).not.toHaveBeenCalled();
    });

    it("says nothing was saved when the row stopped waiting before the update", async () => {
      mocks.lockedEntries = [{ id: 5, status: "waiting", note: "Old" }];
      mocks.affectedRows = 0;
      expect(
        await caller().join({ conversationId: 3, note: "New note" })
      ).toEqual({ id: 5, updated: false });
      expect(mocks.insert).not.toHaveBeenCalled();
    });

    it("keeps a live offer when the service named has since been hidden or renamed", async () => {
      mocks.lockedEntries = [
        { id: 6, status: "offered", expiresAt: "2099-09-09 12:00:00" },
      ];
      expect(
        await caller().join({ conversationId: 3, serviceName: "Private flash" })
      ).toEqual({ id: 6, updated: false });
      expect(
        await caller().join({ conversationId: 3, serviceName: "Half day" })
      ).toEqual({ id: 6, updated: false });
      expect(mocks.updates).toHaveLength(0);
    });

    it("still refuses an unknown service before changing a waiting entry", async () => {
      mocks.lockedEntries = [{ id: 5, status: "waiting", note: "Old" }];
      await expect(
        caller().join({
          conversationId: 3,
          note: "New",
          serviceName: "Half day",
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mocks.updates).toHaveLength(0);
      expect(mocks.insert).not.toHaveBeenCalled();
    });
  });

  it("does not let the artist, or another client, join for someone", async () => {
    await expect(
      caller("artist-a", "artist").join({ conversationId: 3 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller("client-b").join({ conversationId: 3 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("reads services defensively", () => {
    expect(findWaitlistService("not json", "Fine line")).toBeNull();
    expect(findWaitlistService(null, "Fine line")).toBeNull();
    expect(
      findWaitlistService([{ name: "Odd", duration: "abc" }], "odd")
    ).toEqual({ name: "Odd", durationHint: null });
  });
});

describe("the waitlist list", () => {
  const stored = {
    id: 5,
    conversationId: 3,
    note: "Any Monday",
    status: "waiting",
    startsAt: null,
    durationMinutes: null,
    estimateCents: null,
    depositCents: null,
    expiresAt: null,
    sessionPlanId: null,
    createdAt: "2026-11-02 03:04:05",
    serviceName: "Day session",
    durationHint: 360,
    clientId: "client-a",
    artistId: "artist-a",
    name: "Hana Sato",
    avatar: "https://img/hana.jpg",
    planStatus: null,
  };
  const scope = () => new MySqlDialect().sqlToQuery(mocks.list.where as SQL);

  it("shows the artist who is waiting, for what, how long and since when", async () => {
    mocks.listRows = [stored];
    const [row] = await caller("artist-a", "artist").list();
    expect(row).toMatchObject({
      id: 5,
      clientId: "client-a",
      clientAvatar: "https://img/hana.jpg",
      name: "Hana Sato",
      serviceName: "Day session",
      durationHint: 360,
      createdAt: "2026-11-02T03:04:05.000Z",
      expired: false,
    });
    expect(row).not.toHaveProperty("artistName");
    expect(scope().sql).toMatch(/`artistId` = \?/);
    // the waitlist itself: last-minute slot offers are grouped apart
    expect(scope().params).toEqual(["artist-a", "slot_offer"]);
  });

  it("shows a client only their own entries, with the artist and no client id", async () => {
    mocks.listRows = [
      { ...stored, name: "Kai Nakamura", avatar: "https://img/kai.jpg" },
    ];
    const rows = await caller("client-a").list();
    expect(scope().sql).toMatch(/`clientId` = \?/);
    expect(scope().params).toEqual(["client-a"]);
    expect(rows[0]).toMatchObject({
      artistName: "Kai Ink",
      artistAvatar: "https://img/kai.jpg",
      serviceName: "Day session",
      durationHint: 360,
    });
    expect(rows[0]).not.toHaveProperty("clientId");
    expect(rows[0]).not.toHaveProperty("clientAvatar");
    expect(JSON.stringify(rows)).not.toContain("client-a");
  });

  it("shows older entries without the new details", async () => {
    mocks.listRows = [
      { ...stored, serviceName: null, durationHint: null, createdAt: null },
    ];
    const [row] = await caller("artist-a", "artist").list();
    expect(row).toMatchObject({
      serviceName: null,
      durationHint: null,
      createdAt: null,
    });
  });

  it("names the artist by display name, then account name, for the client", async () => {
    mocks.listRows = [{ ...stored, name: "Kai N" }];
    mocks.artistNames = [
      { userId: "artist-a", businessName: null, displayName: "Kai" },
    ];
    expect((await caller("client-a").list())[0].artistName).toBe("Kai");
    mocks.artistNames = [];
    expect((await caller("client-a").list())[0].artistName).toBe("Kai N");
  });

  it("lists each entry once, whatever settings rows the artist has", async () => {
    mocks.listRows = [stored, { ...stored, id: 4 }];
    const rows = await caller("client-a").list();
    expect(rows.map(r => r.id)).toEqual([5, 4]);
    expect(rows.map(r => r.artistName)).toEqual(["Kai Ink", "Kai Ink"]);
  });

  it("does not send the artist id to a client", async () => {
    mocks.listRows = [stored];
    const [row] = await caller("client-a").list();
    expect(row).not.toHaveProperty("artistId");
  });
});
