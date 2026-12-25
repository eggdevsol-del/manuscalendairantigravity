// @vitest-environment node
import { SUPPORT_EMAIL } from "../../shared/support";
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
  /** Refund rows already on the ledger for the payment. */
  refundRows: [] as any[],
  /** The rows the client's message about a refund is written to. */
  memory: null as any,
  tellFails: false,
}));
vi.mock("./core", () => ({
  withDatabaseTransaction: async (work: (tx: unknown) => unknown) => {
    if (mocks.tellFails) throw new Error("database unavailable");
    return mocks.memory.db.transaction(work);
  },
  getDb: async () => ({
    query: {
      paymentLedger: {
        findFirst: async () => mocks.entry,
        // the refund rows when asked for refunds, else the original payment rows
        findMany: async (options: any) =>
          JSON.stringify(options?.where?.queryChunks ?? "", (_k, v) =>
            typeof v === "object" && v && "table" in v && "name" in v
              ? undefined
              : v
          ).includes('"refund"')
            ? mocks.refundRows
            : mocks.originals,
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
  REFUND_STILL_RECORDING,
  requestArtistRefund,
  sendCancelRefund,
} from "./artistRefund";
import { baseOfRefund } from "../domain/refunds";
import { memoryDb } from "./testing/memoryDb";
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
  mocks.tellFails = false;
  const sitting = (id: number, day: string) => ({
    id,
    artistId: "artist",
    clientId: "client",
    conversationId: 11,
    status: "confirmed",
    startTime: `${day} 00:00:00`,
    endTime: `${day} 04:00:00`,
    timeZone: "Australia/Brisbane",
  });
  mocks.memory = memoryDb({
    appointments: [sitting(1, "2100-03-04"), sitting(2, "2100-03-11")],
    conversations: [{ id: 11 }],
    messages: [],
    notification_outbox: [],
    user_blocks: [],
  });
  mocks.supplierOrder = null;
  mocks.refundRows = [];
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
      `Email ${SUPPORT_EMAIL} and quote payment`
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
      "check this deposit’s sittings"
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
      { idempotencyKey: "cancel-refund:7:ch_fixture:0:10200:none" }
    );
    expect(result).toEqual({
      refundId: "re_fixture",
      status: "succeeded",
      amountCents: 10200,
      currency: "aud",
    });
  });

  it("moves the key on after Stripe turned a refund down", () => {
    expect(cancelRefundIdempotencyKey(7, "ch_1", 0, 4080, "re_failed")).toBe(
      "cancel-refund:7:ch_1:0:4080:re_failed"
    );
  });

  it("keys the amount too, so a share worked out again on a changed ledger is a new request", () => {
    // same Stripe state, a different share: Stripe would refuse a reused key with another amount
    expect(cancelRefundIdempotencyKey(7, "ch_1", 4080, 6120, null)).not.toBe(
      cancelRefundIdempotencyKey(7, "ch_1", 4080, 6119, null)
    );
    expect(cancelRefundIdempotencyKey(7, "ch_1", 4080, 6120, null)).toBe(
      "cancel-refund:7:ch_1:4080:6120:none"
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

describe("one sitting's share of a deposit paid for several sittings", () => {
  beforeEach(() => {
    mocks.entry = { ...mocks.entry, artistFeeCents: 100 };
    mocks.originals = [mocks.entry];
  });

  it("is its deposit plus its part of the booking fee, and what it takes off the payout", async () => {
    const preview = await previewArtistRefund("artist", 1, {
      appointmentId: 2,
    });
    // A$60 of A$100, so A$1.20 of the A$2 booking fee; A$0.60 of the A$1 plan fee comes back
    expect(preview).toMatchObject({
      amountCents: 10200,
      shareCents: 6120,
      share: {
        appointmentId: 2,
        shareCents: 6120,
        baseCents: 6000,
        feeCents: 120,
        artistFeeReversalCents: 60,
        payoutReductionCents: 5940,
        wholeCharge: false,
      },
    });
    expect(
      (await previewArtistRefund("artist", 1, { appointmentId: 1 })).share
    ).toMatchObject({ shareCents: 4080, baseCents: 4000, feeCents: 80 });
  });

  it("rounds the fee part to the cent", async () => {
    mocks.items = [
      { appointmentId: 1, depositCents: 3333 },
      { appointmentId: 2, depositCents: 6667 },
    ];
    expect(
      (await previewArtistRefund("artist", 1, { appointmentId: 1 })).shareCents
    ).toBe(3333 + 67);
  });

  it("is capped at what is left on the charge", async () => {
    mocks.charge = { ...mocks.charge, amount_refunded: 5000 };
    // a dashboard refund of A$50, recorded: 4902 base (sitting 1 all, sitting 2 902) and 98 fee
    mocks.refundRows = [
      {
        transactionType: "refund",
        amountCents: -4902,
        platformFeeCents: -98,
        metadata: JSON.stringify({
          allocations: [
            { appointmentId: 1, cents: 4000 },
            { appointmentId: 2, cents: 902 },
          ],
        }),
      },
    ];
    const preview = await previewArtistRefund("artist", 1, {
      appointmentId: 2,
    });
    expect(preview.amountCents).toBe(5200);
    expect(preview.share).toMatchObject({
      shareCents: 5200,
      baseCents: 5098,
      feeCents: 102,
    });
  });

  it("leaves out what earlier refunds already gave back for the sitting", async () => {
    mocks.charge = { ...mocks.charge, amount_refunded: 3060 };
    mocks.refundRows = [
      {
        transactionType: "refund",
        amountCents: -3000,
        platformFeeCents: -60,
        metadata: JSON.stringify({
          allocations: [{ appointmentId: 2, cents: 3000 }],
        }),
      },
    ];
    expect(
      (await previewArtistRefund("artist", 1, { appointmentId: 2 })).share
    ).toMatchObject({ shareCents: 3060, baseCents: 3000 });
    // an older refund row, spread in session order: sitting 1 had all of its A$40
    mocks.charge = { ...mocks.charge, amount_refunded: 4000 };
    mocks.refundRows = [
      { transactionType: "refund", amountCents: -4000, platformFeeCents: 0, metadata: null },
    ];
    expect(
      (await previewArtistRefund("artist", 1, { appointmentId: 1 })).shareCents
    ).toBe(0);
  });

  it("refuses while a refund at Stripe is not on the ledger yet, unless asked to flag it", async () => {
    // A$51 refunded in the Stripe dashboard; charge.refunded has not been processed
    mocks.charge = { ...mocks.charge, amount_refunded: 5100 };
    mocks.refundRows = [];
    await expect(
      previewArtistRefund("artist", 1, { appointmentId: 1 })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: REFUND_STILL_RECORDING,
    });
    const flagged = await previewArtistRefund("artist", 1, {
      appointmentId: 1,
      whenLedgerBehind: "flag",
    });
    expect(flagged).toMatchObject({ ledgerBehind: true, ledgerRefundedCents: 0 });
    // once recorded, the sitting's earlier refund is left out of its share
    mocks.refundRows = [
      {
        transactionType: "refund",
        amountCents: -5000,
        platformFeeCents: -100,
        metadata: JSON.stringify({
          allocations: [
            { appointmentId: 1, cents: 4000 },
            { appointmentId: 2, cents: 1000 },
          ],
        }),
      },
    ];
    expect(
      await previewArtistRefund("artist", 1, { appointmentId: 1 })
    ).toMatchObject({ ledgerBehind: false, shareCents: 0 });
    expect(
      (await previewArtistRefund("artist", 1, { appointmentId: 2 })).share
    ).toMatchObject({ shareCents: 5100, baseCents: 5000 });
    // the whole-charge preview (Payments) never needs the ledger
    mocks.refundRows = [];
    expect(await previewArtistRefund("artist", 1)).toMatchObject({
      amountCents: 5100,
    });
  });

  it("picks a share whose cumulative split gives exactly the sitting's deposit as base", async () => {
    mocks.entry = { ...mocks.entry, amountCents: 83669, platformFeeCents: 578, artistFeeCents: 0 };
    mocks.originals = [mocks.entry];
    mocks.items = [
      { appointmentId: 1, depositCents: 19346 },
      { appointmentId: 2, depositCents: 28469 },
      { appointmentId: 3, depositCents: 35854 },
    ];
    mocks.charge = { ...mocks.charge, amount: 84247, amount_refunded: 19480 };
    mocks.refundRows = [
      {
        transactionType: "refund",
        amountCents: -19346,
        platformFeeCents: -134,
        metadata: JSON.stringify({ allocations: [{ appointmentId: 1, cents: 19346 }] }),
      },
    ];
    const { share } = await previewArtistRefund("artist", 1, { appointmentId: 2 });
    expect(share).toMatchObject({ shareCents: 28665, baseCents: 28469, feeCents: 196 });
    expect(baseOfRefund(19480 + 28665, 83669, 84247) - 19346).toBe(28469);
  });

  it("is everything left when the charge paid for this sitting alone", async () => {
    mocks.entry = { ...mocks.entry, bookingId: 7 };
    mocks.originals = [mocks.entry];
    mocks.charge = { ...mocks.charge, amount_refunded: 1000 };
    expect(
      (await previewArtistRefund("artist", 1, { appointmentId: 7 })).share
    ).toMatchObject({ shareCents: 9200, wholeCharge: true });
  });

  it("is null for a sitting the charge did not pay for, and absent unless asked", async () => {
    expect(
      await previewArtistRefund("artist", 1, { appointmentId: 99 })
    ).toMatchObject({ share: null, shareCents: null, amountCents: 10200 });
    expect(await previewArtistRefund("artist", 1)).toMatchObject({
      share: null,
    });
  });

  it("writes the refund's target with its key before Stripe is asked; a throw sends nothing", async () => {
    const order: string[] = [];
    mocks.create.mockImplementationOnce(async () => {
      order.push("stripe");
      return { id: "re_s", amount: 6120, currency: "aud", status: "succeeded" };
    });
    await sendCancelRefund({
      artistId: "artist",
      ledgerId: 1,
      appointmentId: 2,
      preview: {
        chargeId: "ch_fixture",
        amountCents: 6120,
        currency: "aud",
        alreadyRefundedCents: 0,
        reverseTransfer: true,
        refundApplicationFee: true,
      },
      beforeSend: async key => {
        order.push(key);
      },
    });
    expect(order).toEqual(["cancel-refund:2:ch_fixture:0:6120:none", "stripe"]);
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ amount: 6120 });
    await expect(
      sendCancelRefund({
        artistId: "artist",
        ledgerId: 1,
        appointmentId: 2,
        preview: {
          chargeId: "ch_fixture",
          amountCents: 6120,
          currency: "aud",
          alreadyRefundedCents: 0,
          reverseTransfer: true,
          refundApplicationFee: true,
        },
        beforeSend: async () => {
          throw new Error("write failed");
        },
      })
    ).rejects.toThrow("write failed");
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
});

describe("telling the client about a refund without a cancel", () => {
  const lines = () => mocks.memory.tables.messages;
  const pushes = () =>
    mocks.memory.tables.notification_outbox.map((r: any) =>
      JSON.parse(r.payloadJson)
    );
  const one = () => {
    mocks.entry = { ...mocks.entry, bookingId: 1 };
    mocks.originals = [mocks.entry];
  };

  it("says what goes back to the card and that the sitting is still booked", async () => {
    one();
    const result = await requestArtistRefund("artist", 1, 10200);
    const words =
      "A$102.00 is being refunded to your card. Your sitting on Thu 4 Mar is still booked.";
    expect(result.told).toBe(true);
    expect(lines().map((l: any) => l.content)).toEqual([words]);
    expect(pushes()).toEqual([
      expect.objectContaining({
        targetUserId: "client",
        title: "Refund on its way",
        body: words,
        url: "/chat/11",
      }),
    ]);
  });

  it("names both sittings of a deposit paid for two, on their own clock", async () => {
    await requestArtistRefund("artist", 1, 10200);
    expect(lines()[0].content).toBe(
      "A$102.00 is being refunded to your card. Your sittings on Thu 4 Mar and Thu 11 Mar are still booked."
    );
  });

  it("does not call a cancelled sitting booked", async () => {
    one();
    mocks.memory.tables.appointments[0].status = "cancelled";
    await requestArtistRefund("artist", 1, 10200);
    expect(lines()[0].content).toBe("A$102.00 is being refunded to your card.");
  });

  it("tells them once when two taps are answered with the same refund", async () => {
    mocks.create.mockResolvedValue({
      id: "re_same",
      amount: 10200,
      currency: "aud",
      status: "pending",
    });
    await requestArtistRefund("artist", 1, 10200);
    await requestArtistRefund("artist", 1, 10200);
    expect(lines()).toHaveLength(1);
    expect(pushes()).toHaveLength(1);
  });

  it("says nothing about a refund Stripe turned down", async () => {
    mocks.create.mockResolvedValueOnce({
      id: "re_1",
      amount: 10200,
      currency: "aud",
      status: "failed",
    });
    await requestArtistRefund("artist", 1, 10200);
    expect(lines()).toEqual([]);
    expect(pushes()).toEqual([]);
  });

  it("alerts nobody past a block, and still writes the line", async () => {
    mocks.memory.tables.user_blocks.push({
      blockerId: "client",
      blockedId: "artist",
    });
    await requestArtistRefund("artist", 1, 10200);
    expect(lines()).toHaveLength(1);
    expect(pushes()).toEqual([]);
  });

  it("never reads as a refund not sent when the message fails", async () => {
    mocks.tellFails = true;
    await expect(requestArtistRefund("artist", 1, 10200)).resolves.toMatchObject(
      { success: true, told: false }
    );
  });
});
