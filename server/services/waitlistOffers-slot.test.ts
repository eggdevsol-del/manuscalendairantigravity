// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { MemoryDb } from "./testing/memoryDb";

// A last-minute slot offer (source 'slot_offer') goes to people who never joined the waitlist. Every
// path that closes an offer without a booking (expiry, the artist taking it back, someone else's
// deposit, a declined, withdrawn or refunded quote) cancels it instead of putting it on the waitlist,
// and never tells the person they are "still on the waitlist".
const h = vi.hoisted(() => ({ m: null as unknown as MemoryDb }));
vi.mock("./core", () => ({
  getDb: async () => h.m.db,
  withDatabaseTransaction: (work: (tx: unknown) => unknown) =>
    h.m.db.transaction(work),
}));

import { memoryDb } from "./testing/memoryDb";
import { expireOffers } from "./offerExpiry";
import {
  canReceiveOffer,
  releaseTakenOffers,
  returnPlanEntry,
  withdrawOffers,
} from "./waitlistOffers";
import { SLOT_TAKEN_TEXT, SLOT_WITHDRAWN_TEXT } from "../domain/waitlist";

const STORED = "2099-09-10 00:00:00";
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
  source: "waitlist",
  status: "offered",
  startsAt: STORED,
  durationMinutes: 60,
  estimateCents: 20000,
  depositCents: 5000,
  expiresAt: "2099-09-09 12:00:00",
  sessionPlanId: null,
  offerGroupId: "g1",
  offeredAt: "2099-09-08 00:00:00",
  ...over,
});
const slot = (id: number, clientId: string, over = {}) =>
  entry(id, clientId, {
    source: "slot_offer",
    listEstimateCents: 30000,
    offerGroupId: "slot-1",
    ...over,
  });

function world(entries: any[]) {
  h.m = memoryDb({
    users: [{ id: "artist" }, { id: "ana" }, { id: "ben" }],
    artistSettings: [
      { id: 1, userId: "artist", timeZone: "Australia/Brisbane" },
    ],
    conversations: entries.map(e => ({
      id: e.conversationId,
      artistId: e.artistId,
      clientId: e.clientId,
    })),
    waitlist_entries: entries,
  });
  return h.m;
}
const rows = () => h.m.tables.waitlist_entries;
const lines = () =>
  (h.m.tables.messages ?? []).filter(x => x.messageType === "system");
const tx = <T>(work: (db: any) => Promise<T>) => h.m.db.transaction(work);

describe("closing a last-minute slot offer", () => {
  it("never offers a slot entry another time", () => {
    const now = new Date("2099-01-01T00:00:00Z");
    expect(
      canReceiveOffer(slot(1, "ana", { status: "waiting" }) as any, now)
    ).toBe(false);
    expect(
      canReceiveOffer(
        slot(1, "ana", { expiresAt: "2000-01-01 00:00:00" }) as any,
        now
      )
    ).toBe(false);
    expect(
      canReceiveOffer(entry(2, "ben", { status: "waiting" }) as any, now)
    ).toBe(true);
  });

  it("expiry cancels it, and says only that the time closed", async () => {
    world([
      slot(1, "ana", { expiresAt: "2026-12-18 00:00:00" }),
      entry(2, "ben", { expiresAt: "2026-12-18 00:00:00" }),
    ]);
    await expect(
      expireOffers(new Date("2026-12-18T00:05:00Z"))
    ).resolves.toEqual({ expired: 2, failed: 0 });
    expect(rows().map(r => r.status)).toEqual(["cancelled", "waiting"]);
    expect(lines().map(l => l.content)).toEqual([
      "The offer for Thu 10 Sep, 10:00 am has closed.",
      "The offer for Thu 10 Sep, 10:00 am has closed. You are still on the earlier-time list.",
    ]);
  });

  it("the artist taking a group back through withdrawOffers cancels slot entries", async () => {
    world([slot(1, "ana"), slot(2, "ben")]);
    await tx(db => withdrawOffers(db, "artist", { offerGroupId: "slot-1" }));
    expect(rows().map(r => r.status)).toEqual(["cancelled", "cancelled"]);
    expect(lines().map(l => l.content)).toEqual([
      SLOT_WITHDRAWN_TEXT,
      SLOT_WITHDRAWN_TEXT,
    ]);
  });

  it("someone else's deposit over the time cancels a slot offer and says so plainly", async () => {
    world([slot(1, "ana"), entry(2, "ben", { offerGroupId: "g2" })]);
    const start = new Date("2099-09-10T00:00:00Z");
    await tx(db =>
      releaseTakenOffers(
        db,
        "artist",
        [{ start, end: new Date(+start + 3600000) }],
        null
      )
    );
    expect(rows().map(r => r.status)).toEqual(["cancelled", "waiting"]);
    expect(lines().map(l => l.content)).toEqual([
      SLOT_TAKEN_TEXT,
      "This time has been taken; you are still on the earlier-time list",
    ]);
    const outbox = (h.m.tables.notification_outbox ?? []).map(r =>
      JSON.parse(r.payloadJson)
    );
    expect(outbox[0].body).toBe(
      "Someone else took this last-minute time first."
    );
    expect(outbox[1].body).toContain("You are still on the earlier-time list");
  });

  it("a quote from a slot offer that will never be booked cancels its entry (decline, withdraw, refund)", async () => {
    world([
      slot(1, "ana", { status: "accepted", sessionPlanId: 77 }),
      entry(2, "ben", { status: "accepted", sessionPlanId: 78 }),
    ]);
    const slotEntry = await tx(db => returnPlanEntry(db, "artist", 77));
    const waitEntry = await tx(db => returnPlanEntry(db, "artist", 78));
    expect(slotEntry?.source).toBe("slot_offer");
    expect(waitEntry?.source).toBe("waitlist");
    expect(rows()[0]).toMatchObject({
      status: "cancelled",
      sessionPlanId: null,
      offerGroupId: null,
    });
    expect(rows()[1]).toMatchObject({ status: "waiting", sessionPlanId: null });
  });
});
