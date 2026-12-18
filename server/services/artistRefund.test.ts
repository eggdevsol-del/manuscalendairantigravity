// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  entry: {} as any,
  originals: [] as any[],
  items: [] as any[],
  charge: {} as any,
  create: vi.fn(),
  list: vi.fn(),
  refunds: [] as any[],
  supplierOrder: null as any,
}));
vi.mock("./core", () => ({
  getDb: async () => ({
    query: {
      paymentLedger: {
        findFirst: async () => mocks.entry,
        findMany: async () => mocks.originals,
      },
      sessionPlans: { findFirst: async () => ({ id: 1 }) },
      supplierOrders: { findFirst: async () => mocks.supplierOrder },
      sessionPlanItems: { findMany: async () => mocks.items },
    },
  }),
}));
vi.mock("./stripe", () => ({
  stripe: {
    paymentIntents: { retrieve: async () => ({ latest_charge: "ch_fixture" }) },
    charges: { retrieve: async () => mocks.charge },
    refunds: { create: mocks.create, list: mocks.list },
  },
}));
import {
  artistRefundIdempotencyKey,
  CANCEL_REFUND_DECLINED,
  CANCEL_REFUND_NOT_SENT,
  cancelRefundIdempotencyKey,
  cancelRefundSent,
  previewArtistRefund,
  requestArtistRefund,
  sendCancelRefund,
} from "./artistRefund";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.entry = {
    id: 1,
    artistId: "artist",
    stripePaymentId: "pi_fixture",
    amountCents: 10000,
    platformFeeCents: 200,
    transactionType: "deposit",
    bookingId: null,
  };
  mocks.originals = [mocks.entry];
  mocks.items = [
    { appointmentId: 1, depositCents: 4000 },
    { appointmentId: 2, depositCents: 6000 },
  ];
  mocks.charge = {
    id: "ch_fixture",
    payment_intent: "pi_fixture",
    paid: true,
    captured: true,
    amount: 10200,
    amount_refunded: 0,
    currency: "aud",
    transfer: "tr_fixture",
    application_fee: "fee_fixture",
  };
  mocks.refunds = [];
  mocks.supplierOrder = null;
  // Stripe lists a charge's refunds newest first, 20 to a page here
  mocks.list.mockImplementation(async (params: any) => {
    const from = params.starting_after
      ? mocks.refunds.findIndex(r => r.id === params.starting_after) + 1
      : 0;
    const data = mocks.refunds.slice(from, from + params.limit);
    return { data, has_more: from + params.limit < mocks.refunds.length };
  });
  mocks.create.mockResolvedValue({
    id: "re_fixture",
    amount: 10200,
    currency: "aud",
    status: "succeeded",
  });
});
describe("artist refund review", () => {
  it("previews the actual full charge and bundled session count", async () => {
    expect(await previewArtistRefund("artist", 1)).toMatchObject({
      amountCents: 10200,
      sessionCount: 2,
      currency: "aud",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("rejects another artist and mismatched historical records", async () => {
    await expect(previewArtistRefund("other", 1)).rejects.toThrow(
      "Transaction not found"
    );
    mocks.originals.push({ ...mocks.entry, id: 2 });
    await expect(previewArtistRefund("artist", 1)).rejects.toThrow(
      "reconciliation"
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("requires a fresh amount if another refund changed the charge", async () => {
    mocks.charge.amount_refunded = 1000;
    await expect(requestArtistRefund("artist", 1, 10200)).rejects.toThrow(
      "amount changed"
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("uses a stable idempotency key, explicit amount and no independent ledger writes", async () => {
    await requestArtistRefund("artist", 1, 10200);
    await requestArtistRefund("artist", 1, 10200);
    expect(mocks.create).toHaveBeenNthCalledWith(
      1,
      {
        charge: "ch_fixture",
        amount: 10200,
        reverse_transfer: true,
        refund_application_fee: true,
        metadata: { artistId: "artist", ledgerId: "1" },
      },
      { idempotencyKey: "artist-refund:ch_fixture:0:none" }
    );
    expect(mocks.create.mock.calls[1]).toEqual(mocks.create.mock.calls[0]);
  });
  it("refuses deposits whose linked appointments cannot be reconciled", async () => {
    mocks.items = [];
    await expect(requestArtistRefund("artist", 1, 10200)).rejects.toThrow(
      "appointment records"
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

describe("artist refund retries", () => {
  it("refuses while a refund is pending or needs the client's bank, and sends nothing", async () => {
    // Stripe counts a refund in amount_refunded from the moment it is made, pending or not
    mocks.charge.amount_refunded = mocks.charge.amount;
    for (const status of ["pending", "requires_action"]) {
      mocks.refunds = [
        { id: "re_new", status },
        { id: "re_old", status: "failed" },
      ];
      await expect(
        requestArtistRefund("artist", 1, 10200)
      ).rejects.toMatchObject({
        code: "CONFLICT",
        message: "A refund for this payment is already on its way.",
      });
    }
    expect(mocks.list).toHaveBeenCalledWith({
      charge: "ch_fixture",
      limit: 20,
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("says a fully refunded payment has been refunded once no refund is on its way", async () => {
    mocks.charge.amount_refunded = mocks.charge.amount;
    mocks.refunds = [{ id: "re_done", status: "succeeded" }];
    await expect(requestArtistRefund("artist", 1, 10200)).rejects.toMatchObject(
      {
        code: "CONFLICT",
        message: "This payment has already been refunded. Refresh the history.",
      }
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("finds a pending refund on a later page of the charge's refunds", async () => {
    mocks.charge.amount_refunded = mocks.charge.amount;
    mocks.refunds = [
      ...Array.from({ length: 25 }, (_, i) => ({
        id: `re_f${i}`,
        status: "failed",
      })),
      { id: "re_waiting", status: "pending" },
    ];
    await expect(requestArtistRefund("artist", 1, 10200)).rejects.toThrow(
      "already on its way"
    );
    expect(mocks.list).toHaveBeenLastCalledWith({
      charge: "ch_fixture",
      limit: 20,
      starting_after: "re_f19",
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("gives a new key after Stripe turned a refund down, so the retry is really sent", async () => {
    mocks.create.mockResolvedValueOnce({
      id: "re_1",
      amount: 10200,
      currency: "aud",
      status: "failed",
    });
    const first = await requestArtistRefund("artist", 1, 10200);
    expect(first).toMatchObject({ success: false, status: "failed" });
    // the failed refund is listed now, newest first, and nothing was refunded
    mocks.refunds = [{ id: "re_1", status: "failed" }];
    const second = await requestArtistRefund("artist", 1, 10200);
    expect(second).toMatchObject({ success: true, status: "succeeded" });
    const keys = mocks.create.mock.calls.map(c => c[1].idempotencyKey);
    expect(keys).toEqual([
      "artist-refund:ch_fixture:0:none",
      "artist-refund:ch_fixture:0:re_1",
    ]);
    // a cancelled refund moves the key on too, keyed by the newest one turned down
    mocks.refunds = [
      { id: "re_3", status: "canceled" },
      { id: "re_1", status: "failed" },
    ];
    await requestArtistRefund("artist", 1, 10200);
    expect(mocks.create.mock.calls[2][1].idempotencyKey).toBe(
      "artist-refund:ch_fixture:0:re_3"
    );
  });

  it("shares one key between two taps in the same state", async () => {
    mocks.refunds = [{ id: "re_1", status: "failed" }];
    await Promise.all([
      requestArtistRefund("artist", 1, 10200),
      requestArtistRefund("artist", 1, 10200),
    ]);
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(mocks.create.mock.calls[0]).toEqual(mocks.create.mock.calls[1]);
  });

  it("keys a partly refunded charge by what was already refunded", () => {
    expect(artistRefundIdempotencyKey("ch_1", 2500, null)).toBe(
      "artist-refund:ch_1:2500:none"
    );
  });

  it("never refunds the artist's own supply purchase", async () => {
    mocks.entry = { ...mocks.entry, transactionType: "store_order" };
    mocks.originals = [mocks.entry];
    mocks.supplierOrder = { id: 4 };
    await expect(previewArtistRefund("artist", 1)).rejects.toThrow(
      "supplier handles its refunds"
    );
    mocks.supplierOrder = null;
    mocks.entry = { ...mocks.entry, metadata: '{"supplierOrderId":4}' };
    await expect(requestArtistRefund("artist", 1, 10200)).rejects.toThrow(
      "supplier handles its refunds"
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

describe("cancel and refund", () => {
  const preview = {
    chargeId: "ch_fixture",
    amountCents: 10200,
    currency: "aud",
    alreadyRefundedCents: 0,
    reverseTransfer: true,
    refundApplicationFee: true,
  };
  const send = () =>
    sendCancelRefund({
      artistId: "artist",
      ledgerId: 1,
      appointmentId: 7,
      preview,
    });

  it("names the sittings a charge paid for", async () => {
    expect(await previewArtistRefund("artist", 1)).toMatchObject({
      appointmentIds: [1, 2],
    });
    mocks.entry = { ...mocks.entry, bookingId: 7 };
    mocks.originals = [mocks.entry];
    expect(await previewArtistRefund("artist", 1)).toMatchObject({
      sessionCount: 1,
      appointmentIds: [7],
    });
  });

  it("reads through the handle it is given (the cancel's transaction)", async () => {
    const handle = {
      query: {
        paymentLedger: {
          findFirst: async () => ({ ...mocks.entry, bookingId: 7 }),
          findMany: async () => [{ ...mocks.entry, bookingId: 7 }],
        },
        sessionPlans: { findFirst: async () => undefined },
        sessionPlanItems: { findMany: async () => [] },
        supplierOrders: { findFirst: async () => null },
      },
    };
    expect(await previewArtistRefund("artist", 1, handle as any)).toMatchObject(
      { appointmentIds: [7] }
    );
  });

  it("sends one refund tied to the sitting, keyed by sitting, charge and state", async () => {
    const result = await send();
    expect(mocks.create).toHaveBeenCalledWith(
      {
        charge: "ch_fixture",
        amount: 10200,
        reverse_transfer: true,
        refund_application_fee: true,
        metadata: {
          artistId: "artist",
          ledgerId: "1",
          cancelAppointmentId: "7",
        },
      },
      { idempotencyKey: "cancel-refund:7:ch_fixture:0:none" }
    );
    expect(result).toEqual({
      refundId: "re_fixture",
      status: "succeeded",
      amountCents: 10200,
      currency: "aud",
    });
  });

  it("moves the key on after Stripe turned a refund down", () => {
    expect(cancelRefundIdempotencyKey(7, "ch_1", 0, "re_failed")).toBe(
      "cancel-refund:7:ch_1:0:re_failed"
    );
  });

  it("refuses while a refund is on its way, and sends nothing", async () => {
    mocks.refunds = [{ id: "re_1", status: "pending" }];
    await expect(send()).rejects.toThrow("already on its way");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("throws when Stripe cannot be reached and made nothing", async () => {
    mocks.create.mockRejectedValueOnce(new Error("Network"));
    await expect(send()).rejects.toThrow(CANCEL_REFUND_NOT_SENT);
  });

  it("throws when Stripe turns the refund down at once", async () => {
    mocks.create.mockResolvedValueOnce({
      id: "re_x",
      amount: 10200,
      currency: "aud",
      status: "failed",
    });
    await expect(send()).rejects.toThrow(CANCEL_REFUND_DECLINED);
  });

  it("finds the refund a lost answer made, and ignores ones Stripe turned down", async () => {
    mocks.create.mockImplementationOnce(async () => {
      mocks.refunds = [
        {
          id: "re_made",
          amount: 10200,
          currency: "aud",
          status: "pending",
          metadata: { cancelAppointmentId: "7" },
        },
        {
          id: "re_old",
          amount: 10200,
          status: "failed",
          metadata: { cancelAppointmentId: "7" },
        },
      ];
      throw new Error("Timed out");
    });
    expect(await send()).toMatchObject({
      refundId: "re_made",
      status: "pending",
    });
    mocks.refunds = [
      {
        id: "re_old",
        amount: 10200,
        status: "failed",
        metadata: { cancelAppointmentId: "7" },
      },
      {
        id: "re_other",
        amount: 10200,
        status: "succeeded",
        metadata: { cancelAppointmentId: "8" },
      },
    ];
    expect(await cancelRefundSent("ch_fixture", 7)).toBeNull();
  });
});
