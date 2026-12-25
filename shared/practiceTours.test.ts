import { describe, it, expect, vi, afterEach } from "vitest";
import {
  PRACTICE_CHAPTERS,
  seedPractice,
  startPractice,
  type PracticeState,
} from "./practice";
import { PRACTICE_TOURS } from "./practiceTours";
import {
  CONTROL_MUTATIONS,
  PRACTICE_CLIENT,
  mutatePracticeControl,
  queryPracticeControl,
} from "./practiceControls";
describe("real app guided practice contracts", () => {
  it("covers every artist workflow with real routes and actionable steps", () => {
    for (const chapter of PRACTICE_CHAPTERS) {
      const tour = PRACTICE_TOURS[chapter.id];
      expect(tour, chapter.id).toBeDefined();
      expect(tour.route).toMatch(/^\//);
      expect(tour.steps.length).toBeGreaterThan(1);
      for (const step of tour.steps) {
        expect(step.target || step.simulation).toBeTruthy();
        if (step.target) expect(() => new RegExp(step.target!)).not.toThrow();
      }
    }
  });
  it("persists guide progress without changing bookings and resets on replay", () => {
    const seed = startPractice(seedPractice(), "enquiry");
    const result = mutatePracticeControl(seed, "practice.guideProgress", {
      chapterId: "enquiry",
      cursor: 2,
    });
    expect(result.state.booking).toEqual(seed.booking);
    expect(result.state.sandbox?.guide.cursor).toBe(2);
    expect(
      startPractice(result.state, "enquiry").sandbox?.guide
    ).toBeUndefined();
    expect(() =>
      mutatePracticeControl(seed, "practice.guideProgress", {
        chapterId: "bank",
        cursor: 2,
      })
    ).toThrow();
  });
  it("shares incoming mock references between real Messages and project records", () => {
    const seed = startPractice(seedPractice(), "enquiry");
    const result = mutatePracticeControl(seed, "practice.clientOutcome", {
      outcome: "reference",
    }).state;
    expect(
      queryPracticeControl(result, "messages.list", { conversationId: 1 }).some(
        (m: any) => m.messageType === "image"
      )
    ).toBe(true);
    expect(result.client.reference).toBe(true);
  });
});

/* ---------------------------------------------------------------- End to end, as the screens call */

/** Monday 14 December 2026, 7 am in Brisbane; the seeded sitting is today, 9 am to 5 pm. */
const MONDAY = new Date("2026-12-13T21:00:00Z");
/** 9 am in Brisbane on that December day. */
const nine = (date: number) =>
  new Date(Date.UTC(2026, 11, date - 1, 23)).toISOString();
const DAY = 86400000;

/** Every read the Flow screens of these tutorials make, answered without a live request. */
function readsEverything(state: PracticeState) {
  const now = Date.now();
  const window = {
    startDate: new Date(now - 7 * DAY),
    endDate: new Date(now + 56 * DAY),
  };
  const reads: [string, unknown][] = [
    ["auth.me", undefined],
    ["artistSettings.get", undefined],
    [
      "appointments.getArtistCalendar",
      { artistId: "practice-artist", ...window, includePending: true },
    ],
    [
      "appointments.getArtistCalendar",
      {
        artistId: "practice-artist",
        ...window,
        includeCancelledSince: new Date(now - DAY),
      },
    ],
    [
      "sessionPlans.artistBoard",
      { from: window.startDate, to: window.endDate, includeLapsed: true },
    ],
    [
      "appointments.freeSlots",
      { from: new Date(now), to: new Date(now + 14 * DAY), minutes: 480 },
    ],
    ["reschedules.list", undefined],
    ["reschedules.get", { id: 1 }],
    ["reschedules.freeStarts", { appointmentId: 1 }],
    ["projects.summary", { conversationId: 1 }],
    ["payouts.payoutHistory", { limit: 50 }],
    ["payouts.ledgerHistory", { limit: 50 }],
    ["payouts.refundPreview", { ledgerId: 1, appointmentId: 1 }],
    ["waitlist.list", undefined],
    ["waitlist.slotAudience", { hasUpcoming: false }],
    ["conversations.getClients", undefined],
    ["projects.clientWorkspace", { clientId: PRACTICE_CLIENT }],
    ["sessionPlans.getByConversation", { conversationId: 1 }],
    [
      "booking.publicOpenings",
      { slug: "practice-artist", serviceName: "Full-day tattoo" },
    ],
    ["safety.conversationStatus", { conversationId: 1 }],
    ["billing.subscriptionStatus", undefined],
    ["forms.getPendingForms", undefined],
  ];
  for (const [path, input] of reads)
    expect(() => queryPracticeControl(state, path, input), path).not.toThrow();
}

const step = (state: PracticeState, path: string, input: unknown) =>
  mutatePracticeControl(state, path, input);

describe("the words of practice", () => {
  /** Every string a tutorial shows, leaving out the names only the code reads. */
  const shown = (value: unknown, key = ""): string[] =>
    ["id", "effect", "outcome", "path", "route", "target"].includes(key)
      ? []
      : typeof value === "string"
        ? [value]
        : value && typeof value === "object"
          ? Object.entries(value).flatMap(([k, v]) =>
              shown(v, Array.isArray(value) ? key : k)
            )
          : [];
  it("says quote, as the real screens do, never proposal", () => {
    const words = shown([
      PRACTICE_CHAPTERS,
      PRACTICE_TOURS,
      seedPractice().messages,
    ]);
    expect(words.length).toBeGreaterThan(100);
    expect(words.filter(w => /proposal/i.test(w))).toEqual([]);
    expect(words.filter(w => /Alex’s consultation/i.test(w))).toEqual([]);
  });
});

describe("the Quote, Sitting, Move and Fill tutorials end to end", () => {
  afterEach(() => vi.useRealTimers());

  it("connects every tutorial's saving action to a practice twin", () => {
    for (const [id, tour] of Object.entries(PRACTICE_TOURS))
      for (const s of tour.steps)
        if (s.mutation)
          expect(
            CONTROL_MUTATIONS.some(path =>
              new RegExp(`^(?:${s.mutation})$`).test(path)
            ),
            `${id}: ${s.mutation}`
          ).toBe(true);
  });

  it("Quote: replies, picks a free time that skips today's booking, sends, and is paid", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = startPractice(seedPractice(), "enquiry");
    readsEverything(state);
    state = step(state, "messages.send", {
      conversationId: 1,
      content: "Thanks Alex. Where would you like it, and how big?",
    }).state;
    state = step(state, "practice.clientOutcome", {
      outcome: "reference",
    }).state;
    const free = queryPracticeControl(state, "appointments.freeSlots", {
      from: new Date(MONDAY.getTime()),
      to: new Date(MONDAY.getTime() + 14 * DAY),
      minutes: 480,
    });
    // today is already booked
    expect(free.slots[0].start).toBe(nine(15));
    const sent = step(state, "sessionPlans.create", {
      conversationId: 1,
      serviceName: "Full-day tattoo",
      sessions: [
        {
          sessionIndex: 1,
          startsAt: free.slots[0].start,
          durationMinutes: 480,
          estimateCents: 100000,
          depositCents: 25000,
        },
      ],
      scheduling: {
        frequency: "weekly",
        timeZone: "Australia/Brisbane",
        autoScheduled: true,
      },
      confirmedOutsideHours: [],
    });
    state = sent.state;
    expect(sent.data.sessionPlanId).toBe(1);
    readsEverything(state);
    expect(
      queryPracticeControl(state, "sessionPlans.artistBoard", {}).items
    ).toHaveLength(1);
    state = step(state, "practice.clientOutcome", { outcome: "deposit" }).state;
    readsEverything(state);
    expect(
      queryPracticeControl(state, "appointments.getArtistCalendar", {
        artistId: "practice-artist",
      })
    ).toEqual([
      // today's sitting is still there, with its deposit
      expect.objectContaining({
        id: 1,
        status: "confirmed",
        paidCents: 25000,
        remainingCents: 75000,
      }),
      expect.objectContaining({
        id: 2,
        startsAt: nine(15),
        status: "confirmed",
        paidCents: 25000,
        pendingMove: null,
        hasOpenBalance: false,
      }),
    ]);
    expect(
      queryPracticeControl(state, "sessionPlans.artistBoard", {}).items
    ).toEqual([]);
  });

  it("Sitting: forms, Arrived, Finish with the balance request, and the balance paid", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = startPractice(seedPractice(), "session");
    readsEverything(state);
    state = step(state, "practice.clientOutcome", { outcome: "forms" }).state;
    // in the chair at 9
    vi.setSystemTime(new Date(nine(14)));
    state = step(state, "appointments.update", {
      id: 1,
      clientArrived: 1,
      status: "confirmed",
    }).state;
    readsEverything(state);
    const sitting = queryPracticeControl(
      state,
      "appointments.getArtistCalendar",
      {
        artistId: "practice-artist",
      }
    )[0];
    expect(sitting).toMatchObject({
      clientArrived: 1,
      actualStartTime: nine(14),
    });
    vi.setSystemTime(new Date(Date.parse(nine(14)) + 8 * 3600000));
    state = step(state, "dashboard.requestPayment", {
      appointmentId: 1,
      amountCents: sitting.remainingCents,
      completeSession: true,
    }).state;
    readsEverything(state);
    const waiting = queryPracticeControl(
      state,
      "appointments.getArtistCalendar",
      {
        artistId: "practice-artist",
      }
    )[0];
    expect(waiting.pendingRequest).toMatchObject({
      amountCents: sitting.remainingCents,
      sendCount: 1,
    });
    // sending it again within the hour is refused with the server's code
    let refused: any;
    try {
      step(state, "dashboard.resendPaymentRequest", { appointmentId: 1 });
    } catch (error) {
      refused = error;
    }
    expect(refused.error.data.code).toBe("TOO_MANY_REQUESTS");
    state = step(state, "practice.clientOutcome", { outcome: "balance" }).state;
    readsEverything(state);
    expect(state.booking).toMatchObject({
      status: "completed",
      paid: state.booking.price,
    });
    expect(
      queryPracticeControl(state, "appointments.getArtistCalendar", {
        artistId: "practice-artist",
      })[0]
    ).toMatchObject({
      status: "completed",
      clientArrived: 1,
      remainingCents: 0,
    });
  });

  it("Move: a free time, the sitting moved; and a promotional sitting moved with Alex's approval", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = startPractice(seedPractice(), "reschedule");
    readsEverything(state);
    const free = queryPracticeControl(state, "appointments.freeSlots", {
      from: new Date(MONDAY.getTime()),
      to: new Date(MONDAY.getTime() + 14 * DAY),
      minutes: 480,
      excludeAppointmentId: 1,
    });
    // its own time today is free for its own move, once the hour's notice is allowed for
    expect(free.slots[0].start).toBe(nine(14));
    const moved = step(state, "appointments.reschedule", {
      appointmentId: 1,
      newStartTime: nine(16),
      newEndTime: new Date(Date.parse(nine(16)) + 480 * 60000).toISOString(),
      confirmedOutsideHours: [],
    });
    state = moved.state;
    expect(moved.data).toEqual({
      requiresApproval: false,
      success: true,
      depositForfeited: false,
    });
    readsEverything(state);
    const after = queryPracticeControl(
      state,
      "appointments.getArtistCalendar",
      { artistId: "practice-artist" }
    )[0];
    expect(Date.parse(after.startsAt)).toBe(Date.parse(nine(16)));
    expect(after.pendingMove).toBeNull();

    let promo = startPractice(seedPractice(), "promo-reschedule");
    const january = new Date(Date.UTC(2027, 0, 4, 23)).toISOString();
    const asked = step(promo, "appointments.reschedule", {
      appointmentId: 1,
      newStartTime: january,
    });
    expect(asked.data.requiresApproval).toBe(true);
    promo = step(promo, "appointments.reschedule", {
      appointmentId: 1,
      newStartTime: january,
      requestApproval: true,
    }).state;
    readsEverything(promo);
    // the proposal waits on the sitting, and the artist may take it back
    expect(
      queryPracticeControl(promo, "appointments.getArtistCalendar", {
        artistId: "practice-artist",
      })[0].pendingMove
    ).toMatchObject({ id: 1, initiator: "artist", startsAt: january });
    expect(queryPracticeControl(promo, "reschedules.list", undefined)).toEqual([
      expect.objectContaining({ id: 1, initiator: "artist" }),
    ]);
    const approved = step(promo, "practice.clientOutcome", {
      outcome: "approve",
    }).state;
    readsEverything(approved);
    expect(approved.booking.dates[0]).toBe("2027-01-05");
    expect(approved.booking.status).toBe("confirmed");
    const withdrawn = step(promo, "reschedules.resolve", {
      id: 1,
      action: "withdraw",
    }).state;
    expect(withdrawn.booking.status).toBe("confirmed");
    expect(withdrawn.booking.dates[0]).toBe("2026-12-14");
  });

  it("Fill: a promotion issued, taken by Alex on an open day, and a last-minute time posted", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = startPractice(seedPractice(), "calendar-fill");
    readsEverything(state);
    const saved = step(state, "offers.save", {
      rules: {
        name: "December fill",
        kind: "discount",
        valueType: "percentage",
        value: 20,
        currency: "AUD",
        eligibility: "new",
        expiresAt: null,
        sittingMonths: ["2026-12"],
        sittingFrom: null,
        sittingUntil: null,
      },
    });
    state = saved.state;
    const audience = queryPracticeControl(state, "offers.audience", {});
    state = step(state, "offers.issue", {
      id: saved.data.id,
      filters: {},
      expectedCount: audience.count,
      channels: { push: true, sms: false },
    }).state;
    state = step(state, "practice.clientOutcome", { outcome: "offer" }).state;
    const free = queryPracticeControl(state, "appointments.freeSlots", {
      from: new Date(MONDAY.getTime()),
      to: new Date(MONDAY.getTime() + 14 * DAY),
      minutes: 480,
    });
    state = step(state, "sessionPlans.create", {
      conversationId: 1,
      offerId: 1,
      serviceName: "Full-day tattoo",
      sessions: [
        {
          sessionIndex: 1,
          startsAt: free.slots[0].start,
          durationMinutes: 480,
          estimateCents: 100000,
          depositCents: 25000,
        },
      ],
      confirmedOutsideHours: [],
    }).state;
    expect(
      queryPracticeControl(state, "sessionPlans.getById", { sessionPlanId: 1 })
        .totalEstimateCents
    ).toBe(80000);
    state = step(state, "practice.clientOutcome", { outcome: "deposit" }).state;
    readsEverything(state);
    // a last-minute time to people with nothing booked: one row on the waitlist, holding its time
    const slot = step(state, "waitlist.offerSlot", {
      startsAt: nine(16),
      durationMinutes: 480,
      estimateCents: 80000,
      listEstimateCents: 100000,
      depositCents: 20000,
      expiresInHours: 24,
      audience: { hasUpcoming: false },
    });
    state = slot.state;
    readsEverything(state);
    expect(
      queryPracticeControl(state, "waitlist.list", undefined).find(
        (r: any) => r.source === "slot_offer"
      )
    ).toMatchObject({ status: "offered", slot: { discountCents: 20000 } });
    expect(
      queryPracticeControl(state, "appointments.freeSlots", {
        from: new Date(nine(16)),
        to: new Date(nine(17)),
        minutes: 480,
      }).busy
    ).toEqual([
      expect.objectContaining({
        kind: "offer",
        offerGroupId: slot.data.offerGroupId,
      }),
    ]);
    state = step(state, "waitlist.withdrawOffer", {
      offerGroupId: slot.data.offerGroupId,
    }).state;
    expect(
      queryPracticeControl(state, "waitlist.list", undefined).some(
        (r: any) => r.source === "slot_offer"
      )
    ).toBe(false);
  });
});
