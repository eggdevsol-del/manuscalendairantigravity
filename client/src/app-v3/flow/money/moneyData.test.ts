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
  payoutDay,
  payoutDayWords,
  readPayment,
  readPayments,
  weekPayout,
  weekSpoken,
  weekWords,
} from "./moneyData";

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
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
    const p = readPayment(
      {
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
      },
      now,
      ZONE
    )!;
    expect(p.netCents).toBe(58800);
    expect(p.clientPaidCents).toBe(62040);
    expect(p.state).toBe("Not paid out yet");
    expect(p.refundable).toBe(true);
    expect(planFeeLine(p)).toBe("Artist fee, 2% on Free");
    expect(bookingFeeWords(p)).toBe("Booking fee 3.4%, paid by Priya");
    // a shop order's fee is the platform fee
    expect(bookingFeeWords({ ...p, type: "store_order" })).toBe(
      "Platform fee 3.4%, paid by Priya"
    );
  });

  it("never offers a refund of cash, and keeps a refund's minus on the net only", () => {
    const cash = readPayment(
      {
        id: 2,
        type: "balance",
        amountCents: 11250,
        paymentMethod: "cash",
        createdAt: "2026-12-15 03:10:00",
        stripePaymentId: "manual_1",
      },
      now,
      ZONE
    )!;
    expect(cash.refundable).toBe(false);
    // with the artist already: never "Not paid out yet"
    expect(cash.state).toBe("In hand");
    expect(cash.tone).toBe("paid");
    const bank = readPayment(
      {
        id: 5,
        type: "deposit",
        amountCents: 5000,
        paymentMethod: "bank",
        payoutStatus: "pending",
        createdAt: "2026-12-15 03:10:00",
        stripePaymentId: "manual_2",
      },
      now,
      ZONE
    )!;
    expect(bank.state).toBe("In hand");
    expect(bank.methodLabel).toBe("Bank transfer");
    const refund = readPayment(
      {
        id: 3,
        type: "refund",
        amountCents: -10000,
        platformFeeCents: -500,
        artistFeeCents: -200,
        createdAt: "2026-12-14 03:10:00",
        stripePaymentId: "pi_2",
      },
      now,
      ZONE
    )!;
    expect(refund.netCents).toBe(-9800);
    expect(refund.clientPaidCents).toBe(10500);
    expect(refund.refundable).toBe(false);
  });

  it("words a dispute as opened, lost or won, and never offers a refund of it", () => {
    const at = "2026-12-14 03:10:00";
    const opened = readPayment(
      {
        id: 5,
        type: "dispute",
        amountCents: 4000,
        paymentMethod: null,
        payoutStatus: "held",
        createdAt: at,
        stripePaymentId: "ch_1",
      },
      now,
      ZONE
    )!;
    const lost = readPayment(
      {
        id: 6,
        type: "dispute",
        amountCents: -4000,
        paymentMethod: null,
        payoutStatus: "held",
        createdAt: at,
        stripePaymentId: "ch_1",
      },
      now,
      ZONE
    )!;
    const won = readPayment(
      {
        id: 7,
        type: "dispute",
        amountCents: 0,
        paymentMethod: null,
        payoutStatus: "paid",
        createdAt: at,
        stripePaymentId: "ch_2",
      },
      now,
      ZONE
    )!;
    expect([opened.state, opened.tone]).toEqual([
      "Held, disputed",
      "attention",
    ]);
    expect([lost.state, lost.tone]).toEqual(["Dispute lost", "attention"]);
    expect([won.state, won.tone]).toEqual(["Dispute won", "paid"]);
    expect([opened, lost, won].some(p => p.refundable)).toBe(false);
    // none of them is money received or taken: an old lost dispute was never taken from the artist
    expect([opened, lost, won].map(p => p.netCents)).toEqual([0, 0, 0]);
  });

  it("lists one row for a dispute that has ended, and takes only what was taken back off", () => {
    const row = (id: number, state: string, amountCents: number) => ({
      id,
      type: "dispute",
      amountCents,
      netCents: state === "taken" ? amountCents : 0,
      payoutStatus: state === "taken" ? "paid" : "held",
      createdAt: "2026-12-14 03:10:00",
      stripePaymentId: "ch_1",
      originalLedgerId: 1,
      dispute: { state, cents: Math.abs(amountCents), disputedCents: 20680 },
    });
    const list = readPayments(
      [
        row(2, "closed", 19600),
        row(3, "taken", -19600),
        row(4, "taking", -5000),
        row(5, "held", 7000),
      ],
      now,
      ZONE
    );
    expect(
      list.map(p => [p.id, p.state, p.dispute!.cents, p.netCents])
    ).toEqual([
      [3, "Taken back", -19600, -19600],
      [4, "Being taken back", -5000, 0],
      [5, "Held, disputed", 7000, 0],
    ]);
    expect(list[0].originalLedgerId).toBe(1);
  });

  it("leaves out a supply purchase and its refund", () => {
    const list = readPayments(
      [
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
      ],
      now,
      ZONE
    );
    expect(list).toEqual([]);
  });

  it("leaves out payouts to the bank and groups the rest by day, newest first", () => {
    const list = readPayments(
      [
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
      ],
      now,
      ZONE
    );
    expect(list.map(p => p.id)).toEqual([3, 4, 1]);
    expect(byDay(list, now, ZONE).map(g => g.payments.length)).toEqual([2, 1]);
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
    const range = historyRange(now, ZONE);
    const { to } = range;
    const monday = mondayOf(now, ZONE);
    // no start: a quiet artist's last payments are read however old they are
    expect(range).not.toHaveProperty("from");
    expect(new Date(to).getTime()).toBe(new Date(2026, 11, 21).getTime());
    expect(new Date(to).getTime()).toBeGreaterThan(monday);
    // the same week asks for the same range, so the pages are not fetched again
    expect(historyRange(now + 3 * 3600000, ZONE)).toEqual(
      historyRange(now, ZONE)
    );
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
      ]),
      now,
      ZONE
    );
    const weeks = moneyWeeks({
      daily: [],
      sittings: [],
      payments,
      tier: "free",
      now,
      zone: ZONE,
    });
    const byOffset = (o: number) => weeks.find(w => w.offset === o)!;
    expect(byOffset(0).payments.map(p => p.id)).toEqual([1]);
    expect(byOffset(-1).payments.map(p => p.id)).toEqual([2]);
    expect(byOffset(-1).cashCents).toBe(10000);
    expect(
      weekWords(byOffset(-1), { tier: "free", now, zone: ZONE }).caption
    ).toBe("Earned after fees, card and wallet. Plus A$100 in hand.");
    expect(byOffset(-8).payments.map(p => p.id)).toEqual([4]);
    expect(payments.some(p => p.id === 3)).toBe(false);
  });
});

describe("the artist's week and days, whatever phone Money is read on", () => {
  it.each([
    // Monday 4 January 2027 starts at a different instant in each
    ["Australia/Sydney", "2027-01-03T13:00:00.000Z"],
    ["Australia/Perth", "2027-01-03T16:00:00.000Z"],
    ["Pacific/Auckland", "2027-01-03T11:00:00.000Z"],
  ])("starts the week at midnight on Monday in %s", (zone, monday) => {
    const at = Date.UTC(2027, 0, 8, 15, 30);
    expect(new Date(mondayOf(at, zone)).toISOString()).toBe(monday);
  });

  it("groups a payment under the artist's day", () => {
    // 11:30 pm on the 8th in Perth, already the 9th in Sydney
    const at = Date.UTC(2027, 0, 8, 15, 30);
    const paid = (zone: string) =>
      byDay(
        readPayments(
          [
            {
              id: 1,
              type: "deposit",
              amountCents: 10000,
              createdAt: "2027-01-08 15:00:00",
            },
          ],
          at,
          zone
        ),
        at,
        zone
      )[0].key;
    expect(paid("Australia/Perth")).toBe("2027-01-08");
    expect(paid("Australia/Sydney")).toBe("2027-01-09");
  });

  it("reads the bank's date as that day in every zone", () => {
    for (const zone of [
      "Australia/Sydney",
      "Australia/Perth",
      "Pacific/Auckland",
    ])
      expect(
        payoutDayWords(
          payoutDay("2027-01-09T00:00:00.000Z", zone)!,
          Date.UTC(2027, 0, 9, 2),
          zone
        )
      ).toBe("today");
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
    zone: ZONE,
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
    expect(weekWords(weeks[9], { tier: "free", now, zone: ZONE }).caption).toBe(
      "Booked, after the 2% artist fee. 1 sitting still to come"
    );
    expect(weekWords(weeks[8], { tier: "pro", now, zone: ZONE }).over).toBe(
      "Received this week, after fees"
    );
    expect(weekWords(weeks[3], { tier: "free", now, zone: ZONE }).caption).toBe(
      "No payments that week"
    );
  });
});

describe("weeks whose sittings are already paid", () => {
  const paid = { totalPaidAmountCents: 80000, remainingBalanceCents: 0 };
  const read = (sittings: ReturnType<typeof sitting>[]) =>
    moneyWeeks({
      daily: [],
      sittings,
      payments: [],
      tier: "free",
      now,
      zone: ZONE,
    });
  const words = (w: ReturnType<typeof read>[number]) =>
    weekWords(w, { tier: "free", now, zone: ZONE });

  it("counts them as booked, with nothing still to come", () => {
    const next = read([sitting(1, 7, paid), sitting(2, 8, paid)])[9];
    expect(words(next)).toMatchObject({
      cents: 0,
      caption: "Still to come, 2 sittings booked",
    });
    expect(weekSpoken(next)).toBe("Next week, 2 sittings booked");
  });

  it("counts every sitting beside the money of the unpaid ones", () => {
    const next = read([sitting(1, 7, paid), sitting(2, 8)])[9];
    expect(next.bookedCents).toBe(
      calculateTransactionFees(60000, "free").artistPayoutCents
    );
    expect(words(next).caption).toBe(
      "Booked, after the 2% artist fee. 2 sittings still to come"
    );
  });

  it("says so this week too, and drops a paid one whose time has passed", () => {
    const thisWeek = read([sitting(1, -2, paid), sitting(2, 1, paid)])[8];
    expect(thisWeek.coming.map(s => s.id)).toEqual([2]);
    expect(words(thisWeek).caption).toBe(
      "A$0 still to come this week, 1 sitting booked"
    );
  });

  it("leaves out dates nobody has confirmed", () => {
    const next = read([sitting(1, 7, { ...paid, status: "pending" })])[9];
    expect(words(next).caption).toBe("Nothing booked yet");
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
    expect(readPayment(row({ bookingId: 7 }), now, ZONE)!.sittingIds).toEqual([
      7,
    ]);
  });

  it("gives every sitting a plan deposit paid for together", () => {
    expect(
      readPayment(
        row({ bookingId: null, bookingIds: [12, 11, 12] }),
        now,
        ZONE
      )!.sittingIds
    ).toEqual([11, 12]);
  });

  it("gives none for a row with no sitting, or from an older server", () => {
    expect(
      readPayment(row({ type: "voucher_sale" }), now, ZONE)!.sittingIds
    ).toEqual([]);
    expect(readPayment(row({ bookingIds: [] }), now, ZONE)!.sittingIds).toEqual(
      []
    );
  });

  it("links a refund to its first payment, and only a refund", () => {
    const refund = readPayment(
      row({ id: 2, type: "refund", amountCents: -20000, originalLedgerId: 1 }),
      now,
      ZONE
    )!;
    expect(refund.originalLedgerId).toBe(1);
    expect(
      readPayment(row({ originalLedgerId: 9 }), now, ZONE)!.originalLedgerId
    ).toBe(null);
    const payments = readPayments(
      [row(), row({ id: 2, type: "refund" })],
      now,
      ZONE
    );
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

describe("when a card payment reaches the bank", () => {
  // Wed 16 Dec 2026; Stripe sends a bank date as midnight UTC of that date
  const card = (id: number, o: Record<string, unknown> = {}) => ({
    id,
    type: "deposit",
    amountCents: 20000,
    platformFeeCents: 680,
    artistFeeCents: 400,
    payoutStatus: "pending",
    paymentMethod: "card",
    createdAt: "2026-12-08 03:00:00",
    stripePaymentId: `pi_${id}`,
    clientName: "Priya Nair",
    ...o,
  });
  const linked = (day: number, paid = false) => ({
    stripePayoutId: "po_1",
    payoutArrivalDate: `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`,
    payoutPaidAt: paid ? "2026-12-11T03:00:00.000Z" : null,
  });
  const state = (o: Record<string, unknown>) =>
    readPayment(card(1, o), now, ZONE)!;

  it("reads Stripe's bank date as that calendar day, whatever the zone", () => {
    const t = payoutDay("2026-12-18T00:00:00.000Z", ZONE)!;
    expect([
      new Date(t).getFullYear(),
      new Date(t).getMonth(),
      new Date(t).getDate(),
    ]).toEqual([2026, 11, 18]);
    expect(payoutDay(null, ZONE)).toBeNull();
    expect(payoutDay("not a date", ZONE)).toBeNull();
  });

  it("says when it lands, from Stripe's date", () => {
    expect(state(linked(18))).toMatchObject({
      state: "Lands Fri",
      tone: "waiting",
    });
    expect(state(linked(16)).state).toBe("Lands today");
    expect(state(linked(17)).state).toBe("Lands tomorrow");
    expect(state(linked(29)).state).toBe("Lands Tue 29 Dec");
    // dated but not confirmed paid yet
    expect(state(linked(15)).state).toBe("Due yesterday");
  });

  it("says when it was paid out once Stripe paid the payout", () => {
    expect(state(linked(11, true))).toMatchObject({
      state: "Paid out Fri",
      tone: "paid",
    });
    expect(state(linked(15, true)).state).toBe("Paid out yesterday");
    expect(state(linked(4, true)).state).toBe("Paid out Fri 4 Dec");
  });

  it("says not paid out yet while it is in no payout, and never guesses a date", () => {
    expect(state({}).state).toBe("Not paid out yet");
    // a date with no payout, or a payout with no readable date, is not shown
    expect(
      state({ payoutArrivalDate: linked(18).payoutArrivalDate }).state
    ).toBe("Not paid out yet");
    expect(
      state({ stripePayoutId: "po_1", payoutArrivalDate: "soon" }).state
    ).toBe("Not paid out yet");
    expect(state({}).payout).toBeNull();
  });

  it("keeps Stripe's hold, cash, refunds and shop orders as they were", () => {
    expect(state({ ...linked(18), payoutStatus: "held" }).state).toBe(
      "Held by Stripe"
    );
    expect(state({ ...linked(18), paymentMethod: "cash" }).state).toBe(
      "In hand"
    );
    expect(
      state({ ...linked(18), type: "refund", amountCents: -20000 }).state
    ).toBe("Sent back");
    expect(state({ ...linked(18), type: "store_order" }).state).toBe(
      "Not paid out yet"
    );
  });

  it("dates a week only when every card payment in it is in a payout", () => {
    const all = readPayments(
      [card(1, linked(11, true)), card(2, linked(11, true))],
      now,
      ZONE
    );
    expect(weekPayout(all)).toMatchObject({ paid: true, oneDay: true });
    const mixed = readPayments(
      [card(1, linked(11, true)), card(2, linked(18))],
      now,
      ZONE
    );
    expect(weekPayout(mixed)).toMatchObject({
      arrival: payoutDay("2026-12-18T00:00:00.000Z", ZONE),
      paid: false,
      oneDay: false,
    });
    expect(
      weekPayout(readPayments([card(1, linked(11)), card(2)], now, ZONE))
    ).toBeNull();
    // a shop order is never in a dated payout, so its week shows no date
    expect(
      weekPayout(
        readPayments(
          [card(1, linked(11)), card(3, { type: "store_order" })],
          now,
          ZONE
        )
      )
    ).toBeNull();
    // cash in hand does not need a payout; with no card payment there is nothing to date
    expect(
      weekPayout(readPayments([card(1, { paymentMethod: "cash" })], now, ZONE))
    ).toBeNull();
  });

  it("puts the payout date in last week's words, and leaves it out of a partial week", () => {
    const payments = readPayments(
      [card(1, linked(11, true)), card(2, linked(11, true))],
      now,
      ZONE
    );
    const weeks = moneyWeeks({
      daily: [{ date: "2026-12-08", netCents: 39200 }],
      sittings: [],
      payments,
      tier: "free",
      now,
      zone: ZONE,
    });
    const last = weeks.find(w => w.offset === -1)!;
    expect(weekWords(last, { tier: "free", now, zone: ZONE }).caption).toBe(
      "Earned after fees, card and wallet. Paid out Fri."
    );
    expect(
      weekWords(last, { tier: "free", now, zone: ZONE, partial: true }).caption
    ).toBe("Earned after fees, card and wallet.");
    const waiting = moneyWeeks({
      daily: [{ date: "2026-12-08", netCents: 39200 }],
      sittings: [],
      payments: readPayments(
        [card(1, linked(11)), card(2, linked(18))],
        now,
        ZONE
      ),
      tier: "free",
      now,
      zone: ZONE,
    }).find(w => w.offset === -1)!;
    expect(weekWords(waiting, { tier: "free", now, zone: ZONE }).caption).toBe(
      "Earned after fees, card and wallet. Pays out by Fri."
    );
    const unlinked = moneyWeeks({
      daily: [{ date: "2026-12-08", netCents: 39200 }],
      sittings: [],
      payments: readPayments([card(1, linked(11)), card(2)], now, ZONE),
      tier: "free",
      now,
      zone: ZONE,
    }).find(w => w.offset === -1)!;
    expect(weekWords(unlinked, { tier: "free", now, zone: ZONE }).caption).toBe(
      "Earned after fees, card and wallet."
    );
  });
});
