// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import * as s from "../../drizzle/schema";

const dialect = new MySqlDialect();
const m = vi.hoisted(() => ({
  plans: [] as any[],
  evidence: [] as any[],
  members: [] as any[],
  planWheres: [] as { sql: string; params: unknown[] }[],
  artistCalendar: vi.fn(),
  studioCalendar: vi.fn(),
  stripe: vi.fn(),
}));
vi.mock("../db", () => ({
  getDb: async () => ({
    query: {
      sessionPlans: {
        findMany: async ({ where }: any) => {
          const q = dialect.sqlToQuery(where);
          m.planWheres.push(q);
          const status = q.params.includes("accepted")
            ? "accepted"
            : q.params.includes("lapsed")
              ? "lapsed"
              : "pending";
          const artist = q.params[0];
          return m.plans.filter(
            p => p.status === status && p.artistId === artist
          );
        },
      },
      studioMembers: {
        findFirst: async ({ where }: any) => {
          // the rule is written as a callback: answer it from the rows by reading what it compares
          const seen: Record<string, unknown> = {};
          const fields = {
            userId: "userId",
            studioId: "studioId",
            status: "status",
          };
          where(fields, {
            eq: (field: string, value: unknown) => {
              seen[field] = value;
              return true;
            },
            and: () => true,
          });
          return (
            m.members.find(row =>
              Object.entries(seen).every(([k, v]) => row[k] === v)
            ) ?? null
          );
        },
      },
    },
    select: () => ({
      from: (table: unknown) => ({
        where: async (where: any) => {
          if (table !== s.sessionPlans) return m.evidence;
          // newer quotes in a lapsed quote's conversation
          const q = dialect.sqlToQuery(where);
          return m.plans.filter(
            p =>
              ["pending", "accepted"].includes(p.status) &&
              p.artistId === q.params[0] &&
              q.params.includes(p.conversationId)
          );
        },
      }),
    }),
  }),
  getArtistCalendar: m.artistCalendar,
  getStudioCalendar: m.studioCalendar,
}));
vi.mock("../services/projectImages", () => ({
  withProjectImages: async (rows: unknown) => rows,
}));
vi.mock("../services/stripe", () => ({
  stripe: { paymentIntents: { retrieve: m.stripe } },
}));
import { sessionPlansRouter } from "./sessionPlans";
import { appointmentsRouter } from "./appointments";

const board = (user = "artist", role = "artist") =>
  sessionPlansRouter.createCaller({ user: { id: user, role } } as any)
    .artistBoard;
const item = (startsAt: string, over: Record<string, unknown> = {}) => ({
  sessionIndex: 1,
  startsAt,
  durationMinutes: 180,
  estimateCents: 80000,
  depositCents: 20000,
  ...over,
});
const plan = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  artistId: "artist",
  clientId: "c1",
  conversationId: 30 + id,
  status: "pending",
  stripeSessionId: null,
  depositTotalCents: 20000,
  totalEstimateCents: 80000,
  createdAt: "2100-01-01 10:00:00",
  client: { id: "c1", name: "Olivia Hart", avatar: "olivia.jpg" },
  items: [item(`2100-03-0${id} 01:00:00`)],
  ...over,
});

beforeEach(() => {
  m.plans = [];
  m.evidence = [];
  m.members = [];
  m.planWheres = [];
  m.stripe.mockReset();
  m.artistCalendar.mockReset().mockResolvedValue([]);
  m.studioCalendar.mockReset().mockResolvedValue([]);
});

describe("sessionPlans.artistBoard", () => {
  it("lists the caller's quotes waiting for a deposit, one row per sitting, with no payment provider call", async () => {
    m.plans = [
      plan(1, {
        stripeSessionId: "pi_1",
        items: [
          item("2100-03-01 01:00:00"),
          item("2100-03-08 01:00:00", { sessionIndex: 2 }),
        ],
        depositTotalCents: 40000,
      }),
      plan(2, { artistId: "someone-else" }),
      plan(3, { status: "accepted" }),
    ];
    const { items } = await board()();
    expect(items).toEqual([
      {
        planId: 1,
        conversationId: 31,
        clientId: "c1",
        clientName: "Olivia Hart",
        clientAvatar: "olivia.jpg",
        sessionIndex: 1,
        startsAt: "2100-03-01T01:00:00.000Z",
        durationMinutes: 180,
        estimateCents: 80000,
        depositCents: 20000,
        planDepositTotalCents: 40000,
        createdAt: "2100-01-01T10:00:00.000Z",
        expiresAt: null,
        nudgedAt: null,
        hasCheckout: true,
        status: "pending",
        lapsedAt: null,
        requoted: false,
        holdsTime: false,
        bookNow: false,
      },
      expect.objectContaining({
        planId: 1,
        sessionIndex: 2,
        startsAt: "2100-03-08T01:00:00.000Z",
      }),
    ]);
    expect(m.stripe).not.toHaveBeenCalled();
    expect(m.planWheres[0].params).toEqual(["artist", "pending"]);
  });

  it("returns a held quote's real expiry and last reminder", async () => {
    m.plans = [
      plan(1, {
        expiresAt: "2100-01-03 10:00:00",
        nudgedAt: "2100-01-02 10:00:00",
      }),
    ];
    expect((await board()()).items[0]).toMatchObject({
      expiresAt: "2100-01-03T10:00:00.000Z",
      nudgedAt: "2100-01-02T10:00:00.000Z",
      status: "pending",
    });
  });

  it("says which plans hold their time, as busy time reads them", async () => {
    m.plans = [
      plan(1),
      plan(2, { expiresAt: "2100-01-03 10:00:00" }),
      // a quote with a checkout started holds nothing by that alone
      plan(3, { stripeSessionId: "pi_3" }),
      plan(4, { source: "booknow", holdUntil: "2100-01-03 10:00:00" }),
      // the hold ran out, but the client is still paying
      plan(5, {
        source: "booknow",
        holdUntil: "2000-01-01 00:00:00",
        stripeSessionId: "pi_5",
      }),
      plan(6, { source: "booknow", holdUntil: "2000-01-01 00:00:00" }),
    ];
    const { items } = await board()();
    expect(items.map(i => [i.planId, i.holdsTime, i.bookNow])).toEqual([
      [1, false, false],
      [2, true, false],
      [3, false, false],
      [4, true, true],
      [5, true, true],
      [6, false, true],
    ]);
  });

  it("adds quotes that lapsed in the last 14 days only when asked, and says which were quoted again", async () => {
    const recent = new Date(Date.now() - 2 * 86400000)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    m.plans = [
      plan(1, { status: "lapsed", lapsedAt: recent, conversationId: 40 }),
      plan(2, { status: "lapsed", lapsedAt: recent, conversationId: 41 }),
      // the artist has since sent conversation 41 a new quote
      plan(3, { conversationId: 41 }),
    ];
    // the calendar, money and people screens see what they saw before
    expect((await board()()).items.map(i => i.planId)).toEqual([3]);
    const { items } = await board()({ includeLapsed: true });
    expect(
      items.map(i => [i.planId, i.status, i.requoted, !!i.lapsedAt])
    ).toEqual([
      [1, "lapsed", false, true],
      [2, "lapsed", true, true],
      [3, "pending", false, false],
    ]);
    const lapsedWhere = m.planWheres.find(w => w.params.includes("lapsed"))!;
    expect(lapsedWhere.sql).toContain("`sessionPlans`.`lapsedAt` >= ?");
  });

  it("drops a replaced or duplicate proposal, so a quote is drawn once", async () => {
    m.plans = [plan(4), plan(5, { items: plan(4).items })];
    const { items } = await board()();
    expect(items.map(i => i.planId)).toEqual([5]);
  });

  it("drops a plan whose deposit is already recorded, and a pending copy of a paid plan", async () => {
    m.plans = [
      plan(1),
      plan(2),
      plan(3, { status: "accepted", items: plan(2).items }),
    ];
    m.evidence = [{ sessionPlanId: 1, depositPaid: 1, paymentStatus: null }];
    expect((await board()()).items).toEqual([]);
  });

  it("keeps a sitting that began before the window, by overlap, and drops those outside it", async () => {
    m.plans = [
      plan(1, {
        items: [
          // 1:00 to 4:00 am UTC: starts before the window, ends inside it
          item("2100-03-01 01:00:00"),
          item("2100-03-01 05:00:00", { sessionIndex: 2 }),
          item("2100-03-09 01:00:00", { sessionIndex: 3 }),
        ],
      }),
    ];
    const { items } = await board()({
      from: new Date("2100-03-01T03:00:00Z"),
      to: new Date("2100-03-02T00:00:00Z"),
    });
    expect(items.map(i => i.sessionIndex)).toEqual([1, 2]);
    // a sitting that ends exactly as the window opens is not in it
    expect(
      (
        await board()({
          from: new Date("2100-03-01T04:00:00Z"),
          to: new Date("2100-03-01T05:00:00Z"),
        })
      ).items
    ).toEqual([]);
    await expect(
      board()({
        from: new Date("2100-03-02T00:00:00Z"),
        to: new Date("2100-03-01T00:00:00Z"),
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("lets a studio owner or manager read their artist's board, and nobody else", async () => {
    m.plans = [plan(1, { artistId: "artist-b" })];
    m.members = [
      { userId: "artist-b", studioId: "st", status: "active", role: "artist" },
      { userId: "boss", studioId: "st", status: "active", role: "manager" },
      { userId: "peer", studioId: "st", status: "active", role: "artist" },
      { userId: "gone", studioId: "st", status: "removed", role: "owner" },
    ];
    expect(
      (await board("boss")({ artistId: "artist-b" })).items.map(i => i.planId)
    ).toEqual([1]);
    for (const who of ["peer", "gone", "stranger"])
      await expect(board(who)({ artistId: "artist-b" })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
  });

  it("is for artists only", async () => {
    await expect(board("c1", "client")()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("getArtistCalendar includePending", () => {
  const calendar = (input: Record<string, unknown> = {}) =>
    appointmentsRouter
      .createCaller({ user: { id: "artist", role: "artist" } } as any)
      .getArtistCalendar({ artistId: "artist", ...input });

  it("keeps today's result by default: pending rows stay hidden", async () => {
    await calendar();
    expect(m.artistCalendar).toHaveBeenCalledWith(
      "artist",
      undefined,
      undefined,
      ["cancelled", "pending"]
    );
    await calendar({ includePending: false });
    expect(m.artistCalendar).toHaveBeenLastCalledWith(
      "artist",
      undefined,
      undefined,
      ["cancelled", "pending"]
    );
  });

  it("shows pending rows when asked", async () => {
    await calendar({ includePending: true });
    expect(m.artistCalendar).toHaveBeenCalledWith(
      "artist",
      undefined,
      undefined,
      ["cancelled"]
    );
  });

  it("asks the studio calendar the same way", async () => {
    const studio = (input: Record<string, unknown> = {}) =>
      appointmentsRouter
        .createCaller({ user: { id: "boss", role: "artist" } } as any)
        .getStudioCalendar({ studioId: "st", ...input });
    m.members = [
      { userId: "boss", studioId: "st", status: "active", role: "owner" },
    ];
    await studio();
    expect(m.studioCalendar).toHaveBeenLastCalledWith(
      "st",
      undefined,
      undefined,
      ["cancelled", "pending"]
    );
    await studio({ includePending: true });
    expect(m.studioCalendar).toHaveBeenLastCalledWith(
      "st",
      undefined,
      undefined,
      ["cancelled"]
    );
  });
});
