// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const state = {
    settings: null as any,
    tier: "pro" as string,
    sub: null as any,
    locks: [] as string[],
    events: [] as string[],
    seenKeys: new Map<string, any>(),
  };
  // Stripe's idempotency: a key it has seen gets the first answer back and changes nothing
  const update = vi.fn(async (id: string, params: any, opts: any) => {
    state.events.push("stripe.update");
    if (state.seenKeys.has(opts?.idempotencyKey))
      return state.seenKeys.get(opts.idempotencyKey);
    if (id !== state.sub.id) throw new Error("No such subscription");
    if ("cancel_at_period_end" in params) {
      state.sub.cancel_at_period_end = params.cancel_at_period_end;
      state.sub.cancel_at = params.cancel_at_period_end
        ? state.sub.items.data[0].current_period_end
        : null;
    }
    if (params.cancel_at === "") state.sub.cancel_at = null;
    if (params.metadata)
      state.sub.metadata = { ...state.sub.metadata, ...params.metadata };
    const copy = structuredClone(state.sub);
    state.seenKeys.set(opts?.idempotencyKey, copy);
    return copy;
  });
  return {
    state,
    stripe: {
      subscriptions: {
        retrieve: vi.fn(async (id: string) => {
          state.events.push("stripe.retrieve");
          if (!state.sub || state.sub.id !== id)
            throw Object.assign(new Error("No such subscription"), {
              code: "resource_missing",
            });
          return structuredClone(state.sub);
        }),
        update,
        cancel: vi.fn(),
      },
      invoices: { create: vi.fn(), pay: vi.fn() },
      invoiceItems: { create: vi.fn() },
      refunds: { create: vi.fn() },
      paymentIntents: { create: vi.fn() },
      checkout: { sessions: { create: vi.fn(), list: vi.fn() } },
    },
  };
});

// one transaction at a time per artist, as the row lock does in MySQL
let chain = Promise.resolve();
vi.mock("../services/core", () => ({
  getDb: async () => null,
  withDatabaseTransaction: (work: any) => {
    const run = chain.then(() =>
      work({
        select: () => ({
          from: () => ({
            where: () => ({
              for: async (mode: string) => {
                m.state.locks.push(mode);
                m.state.events.push("lock");
                return m.state.settings ? [{ ...m.state.settings }] : [];
              },
            }),
          }),
        }),
      })
    );
    chain = run.then(
      () => {},
      () => {}
    );
    return run;
  },
}));
vi.mock("../services/paymentEntitlements", () => ({
  effectivePaymentTier: async () => m.state.tier,
}));
vi.mock("../services/stripe", () => ({
  stripe: m.stripe,
  createStudioCheckoutSession: vi.fn(),
  createArtistCheckoutSession: vi.fn(),
  createCustomerPortalSession: vi.fn(),
}));

import { billingRouter } from "./billing";

const caller = (role = "artist") =>
  billingRouter.createCaller({
    user: { id: "me", role, email: "me@example.test" },
    req: {},
    res: {},
  } as any);
const PERIOD_END = 1767225600; // 1 Jan 2027 UTC

beforeEach(() => {
  vi.clearAllMocks();
  chain = Promise.resolve();
  m.state.tier = "pro";
  m.state.locks = [];
  m.state.events = [];
  m.state.seenKeys = new Map();
  m.state.settings = {
    userId: "me",
    stripeSubscriptionId: "sub_1",
    subscriptionStatus: "active",
    subscriptionTier: "pro",
  };
  m.state.sub = {
    id: "sub_1",
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    metadata: { artistId: "me" },
    items: { data: [{ current_period_end: PERIOD_END }] },
  };
});

const neverChargedOrCancelled = () => {
  expect(m.stripe.subscriptions.cancel).not.toHaveBeenCalled();
  expect(m.stripe.invoices.create).not.toHaveBeenCalled();
  expect(m.stripe.invoices.pay).not.toHaveBeenCalled();
  expect(m.stripe.invoiceItems.create).not.toHaveBeenCalled();
  expect(m.stripe.refunds.create).not.toHaveBeenCalled();
  expect(m.stripe.paymentIntents.create).not.toHaveBeenCalled();
};

describe("billing.changeArtistPlan", () => {
  it("to Free cancels the renewal at the period end, once, and keeps Pro until then", async () => {
    const out = await caller().changeArtistPlan({ to: "free" });
    expect(out).toEqual({
      tier: "pro",
      endsAt: new Date(PERIOD_END * 1000).toISOString(),
      cancelAtPeriodEnd: true,
    });
    expect(m.stripe.subscriptions.update).toHaveBeenCalledTimes(1);
    expect(m.stripe.subscriptions.update).toHaveBeenCalledWith(
      "sub_1",
      { cancel_at_period_end: true, metadata: { tattoiPlanSwitch: "1" } },
      { idempotencyKey: `artist-plan-sub_1-end-${PERIOD_END}-0` }
    );
    // the lock is taken before Stripe is asked anything
    expect(m.state.locks).toEqual(["update"]);
    expect(m.state.events[0]).toBe("lock");
    // a second tap finds the renewal already cancelled and changes nothing
    expect(await caller().changeArtistPlan({ to: "free" })).toEqual(out);
    expect(m.stripe.subscriptions.update).toHaveBeenCalledTimes(1);
    neverChargedOrCancelled();
  });

  it("sends one change when two taps race", async () => {
    const [a, b] = await Promise.all([
      caller().changeArtistPlan({ to: "free" }),
      caller().changeArtistPlan({ to: "free" }),
    ]);
    expect(a).toEqual(b);
    expect(m.stripe.subscriptions.update).toHaveBeenCalledTimes(1);
  });

  it("Undo clears the cancellation, and switching again in the same period really applies", async () => {
    await caller().changeArtistPlan({ to: "free" });
    const undo = await caller().changeArtistPlan({ to: "pro" });
    expect(undo).toEqual({
      tier: "pro",
      endsAt: new Date(PERIOD_END * 1000).toISOString(),
      cancelAtPeriodEnd: false,
    });
    expect(m.stripe.subscriptions.update).toHaveBeenLastCalledWith(
      "sub_1",
      { cancel_at_period_end: false, metadata: { tattoiPlanSwitch: "2" } },
      { idempotencyKey: `artist-plan-sub_1-keep-${PERIOD_END}-1` }
    );
    expect(m.state.sub.cancel_at_period_end).toBe(false);
    // Free again: a fresh key, so Stripe does not answer with the first switch and skip it
    await caller().changeArtistPlan({ to: "free" });
    expect(m.state.sub.cancel_at_period_end).toBe(true);
    const keys = m.stripe.subscriptions.update.mock.calls.map(
      c => c[2].idempotencyKey
    );
    expect(new Set(keys).size).toBe(3);
    neverChargedOrCancelled();
  });

  it("to Pro on a live, renewing subscription changes nothing", async () => {
    expect(await caller().changeArtistPlan({ to: "pro" })).toMatchObject({
      tier: "pro",
      cancelAtPeriodEnd: false,
    });
    expect(m.stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  it("keeps Pro when the billing portal set a cancel date instead", async () => {
    m.state.sub.cancel_at = PERIOD_END - 86400;
    await caller().changeArtistPlan({ to: "pro" });
    expect(m.stripe.subscriptions.update).toHaveBeenCalledWith(
      "sub_1",
      { cancel_at: "", metadata: { tattoiPlanSwitch: "1" } },
      expect.any(Object)
    );
    expect(m.state.sub.cancel_at).toBeNull();
  });

  it("refuses an artist whose studio plan includes Pro", async () => {
    m.state.tier = "top";
    await expect(
      caller().changeArtistPlan({ to: "free" })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Your studio plan includes Pro. Manage it from your studio.",
    });
    await expect(
      caller().changeArtistPlan({ to: "pro" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  it("ends the renewal again when a studio takes the artist on while Keep Pro runs", async () => {
    // the renewal is already ending, so the studio's job (which does not wait for this lock) skips it
    m.state.sub.cancel_at_period_end = true;
    m.state.sub.cancel_at = PERIOD_END;
    const plain = m.stripe.subscriptions.update.getMockImplementation()!;
    // the studio subscription goes live just as Keep Pro resumes the renewal
    m.stripe.subscriptions.update.mockImplementationOnce(async (...args) => {
      const out = await plain(...args);
      m.state.tier = "top";
      return out;
    });
    await expect(
      caller().changeArtistPlan({ to: "pro" })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Your studio plan includes Pro. Manage it from your studio.",
    });
    expect(m.stripe.subscriptions.update).toHaveBeenCalledTimes(2);
    expect(m.stripe.subscriptions.update).toHaveBeenLastCalledWith(
      "sub_1",
      { cancel_at_period_end: true, metadata: { tattoiPlanSwitch: "2" } },
      { idempotencyKey: `artist-plan-sub_1-studio-${PERIOD_END}-0` }
    );
    // the artist is not billed for Pro on top of the studio
    expect(m.state.sub.cancel_at_period_end).toBe(true);
    neverChargedOrCancelled();
  });

  it("asks for the checkout when there is no live subscription", async () => {
    m.state.settings = { userId: "me", stripeSubscriptionId: null };
    expect(await caller().changeArtistPlan({ to: "pro" })).toEqual({
      checkout: true,
    });
    m.state.settings = null;
    expect(await caller().changeArtistPlan({ to: "pro" })).toEqual({
      checkout: true,
    });
    // one Stripe no longer has is not live either
    m.state.settings = { userId: "me", stripeSubscriptionId: "sub_gone" };
    expect(await caller().changeArtistPlan({ to: "pro" })).toEqual({
      checkout: true,
    });
    // a subscription that has ended or is unpaid is not live either
    m.state.settings = { userId: "me", stripeSubscriptionId: "sub_1" };
    m.state.sub.status = "canceled";
    expect(await caller().changeArtistPlan({ to: "pro" })).toEqual({
      checkout: true,
    });
    await expect(
      caller().changeArtistPlan({ to: "free" })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "You are already on Free.",
    });
    expect(m.stripe.subscriptions.update).not.toHaveBeenCalled();
    neverChargedOrCancelled();
  });

  it("is for artists only", async () => {
    for (const role of ["client", "admin", "merchant"])
      await expect(
        caller(role).changeArtistPlan({ to: "free" })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(m.state.locks).toEqual([]);
    expect(m.stripe.subscriptions.retrieve).not.toHaveBeenCalled();
  });
});
