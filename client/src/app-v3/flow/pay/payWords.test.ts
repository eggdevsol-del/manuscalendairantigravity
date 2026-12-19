import { describe, expect, it } from "vitest";
import { calculateTransactionFees } from "@shared/fees";
import { quoteOffer } from "@shared/offerRules";
import {
  bookNowPlan,
  bookNowRefusal,
  heldUntilText,
  FEE_LABEL,
  amountChanged,
  balanceLines,
  bookingFee,
  depositPercent,
  isLapsedRefusal,
  lapsedRefusal,
  planDots,
  planDueLines,
  planMoney,
  planPaidLines,
  rangeText,
  SERVER_WORDS,
  errorCode,
  planClosedWhy,
  refusalOf,
  refusalWords,
  requestCheckoutRefusal,
  SOMEONE_PAYING_TEXT,
  serverSaid,
  whenText,
  planTitle,
} from "./payWords";

const plan = {
  items: [
    {
      id: 2,
      sessionIndex: 2,
      startsAt: "2027-01-27 00:00:00",
      durationMinutes: 180,
      estimateCents: 60000,
      depositCents: 15000,
    },
    {
      id: 1,
      sessionIndex: 1,
      startsAt: "2026-12-30 00:00:00",
      durationMinutes: 240,
      estimateCents: 90000,
      depositCents: 22500,
    },
  ],
  totalEstimateCents: 150000,
  depositTotalCents: 37500,
  platformFeeCents: 1275,
};

describe("the booking fee", () => {
  it("is named from the shared rules", () => {
    expect(FEE_LABEL).toBe("Booking fee, 3.4% (min A$5)");
  });
  it("matches the server's fee on every tier, and is nothing on nothing", () => {
    for (const cents of [100, 14705, 60000, 123456])
      for (const tier of ["free", "pro", "top"] as const)
        expect(bookingFee(cents)).toBe(
          calculateTransactionFees(cents, tier).platformFeeCents
        );
    expect(bookingFee(0)).toBe(0);
  });
  it("shows a percentage only when it is whole", () => {
    expect(depositPercent(37500, 150000)).toBe(25);
    expect(depositPercent(33333, 100000)).toBeNull();
  });
});

describe("a quote's deposit", () => {
  it("shows the server's deposit, fee and total today, sittings in order", () => {
    const m = planMoney(plan);
    expect(m.todayCents).toBe(38775);
    expect(m.items.map(i => i.id)).toEqual([1, 2]);
    expect(m.laterFeeCents).toBe(bookingFee(67500) + bookingFee(45000));
    const lines = planDueLines(m);
    expect(lines.rows.map(r => [r.label, r.cents])).toEqual([
      ["Deposit, 25% of A$1,500", 37500],
      ["Booking fee, 3.4% (min A$5)", 1275],
      ["Total today", 38775],
    ]);
    expect(lines.parts.map(p => p.label)).toEqual([
      "Paying now",
      "On the days",
    ]);
  });

  it("counts a voucher once: off the deposit, never off the later days", () => {
    const m = planMoney(
      {
        items: [],
        totalEstimateCents: 120000,
        depositTotalCents: 20000,
        platformFeeCents: 680,
      },
      10000
    );
    expect(m.depositCents).toBe(30000);
    expect(m.laterCents).toBe(90000);
    expect(m.todayCents).toBe(20680);
    const rows = planDueLines(m).rows;
    expect(rows.find(r => r.key === "credit")).toMatchObject({
      label: "Voucher credit",
      cents: 10000,
      minus: true,
    });
    expect(rows.at(-1)).toMatchObject({ label: "Total today", cents: 20680 });
  });

  // What the server stores once a voucher is applied (setPlanOffer): quoteOffer's items and totals,
  // and no booking fee when nothing is left to pay by card.
  const one = {
    id: 7,
    sessionIndex: 1,
    startsAt: "2026-12-30 00:00:00",
    durationMinutes: 240,
    estimateCents: 150000,
    depositCents: 37500,
  };
  const voucher = (value: number, items = [one]) => {
    const q = quoteOffer(
      {
        name: "Gift voucher",
        kind: "voucher",
        valueType: "fixed",
        value,
        currency: "AUD",
      } as Parameters<typeof quoteOffer>[0],
      value,
      items
    );
    const stored = {
      items: items.map(i => ({
        ...i,
        depositCents: q.items.find(x => x.id === i.id)!.depositCents,
      })),
      totalEstimateCents: q.totalEstimateCents,
      depositTotalCents: q.depositTotalCents,
      platformFeeCents: q.depositTotalCents
        ? calculateTransactionFees(q.depositTotalCents, "free").platformFeeCents
        : 0,
    };
    return { q, stored };
  };

  it("a voucher bigger than the deposit: nothing today, the rest stays on the day", () => {
    const { q, stored } = voucher(50000);
    expect(stored.depositTotalCents).toBe(0);
    // with the server's per-sitting quote, and without it (after payment only the total is sent)
    for (const m of [
      planMoney(stored, q.creditCents, q.items),
      planMoney(stored, q.creditCents),
    ]) {
      expect(m.todayCents).toBe(0);
      expect(m.feeCents).toBe(0);
      expect(m.depositCents).toBeNull();
      // the server's remainingBalanceCents: estimate - deposit - credit
      expect(m.each).toEqual([100000]);
      expect(m.laterCents).toBe(100000);
      const rows = planDueLines(m).rows.map(r => [r.label, r.cents, !!r.minus]);
      expect(rows).toEqual([
        ["Voucher credit, on your deposit and sitting days", 50000, false],
        ["Deposit after your voucher", 0, false],
        ["Booking fee, 3.4% (min A$5)", 0, false],
        ["Total today", 0, false],
      ]);
      expect(planDots(m, false)[0].note).toBe(
        "Your voucher covers the deposit, then A$1,000.00 + A$34.00 booking fee on the day"
      );
      const paid = planPaidLines(m).rows.map(r => [r.label, r.cents]);
      expect(paid).toEqual([
        ["Voucher credit, on your deposit and sitting days", 50000],
        ["Left to pay on the day, booking fee included", 103400],
      ]);
    }
  });

  it("a voucher smaller than the deposit comes off it, once", () => {
    const { q, stored } = voucher(10000);
    const m = planMoney(stored, q.creditCents, q.items);
    expect(m.cashCents).toBe(27500);
    expect(m.depositCents).toBe(37500);
    expect(m.todayCents).toBe(27500 + bookingFee(27500));
    expect(m.each).toEqual([150000 - 27500 - 10000]);
    expect(planDueLines(m).rows.map(r => [r.label, r.cents])).toEqual([
      ["Deposit, 25% of A$1,500", 37500],
      ["Voucher credit", 10000],
      ["Booking fee, 3.4% (min A$5)", bookingFee(27500)],
      ["Total today", 27500 + bookingFee(27500)],
    ]);
    expect(planDots(m, false)[0].note).toBe(
      `Deposit A$275.00 after your voucher, then ${"A$1,125.00"} + A$38.25 booking fee on the day`
    );
    expect(planPaidLines(m).rows[0]).toMatchObject({
      label: "Deposit paid by card, booking fee included",
      cents: m.todayCents,
    });
  });

  it("across sittings, each day's balance matches the server's", () => {
    const items = [
      one,
      {
        ...one,
        id: 8,
        sessionIndex: 2,
        estimateCents: 50000,
        depositCents: 12500,
      },
    ];
    const { q, stored } = voucher(30000, items);
    const m = planMoney(stored, q.creditCents, q.items);
    const fromServer = q.items.map(
      i => i.estimateCents - i.depositCents - i.creditCents
    );
    expect(m.each).toEqual(fromServer);
    // and the same without the per-sitting quote, from the server's own allocation
    expect(planMoney(stored, q.creditCents).each).toEqual(fromServer);
  });

  it("no deposit and no voucher: nothing today, no booking fee", () => {
    const m = planMoney({
      items: [{ ...one, depositCents: 0 }],
      totalEstimateCents: 150000,
      depositTotalCents: 0,
      platformFeeCents: 500,
    });
    expect(m.feeCents).toBe(0);
    expect(m.todayCents).toBe(0);
    expect(planDueLines(m).rows.at(-1)).toMatchObject({ cents: 0 });
  });

  it("says plainly when the amount changed", () => {
    expect(amountChanged(62040)).toEqual({
      kind: "changed",
      text: "The amount changed to A$620.40. Check it and slide again. Nothing was charged.",
    });
  });

  it("says what each day costs, booking fee included", () => {
    const dots = planDots(planMoney(plan), false);
    expect(dots[0].index).toBe("1 of 2");
    expect(dots[0].note).toBe(
      "Deposit A$225.00, then A$675.00 + A$22.95 booking fee on the day"
    );
  });

  it("after the deposit, what is left includes each day's fee", () => {
    const rows = planPaidLines(planMoney(plan)).rows;
    expect(rows[0]).toMatchObject({ cents: 38775 });
    expect(rows[1]).toMatchObject({
      label: "Left to pay over 2 sitting days, booking fees included",
      cents: 112500 + bookingFee(67500) + bookingFee(45000),
    });
  });
});

describe("a balance", () => {
  it("splits what is paid now from the fee", () => {
    const lines = balanceLines({
      dueCents: 60000,
      feeCents: 2040,
      totalCents: 62040,
    });
    expect(lines.rows.at(-1)).toMatchObject({ cents: 62040, total: true });
    expect(lines.parts.map(p => p.label)).toEqual(["Balance", "Booking fee"]);
  });
  it("with an offer, the bar's part never repeats the row's name with a different amount", () => {
    const lines = balanceLines({
      dueCents: 60000,
      discountCents: 6000,
      feeCents: 1836,
      totalCents: 55836,
      label: "Requested payment",
    });
    expect(lines.parts.map(p => [p.label, p.amount])).toEqual([
      ["Offer", "A$60.00"],
      ["Requested payment after the offer", "A$540.00"],
      ["Booking fee", "A$18.36"],
    ]);
    expect(lines.rows[0]).toMatchObject({ label: "Requested payment", cents: 60000 });
    const voucher = balanceLines({
      dueCents: 60000,
      creditCents: 5000,
      feeCents: 1870,
      totalCents: 56870,
    });
    expect(voucher.parts.map(p => p.label)).toEqual([
      "Voucher",
      "Balance after the voucher",
      "Booking fee",
    ]);
  });
  it("on a request, shows what was paid before", () => {
    const lines = balanceLines({
      dueCents: 60000,
      feeCents: 2040,
      totalCents: 62040,
      paidSoFarCents: 20000,
      priceCents: 80000,
      label: "Requested payment",
    });
    expect(lines.parts.map(p => p.label)).toEqual([
      "Paid so far",
      "Paying now",
    ]);
  });
});

describe("dates", () => {
  it("reads like the prototype, in the zone given", () => {
    expect(whenText("2026-12-24 00:00:00", "Australia/Brisbane")).toBe(
      "Thu 24 Dec, 10:00 am"
    );
    expect(rangeText("2026-12-24 00:00:00", 240, "Australia/Brisbane")).toBe(
      "Thu 24 Dec, 10:00 am to 2:00 pm"
    );
  });
});

describe("the server's refusals", () => {
  it("knows changed, busy and gone, keeping the server's words", () => {
    expect(
      refusalOf({
        message:
          "This balance has just changed. Refresh to see what is still owed.",
      }).kind
    ).toBe("changed");
    expect(
      refusalOf({
        message:
          "A payment for this sitting is already going through. Check back in a minute before paying again.",
      })
    ).toEqual({
      kind: "busy",
      text: "A payment for this sitting is already going through. Check back in a minute before paying again.",
    });
    expect(
      refusalOf({
        message:
          "This deposit is already recorded or this proposal has been replaced. Refresh your bookings; do not pay again.",
      }).kind
    ).toBe("gone");
    expect(refusalOf(null).text).toMatch(/Nothing was charged/);
  });
  it("turns the /pay/ checkout codes into calm words", () => {
    expect(requestCheckoutRefusal("booking_changed")).toMatchObject({
      kind: "changed",
    });
    expect(requestCheckoutRefusal("payment_confirming").kind).toBe("busy");
    expect(requestCheckoutRefusal("whatever").text).toMatch(
      /Nothing was charged/
    );
  });
});

describe("refusals by code", () => {
  const refused = (code: string, message = "") => ({
    message,
    data: { code },
  });
  it("reads the code of a tRPC error", () => {
    expect(errorCode(refused("CONFLICT"))).toBe("CONFLICT");
    expect(errorCode(new Error("plain"))).toBeUndefined();
    expect(errorCode(null)).toBeUndefined();
  });
  it("shows the server's words for CONFLICT, PRECONDITION_FAILED and NOT_FOUND", () => {
    expect(
      refusalOf(refused("CONFLICT", "This deposit has already been paid."))
    ).toEqual({ kind: "gone", text: "This deposit has already been paid." });
    expect(
      refusalOf(
        refused(
          "PRECONDITION_FAILED",
          "Your artist needs to finish payment setup."
        )
      ).kind
    ).toBe("setup");
    expect(
      refusalOf(refused("NOT_FOUND", "This booking could not be found."))
    ).toEqual({ kind: "gone", text: "This booking could not be found." });
  });
  it("keeps the code's kind when the words do not say", () => {
    expect(
      refusalOf(refused("CONFLICT", "Ask your artist before paying.")).kind
    ).toBe("changed");
    expect(
      refusalOf(refused("CONFLICT", "This booking is not awaiting payment."))
        .kind
    ).toBe("gone");
  });
  it("uses calm words when the server sends none", () => {
    for (const code of ["CONFLICT", "PRECONDITION_FAILED", "NOT_FOUND"]) {
      expect(refusalOf(refused(code))).toEqual(SERVER_WORDS[code]);
      expect(SERVER_WORDS[code].text).toMatch(/Nothing was charged/);
    }
  });
  it("never shows a server fault's general line as a payment refusal", () => {
    const fault = refused(
      "INTERNAL_SERVER_ERROR",
      "Something couldn’t be saved or loaded. Please try again."
    );
    expect(refusalOf(fault).text).toBe(
      "That did not go through. Nothing was charged. Try again in a moment."
    );
    expect(serverSaid(fault)).toBeNull();
  });
  it("gives a link page the server's words only for refusals it words", () => {
    expect(
      serverSaid(refused("NOT_FOUND", "This booking could not be found."))
    ).toBe("This booking could not be found.");
    expect(serverSaid(refused("NOT_FOUND"))).toBe(SERVER_WORDS.NOT_FOUND.text);
    expect(serverSaid(refused("FORBIDDEN", "Not authorized"))).toBeNull();
    expect(serverSaid(new Error("offline"))).toBeNull();
  });
  it("says a lapsed /pay/ link can no longer be paid", () => {
    expect(requestCheckoutRefusal("expired")).toEqual({
      kind: "gone",
      text: "This payment link has lapsed. Nothing was charged. Ask your artist for a new link.",
    });
  });
});

describe("first deposit wins", () => {
  const someoneElse = {
    message:
      "Someone else is paying for this time right now. Ask your artist for another time.",
    data: { code: "CONFLICT" },
  };
  it("knows another client paying for the time apart from the client's own payment", () => {
    const refusal = refusalOf(someoneElse);
    expect(refusal.kind).toBe("taken");
    expect(refusalWords(refusal)).toBe(SOMEONE_PAYING_TEXT);
    expect(SOMEONE_PAYING_TEXT).toMatch(/Nothing was charged/);
    // other refusals keep the server's own words
    const busy = refusalOf({
      message: "This payment is already processing. Check Bookings for confirmation; do not pay again.",
      data: { code: "CONFLICT" },
    });
    expect(busy.kind).toBe("busy");
    expect(refusalWords(busy)).toBe(busy.text);
  });

  const plan = (status: string, meta: unknown, booked = false) => ({
    status,
    items: [{ appointmentId: booked ? 70 : null }],
    message: { metadata: meta === undefined ? null : JSON.stringify(meta) },
  });
  it("reads why a quote closed from what the server wrote on it", () => {
    expect(planClosedWhy(plan("withdrawn", { status: "taken" }))).toBe("taken");
    expect(planClosedWhy(plan("withdrawn", { status: "withdrawn" }))).toBeNull();
    expect(
      planClosedWhy(plan("refunded", { status: "refunded", refundReason: "slot_taken" }))
    ).toBe("refundTaken");
    expect(
      planClosedWhy(plan("refunded", { status: "refunded", refundReason: "plan_closed" }))
    ).toBe("refundClosed");
    // a refund after the sittings were booked is the artist's ordinary refund
    expect(
      planClosedWhy(plan("refunded", { refundReason: "slot_taken" }, true))
    ).toBeNull();
    expect(planClosedWhy(plan("pending", { status: "taken" }))).toBeNull();
    expect(planClosedWhy({ status: "refunded", message: { metadata: "{not json" } })).toBeNull();
    expect(planClosedWhy({ status: "withdrawn" })).toBeNull();
  });
});

describe("a quote whose hold ran out", () => {
  const lapsed = {
    data: { code: "CONFLICT" },
    message: "This quote has lapsed. Ask your artist to send it again.",
  };
  it("says so calmly, naming the artist, with nothing charged", () => {
    expect(refusalOf(lapsed, "Kai")).toEqual({
      kind: "gone",
      text: "This quote has lapsed. Nothing was charged. Ask Kai for new dates.",
    });
    expect(refusalOf(lapsed).text).toBe(
      "This quote has lapsed. Nothing was charged. Ask your artist for new dates."
    );
    expect(lapsedRefusal("  ")).toEqual(lapsedRefusal(null));
    expect(isLapsedRefusal(refusalOf(lapsed, "Kai"))).toBe(true);
  });
  it("is not a /pay/ link's lapse, a busy payment or a server fault", () => {
    expect(isLapsedRefusal(requestCheckoutRefusal("expired"))).toBe(false);
    expect(
      refusalOf(
        {
          data: { code: "CONFLICT" },
          message:
            "This payment is already processing. Check Bookings for confirmation; do not pay again.",
        },
        "Kai"
      ).kind
    ).toBe("busy");
    expect(
      isLapsedRefusal(
        refusalOf(
          { data: { code: "INTERNAL_SERVER_ERROR" }, message: lapsed.message },
          "Kai"
        )
      )
    ).toBe(false);
    expect(isLapsedRefusal(null)).toBe(false);
  });
  it("keeps a card check still open past the hold as busy, never lapsed", () => {
    const cardCheck = refusalOf(
      {
        data: { code: "CONFLICT" },
        message:
          "Your bank is still checking this payment. Finish the card check if it is open, then check Bookings for confirmation; do not pay again.",
      },
      "Kai"
    );
    expect(cardCheck.kind).toBe("busy");
    expect(isLapsedRefusal(cardCheck)).toBe(false);
    expect(refusalWords(cardCheck)).not.toMatch(/nothing was charged/i);
  });
});

describe("the deposit before a voucher", () => {
  const one = {
    id: 7,
    sessionIndex: 1,
    startsAt: "2026-12-30 00:00:00",
    durationMinutes: 240,
    estimateCents: 150000,
    depositCents: 37500,
  };
  const stored = (deposit: number, fee: number) => ({
    items: [{ ...one, depositCents: deposit }],
    totalEstimateCents: 150000,
    depositTotalCents: deposit,
    platformFeeCents: fee,
  });
  const before = {
    originalDepositTotalCents: 37500,
    items: [{ id: 7, originalDepositCents: 37500 }],
  };

  it("shows A$375 before and what is left after a smaller voucher", () => {
    const m = planMoney(
      stored(27500, bookingFee(27500)),
      10000,
      [{ id: 7, creditCents: 10000 }],
      before
    );
    expect(m.depositCents).toBe(37500);
    expect(m.onDepositCents).toBe(10000);
    expect(
      planDueLines(m).rows.map(r => [r.label, r.cents, !!r.minus])
    ).toEqual([
      ["Deposit, 25% of A$1,500", 37500, false],
      ["Voucher credit", 10000, true],
      ["Deposit after your voucher", 27500, false],
      ["Booking fee, 3.4% (min A$5)", bookingFee(27500), false],
      ["Total today", 27500 + bookingFee(27500), false],
    ]);
    expect(planDots(m, false)[0].note).toBe(
      "Deposit A$375.00, A$275.00 after your voucher, then A$1,125.00 + A$38.25 booking fee on the day"
    );
  });

  it("knows the deposit even when the voucher is bigger and part of it waits for the day", () => {
    const m = planMoney(stored(0, 0), 50000, null, before);
    expect(m.depositCents).toBe(37500);
    expect(m.onDepositCents).toBe(37500);
    expect(m.todayCents).toBe(0);
    expect(
      planDueLines(m).rows.map(r => [r.label, r.cents, !!r.minus])
    ).toEqual([
      ["Deposit, 25% of A$1,500", 37500, false],
      ["Voucher credit on the deposit", 37500, true],
      ["Deposit after your voucher", 0, false],
      ["Booking fee, 3.4% (min A$5)", 0, false],
      ["Total today", 0, false],
    ]);
    expect(planDots(m, false)[0].note).toBe(
      "Deposit A$375.00, covered by your voucher, then A$1,000.00 + A$34.00 booking fee on the day"
    );
    // once paid, the voucher is not all on the deposit
    expect(planPaidLines(m).rows[0]).toMatchObject({
      label: "Voucher credit, on your deposit and sitting days",
      cents: 50000,
    });
  });

  it("ignores a missing or impossible snapshot, as before", () => {
    for (const odd of [
      null,
      { originalDepositTotalCents: null },
      // more than the voucher could have taken off
      { originalDepositTotalCents: 99999 },
    ]) {
      const m = planMoney(stored(0, 0), 50000, null, odd);
      expect(m.depositCents).toBeNull();
      expect(m.onDepositCents).toBeNull();
    }
    // less than what is left to pay: cannot be the deposit before the voucher, so the old reading
    const under = planMoney(stored(27500, bookingFee(27500)), 10000, null, {
      originalDepositTotalCents: 100,
    });
    expect(under.depositCents).toBe(37500);
    expect(under.onDepositCents).toBeNull();
    // and no voucher, no split
    const plain = planMoney(stored(37500, 1275), 0, null, before);
    expect(plain.onDepositCents).toBeNull();
    expect(planDueLines(plain).rows.map(r => r.key)).toEqual([
      "amount",
      "fee",
      "total",
    ]);
  });
});

describe("book now", () => {
  const pick = {
    serviceName: "Flash",
    priceCents: 20000,
    minutes: 60,
    startsAt: "2027-03-01T23:00:00.000Z",
  };

  it("works out the deposit and booking fee by the rules the server charges with", () => {
    const plan = bookNowPlan(pick, 25);
    expect(plan.depositTotalCents).toBe(5000);
    expect(plan.platformFeeCents).toBe(
      calculateTransactionFees(5000, "free").platformFeeCents
    );
    const m = planMoney(plan);
    expect(m.todayCents).toBe(5500);
    expect(m.laterCents).toBe(15000);
    // a Pro artist's own percentage
    expect(bookNowPlan({ ...pick, priceCents: 33333 }, 40).depositTotalCents).toBe(
      13333
    );
  });

  it("says how long a held time is kept, on the artist's clock, until it ends", () => {
    const at = Date.parse("2027-03-01T00:00:00Z");
    expect(
      heldUntilText("2027-03-01T00:15:00.000Z", at, "Australia/Brisbane")
    ).toBe("Held for you until 10:15 am. Pay by then to keep this time");
    expect(heldUntilText("2027-03-01 00:15:00", at + 15 * 60000)).toBeNull();
    expect(heldUntilText(null, at)).toBeNull();
  });

  it("words each refusal so the client knows what to do, with nothing charged", () => {
    const err = (message: string, code = "CONFLICT") => ({
      message,
      data: { code },
    });
    expect(
      bookNowRefusal(err("That time has just been taken. Pick another."))
    ).toEqual({
      kind: "time",
      text: "That time has just been taken. Pick another. Nothing was charged.",
    });
    expect(
      bookNowRefusal(err("This time is no longer held. Pick another time.")).kind
    ).toBe("time");
    expect(
      bookNowRefusal(
        err("That time is outside the artist's hours. Pick another.", "BAD_REQUEST")
      ).kind
    ).toBe("time");
    expect(
      bookNowRefusal(err("Pick a time at least a day from now.", "BAD_REQUEST"))
        .kind
    ).toBe("time");
    expect(
      bookNowRefusal(
        err(
          "This artist isn't taking online bookings right now. Send a request instead.",
          "PRECONDITION_FAILED"
        )
      ).kind
    ).toBe("request");
    expect(
      bookNowRefusal(
        err("This service changed. Refresh to see the current price.")
      )
    ).toEqual({
      kind: "changed",
      text: "This service changed. Refresh to see the current price. Nothing was charged.",
    });
    expect(
      bookNowRefusal(
        err("Tattoo bookings are for people aged 18 or over.", "BAD_REQUEST")
      )
    ).toEqual({
      kind: "other",
      text: "Tattoo bookings are for people aged 18 or over.",
    });
    // a server fault is never shown in its own words
    expect(
      bookNowRefusal(err("boom", "INTERNAL_SERVER_ERROR")).text
    ).toMatch(/Nothing was charged/);
  });
});

describe("planTitle", () => {
  it("names a quote by its project and a book-now plan by its service", () => {
    expect(planTitle({ projectName: "Koi sleeve" })).toBe("Koi sleeve");
    expect(planTitle({ projectName: null })).toBe("Your tattoo");
    const message = {
      metadata: JSON.stringify({ type: "session_plan", serviceName: "Fine-line piece" }),
    };
    expect(planTitle({ projectName: null, source: "booknow", message })).toBe(
      "Fine-line piece"
    );
    // a quote never takes a name from its message, and an unreadable one says nothing
    expect(planTitle({ projectName: null, source: "quote", message })).toBe("Your tattoo");
    expect(
      planTitle({ projectName: null, source: "booknow", message: { metadata: "{" } })
    ).toBe("Your tattoo");
  });
});
