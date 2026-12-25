// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryDb } from "../services/testing/memoryDb";

const h = vi.hoisted(() => ({ m: null as unknown as MemoryDb }));
vi.mock("../services/core", () => ({
  getDb: async () => h.m.db,
  withDatabaseTransaction: (work: (tx: unknown) => unknown) =>
    h.m.db.transaction(work),
}));
vi.mock("../services/artistPaymentReadiness", () => ({
  artistCanAcceptPayments: async () => true,
}));
// busy time's raw SQL runs in JavaScript over the same rows (busyTime.test.ts checks the SQL)
vi.mock("../services/busyTime", async original => {
  const real = await original<typeof import("../services/busyTime")>();
  const fake = await import("../services/testing/busyFake");
  return { ...real, firstBusyConflict: fake.firstBusyConflict };
});

import { waitlistRouter } from "./waitlist";
import { memoryDb } from "../services/testing/memoryDb";
import { expireOffers } from "../services/offerExpiry";
import { formatWhen } from "../services/notify";
import { STARTED_PAYING, WITHDRAWN_TEXT } from "../services/waitlistOffers";
import type { TrpcContext } from "../_core/context";

const caller = (id = "artist", role = "artist") =>
  waitlistRouter.createCaller({
    user: { id, role },
    req: {},
    res: {},
  } as TrpcContext);

/** Thursday 2099-09-10, 10:00 am in Brisbane. */
const START = "2099-09-10T00:00:00.000Z";
const STORED = "2099-09-10 00:00:00";
const terms = {
  startsAt: START,
  durationMinutes: 60,
  estimateCents: 20000,
  depositCents: 5000,
  expiresInHours: 24,
};
const LATER = "2099-09-09 12:00:00";
const PAST = "2000-01-01 00:00:00";

const entry = (
  id: number,
  clientId: string,
  over: Record<string, unknown> = {}
) => ({
  id,
  artistId: "artist",
  clientId,
  conversationId: 100 + id,
  note: "",
  status: "waiting",
  startsAt: null,
  durationMinutes: null,
  estimateCents: null,
  depositCents: null,
  expiresAt: null,
  sessionPlanId: null,
  offerGroupId: null,
  offeredAt: null,
  ...over,
});
const offeredAs = (
  group: string | null,
  over: Record<string, unknown> = {}
) => ({
  status: "offered",
  startsAt: STORED,
  durationMinutes: 60,
  estimateCents: 20000,
  depositCents: 5000,
  expiresAt: LATER,
  offerGroupId: group,
  offeredAt: "2099-09-08 00:00:00",
  ...over,
});

function world(entries: any[], more: Record<string, any[]> = {}) {
  h.m = memoryDb({
    users: [
      { id: "artist" },
      { id: "ana" },
      { id: "ben" },
      { id: "cy" },
      { id: "dee" },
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
    conversations: entries.map(e => ({
      id: e.conversationId,
      artistId: e.artistId,
      clientId: e.clientId,
    })),
    waitlist_entries: entries,
    ...more,
  });
  return h.m;
}
const rows = () => h.m.tables.waitlist_entries;
const lines = () =>
  (h.m.tables.messages ?? []).filter(x => x.messageType === "system");
const pushes = () =>
  (h.m.tables.notification_outbox ?? []).map(r => JSON.parse(r.payloadJson));

afterEach(() => vi.useRealTimers());

describe("waitlist.offerMany", () => {
  it("offers one time to everyone who can take it, as one group, and reports the rest", async () => {
    world([
      entry(1, "ana"),
      entry(2, "ben"),
      entry(3, "cy", { artistId: "other-artist" }),
      entry(4, "dee", { status: "cancelled" }),
      entry(5, "ana", offeredAs("g-old", { startsAt: "2099-09-11 00:00:00" })),
      entry(
        6,
        "ben",
        offeredAs("g-gone", {
          startsAt: "2099-09-11 03:00:00",
          expiresAt: PAST,
        })
      ),
    ]);
    const result = await caller().offerMany({
      ids: [6, 5, 4, 3, 2, 1],
      ...terms,
    });
    expect(result.offered).toEqual([1, 2, 6]);
    expect(result.skipped).toEqual([
      { id: 3, reason: "not_found" },
      { id: 4, reason: "not_waiting" },
      { id: 5, reason: "live_offer" },
    ]);
    const group = result.offerGroupId;
    expect(group).toMatch(/^[0-9a-f-]{36}$/);
    for (const id of [1, 2, 6])
      expect(rows().find(r => r.id === id)).toMatchObject({
        status: "offered",
        startsAt: STORED,
        durationMinutes: 60,
        estimateCents: 20000,
        depositCents: 5000,
        offerGroupId: group,
      });
    expect(rows().find(r => r.id === 1)!.offeredAt).toEqual(expect.any(String));
    // the others are untouched
    expect(rows().find(r => r.id === 5)!.offerGroupId).toBe("g-old");
    expect(rows().find(r => r.id === 3)!.status).toBe("waiting");
    // artist first, then the entries in id order
    expect(h.m.locks[0]).toBe("users:artist:update");
    expect(h.m.locks.slice(1)).toEqual([
      "waitlist_entries:1:update",
      "waitlist_entries:2:update",
      "waitlist_entries:3:update",
      "waitlist_entries:4:update",
      "waitlist_entries:5:update",
      "waitlist_entries:6:update",
    ]);
  });

  it("writes one offer card per person, on the artist's clock, and a push each", async () => {
    world([entry(1, "ana"), entry(2, "ben")]);
    const { offerGroupId } = await caller().offerMany({
      ids: [1, 2],
      ...terms,
    });
    const expiresAt = rows()[0].expiresAt as string;
    const when = formatWhen(START, "Australia/Brisbane");
    expect(when).toBe("Thu 10 Sep, 10:00 am");
    expect(lines()).toHaveLength(2);
    for (const [i, line] of lines().entries()) {
      expect(line.conversationId).toBe(101 + i);
      expect(line.senderId).toBe("artist");
      expect(line.content).toContain(when);
      expect(line.content).toContain(
        formatWhen(expiresAt, "Australia/Brisbane")
      );
      expect(line.content).not.toMatch(/\d{4}-\d\d-\d\dT/);
      expect(JSON.parse(line.metadata)).toEqual({
        type: "waitlist_offer",
        entryId: 1 + i,
        offerGroupId,
        startsAt: START,
        endsAt: new Date(+new Date(START) + 60 * 60_000).toISOString(),
        timeZone: "Australia/Brisbane",
        durationMinutes: 60,
        estimateCents: 20000,
        depositCents: 5000,
        expiresAt: new Date(expiresAt.replace(" ", "T") + "Z").toISOString(),
      });
    }
    expect(pushes().map(p => p.targetUserId)).toEqual(["ana", "ben"]);
  });

  it("sends no push to someone who has blocked the artist, but still offers", async () => {
    world([entry(1, "ana")], {
      user_blocks: [{ id: 1, blockerId: "ana", blockedId: "artist" }],
    });
    await caller().offerMany({ ids: [1], ...terms });
    expect(rows()[0].status).toBe("offered");
    expect(pushes()).toEqual([]);
  });

  it.each([
    [
      "a held quote",
      {
        sessionPlans: [
          {
            id: 9,
            artistId: "artist",
            clientId: "dee",
            status: "pending",
            expiresAt: LATER,
          },
        ],
        sessionPlanItems: [
          {
            id: 1,
            sessionPlanId: 9,
            startsAt: "2099-09-10 00:30:00",
            durationMinutes: 60,
          },
        ],
      },
      /held for another client's quote/,
    ],
    [
      "a held move request",
      {
        reschedule_requests: [
          {
            id: 4,
            artistId: "artist",
            status: "pending",
            startsAt: STORED,
            endsAt: "2099-09-10 01:00:00",
            expiresAt: LATER,
          },
        ],
      },
      /held for a move request/,
    ],
    [
      "another live offer",
      { waitlist_entries: [entry(1, "ana"), entry(2, "ben", offeredAs("g2"))] },
      /offered to someone on your waitlist/,
    ],
    [
      "a sitting",
      {
        appointments: [
          {
            id: 7,
            artistId: "artist",
            status: "confirmed",
            startTime: STORED,
            endTime: "2099-09-10 02:00:00",
          },
        ],
      },
      /already booked/,
    ],
  ])("is refused over %s, before writing", async (_what, more, words) => {
    world([entry(1, "ana")], more as any);
    await expect(
      caller().offerMany({ ids: [1], ...terms })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(words),
    });
    expect(h.m.log).toEqual([]);
  });

  it("ignores a quote with no hold, as before", async () => {
    world([entry(1, "ana")], {
      sessionPlans: [
        {
          id: 9,
          artistId: "artist",
          clientId: "dee",
          status: "pending",
          expiresAt: null,
        },
      ],
      sessionPlanItems: [
        { id: 1, sessionPlanId: 9, startsAt: STORED, durationMinutes: 60 },
      ],
    });
    await expect(
      caller().offerMany({ ids: [1], ...terms })
    ).resolves.toMatchObject({
      offered: [1],
    });
  });

  it("refuses more than 20 people, clients, and a deposit over the estimate", async () => {
    world([entry(1, "ana")]);
    await expect(
      caller().offerMany({
        ids: Array.from({ length: 21 }, (_, i) => i + 1),
        ...terms,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller("ana", "client").offerMany({ ids: [1], ...terms })
    ).rejects.toThrow();
    await expect(
      caller().offerMany({ ids: [1], ...terms, depositCents: 30000 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.m.log).toEqual([]);
  });

  it("asks before an offer outside working hours", async () => {
    world([entry(1, "ana")]);
    await expect(
      caller().offerMany({
        ids: [1],
        ...terms,
        startsAt: "2099-09-10T11:00:00.000Z",
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(h.m.log).toEqual([]);
  });
});

describe("waitlist.offer, for one person", () => {
  it("is a one-person offerMany", async () => {
    world([entry(1, "ana")]);
    const result = await caller().offer({ id: 1, ...terms });
    expect(result).toEqual({
      offered: true,
      offerGroupId: rows()[0].offerGroupId,
    });
  });
  it("refuses someone else's entry and one whose open offer went to others too", async () => {
    const other = { startsAt: "2099-09-11 00:00:00" };
    world([
      entry(1, "ana", { artistId: "other" }),
      entry(2, "ben", offeredAs("g1", other)),
      entry(3, "cy", offeredAs("g1", other)),
      entry(4, "dee", offeredAs("g2", other)),
      entry(5, "eve", offeredAs("g2", { ...other, status: "accepted" })),
    ]);
    await expect(caller().offer({ id: 1, ...terms })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    for (const id of [2, 4])
      await expect(caller().offer({ id, ...terms })).rejects.toMatchObject({
        code: "CONFLICT",
        message:
          "They already have an offer waiting for an answer. Take it back first.",
      });
    expect(rows().map(r => r.startsAt)).toEqual([
      null,
      "2099-09-11 00:00:00",
      "2099-09-11 00:00:00",
      "2099-09-11 00:00:00",
      "2099-09-11 00:00:00",
    ]);
  });

  it("replaces an open offer that went to this person alone, as it always has", async () => {
    // from the /waitlist page: Ana was offered Fri 10:00 and the artist changes it to Thu 10:00
    for (const group of [null, "g1"]) {
      world([
        entry(
          1,
          "ana",
          offeredAs(group, { startsAt: "2099-09-11 00:00:00", offeredAt: null })
        ),
        // someone else's offer of the same group that went back to waiting no longer shares it
        entry(2, "ben"),
      ]);
      const result = await caller().offer({ id: 1, ...terms });
      expect(rows()[0]).toMatchObject({
        status: "offered",
        startsAt: STORED,
        offerGroupId: result.offerGroupId,
      });
      expect(result.offerGroupId).not.toBe(group);
      expect(
        lines().map(l => l.metadata && JSON.parse(l.metadata).type)
      ).toEqual(["waitlist_offer"]);
    }
  });

  it("still skips a lone open offer when offering many", async () => {
    world([
      entry(1, "ana", offeredAs(null, { startsAt: "2099-09-11 00:00:00" })),
      entry(2, "ben"),
    ]);
    const result = await caller().offerMany({ ids: [1, 2], ...terms });
    expect(result.offered).toEqual([2]);
    expect(result.skipped).toEqual([{ id: 1, reason: "live_offer" }]);
  });
});

describe("accepting a group offer", () => {
  const group = [
    entry(1, "ana", offeredAs("g1")),
    entry(2, "ben", offeredAs("g1")),
    entry(3, "cy", offeredAs("g1")),
  ];

  it("lets two people of one group accept; each quote holds until the offer would have closed", async () => {
    world(group.map(e => ({ ...e })));
    const a = await caller("ana", "client").accept({ id: 1 });
    const b = await caller("ben", "client").accept({ id: 2 });
    expect(a.sessionPlanId).not.toBe(b.sessionPlanId);
    expect(
      h.m.tables.sessionPlans.map(p => [p.clientId, p.status, p.expiresAt])
    ).toEqual([
      ["ana", "pending", LATER],
      ["ben", "pending", LATER],
    ]);
    expect(rows().map(r => r.status)).toEqual([
      "accepted",
      "accepted",
      "offered",
    ]);
  });

  it("takes the artist lock before reading anything in its transaction", async () => {
    world(group.map(e => ({ ...e })));
    const reads: string[] = [];
    const real = h.m.db.transaction.bind(h.m.db);
    h.m.db.transaction = (work: (tx: any) => Promise<unknown>) =>
      real((tx: any) =>
        work(
          new Proxy(tx, {
            get(target, key) {
              if (key === "select" || key === "query")
                reads.push(`${String(key)}:${h.m.locks.length}`);
              return target[key];
            },
          })
        )
      );
    await caller("ana", "client").accept({ id: 1 });
    // REPEATABLE READ fixes the snapshot at the first read: the artist lock comes first, so the
    // busy check after it sees what committed while it waited
    expect(reads.slice(0, 2)).toEqual(["select:0", "select:1"]);
    expect(h.m.locks[0]).toBe("users:artist:update");
  });

  it("is refused over another group's live offer or a sitting", async () => {
    world([...group.map(e => ({ ...e })), entry(4, "dee", offeredAs("g2"))]);
    await expect(
      caller("ana", "client").accept({ id: 1 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(h.m.tables.sessionPlans ?? []).toEqual([]);
  });

  it("copies a single offer's expiry onto its quote too", async () => {
    world([entry(1, "ana", offeredAs(null))]);
    await caller("ana", "client").accept({ id: 1 });
    expect(h.m.tables.sessionPlans[0].expiresAt).toBe(LATER);
  });

  it("gives someone who accepts at the last minute time to pay, never past the sitting", async () => {
    const stamp = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
    const now = Date.now();
    world([
      entry(
        1,
        "ana",
        offeredAs(null, { expiresAt: stamp(new Date(now + 60000)) })
      ),
    ]);
    await caller("ana", "client").accept({ id: 1 });
    const until = +new Date(
      h.m.tables.sessionPlans[0].expiresAt.replace(" ", "T") + "Z"
    );
    expect(until).toBeGreaterThanOrEqual(now + 29 * 60000);
    expect(until).toBeLessThanOrEqual(Date.now() + 30 * 60000);

    // a sitting that starts in ten minutes: the quote lapses when it starts
    const soon = stamp(new Date(now + 10 * 60000));
    world([
      entry(
        1,
        "ana",
        offeredAs(null, {
          startsAt: soon,
          expiresAt: stamp(new Date(now + 60000)),
        })
      ),
    ]);
    await caller("ana", "client").accept({ id: 1 });
    expect(h.m.tables.sessionPlans[0].expiresAt).toBe(soon);
  });

  it("refuses calmly once the offer has closed", async () => {
    world([entry(1, "ana", offeredAs("g1", { expiresAt: PAST }))]);
    await expect(
      caller("ana", "client").accept({ id: 1 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This offer has expired. Ask your artist about another time.",
    });
  });
});

describe("waitlist.withdrawOffer", () => {
  it("takes one offer back: waiting again, offer cleared, a line and no push", async () => {
    world([entry(1, "ana", offeredAs("g1")), entry(2, "ben", offeredAs("g1"))]);
    await expect(caller().withdrawOffer({ id: 1 })).resolves.toEqual({
      withdrawn: [1],
      stillPaying: 0,
    });
    expect(rows()[0]).toMatchObject({
      status: "waiting",
      startsAt: null,
      durationMinutes: null,
      estimateCents: null,
      depositCents: null,
      expiresAt: null,
      offerGroupId: null,
      offeredAt: null,
    });
    expect(rows()[1].status).toBe("offered");
    expect(lines().map(l => [l.conversationId, l.content])).toEqual([
      [101, WITHDRAWN_TEXT],
    ]);
    expect(pushes()).toEqual([]);
    // the client can no longer take it
    await expect(
      caller("ana", "client").accept({ id: 1 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This offer is no longer available.",
    });
  });

  it("takes a whole group back, leaving whoever has started paying", async () => {
    world([
      entry(1, "ana", offeredAs("g1")),
      entry(
        2,
        "ben",
        offeredAs("g1", { status: "accepted", sessionPlanId: 9 })
      ),
      entry(3, "cy", offeredAs("g1")),
      entry(4, "dee", offeredAs("g2")),
    ]);
    await expect(
      caller().withdrawOffer({ offerGroupId: "g1" })
    ).resolves.toEqual({
      withdrawn: [1, 3],
      stillPaying: 1,
    });
    expect(rows().map(r => r.status)).toEqual([
      "waiting",
      "accepted",
      "waiting",
      "offered",
    ]);
  });

  it("refuses when the person has started paying", async () => {
    world([
      entry(
        2,
        "ben",
        offeredAs("g1", { status: "accepted", sessionPlanId: 9 })
      ),
    ]);
    await expect(caller().withdrawOffer({ id: 2 })).rejects.toMatchObject({
      code: "CONFLICT",
      message: STARTED_PAYING,
    });
    await expect(
      caller().withdrawOffer({ offerGroupId: "g1" })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: STARTED_PAYING,
    });
    expect(h.m.log).toEqual([]);
  });

  it("refuses another artist's offer, a client, and a request naming both or neither", async () => {
    world([entry(1, "ana", offeredAs("g1", { artistId: "other" }))]);
    await expect(caller().withdrawOffer({ id: 1 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      caller().withdrawOffer({ offerGroupId: "g1" })
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      caller("ana", "client").withdrawOffer({ id: 1 })
    ).rejects.toThrow();
    await expect(caller().withdrawOffer({} as any)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      caller().withdrawOffer({ id: 1, offerGroupId: "g1" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(rows()[0].status).toBe("offered");
  });

  it("frees the time at once: the same time can be offered again", async () => {
    world([entry(1, "ana", offeredAs("g1")), entry(2, "ben")]);
    await expect(
      caller().offerMany({ ids: [2], ...terms })
    ).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await caller().withdrawOffer({ offerGroupId: "g1" });
    await expect(
      caller().offerMany({ ids: [2], ...terms })
    ).resolves.toMatchObject({
      offered: [2],
    });
  });
});

describe("offers whose time to answer has passed", () => {
  it("go back to waiting once, with a line on the artist's clock and no push", async () => {
    world([
      entry(1, "ana", offeredAs("g1", { expiresAt: "2026-12-18 00:00:00" })),
      entry(2, "ben", offeredAs("g1", { expiresAt: "2099-01-01 00:00:00" })),
      entry(
        3,
        "cy",
        offeredAs("g2", {
          status: "accepted",
          expiresAt: "2026-12-18 00:00:00",
        })
      ),
    ]);
    const now = new Date("2026-12-18T00:05:00Z");
    await expect(expireOffers(now)).resolves.toEqual({ expired: 1, failed: 0 });
    expect(rows().map(r => r.status)).toEqual([
      "waiting",
      "offered",
      "accepted",
    ]);
    expect(rows()[0]).toMatchObject({
      startsAt: null,
      offerGroupId: null,
      expiresAt: null,
    });
    expect(lines().map(l => l.content)).toEqual([
      "The offer for Thu 10 Sep, 10:00 am has closed. You are still on the earlier-time list.",
    ]);
    expect(pushes()).toEqual([]);
    // a second run, or a second server, does nothing more
    await expect(expireOffers(now)).resolves.toEqual({ expired: 0, failed: 0 });
    expect(lines()).toHaveLength(1);
  });

  it("closes offers left open from before this release, or long since, without a word", async () => {
    world(
      [
        // sent before group offers (no offeredAt), closed a minute ago
        entry(
          1,
          "ana",
          offeredAs(null, { offeredAt: null, expiresAt: "2026-12-18 00:04:00" })
        ),
        // sent by this release, but closed three days ago
        entry(2, "ben", offeredAs("g1", { expiresAt: "2026-12-15 00:00:00" })),
        // sent by this release, closed within the day: told
        entry(3, "cy", offeredAs("g2", { expiresAt: "2026-12-17 01:00:00" })),
      ],
      {
        conversations: [101, 102, 103].map((id, i) => ({
          id,
          artistId: "artist",
          clientId: ["ana", "ben", "cy"][i],
          lastMessageAt: "2026-01-01 00:00:00",
        })),
      }
    );
    const now = new Date("2026-12-18T00:05:00Z");
    await expect(expireOffers(now)).resolves.toEqual({ expired: 3, failed: 0 });
    expect(rows().map(r => [r.status, r.startsAt, r.expiresAt])).toEqual([
      ["waiting", null, null],
      ["waiting", null, null],
      ["waiting", null, null],
    ]);
    expect(lines().map(l => l.conversationId)).toEqual([103]);
    // the old threads stay where they were in both inboxes
    expect(
      h.m.tables.conversations.map(c => [
        c.id,
        c.lastMessageAt !== "2026-01-01 00:00:00",
      ])
    ).toEqual([
      [101, false],
      [102, false],
      [103, true],
    ]);
  });

  it("does not close an offer the client accepted a moment before", async () => {
    world([
      entry(1, "ana", offeredAs("g1", { expiresAt: "2026-12-18 00:00:00" })),
    ]);
    const { expireOffer } = await import("../services/offerExpiry");
    // accepted between the scan and the claim
    rows()[0].status = "accepted";
    await expect(
      h.m.db.transaction((tx: any) =>
        expireOffer(tx, 1, new Date("2026-12-18T00:05:00Z"))
      )
    ).resolves.toBe(false);
    expect(lines()).toEqual([]);
  });
});

beforeEach(() => vi.clearAllMocks());
