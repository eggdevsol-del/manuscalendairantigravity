import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedPractice, startPractice, type PracticeState } from "./practice";
import {
  mutatePracticeControl,
  queryPracticeControl,
} from "./practiceControls";
import { PAYMENT_TIERS } from "./fees";

/** Monday 14 December 2026, 7 am in Brisbane; the seeded sitting is today, 9 am to 5 pm. */
const MONDAY = new Date("2026-12-13T21:00:00Z");
/** An hour in Brisbane on a December day, as an ISO instant. */
const at = (date: number, hour = 9) =>
  new Date(Date.UTC(2026, 11, date, hour - 10)).toISOString();
const query = (s: PracticeState, path: string, input: unknown = {}): any =>
  queryPracticeControl(s, path, input);
const mutate = (s: PracticeState, path: string, input: unknown) =>
  mutatePracticeControl(s, path, input);
const calendar = (s: PracticeState): any[] =>
  query(s, "appointments.getArtistCalendar", { artistId: "practice-artist" });
const sitting = (s: PracticeState, id: number) =>
  query(s, "projects.summary", { conversationId: 1 }).sessions.find(
    (a: any) => a.id === id
  );
const quote = (s: PracticeState, startsAt: string, extra: object = {}) =>
  mutate(s, "sessionPlans.create", {
    conversationId: 1,
    serviceName: "Half-day tattoo",
    sessions: [
      {
        sessionIndex: 1,
        startsAt,
        durationMinutes: 240,
        estimateCents: 60000,
        depositCents: 15000,
      },
    ],
    ...extra,
  });
const outcome = (s: PracticeState, name: string) =>
  mutate(s, "practice.clientOutcome", { outcome: name }).state;
const earnings = (s: PracticeState, period = "7d") =>
  query(s, "payouts.earningsBreakdown", {
    period,
    timeZone: "Australia/Brisbane",
  });
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (e: any) {
    return e;
  }
  throw new Error("Expected a refusal");
};

beforeEach(() => {
  vi.useFakeTimers({ now: MONDAY, toFake: ["Date"] });
});
afterEach(() => vi.useRealTimers());

describe("a practice quote beside a booked sitting", () => {
  it("leaves today's paid sitting and the takings alone, and books only once its deposit is paid", () => {
    const seed = seedPractice();
    const before = calendar(seed);
    const taken = earnings(seed);
    expect(taken.grossCents).toBe(25000);

    const sent = quote(seed, at(17)).state;
    expect(calendar(sent)).toHaveLength(1);
    expect(calendar(sent)[0]).toMatchObject({
      id: 1,
      status: "confirmed",
      startsAt: before[0].startsAt,
      estimateCents: 100000,
      paidCents: 25000,
    });
    expect(earnings(sent)).toMatchObject({ grossCents: 25000 });
    expect(query(sent, "sessionPlans.getById", { sessionPlanId: 1 })).toEqual(
      expect.objectContaining({
        status: "pending",
        totalEstimateCents: 60000,
        depositTotalCents: 15000,
      })
    );
    expect(
      query(sent, "sessionPlans.artistBoard").items.map(
        (i: any) => i.planDepositTotalCents
      )
    ).toEqual([15000]);

    const booked = outcome(sent, "deposit");
    expect(calendar(booked)).toMatchObject([
      { id: 1, paidCents: 25000, remainingCents: 75000 },
      {
        id: 2,
        startsAt: at(17),
        durationMinutes: 240,
        estimateCents: 60000,
        paidCents: 15000,
        remainingCents: 45000,
        status: "confirmed",
      },
    ]);
    expect(earnings(booked)).toMatchObject({
      grossCents: 40000,
      transactionCount: 2,
    });
    expect(
      query(booked, "sessionPlans.getById", { sessionPlanId: 1 }).status
    ).toBe("accepted");
  });

  it("keeps the sitting when the quote is declined or withdrawn, and never declines a paid sitting", () => {
    const sent = quote(seedPractice(), at(17)).state;
    for (const [path, input] of [
      ["sessionPlans.decline", { sessionPlanId: 1 }],
      ["sessionPlans.withdraw", { sessionPlanId: 1 }],
    ] as const) {
      const after = mutate(sent, path, input).state;
      expect(calendar(after), path).toMatchObject([
        { id: 1, status: "confirmed", paidCents: 25000 },
      ]);
      expect(earnings(after).grossCents, path).toBe(25000);
      expect(() => outcome(after, "deposit"), path).toThrow("Send a quote first.");
      // the next quote starts afresh and can be booked
      const next = outcome(quote(after, at(18)).state, "deposit");
      expect(
        calendar(next).map(a => a.startsAt),
        path
      ).toEqual([expect.any(String), at(18)]);
    }
    const booked = outcome(sent, "deposit");
    expect(
      refusal(() =>
        mutate(booked, "sessionPlans.decline", { sessionPlanId: 1 })
      ).message
    ).toBe("This quote is no longer pending.");
    expect(
      refusal(() =>
        mutate(seedPractice(), "messages.declineProposal", { messageId: 2 })
      ).message
    ).toBe("This quote is no longer pending.");
  });

  it("books a second and a third quote beside the first, each with its own money and status", () => {
    let s = outcome(quote(seedPractice(), at(17)).state, "deposit");
    const second = quote(s, at(18));
    expect(second.data.sessionPlanId).toBe(2);
    s = outcome(second.state, "deposit");
    s = quote(s, at(21)).state;
    expect(calendar(s)).toHaveLength(3);
    const plans = query(s, "sessionPlans.getByConversation");
    expect(plans.map((p: any) => [p.id, p.status])).toEqual([
      [3, "pending"],
      [2, "accepted"],
      [1, "accepted"],
    ]);
    // finishing today's sitting finishes only today's sitting
    vi.setSystemTime(new Date(at(14, 16)));
    s = mutate(s, "dashboard.requestPayment", {
      appointmentId: 1,
      amountCents: 75000,
      completeSession: true,
    }).state;
    s = outcome(s, "balance");
    expect(calendar(s).map(a => [a.id, a.status, a.remainingCents])).toEqual([
      [1, "completed", 0],
      [2, "confirmed", 45000],
      [3, "confirmed", 45000],
    ]);
  });

  it("refuses a quote over a time already booked, in the server's words", () => {
    const e = refusal(() => quote(seedPractice(), at(14, 13)));
    expect(e.error?.data?.code ?? e.code).toBe("CONFLICT");
    expect(e.message).toBe("This time is already booked.");
  });
});

describe("moving a practice sitting", () => {
  it("moves to the exact time chosen, not back to 9:00", () => {
    const moved = mutate(seedPractice(), "appointments.reschedule", {
      appointmentId: 1,
      newStartTime: at(17, 11),
      newEndTime: at(17, 19),
      confirmedOutsideHours: [`${at(17, 11)}/${at(17, 19)}`],
    });
    expect(moved.data).toEqual({
      success: true,
      requiresApproval: false,
      depositForfeited: false,
    });
    expect(sitting(moved.state, 1)).toMatchObject({
      startsAt: at(17, 11),
      endsAt: at(17, 19),
    });
    expect(moved.state.messages.at(-1)?.text).toContain("11:00 am");
  });

  it("really moves after an hour was added, keeping the longer sitting", () => {
    let s = mutate(seedPractice(), "appointments.update", {
      id: 1,
      endTime: at(14, 18),
    }).state;
    s = mutate(s, "appointments.reschedule", {
      appointmentId: 1,
      newStartTime: at(17, 8),
      newEndTime: at(17, 17),
      confirmedOutsideHours: [`${at(17, 8)}/${at(17, 17)}`],
    }).state;
    expect(sitting(s, 1)).toMatchObject({
      startsAt: at(17, 8),
      endsAt: at(17, 17),
      durationMinutes: 540,
    });
    expect(s.booking.dates).toEqual(["2026-12-17"]);
  });

  it("moves the chosen sitting while a quote waits, and leaves the quote's dates", () => {
    const s = mutate(
      quote(seedPractice(), at(17)).state,
      "appointments.reschedule",
      { appointmentId: 1, newStartTime: at(16), newEndTime: at(16, 17) }
    ).state;
    expect(calendar(s).map(a => a.startsAt)).toEqual([at(16)]);
    expect(
      query(s, "sessionPlans.getById", { sessionPlanId: 1 }).items[0].startsAt
    ).toBe(at(17));
  });

  it("names both real times on the proposal card, and the approval moves to the new one", () => {
    const s = startPractice(seedPractice(), "promo-reschedule");
    const january = new Date(Date.UTC(2027, 0, 5, 1)).toISOString(); // 11 am
    const end = new Date(Date.UTC(2027, 0, 5, 9)).toISOString();
    const input = {
      appointmentId: 1,
      newStartTime: january,
      newEndTime: end,
      confirmedOutsideHours: [`${january}/${end}`],
    };
    const first = mutate(s, "appointments.reschedule", input);
    expect(first.data).toMatchObject({
      success: false,
      requiresApproval: true,
      terms: { newStart: january },
    });
    // nothing is proposed until it is sent
    expect(query(first.state, "reschedules.list")).toEqual([]);
    const sent = mutate(first.state, "appointments.reschedule", {
      ...input,
      requestApproval: true,
    });
    expect(sent.data).toEqual({
      success: true,
      requiresApproval: true,
      depositForfeited: false,
      requestId: 1,
    });
    expect(query(sent.state, "reschedules.get", { id: 1 })).toMatchObject({
      status: "pending",
      terms: {
        oldStart: at(14),
        oldEnd: at(14, 17),
        newStart: january,
        newEnd: end,
        timeZone: "Australia/Brisbane",
        sessionIndex: 1,
        oldEstimateCents: 80000,
        estimateCents: 100000,
        paidCents: 20000,
        remainingCents: 80000,
        removedDiscountCents: 20000,
      },
    });
    const approved = outcome(sent.state, "approve");
    expect(sitting(approved, 1)).toMatchObject({
      startsAt: january,
      endsAt: end,
      estimateCents: 100000,
      paidCents: 20000,
    });
    expect(query(approved, "reschedules.get", { id: 1 }).status).toBe(
      "accepted"
    );
    const declined = outcome(sent.state, "decline");
    const kept = sitting(declined, 1);
    expect(Date.parse(kept.startsAt)).toBe(Date.parse(at(14)));
    expect(kept.estimateCents).toBe(80000);
  });
});

describe("asking for a practice balance", () => {
  const finish = {
    appointmentId: 1,
    amountCents: 75000,
    completeSession: true,
  };
  it("names the request it sent, and refuses a second while it is open", () => {
    vi.setSystemTime(new Date(at(14, 16)));
    const done = mutate(seedPractice(), "dashboard.requestPayment", finish);
    expect(done.data).toEqual({
      success: true,
      requestId: 1,
      token: "practice",
      paymentUrl: "https://www.tattoi.app/pay/practice",
      reached: { conversation: true, email: false, alert: false },
    });
    expect(sitting(done.state, 1).pendingRequest).toMatchObject({
      id: 1,
      amountCents: 75000,
    });
    const again = refusal(() =>
      mutate(done.state, "dashboard.requestPayment", {
        ...finish,
        completeSession: false,
      })
    );
    expect(again.error?.data?.code ?? again.code).toBe("CONFLICT");
    expect(again.message).toBe(
      "A payment request is already pending for this session"
    );
    // finishing again hands back the open link instead of sending another
    expect(
      mutate(done.state, "dashboard.requestPayment", finish).data.requestId
    ).toBe(1);
  });

  it("answers with no request only when nothing is left to pay", () => {
    vi.setSystemTime(new Date(at(14, 16)));
    const paid = mutate(seedPractice(), "dashboard.recordManualPayment", {
      appointmentId: 1,
      amountCents: 75000,
      paymentMethod: "cash",
    }).state;
    expect(mutate(paid, "dashboard.requestPayment", finish).data).toEqual({
      success: true,
      requestId: null,
      token: null,
      paymentUrl: null,
    });
  });

  it("refuses finishing early and asking for more than is left", () => {
    expect(
      refusal(() => mutate(seedPractice(), "dashboard.requestPayment", finish))
        .message
    ).toBe("Only a started, confirmed sitting can be finished.");
    expect(
      refusal(() =>
        mutate(seedPractice(), "dashboard.requestPayment", {
          appointmentId: 1,
          amountCents: 75001,
        })
      ).message
    ).toBe(
      "The sitting balance has changed. Refresh before requesting payment."
    );
  });

  it("lets a link lapse after 48 hours, then sends a new one", () => {
    const sent = mutate(seedPractice(), "dashboard.requestPayment", {
      appointmentId: 1,
      amountCents: 75000,
    }).state;
    vi.setSystemTime(new Date(MONDAY.getTime() + 49 * 3600000));
    expect(sitting(sent, 1)).toMatchObject({
      pendingRequest: null,
      lapsedRequest: { id: 1, amountCents: 75000 },
    });
    expect(
      mutate(sent, "dashboard.requestPayment", {
        appointmentId: 1,
        amountCents: 75000,
      }).data.requestId
    ).toBe(2);
  });
});

describe("changing a practice price", () => {
  it("saves the new total for that sitting only", () => {
    const booked = outcome(quote(seedPractice(), at(17)).state, "deposit");
    const s = mutate(booked, "appointments.update", {
      id: 1,
      price: 900,
    }).state;
    expect(sitting(s, 1)).toMatchObject({
      estimateCents: 90000,
      paidCents: 25000,
      remainingCents: 65000,
    });
    expect(sitting(s, 2).estimateCents).toBe(60000);
    expect(calendar(s)[0].price).toBe(900);
  });
  it("refuses a total under what is already paid", () => {
    expect(
      refusal(() =>
        mutate(seedPractice(), "appointments.update", { id: 1, price: 249 })
      ).message
    ).toContain("cannot be less than the payment already received");
  });
});

describe("practice money", () => {
  const cash = (s: PracticeState) =>
    mutate(s, "dashboard.recordManualPayment", {
      appointmentId: 1,
      amountCents: 20000,
      paymentMethod: "cash",
    }).state;
  it("leaves cash out of earnings, fees and payouts", () => {
    const seed = seedPractice();
    const before = earnings(seed);
    const s = cash(seed);
    expect(sitting(s, 1).paidCents).toBe(45000);
    expect(earnings(s)).toEqual(before);
    expect(query(s, "payouts.nextPayout").pendingAmountCents).toBe(
      query(seed, "payouts.nextPayout").pendingAmountCents
    );
  });

  it("records a balance as its own payment beside the deposit", () => {
    vi.setSystemTime(new Date(at(14, 16)));
    let s = mutate(seedPractice(), "dashboard.requestPayment", {
      appointmentId: 1,
      amountCents: 75000,
      completeSession: true,
    }).state;
    s = outcome(s, "balance");
    const rows = query(s, "payouts.ledgerHistory").entries;
    expect(
      rows
        .map((r: any) => [r.type, r.amountCents, r.bookingId, r.paymentMethod])
        .sort()
    ).toEqual([
      ["balance", 75000, 1, "card"],
      ["deposit", 25000, 1, "card"],
    ]);
    expect(
      query(s, "projects.summary").history.map((r: any) => [
        r.type,
        r.amountCents,
      ])
    ).toEqual([
      ["deposit", 25000],
      ["balance", 75000],
    ]);
    const week = earnings(s);
    expect(week).toMatchObject({ grossCents: 100000, transactionCount: 2 });
    expect(week.netCents).toBe(week.grossCents - week.artistFeeCents);
    expect(week.daily.reduce((n: number, d: any) => n + d.netCents, 0)).toBe(
      week.netCents
    );
  });

  it("shows nothing available until a bank is connected", () => {
    const none = query(seedPractice(), "payouts.nextPayout");
    expect(none).toMatchObject({
      connected: false,
      nextPayoutAmountCents: null,
    });
    expect(none).not.toHaveProperty("availableAmountCents");
    expect(
      query(seedPractice(), "artistSettings.getPayoutSchedule")
    ).toBeNull();
    let s = mutate(seedPractice(), "artistSettings.connectStripe", {}).state;
    s = mutate(s, "artistSettings.submitStripeOnboarding", {}).state;
    expect(query(s, "payouts.nextPayout")).toMatchObject({
      connected: true,
      availableAmountCents: earnings(s).netCents,
    });
  });
});

describe("the rest of the practice money, sitting by sitting", () => {
  it("books an offered waitlist time beside today's sitting", () => {
    expect(
      refusal(() => mutate(seedPractice(), "waitlist.accept", { id: 1 }))
        .message
    ).toBeTruthy();
    const offered = mutate(seedPractice(), "waitlist.offer", {
      id: 1,
      startsAt: at(17),
      durationMinutes: 240,
      estimateCents: 60000,
      depositCents: 15000,
      expiresInHours: 24,
    }).state;
    const s = mutate(offered, "waitlist.accept", { id: 1 }).state;
    expect(calendar(s)).toMatchObject([
      { id: 1, paidCents: 25000, estimateCents: 100000 },
      { id: 2, paidCents: 15000, estimateCents: 60000, durationMinutes: 240 },
    ]);
    expect(earnings(s).grossCents).toBe(40000);
  });

  it("refunds a quote's deposit from its own sitting only", () => {
    const booked = outcome(quote(seedPractice(), at(17)).state, "deposit");
    const deposit = query(booked, "payouts.ledgerHistory").entries.find(
      (e: any) => e.bookingIds.includes(2)
    );
    const preview = query(booked, "payouts.refundPreview", {
      ledgerId: deposit.id,
    });
    const s = mutate(booked, "payouts.refundTransaction", {
      ledgerId: deposit.id,
      expectedAmountCents: preview.amountCents,
      reason: "Client moved away",
    }).state;
    expect(calendar(s).map(a => a.paidCents)).toEqual([25000, 0]);
    expect(earnings(s)).toMatchObject({
      grossCents: 40000,
      refundsCents: 15000,
    });
  });

  it("asks for the first sitting's own balance from Messages, and adds the week up from its sittings", () => {
    const booked = outcome(quote(seedPractice(), at(17)).state, "deposit");
    const s = mutate(booked, "messages.requestBalance", {}).state;
    expect(sitting(s, 1).pendingRequest.amountCents).toBe(75000);
    expect(sitting(s, 2).pendingRequest).toBeNull();
    expect(sitting(s, 1).planFeeCents).toBe(500);
    expect(
      query(s, "dashboard.getUpcomingWeek", {
        timeZone: "Australia/Brisbane",
      })
    ).toMatchObject({ estimateCents: 160000, remainingCents: 120000 });
  });
});

describe("practice plan prices", () => {
  it("reads Pro and Studio from the shared price list, each on its own", () => {
    expect(query(seedPractice(), "billing.artistOffer")).toEqual({
      amountCents: PAYMENT_TIERS.pro.subscriptionPriceCents,
      currency: "aud",
    });
    expect(query(seedPractice(), "billing.studioOffer")).toEqual({
      amountCents: PAYMENT_TIERS.top.subscriptionPriceCents,
      currency: "aud",
      interval: "month",
      intervalCount: 1,
    });
    expect(query(seedPractice(), "billing.studioOffer").amountCents).toBe(
      49900
    );
  });
});

describe("the Sitting tutorial's own time", () => {
  it.each([0.5, 7, 13, 18, 23.5])(
    "can be arrived and finished at hour %s in Brisbane",
    hour => {
      vi.setSystemTime(new Date(at(14, hour)));
      const now = Date.now();
      const row = sitting(startPractice(seedPractice(), "session"), 1);
      expect(Date.parse(row.startsAt)).toBeLessThanOrEqual(now);
      expect(Date.parse(row.endsAt)).toBeGreaterThan(now + 3600000);
    }
  );
});
