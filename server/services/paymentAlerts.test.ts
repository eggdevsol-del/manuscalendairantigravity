// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
// every real function still runs (email is off here, so nothing is queued); calls can be read
vi.mock("./clientEmails", { spy: true });
import { emailBooked } from "./clientEmails";
import { alertSafely, tellLinkDepositPaid } from "./paymentAlerts";
import { memoryDb } from "./testing/memoryDb";

const lead = {
  id: 5,
  artistId: "artist",
  clientId: null,
  clientName: "Sam",
  conversationId: 9,
};
const world = () =>
  memoryDb({
    users: [{ id: "artist", name: "Jo" }],
    artistSettings: [{ id: 1, userId: "artist", timeZone: "Pacific/Auckland" }],
    conversations: [{ id: 9, artistId: "artist", clientId: null }],
    appointments: [
      {
        id: 1,
        artistId: "artist",
        startTime: "2099-10-01 01:00:00",
        timeZone: null,
      },
    ],
  });
const pushes = (m: ReturnType<typeof world>) =>
  (m.tables.notification_outbox ?? []).map(r => JSON.parse(r.payloadJson));

describe("a deposit paid by link", () => {
  it("tells the artist who paid, how much and when, on the artist's clock", async () => {
    const m = world();
    await tellLinkDepositPaid(m.db, {
      lead,
      amountCents: 20000,
      needsReview: false,
      appointmentIds: [1],
    });
    expect(pushes(m)).toHaveLength(1);
    expect(pushes(m)[0]).toMatchObject({
      targetUserId: "artist",
      title: "Deposit paid",
      url: "/chat/9",
    });
    expect(pushes(m)[0].body).toMatch(/^Sam, .*2:00 pm\. A\$200\.00 paid\.$/);
    expect(m.tables.messages).toHaveLength(1);
  });
  it("tells the client their sittings are booked, but not when the payment needs checking", async () => {
    vi.mocked(emailBooked).mockClear();
    const paid = { amountCents: 10000, appointmentIds: [1] };
    const client = { ...lead, clientId: "client" };
    await tellLinkDepositPaid(world().db, {
      lead: client,
      needsReview: true,
      ...paid,
    });
    expect(emailBooked).not.toHaveBeenCalled();
    await tellLinkDepositPaid(world().db, {
      lead: client,
      needsReview: false,
      ...paid,
    });
    expect(vi.mocked(emailBooked).mock.calls[0][1]).toEqual({
      artistId: "artist",
      clientId: "client",
      appointmentIds: [1],
      depositCents: 10000,
    });
  });

  it("asks the artist to check a payment that confirmed nothing", async () => {
    const m = world();
    await tellLinkDepositPaid(m.db, {
      lead,
      amountCents: 20000,
      needsReview: true,
      appointmentIds: [],
    });
    expect(pushes(m).map(p => p.title)).toEqual(["Check this deposit"]);
  });
});

describe("alertSafely", () => {
  it("swallows a failed alert but passes on a deadlock, which has undone the payment", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      alertSafely("x", async () => {
        throw new Error("down");
      })
    ).resolves.toBeUndefined();
    const deadlock = Object.assign(new Error("Deadlock found"), {
      code: "ER_LOCK_DEADLOCK",
      errno: 1213,
    });
    await expect(
      alertSafely("x", async () => {
        throw deadlock;
      })
    ).rejects.toBe(deadlock);
    errors.mockRestore();
  });
});
