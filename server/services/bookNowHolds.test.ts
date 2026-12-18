// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb } from "./testing/memoryDb";

const m = vi.hoisted(() => ({
  mem: null as any,
  stripe: { paymentIntents: { retrieve: vi.fn(), cancel: vi.fn() } },
  message: vi.fn(),
}));
vi.mock("./stripe", () => ({ stripe: m.stripe }));
vi.mock("./notify", async original => ({
  ...(await original<typeof import("./notify")>()),
  postSystemMessage: m.message,
}));
vi.mock("./core", () => ({
  getDb: async () => m.mem?.db ?? null,
  withDatabaseTransaction: (work: (tx: unknown) => unknown) =>
    m.mem.db.transaction(work),
}));

import {
  BOOK_NOW_CARD_CHECK_GRACE_MS,
  bookNowStartProblem,
  HOLD_RELEASED_TEXT,
  holdEnded,
  holdUntilFrom,
  releaseBookNowHolds,
  RELEASE_RETRY_MS,
  resetReleaseRetries,
  startProblemMessage,
} from "./bookNowHolds";

const NOW = new Date("2027-03-01T00:00:00Z");
const stamp = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const minutesFromNow = (n: number) => stamp(new Date(+NOW + n * 60000));

const plan = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  artistId: "artist",
  clientId: `client-${id}`,
  conversationId: 100 + id,
  messageId: 200 + id,
  status: "pending",
  source: "booknow",
  holdUntil: minutesFromNow(-1),
  expiresAt: null,
  stripeSessionId: `pi_${id}`,
  depositTotalCents: 5000,
  totalEstimateCents: 20000,
  platformFeeCents: 500,
  ...over,
});

function world(plans: Record<string, unknown>[]) {
  m.mem = memoryDb({
    users: [{ id: "artist" }],
    sessionPlans: plans,
    messages: plans.map(p => ({
      id: p.messageId,
      conversationId: p.conversationId,
      metadata: JSON.stringify({ type: "session_plan", source: p.source }),
    })),
  });
  return m.mem;
}
const statuses = (mem: any) =>
  mem.tables.sessionPlans.map((p: any) => [p.id, p.status]);
const intents = (byId: Record<string, string>) =>
  m.stripe.paymentIntents.retrieve.mockImplementation(async (id: string) => {
    if (!(id in byId)) throw { code: "resource_missing" };
    return { id, status: byId[id] };
  });

beforeEach(() => {
  vi.clearAllMocks();
  resetReleaseRetries();
  m.stripe.paymentIntents.cancel.mockResolvedValue({});
  m.message.mockResolvedValue(1);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("releaseBookNowHolds", () => {
  it("cancels an abandoned checkout first, then withdraws the plan and says so in the thread", async () => {
    const mem = world([plan(1)]);
    intents({ pi_1: "requires_payment_method" });
    expect(await releaseBookNowHolds(NOW)).toEqual({
      released: 1,
      paying: 0,
      skipped: 0,
      failed: 0,
    });
    expect(m.stripe.paymentIntents.cancel).toHaveBeenCalledWith("pi_1");
    expect(statuses(mem)).toEqual([[1, "withdrawn"]]);
    expect(JSON.parse(mem.tables.messages[0].metadata)).toMatchObject({
      status: "released",
      source: "booknow",
    });
    expect(m.message).toHaveBeenCalledWith(expect.anything(), {
      conversationId: 101,
      senderId: "artist",
      text: HOLD_RELEASED_TEXT,
      metadata: { type: "booknow_released", sessionPlanId: 1 },
    });
    // the plan, then the artist; the plan taken with SKIP LOCKED
    expect(mem.locks).toEqual([
      "sessionPlans:1:update-skip",
      "users:artist:update",
    ]);
  });

  it.each(["succeeded", "processing", "requires_capture"])(
    "leaves a payment that is %s for the webhook, and keeps the time held",
    async status => {
      const mem = world([plan(1)]);
      intents({ pi_1: status });
      expect(await releaseBookNowHolds(NOW)).toMatchObject({
        released: 0,
        paying: 1,
      });
      expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
      expect(statuses(mem)).toEqual([[1, "pending"]]);
      expect(m.message).not.toHaveBeenCalled();
      // passed over until RELEASE_RETRY_MS has gone by, then asked again
      await releaseBookNowHolds(new Date(+NOW + 5 * 60000));
      expect(m.stripe.paymentIntents.retrieve).toHaveBeenCalledTimes(1);
      await releaseBookNowHolds(new Date(+NOW + RELEASE_RETRY_MS));
      expect(m.stripe.paymentIntents.retrieve).toHaveBeenCalledTimes(2);
    }
  );

  it("gives a client in their bank's card check time to finish it, then releases", async () => {
    const mem = world([plan(1)]);
    intents({ pi_1: "requires_action" });
    expect(await releaseBookNowHolds(NOW)).toMatchObject({ paying: 1 });
    expect(statuses(mem)).toEqual([[1, "pending"]]);
    resetReleaseRetries();
    const later = new Date(+NOW + BOOK_NOW_CARD_CHECK_GRACE_MS);
    expect(await releaseBookNowHolds(later)).toMatchObject({ released: 1 });
    expect(m.stripe.paymentIntents.cancel).toHaveBeenCalledWith("pi_1");
  });

  it("releases a checkout already cancelled, or one Stripe no longer has, without cancelling again", async () => {
    const mem = world([plan(1), plan(2)]);
    intents({ pi_1: "canceled" });
    expect(await releaseBookNowHolds(NOW)).toMatchObject({ released: 2 });
    expect(m.stripe.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(statuses(mem)).toEqual([
      [1, "withdrawn"],
      [2, "withdrawn"],
    ]);
  });

  it("keeps the plan when the client paid just as Stripe was asked to cancel", async () => {
    const mem = world([plan(1)]);
    m.stripe.paymentIntents.retrieve
      .mockResolvedValueOnce({ id: "pi_1", status: "requires_payment_method" })
      .mockResolvedValueOnce({ id: "pi_1", status: "succeeded" });
    m.stripe.paymentIntents.cancel.mockRejectedValueOnce(
      new Error("This PaymentIntent's status is succeeded")
    );
    expect(await releaseBookNowHolds(NOW)).toMatchObject({ paying: 1 });
    expect(statuses(mem)).toEqual([[1, "pending"]]);
    expect(m.message).not.toHaveBeenCalled();
  });

  it("rolls back and tries again later when Stripe fails, leaving the others to run", async () => {
    const mem = world([plan(1), plan(2)]);
    m.stripe.paymentIntents.retrieve.mockImplementation(async (id: string) => {
      if (id === "pi_1") throw new Error("Stripe is down");
      return { id, status: "requires_payment_method" };
    });
    expect(await releaseBookNowHolds(NOW)).toMatchObject({
      released: 1,
      failed: 1,
    });
    expect(statuses(mem)).toEqual([
      [1, "pending"],
      [2, "withdrawn"],
    ]);
  });

  it("never touches a held plan, a quote, or a plan no longer pending", async () => {
    const mem = world([
      plan(1, { holdUntil: minutesFromNow(5) }),
      plan(2, {
        source: "quote",
        holdUntil: null,
        expiresAt: minutesFromNow(-5),
      }),
      plan(3, { status: "accepted" }),
      plan(4, { status: "withdrawn" }),
    ]);
    intents({});
    expect(await releaseBookNowHolds(NOW)).toEqual({
      released: 0,
      paying: 0,
      skipped: 0,
      failed: 0,
    });
    expect(statuses(mem)).toEqual([
      [1, "pending"],
      [2, "pending"],
      [3, "accepted"],
      [4, "withdrawn"],
    ]);
    expect(m.stripe.paymentIntents.retrieve).not.toHaveBeenCalled();
  });

  it("is idempotent: a second run finds nothing more to release", async () => {
    const mem = world([plan(1)]);
    intents({ pi_1: "requires_payment_method" });
    await releaseBookNowHolds(NOW);
    expect(await releaseBookNowHolds(new Date(+NOW + 5 * 60000))).toMatchObject(
      { released: 0, skipped: 0 }
    );
    expect(m.stripe.paymentIntents.cancel).toHaveBeenCalledTimes(1);
    expect(m.message).toHaveBeenCalledTimes(1);
    expect(statuses(mem)).toEqual([[1, "withdrawn"]]);
  });
});

describe("the hold", () => {
  it("lasts 15 minutes and ends at holdUntil; a quote has none", () => {
    expect(holdUntilFrom(NOW)).toEqual(new Date(+NOW + 15 * 60000));
    expect(holdEnded(minutesFromNow(1), NOW)).toBe(false);
    expect(holdEnded(minutesFromNow(0), NOW)).toBe(true);
    expect(holdEnded(null, NOW)).toBe(false);
  });
});

describe("bookNowStartProblem", () => {
  // Tuesdays 9 to 5 in Brisbane (UTC+10) with a lunch break 12 to 1
  const settings = {
    timeZone: "Australia/Brisbane",
    workSchedule: JSON.stringify({
      tuesday: {
        enabled: true,
        start: "09:00",
        end: "17:00",
        breaks: [{ start: "12:00", end: "13:00" }],
      },
    }),
  };
  // Mon 1 Mar 2027 10 am in Brisbane
  const now = new Date("2027-03-01T00:00:00Z");
  const brisbane = (iso: string) => new Date(`${iso}+10:00`);

  it("accepts a start on the half-hour grid inside a working window, a day ahead", () => {
    expect(
      bookNowStartProblem(settings, brisbane("2027-03-02T10:30:00"), 60, now)
    ).toBeNull();
    expect(
      bookNowStartProblem(settings, brisbane("2027-03-02T13:00:00"), 240, now)
    ).toBeNull();
  });

  it("refuses off the grid, outside hours, across a break and past closing", () => {
    for (const at of [
      "2027-03-02T10:15:00",
      "2027-03-09T08:30:00",
      "2027-03-02T11:30:00",
      "2027-03-02T16:30:00",
      "2027-03-03T10:00:00",
    ])
      expect(bookNowStartProblem(settings, brisbane(at), 60, now)).toBe(
        "hours"
      );
  });

  it("needs a day's notice and stays within 60 days", () => {
    expect(
      bookNowStartProblem(settings, brisbane("2027-03-02T09:00:00"), 60, now)
    ).toBe("notice");
    expect(
      bookNowStartProblem(settings, brisbane("2027-05-04T10:00:00"), 60, now)
    ).toBe("horizon");
    expect(startProblemMessage("notice")).toBe(
      "Pick a time at least a day from now."
    );
  });
});
