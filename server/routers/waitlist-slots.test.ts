// @vitest-environment node
/* Last-minute slot offers: waitlist.offerSlot, slotAudience, withdrawOffer and list for slot offers,
   join beside a slot offer, and the slot side of a booked deposit (sessionPlanFulfillment). Runs on
   the in-memory database; busy time's raw SQL is replaced by its JavaScript twin. */
import { afterEach, describe, expect, it, vi } from "vitest";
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
vi.mock("../services/busyTime", async original => {
  const real = await original<typeof import("../services/busyTime")>();
  const fake = await import("../services/testing/busyFake");
  return {
    ...real,
    firstBusyConflict: fake.firstBusyConflict,
    overlappingPendingPlans: fake.overlappingPendingPlans,
  };
});
vi.mock("../services/stripe", () => ({
  stripe: {
    paymentIntents: {
      retrieve: vi.fn(async () => ({ status: "requires_payment_method" })),
      cancel: vi.fn(async () => ({})),
    },
  },
}));

import { waitlistRouter } from "./waitlist";
import { memoryDb } from "../services/testing/memoryDb";
import { releaseTakenTime } from "../services/sessionPlanFulfillment";
import {
  MAX_SLOT_PEOPLE,
  SLOT_TAKEN_TEXT,
  SLOT_WITHDRAWN_TEXT,
} from "../domain/waitlist";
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
const slot = {
  startsAt: START,
  durationMinutes: 120,
  serviceName: "Flash",
  listEstimateCents: 40000,
  estimateCents: 30000,
  depositCents: 7500,
  expiresInHours: 12,
  audience: { hasUpcoming: false },
};

function world(clients: string[], more: Record<string, any[]> = {}) {
  h.m = memoryDb({
    users: [
      { id: "artist", name: "Kai" },
      ...clients.map(id => ({ id, name: id.toUpperCase() })),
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
    conversations: clients.map((clientId, i) => ({
      id: 100 + i,
      artistId: "artist",
      clientId,
    })),
    ...more,
  });
  return h.m;
}
const rows = () => h.m.tables.waitlist_entries ?? [];
const lines = () =>
  (h.m.tables.messages ?? []).filter(x => x.messageType === "system");
const pushes = () =>
  (h.m.tables.notification_outbox ?? []).map(r => JSON.parse(r.payloadJson));

// every real function still runs (email is off here, so nothing is queued); calls can be read
vi.mock("../services/clientEmails", { spy: true });
import { emailTimeOffered } from "../services/clientEmails";
afterEach(() => vi.useRealTimers());

describe("waitlist.offerSlot", () => {
  it("posts one time to everyone with nothing booked, as one group, a card and a push each", async () => {
    world(["ana", "ben", "cy"], {
      appointments: [
        {
          id: 7,
          artistId: "artist",
          clientId: "cy",
          status: "confirmed",
          startTime: "2099-10-01 00:00:00",
          endTime: "2099-10-01 02:00:00",
        },
      ],
    });
    const result = await caller().offerSlot({ ...slot, expectedCount: 2 });
    expect(result.count).toBe(2);
    expect(result.offerGroupId).toMatch(/^[0-9a-f-]{36}$/);
    expect(rows()).toHaveLength(2);
    for (const [i, clientId] of ["ana", "ben"].entries())
      expect(rows()[i]).toMatchObject({
        clientId,
        conversationId: 100 + i,
        source: "slot_offer",
        status: "offered",
        startsAt: STORED,
        durationMinutes: 120,
        estimateCents: 30000,
        listEstimateCents: 40000,
        depositCents: 7500,
        serviceName: "Flash",
        offerGroupId: result.offerGroupId,
      });
    expect(lines()).toHaveLength(2);
    const meta = JSON.parse(lines()[0].metadata);
    expect(meta).toMatchObject({
      type: "waitlist_offer",
      source: "slot_offer",
      offerGroupId: result.offerGroupId,
      startsAt: START,
      estimateCents: 30000,
      listEstimateCents: 40000,
    });
    expect(lines()[0].content).toContain("Thu 10 Sep, 10:00 am");
    expect(pushes().map(p => p.targetUserId)).toEqual(["ana", "ben"]);
    expect(
      vi.mocked(emailTimeOffered).mock.calls.map(c => c[1].clientId)
    ).toEqual(["ana", "ben"]);
    // the artist row is locked before anything is read for the time
    expect(h.m.locks[0]).toBe("users:artist:update");
  });

  it("leaves out people who turned offers off and anyone either side blocked", async () => {
    world(["ana", "ben", "cy", "dee", "eve"], {
      offer_preferences: [
        { userId: "ana", push: 0, sms: 0, updatedAt: "2026-01-01 00:00:00" },
        { userId: "ben", push: 1, sms: 0, updatedAt: "2026-01-01 00:00:00" },
      ],
      user_blocks: [
        { id: 1, blockerId: "artist", blockedId: "cy" },
        { id: 2, blockerId: "dee", blockedId: "artist" },
      ],
    });
    expect(await caller().slotAudience({ hasUpcoming: false })).toEqual({
      count: 2,
      max: MAX_SLOT_PEOPLE,
    });
    await caller().offerSlot(slot);
    expect(rows().map(r => r.clientId)).toEqual(["ben", "eve"]);
  });

  it("never reaches anyone without a conversation with this artist", async () => {
    world(["ana"], {
      users: [{ id: "artist" }, { id: "ana" }, { id: "stranger" }],
      conversations: [
        { id: 100, artistId: "artist", clientId: "ana" },
        { id: 200, artistId: "other-artist", clientId: "stranger" },
      ],
    });
    const { count } = await caller().offerSlot(slot);
    expect(count).toBe(1);
    expect(rows().map(r => r.clientId)).toEqual(["ana"]);
  });

  it("refuses more than 50 people, before writing", async () => {
    const many = Array.from({ length: MAX_SLOT_PEOPLE + 1 }, (_, i) => `c${i}`);
    world(many);
    await expect(caller().offerSlot(slot)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("50 at most"),
    });
    expect(h.m.log).toEqual([]);
  });

  it("refuses an audience that changed since the count was shown", async () => {
    world(["ana", "ben"]);
    await expect(
      caller().offerSlot({ ...slot, expectedCount: 1 })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.m.log).toEqual([]);
  });

  it("refuses a price above the usual one, a deposit above the price, and clients", async () => {
    world(["ana"]);
    await expect(
      caller().offerSlot({ ...slot, estimateCents: 50000 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller().offerSlot({ ...slot, depositCents: 35000 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller("ana", "client").offerSlot(slot)).rejects.toMatchObject(
      { code: "FORBIDDEN" }
    );
    expect(h.m.log).toEqual([]);
  });

  it("refuses a time outside working hours unless the artist confirmed it", async () => {
    world(["ana"]);
    await expect(
      caller().offerSlot({ ...slot, startsAt: "2099-09-10T12:00:00.000Z" })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(h.m.log).toEqual([]);
  });

  it("refuses a time something already holds", async () => {
    world(["ana"], {
      appointments: [
        {
          id: 7,
          artistId: "artist",
          clientId: "zed",
          status: "confirmed",
          startTime: "2099-09-10 01:00:00",
          endTime: "2099-09-10 03:00:00",
        },
      ],
    });
    await expect(caller().offerSlot(slot)).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/already booked/),
    });
    expect(h.m.log).toEqual([]);
  });
});

describe("slot offers in the list", () => {
  it("shows the artist one row per slot with the discount and count, and the waitlist apart", async () => {
    world(["ana", "ben"], {
      waitlist_entries: [
        {
          id: 1,
          artistId: "artist",
          clientId: "ana",
          conversationId: 100,
          note: "Mornings",
          status: "waiting",
          source: "waitlist",
        },
      ],
    });
    const { offerGroupId } = await caller().offerSlot(slot);
    const list = await caller().list();
    expect(list).toHaveLength(2);
    const slotRow = list.find(r => r.source === "slot_offer")!;
    expect(slotRow).toMatchObject({
      status: "offered",
      offerGroupId,
      name: "2 people",
      startsAt: STORED,
      slot: {
        count: 2,
        paying: 0,
        listEstimateCents: 40000,
        discountCents: 10000,
      },
    });
    expect(slotRow).not.toHaveProperty("clientId");
    expect(list.find(r => r.source === "waitlist")).toMatchObject({
      id: 1,
      note: "Mornings",
    });
  });

  it("shows a client their own slot offer, and a closed one as cancelled", async () => {
    world(["ana", "ben"]);
    await caller().offerSlot(slot);
    // something else put ben's back to waiting: it reads as closed
    h.m.tables.waitlist_entries[1].status = "waiting";
    const mine = await caller("ana", "client").list();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      source: "slot_offer",
      status: "offered",
      listEstimateCents: 40000,
    });
    expect(JSON.stringify(mine)).not.toContain("ben");
    const his = await caller("ben", "client").list();
    expect(his[0].status).toBe("cancelled");
  });

  it("tells the client what last closed an offer in the thread", async () => {
    world(["ana"]);
    await caller().offerSlot(slot);
    await caller().withdrawOffer({ offerGroupId: rows()[0].offerGroupId });
    // the database stamps createdAt; the in-memory one does not
    const at = new Date().toISOString().slice(0, 19).replace("T", " ");
    for (const line of lines()) line.createdAt = at;
    const [row] = await caller("ana", "client").list();
    expect(row.news).toMatchObject({
      kind: "withdrawn",
      text: SLOT_WITHDRAWN_TEXT,
    });
  });
});

describe("taking a slot offer back", () => {
  it("cancels every open offer of the slot, never putting anyone on the waitlist", async () => {
    world(["ana", "ben"]);
    const { offerGroupId } = await caller().offerSlot(slot);
    const result = await caller().withdrawOffer({ offerGroupId });
    expect(result).toEqual({ withdrawn: [1, 2], stillPaying: 0 });
    expect(rows().map(r => r.status)).toEqual(["cancelled", "cancelled"]);
    expect(lines().filter(l => l.content === SLOT_WITHDRAWN_TEXT)).toHaveLength(
      2
    );
    // a second tap finds nothing open
    await expect(
      caller().withdrawOffer({ offerGroupId })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("leaves someone who accepted, and refuses another artist", async () => {
    world(["ana", "ben"]);
    const { offerGroupId } = await caller().offerSlot(slot);
    await caller("ana", "client").accept({ id: 1 });
    await expect(
      caller("other-artist").withdrawOffer({ offerGroupId })
    ).rejects.toBeTruthy();
    expect(await caller().withdrawOffer({ offerGroupId })).toEqual({
      withdrawn: [2],
      stillPaying: 1,
    });
    expect(rows()[0].status).toBe("accepted");
  });
});

describe("the waitlist screen's actions on a slot row", () => {
  const terms = {
    startsAt: "2099-09-17T00:00:00.000Z",
    durationMinutes: 120,
    estimateCents: 30000,
    depositCents: 7500,
    expiresInHours: 12,
  };

  it("takes the whole time back, telling everyone, when the artist removes the slot row", async () => {
    world(["ana", "ben", "cy"]);
    await caller().offerSlot(slot);
    // the artist's list shows one row for the slot; its id is one person's entry
    const [row] = await caller().list();
    expect(row.slot?.count).toBe(3);
    expect(await caller().leave({ id: row.id })).toEqual({ cancelled: true });
    expect(rows().map(r => r.status)).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
    expect(lines().filter(l => l.content === SLOT_WITHDRAWN_TEXT)).toHaveLength(
      3
    );
    // the artist lock first, as every waitlist writer
    expect(h.m.locks[0]).toBe("users:artist:update");
  });

  it("still lets a client turn their own slot offer down, quietly", async () => {
    world(["ana", "ben"]);
    await caller().offerSlot(slot);
    await caller("ana", "client").leave({ id: 1 });
    expect(rows().map(r => r.status)).toEqual(["cancelled", "offered"]);
    expect(lines().filter(l => l.content === SLOT_WITHDRAWN_TEXT)).toHaveLength(
      0
    );
  });

  it("never offers another time to someone a slot was posted to", async () => {
    world(["ana", "ben"], {
      waitlist_entries: [
        {
          id: 9,
          artistId: "artist",
          clientId: "ben",
          conversationId: 101,
          note: "",
          source: "waitlist",
          status: "waiting",
        },
      ],
    });
    await caller().offerSlot({ ...slot, audience: { hasUpcoming: false } });
    const ana = rows().find(r => r.clientId === "ana")!;
    await expect(
      caller().offer({ id: ana.id, ...terms })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const many = await caller().offerMany({ ids: [ana.id, 9], ...terms });
    expect(many.offered).toEqual([9]);
    expect(many.skipped).toEqual([{ id: ana.id, reason: "not_found" }]);
    // the slot offer stands exactly as it was posted
    expect(rows().find(r => r.id === ana.id)).toMatchObject({
      source: "slot_offer",
      status: "offered",
      startsAt: STORED,
    });
    const alone = await caller().offerMany({ ids: [ana.id], ...terms });
    expect(alone).toMatchObject({ offered: [], skipped: [{ id: ana.id }] });
  });
});

describe("joining beside a slot offer", () => {
  it("makes a waitlist entry of its own and leaves the slot offer as sent", async () => {
    world(["ana"]);
    await caller().offerSlot(slot);
    const joined = await caller("ana", "client").join({
      conversationId: 100,
      note: "Any day",
    });
    expect(joined.updated).toBe(true);
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toMatchObject({
      source: "slot_offer",
      status: "offered",
    });
    expect(rows()[1]).toMatchObject({
      source: "waitlist",
      status: "waiting",
      note: "Any day",
    });
  });
});

describe("a slot booked by someone else", () => {
  it("cancels the other open slot offers and tells them, never putting them on the waitlist", async () => {
    world(["ana", "ben", "cy"]);
    const { offerGroupId } = await caller().offerSlot(slot);
    await h.m.db.transaction((tx: any) =>
      releaseTakenTime(
        tx,
        { artistId: "artist", clientId: "ana", excludePlanIds: [] },
        [
          {
            start: new Date(START),
            end: new Date(Date.parse(START) + 2 * 3600000),
          },
        ],
        offerGroupId
      )
    );
    expect(rows().map(r => r.status)).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
    expect(lines().filter(l => l.content === SLOT_TAKEN_TEXT)).toHaveLength(3);
    const meta = JSON.parse(
      lines().find(l => l.content === SLOT_TAKEN_TEXT)!.metadata
    );
    expect(meta).toMatchObject({
      type: "waitlist_offer_taken",
      source: "slot_offer",
    });
  });

  it("closes a sibling's unpaid quote and cancels its slot entry rather than returning it to waiting", async () => {
    world(["ana", "ben"]);
    const { offerGroupId } = await caller().offerSlot(slot);
    const { sessionPlanId } = await caller("ben", "client").accept({ id: 2 });
    await h.m.db.transaction((tx: any) =>
      releaseTakenTime(
        tx,
        { artistId: "artist", clientId: "ana", excludePlanIds: [] },
        [
          {
            start: new Date(START),
            end: new Date(Date.parse(START) + 2 * 3600000),
          },
        ],
        offerGroupId
      )
    );
    const plan = h.m.tables.sessionPlans.find(p => p.id === sessionPlanId)!;
    expect(plan.status).toBe("withdrawn");
    expect(rows()[1]).toMatchObject({
      status: "cancelled",
      source: "slot_offer",
    });
    expect(rows()[1].sessionPlanId).toBeNull();
  });
});
