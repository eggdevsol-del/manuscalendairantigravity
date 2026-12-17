import { describe, expect, it } from "vitest";
import { calculateTransactionFees } from "@shared/fees";
import { bookedAhead } from "../../design/landingData";
import { toSitting } from "../home/homeData";
import {
  CROSSOVER_CENTS,
  byDay,
  bookingFeeWords,
  moneyWeeks,
  planCosts,
  planFeeLine,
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
    expect(cash.state).toBe("Cash");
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
