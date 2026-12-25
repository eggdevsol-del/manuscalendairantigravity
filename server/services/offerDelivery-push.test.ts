// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { memoryDb } from "./testing/memoryDb";

const m = vi.hoisted(() => ({ memory: null as any, push: vi.fn() }));
vi.mock("./core", () => ({
  getDb: async () => m.memory.db,
  withDatabaseTransaction: async (work: any) => m.memory.db.transaction(work),
}));
vi.mock("./pushService", () => ({ sendPushNotification: m.push }));
vi.mock("./offerAvailability", () => ({ offersEnabled: () => true }));
import { processOfferDeliveries } from "./offerDelivery";
afterEach(() => vi.restoreAllMocks());

const world = (user_blocks: any[] = []) =>
  memoryDb({
    user_blocks,
    offer_deliveries: [
      {
        id: 31,
        offerId: 5,
        clientId: "client",
        channel: "push",
        status: "pending",
        attempts: 0,
      },
    ],
    offer_preferences: [{ userId: "client", push: 1, sms: 0 }],
    client_offers: [
      {
        id: 5,
        clientId: "client",
        artistId: "artist",
        rulesJson: JSON.stringify({
          name: "Ten off",
          kind: "discount",
          valueType: "percentage",
          value: 10,
          currency: "AUD",
          expiresAt: null,
          sittingFrom: null,
          sittingUntil: null,
        }),
      },
    ],
    users: [{ id: "artist", name: "Jo" }],
  });

it("names an offer's alert by its delivery, so a retry is the same alert", async () => {
  m.memory = world();
  m.push.mockResolvedValue({
    success: true,
    results: [{ id: null, channel: "app", status: "sent" }],
  });
  await processOfferDeliveries();
  expect(m.memory.tables.offer_deliveries[0]).toMatchObject({
    status: "accepted",
  });
  expect(m.push).toHaveBeenCalledWith(
    "client",
    expect.objectContaining({ dedupeKey: "offer-delivery-31" })
  );
});

it("sends no promo past a block, whichever side made it", async () => {
  for (const [blockerId, blockedId] of [
    ["client", "artist"],
    ["artist", "client"],
  ]) {
    m.push.mockClear();
    m.memory = world([{ blockerId, blockedId }]);
    await processOfferDeliveries();
    expect(m.push).not.toHaveBeenCalled();
    expect(m.memory.tables.offer_deliveries[0].status).toBe("skipped");
  }
});
