import { describe, expect, it } from "vitest";
import { calculateTransactionFees } from "@shared/fees";
import { bookedAhead } from "../../design/landingData";
import { toSitting } from "../home/homeData";
import {
  CROSSOVER_CENTS,
  byDay,
  bookingFeeWords,
  historyRange,
  mergeEntryPages,
  mondayOf,
  moneyWeeks,
  planCosts,
  planFeeLine,
  paymentById,
  quotesWaiting,
  readPayment,
  readPayments,
  weekWords,
} from "./moneyData";

const now = new Date(2026, 11, 16, 11, 0).getTime(); // Wednesday
const iso = (days: number, h = 10) =>
  new Date(2026, 11, 16 + days, h).toISOString();
const sitting = (id: number, days: number, o: Record<string, unknown> = {}) =>
  toSitting({
    id,
    conversationId: 100 + id,
    clientName: "Hana Sato",
    startTime: iso(days),
    endTime: iso(days, 14),
    status: "confirmed",
    totalExpectedAmountCents: 80000,
    totalPaidAmountCents: 20000,
    remainingBalanceCents: 60000,
    ...o,
  });

describe("payments", () => {
  it("reads a card payment: net of the plan fee, client paid with the booking fee", () => {
    const p = readPayment({
      id: 1,
      type: "balance",
      amountCents: 60000,
      platformFeeCents: 2040,
      artistFeeCents: 1200,
      payoutStatus: "pending",
      paymentMethod: "card",
      createdAt: "2026-12-15 03:10:00",
      stripePaymentId: "pi_1",
      clientName: "Priya Nair",
    })!;
    expect(p.netCents).toBe(58800);
    expect(p.clientPaidCents).toBe(62040);
    expect(p.state).toBe("Not paid out yet");
    expect(p.refundable).toBe(true);
    expect(planFeeLine(p)).toBe("Plan fee, 2% on Free");
    expect(bookingFeeWords(p)).toBe("Booking fee 3.4%, paid by Priya");
  });

  it("never offers a refund of cash, and keeps a refund's minus on the net only", () => {
    const cash = readPayment({
      id: 2,
      type: "balance",
      amountCents: 11250,
      paymentMethod: "cash",
      createdAt: "2026-12-15 03:10:00",
      stripePaymentId: "manual_1",
    })!;
    expect(cash.refundable).toBe(false);
    // with the artist already: never "Not paid out yet"
    expect(cash.state).toBe("In hand");
    expect(cash.tone).toBe("paid");
    const bank = readPayment({
      id: 5,
      type: "deposit",
      amountCents: 5000,
      paymentMethod: "bank",
      payoutStatus: "pending",
      createdAt: "2026-12-15 03:10:00",
      stripePaymentId: "manual_2",
    })!;
    expect(bank.state).toBe("In hand");
    expect(bank.methodLabel).toBe("Bank transfer");
    const refund = readPayment({
      id: 3,
      type: "refund",
      amountCents: -10000,
      platformFeeCents: -500,
      artistFeeCents: -200,
      createdAt: "2026-12-14 03:10:00",
      stripePaymentId: "pi_2",
    })!;
    expect(refund.netCents).toBe(-9800);
    expect(refund.clientPaidCents).toBe(10500);
    expect(refund.refundable).toBe(false);
  });

  it("words a dispute as opened, lost or won, and never offers a refund of it", () => {
    const at = "2026-12-14 03:10:00";
    const opened = readPayment({
      id: 5,
      type: "dispute",
      amountCents: 4000,
      paymentMethod: null,
      payoutStatus: "held",
      createdAt: at,
      stripePaymentId: "ch_1",
    })!;
    const lost = readPayment({
      id: 6,
      type: "dispute",
      amountCents: -4000,
      paymentMethod: null,
      payoutStatus: "held",
      createdAt: at,
      stripePaymentId: "ch_1",
    })!;
    const won = readPayment({
      id: 7,
      type: "dispute",
      amountCents: 0,
      paymentMethod: null,
      payoutStatus: "paid",
      createdAt: at,
      stripePaymentId: "ch_2",
    })!;
    expect([opened.state, opened.tone]).toEqual(["Disputed", "attention"]);
    expect([lost.state, lost.tone]).toEqual(["Dispute lost", "attention"]);
    expect([won.state, won.tone]).toEqual(["Dispute won", "paid"]);
    expect([opened, lost, won].some(p => p.refundable)).toBe(false);
  });

  it("leaves out a supply purchase and its refund", () => {
    const list = readPayments([
      {
        id: 1,
        type: "store_order",
        amountCents: 7000,
        createdAt: "2026-12-14 01:00:00",
        isSupplyPurchase: true,
      },
      {
        id: 2,
        type: "refund",
        amountCents: -7000,
        createdAt: "2026-12-15 01:00:00",
        isSupplyPurchase: true,
      },
    ]);
    expect(list).toEqual([]);
  });

  it("leaves out payouts to the bank and groups the rest by day, newest first", () => {
    const list = readPayments([
      {
        id: 1,
        type: "deposit",
        amountCents: 100,
        createdAt: "2026-12-14 01:00:00",
      },
      {
        id: 2,
        type: "payout",
        amountCents: 100,
        createdAt: "2026-12-15 01:00:00",
      },
      {
        id: 3,
        type: "deposit",
        amountCents: 100,
        createdAt: "2026-12-16 00:30:00",
      },
      {
        id: 4,
        type: "deposit",
        amountCents: 100,
        createdAt: "2026-12-16 00:10:00",
      },
    ]);
    expect(list.map(p => p.id)).toEqual([3, 4, 1]);
    expect(byDay(list, now).map(g => g.payments.length)).toEqual([2, 1]);
  });
});

describe("payment history pages", () => {
  const entry = (id: number, createdAt: string, o: object = {}) => ({
    id,
    type: "deposit",
    amountCents: 10000,
    artistFeeCents: 200,
    paymentMethod: "card",
    payoutStatus: "pending",
    createdAt,
    stripePaymentId: `pi_${id}`,
    ...o,
  });

  it("asks for every payment up to the end of this week, in local time", () => {
    const range = historyRange(now);
    const { to } = range;
    const monday = mondayOf(now);
    // no start: a quiet artist's last payments are read however old they are
    expect(range).not.toHaveProperty("from");
    expect(new Date(to).getTime()).toBe(new Date(2026, 11, 21).getTime());
    expect(new Date(to).getTime()).toBeGreaterThan(monday);
    // the same week asks for the same range, so the pages are not fetched again
    expect(historyRange(now + 3 * 3600000)).toEqual(historyRange(now));
  });

  it("appends Show more's page to the list, each row once", () => {
    const first = {
      entries: [
        entry(9, "2026-12-15 01:00:00"),
        entry(8, "2026-12-10 01:00:00"),
      ],
    };
    const second = {
      entries: [
        entry(8, "2026-12-10 01:00:00"),
        entry(7, "2026-12-02 01:00:00"),
      ],
    };
    expect(mergeEntryPages([first, second]).map(e => e.id)).toEqual([9, 8, 7]);
    expect(mergeEntryPages([undefined, { entries: null }])).toEqual([]);
  });

  it("buckets ranged rows into their weeks, with cash in hand and supply purchases left out", () => {
    const payments = readPayments(
      mergeEntryPages([
        {
          entries: [
            entry(1, iso(-1).slice(0, 19).replace("T", " ")),
            entry(2, iso(-7).slice(0, 19).replace("T", " "), {
              paymentMethod: "cash",
              artistFeeCents: 0,
            }),
            entry(3, iso(-8).slice(0, 19).replace("T", " "), {
              type: "store_order",
              isSupplyPurchase: true,
            }),
            entry(4, iso(-55).slice(0, 19).replace("T", " ")),
          ],
        },
      ])
    );
    const weeks = moneyWeeks({
      daily: [],
      sittings: [],
      payments,
      tier: "free",
      now,
    });
    const byOffset = (o: number) => weeks.find(w => w.offset === o)!;
    expect(byOffset(0).payments.map(p => p.id)).toEqual([1]);
    expect(byOffset(-1).payments.map(p => p.id)).toEqual([2]);
    expect(byOffset(-1).cashCents).toBe(10000);
    expect(weekWords(byOffset(-1), { tier: "free", now }).caption).toBe(
      "Earned after fees, card and wallet. Plus A$100 in hand."
    );
    expect(byOffset(-8).payments.map(p => p.id)).toEqual([4]);
    expect(payments.some(p => p.id === 3)).toBe(false);
  });
});

describe("weeks of the river", () => {
  const sittings = [
    sitting(1, 0),
    sitting(2, 7),
    sitting(3, -1, { status: "completed" }),
    sitting(4, 70),
  ];
  const weeks = moneyWeeks({
    daily: [{ date: "2026-12-15", netCents: 5000 }],
    sittings,
    payments: [],
    tier: "free",
    now,
  });

  it("has eight weeks back, this week and eight ahead", () => {
    expect(weeks).toHaveLength(17);
    expect(weeks[8].offset).toBe(0);
    expect(weeks[8].earnedCents).toBe(5000);
  });

  it("counts booked money after the plan fee, the same rule as Booked ahead", () => {
    const net = calculateTransactionFees(60000, "free").artistPayoutCents;
    expect(weeks[8].bookedCents).toBe(net);
    expect(weeks[9].bookedCents).toBe(net);
    const sum = weeks.reduce((n, w) => n + w.bookedCents, 0);
    expect(sum).toBe(bookedAhead(sittings, now, "free"));
  });

  it("says what each figure is", () => {
    expect(weekWords(weeks[9], { tier: "free", now }).caption).toBe(
      "Booked, after the 2% plan fee. 1 sitting still to come"
    );
    expect(weekWords(weeks[8], { tier: "pro", now }).over).toBe(
      "Received this week, after fees"
    );
    expect(weekWords(weeks[3], { tier: "free", now }).caption).toBe(
      "No payments that week"
    );
  });
});

describe("plan costs", () => {
  it("costs the plan fee on Free and the subscription on the others", () => {
    expect(planCosts(800000)).toMatchObject({
      free: 16000,
      pro: 9900,
      top: 49900,
      cheapest: "pro",
    });
    expect(planCosts(100000).cheapest).toBe("free");
    expect(CROSSOVER_CENTS).toBe(495000);
    expect(planCosts(CROSSOVER_CENTS).free).toBe(
      planCosts(CROSSOVER_CENTS).pro
    );
  });
});

describe("what a payment was for", () => {
  const row = (o: Record<string, unknown> = {}) => ({
    id: 1,
    type: "deposit",
    amountCents: 20000,
    createdAt: "2026-12-15 01:00:00",
    stripePaymentId: "pi_1",
    clientName: "Hana Sato",
    ...o,
  });

  it("gives the sitting a payment was for", () => {
    expect(readPayment(row({ bookingId: 7 }))!.sittingIds).toEqual([7]);
  });

  it("gives every sitting a plan deposit paid for together", () => {
    expect(
      readPayment(row({ bookingId: null, bookingIds: [12, 11, 12] }))!
        .sittingIds
    ).toEqual([11, 12]);
  });

  it("gives none for a row with no sitting, or from an older server", () => {
    expect(readPayment(row({ type: "voucher_sale" }))!.sittingIds).toEqual([]);
    expect(readPayment(row({ bookingIds: [] }))!.sittingIds).toEqual([]);
  });

  it("links a refund to its first payment, and only a refund", () => {
    const refund = readPayment(
      row({ id: 2, type: "refund", amountCents: -20000, originalLedgerId: 1 })
    )!;
    expect(refund.originalLedgerId).toBe(1);
    expect(readPayment(row({ originalLedgerId: 9 }))!.originalLedgerId).toBe(
      null
    );
    const payments = readPayments([row(), row({ id: 2, type: "refund" })]);
    expect(paymentById(payments, 1)?.id).toBe(1);
    expect(paymentById(payments, 99)).toBeNull();
    expect(paymentById(payments, null)).toBeNull();
  });
});

describe("quotes waiting for a deposit", () => {
  const item = (planId: number, startsAt: string, o = {}) => ({
    planId,
    startsAt,
    durationMinutes: 180,
    status: "pending",
    ...o,
  });

  it("counts quotes, not sittings, with a sitting still ahead", () => {
    expect(
      quotesWaiting(
        [
          item(1, "2026-12-20T00:00:00Z"),
          item(1, "2027-01-10T00:00:00Z"),
          item(2, "2026-12-22T00:00:00Z"),
          // a quote whose only sitting has passed is not ahead
          item(3, "2026-12-01T00:00:00Z"),
        ],
        now
      )
    ).toBe(2);
  });

  it("leaves out lapsed quotes and reads the database time form", () => {
    expect(
      quotesWaiting(
        [
          item(1, "2026-12-20 00:00:00"),
          item(2, "2026-12-21T00:00:00Z", { status: "lapsed" }),
        ],
        now
      )
    ).toBe(1);
  });

  it("leaves out a pending quote whose hold has run out before the lapse step marks it", () => {
    expect(
      quotesWaiting(
        [
          // held until an hour ago: its dates are no longer held
          item(1, "2026-12-20T00:00:00Z", {
            expiresAt: new Date(now - 3600000).toISOString(),
          }),
          // the hold ends exactly now
          item(2, "2026-12-21T00:00:00Z", {
            expiresAt: new Date(now).toISOString(),
          }),
          // still held, in the database time form
          item(3, "2026-12-22T00:00:00Z", {
            expiresAt: "2026-12-30 00:00:00",
          }),
          // no hold expiry: held until the deposit
          item(4, "2026-12-23T00:00:00Z", { expiresAt: null }),
        ],
        now
      )
    ).toBe(2);
  });

  it("is none while the board has not loaded", () => {
    expect(quotesWaiting(undefined, now)).toBe(0);
    expect(quotesWaiting([], now)).toBe(0);
  });
});
