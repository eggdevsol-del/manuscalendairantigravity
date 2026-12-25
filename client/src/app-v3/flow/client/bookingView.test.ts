import { describe, expect, it } from "vitest";
import {
  balanceDue,
  bookingFee,
  bookingSteps,
  consultIdea,
  daysTo,
  depositDue,
  firstName,
  artistWord,
  gatherBookings,
  headline,
  arrivalWords,
  canCheckIn,
  checkedIn,
  inChair,
  LAPSED_SHOWN_DAYS,
  paidInFull,
  isUnconfirmed,
  planLapsed,
  planPayBy,
  statusWords,
  moveRequestFor,
  moveStage,
  moveSummary,
  startsByDay,
  paidOf,
  pickFocus,
  sittingSteps,
  waitFor,
  withdrawnWords,
  type ClientPlan,
  type ClientSitting,
} from "./bookingView";

const NOW = Date.parse("2026-12-18T00:00:00Z"); // 11 am in Melbourne
const day = (n: number, h = 0) =>
  new Date(NOW + n * 864e5 + h * 36e5).toISOString();

function sitting(p: Partial<ClientSitting> & { id: number }): ClientSitting {
  return {
    sessionPlanId: null,
    startsAt: day(5),
    endsAt: day(5, 4),
    timeZone: "Australia/Melbourne",
    status: "confirmed",
    projectName: null,
    sessionIndex: 1,
    sessionTotal: 1,
    serviceName: "Half sleeve",
    studioName: "Harbour Street Tattoo",
    artist: { id: "kai", name: "Kai Nakamura" },
    amountPaidCents: 15000,
    estimateCents: 60000,
    balanceDueCents: 45000,
    paymentRequest: null,
    pendingFormCount: 0,
    completedAt: null,
    conversationId: 102,
    ...p,
  };
}
function plan(p: Partial<ClientPlan> & { id: number }): ClientPlan {
  return {
    status: "pending",
    conversationId: 101,
    projectName: "Peonies",
    totalEstimateCents: 150000,
    depositTotalCents: 37500,
    platformFeeCents: 1275,
    paymentState: null,
    requiresDeposit: true,
    items: [
      {
        id: 1,
        sessionIndex: 1,
        startsAt: day(20),
        durationMinutes: 240,
        estimateCents: 75000,
        depositCents: 18750,
      },
      {
        id: 2,
        sessionIndex: 2,
        startsAt: day(40),
        durationMinutes: 240,
        estimateCents: 75000,
        depositCents: 18750,
      },
    ],
    artist: { id: "mia", name: "Mia Rossi" },
    ...p,
  };
}

describe("the booking fee", () => {
  it("is 3.4 % with an A$5 floor, from shared/fees", () => {
    expect(bookingFee(60000)).toBe(2040);
    expect(bookingFee(5000)).toBe(500);
    expect(bookingFee(0)).toBe(0);
  });
  it("is added to a payment request's amount, not the sitting's whole balance", () => {
    const s = sitting({
      id: 1,
      balanceDueCents: 90000,
      paymentRequest: { id: 1, amountCents: 60000, token: "t" },
    });
    expect(balanceDue(s)).toEqual({
      dueCents: 60000,
      feeCents: 2040,
      totalCents: 62040,
    });
  });
  it("takes a quote's deposit fee as the server sends it", () => {
    expect(depositDue(plan({ id: 3 }))).toEqual({
      depositCents: 37500,
      feeCents: 1275,
      totalCents: 38775,
    });
  });
});

describe("which booking is in focus", () => {
  const owing = sitting({
    id: 501,
    sessionPlanId: 302,
    paymentRequest: { id: 9, amountCents: 60000, token: "pr" },
  });
  const later = sitting({
    id: 502,
    sessionPlanId: 302,
    sessionIndex: 2,
    sessionTotal: 2,
    startsAt: day(30),
    endsAt: day(30, 5),
  });
  const healed = sitting({
    id: 503,
    artist: { id: "lena", name: "Lena Ortiz" },
    conversationId: 103,
    status: "completed",
    startsAt: day(-9),
    endsAt: day(-9, 3),
    completedAt: day(-9, 3),
    balanceDueCents: 0,
    amountPaidCents: 60000,
  });
  const quote = plan({ id: 301 });
  const request = {
    id: 71,
    artistName: "Noor Haddad",
    description: "A moth",
    status: "new",
    conversationId: 104,
  };

  it("puts a sitting that owes money first, then a quote, then healing, then a request", () => {
    const list = gatherBookings(
      { sittings: [healed, later, owing], plans: [quote], requests: [request] },
      NOW
    );
    const { focus, others } = pickFocus(list, NOW);
    expect(focus?.key).toBe("plan:302");
    expect(focus?.stage).toBe("owing");
    expect(focus?.sittings.map(s => s.id)).toEqual([501, 502]);
    expect(others.map(o => o.stage)).toEqual(["quote", "healing", "request"]);
  });
  it("shows the booking named in the address when it exists", () => {
    const list = gatherBookings(
      { sittings: [healed, owing], plans: [quote] },
      NOW
    );
    expect(pickFocus(list, NOW, "session:503").focus?.artistName).toBe(
      "Lena Ortiz"
    );
    expect(pickFocus(list, NOW, "plan:999").focus?.key).toBe("plan:302");
  });
  it("chooses the soonest sitting over a later one with another artist", () => {
    const a = sitting({
      id: 1,
      startsAt: day(9),
      endsAt: day(9, 2),
      balanceDueCents: 0,
    });
    const b = sitting({
      id: 2,
      artist: { id: "x", name: "Other" },
      startsAt: day(3),
      endsAt: day(3, 2),
      balanceDueCents: 0,
    });
    expect(
      pickFocus(gatherBookings({ sittings: [a, b], plans: [] }, NOW), NOW).focus
        ?.artistName
    ).toBe("Other");
  });
  it("leaves out cancelled bookings and an accepted plan with no deposit owed", () => {
    const gone = sitting({ id: 7, status: "cancelled" });
    const accepted = plan({
      id: 8,
      status: "accepted",
      requiresDeposit: false,
    });
    expect(
      pickFocus(
        gatherBookings({ sittings: [gone], plans: [accepted] }, NOW),
        NOW
      ).focus
    ).toBeNull();
  });
  it("says a deposit is being confirmed and never asks for it again", () => {
    const list = gatherBookings(
      {
        sittings: [],
        plans: [
          plan({ id: 5, paymentState: "succeeded", requiresDeposit: false }),
        ],
      },
      NOW
    );
    const b = pickFocus(list, NOW).focus!;
    expect(b.stage).toBe("confirming");
    expect(headline(b, NOW).figure).toBe("Confirming");
    expect(headline(b, NOW).sentence).toMatch(/do not pay again/);
  });
});

describe("a time booked with Book now", () => {
  const held = (metadata: string | null) =>
    plan({
      id: 9,
      projectName: null,
      source: "booknow",
      holdUntil: day(0, 0.25),
      message: { metadata },
    });
  it("is named by the service booked and said to be held, not called a quote", () => {
    const b = gatherBookings(
      {
        sittings: [],
        plans: [held(JSON.stringify({ type: "session_plan", source: "booknow", serviceName: "Fine-line piece" }))],
      },
      NOW
    )[0];
    expect(b.title).toBe("Fine-line piece");
    expect(statusWords(b)).toBe("Held while you pay the deposit");
    expect(headline(b, NOW).sentence).toBe("You picked this time. Pay the deposit to book it.");
    expect(headline(b, NOW).sentence).not.toMatch(/quoted/);
    expect(bookingSteps(b)).toEqual({
      labels: ["Pick a service", "Pick a time", "Pay the deposit", "Date held"],
      current: 2,
    });
  });
  it("falls back to its own words when the proposal names nothing", () => {
    const b = gatherBookings({ sittings: [], plans: [held("not json")] }, NOW)[0];
    expect(b.title).toBe("Your booking");
    const quote = gatherBookings({ sittings: [], plans: [plan({ id: 3 })] }, NOW)[0];
    expect(statusWords(quote)).toBe("Quote waiting for its deposit");
  });
});

describe("the words", () => {
  it("counts days on the sitting's calendar", () => {
    expect(daysTo(day(1), NOW, "Australia/Melbourne")).toBe(1);
    expect(
      daysTo(new Date(NOW + 6 * 36e5).toISOString(), NOW, "Australia/Melbourne")
    ).toBe(0);
  });
  it("puts the quote's total today in the figure", () => {
    const b = gatherBookings(
      { sittings: [], plans: [plan({ id: 301 })] },
      NOW
    )[0];
    expect(headline(b, NOW).figure).toEqual({ cents: 38775 });
    expect(bookingSteps(b)).toEqual({
      labels: ["Send your idea", "Mia quotes", "Pay the deposit", "Date held"],
      current: 2,
    });
    expect(paidOf(b)).toEqual({ paidCents: 0, totalCents: 150000 });
  });
  it("tracks a held plan sitting by sitting", () => {
    const s1 = sitting({
      id: 1,
      sessionPlanId: 9,
      status: "completed",
      startsAt: day(-3),
      endsAt: day(-3, 4),
      balanceDueCents: 0,
      sessionTotal: 2,
    });
    const s2 = sitting({
      id: 2,
      sessionPlanId: 9,
      sessionIndex: 2,
      sessionTotal: 2,
    });
    const b = gatherBookings({ sittings: [s1, s2], plans: [] }, NOW)[0];
    expect(b.stage).toBe("booked");
    expect(sittingSteps(b, NOW)).toMatchObject({
      labels: ["Sitting 1", "Sitting 2"],
      subs: ["Done", expect.any(String)],
      current: 1,
    });
    expect(headline(b, NOW).figure).toBe("5 days");
  });
  it("uses the artist's aftercare day for a healing tattoo", () => {
    const s = sitting({
      id: 1,
      status: "completed",
      startsAt: day(-9),
      endsAt: day(-9, 3),
      completedAt: day(-9, 3),
      balanceDueCents: 0,
    });
    const b = gatherBookings({ sittings: [s], plans: [] }, NOW)[0];
    expect(
      headline(b, NOW, { day: 10, totalDays: 42, isHealed: false }).figure
    ).toBe("Day 10");
    expect(
      headline(b, NOW, { day: 43, totalDays: 42, isHealed: true }).figure
    ).toBe("Healed");
  });
});

describe("a request, whichever way it was sent", () => {
  const read = (from: Partial<Parameters<typeof gatherBookings>[0]>) => {
    const [b] = gatherBookings({ sittings: [], plans: [], ...from }, NOW);
    return { ...headline(b, NOW), status: statusWords(b, NOW) };
  };
  it("tells every client the same: the artist is reading it and will quote", () => {
    const sent = read({
      requests: [
        {
          id: 1,
          artistName: "Noor Haddad",
          description: "A moth",
          status: "new",
          conversationId: 104,
        },
      ],
    });
    const consult = read({
      consults: [
        {
          id: 2,
          artistName: "Noor Haddad",
          subject: "Booking request from Sam Carter",
          conversationId: 104,
        },
      ],
    });
    expect(consult).toEqual(sent);
    expect(sent.status).toBe("Request sent");
    expect(sent.sentence).toMatch(/is reading your idea.*reply with a quote/);
  });
  it("does not read the form's own subject back as the client's idea", () => {
    expect(
      consultIdea({ subject: "Booking request from Sam Carter" })
    ).toBeNull();
    expect(consultIdea({ subject: "A koi" })).toBe("A koi");
  });
});

describe("the earlier-time list", () => {
  it("finds a live entry for the conversation, never an offer that has run out", () => {
    const e = {
      id: 1,
      conversationId: 102,
      note: "",
      status: "offered",
      startsAt: null,
      durationMinutes: null,
      estimateCents: null,
      depositCents: null,
      expiresAt: null,
      sessionPlanId: null,
      planStatus: null,
      expired: true,
    };
    expect(waitFor([e], 102)).toBeNull();
    expect(waitFor([{ ...e, expired: false }], 102)?.id).toBe(1);
    expect(waitFor([{ ...e, status: "waiting" }], 101)).toBeNull();
  });
});

describe("a date the server has not confirmed", () => {
  // appointments.bookProject and appointments.create make sittings "pending", pending_deposit
  const unconfirmed = sitting({
    id: 601,
    status: "pending",
    paymentStatus: "pending_deposit",
    depositPaidCents: 0,
    amountPaidCents: 0,
    balanceDueCents: 60000,
  });
  it("is never told as held or paid", () => {
    const b = gatherBookings({ sittings: [unconfirmed], plans: [] }, NOW)[0];
    expect(b.stage).toBe("unconfirmed");
    const h = headline(b, NOW);
    expect(h.figure).toBe("5 days");
    expect(h.sentence).toMatch(/^Waiting for Kai to confirm this date/);
    expect(h.sentence).not.toMatch(/held and|everything is paid|Nothing more/);
    expect(bookingSteps(b).current).toBe(2);
    expect(sittingSteps(b, NOW)).toBeNull();
  });
  it("ranks with quotes, ahead of a confirmed sitting", () => {
    const held = sitting({
      id: 602,
      artist: { id: "x", name: "Other Artist" },
      conversationId: 109,
      startsAt: day(2),
      endsAt: day(2, 2),
    });
    const list = gatherBookings(
      { sittings: [held, unconfirmed], plans: [] },
      NOW
    );
    expect(pickFocus(list, NOW).focus?.stage).toBe("unconfirmed");
  });
  it("is held once the deposit is recorded or the artist confirms", () => {
    for (const s of [
      { ...unconfirmed, status: "confirmed" },
      { ...unconfirmed, depositPaidCents: 15000 },
    ]) {
      const b = gatherBookings({ sittings: [s], plans: [] }, NOW)[0];
      expect(b.stage).toBe("booked");
    }
  });
});

describe("a returning client's new request", () => {
  const finished = sitting({
    id: 503,
    artist: { id: "lena", name: "Lena Ortiz" },
    conversationId: 103,
    status: "completed",
    startsAt: day(-9),
    endsAt: day(-9, 3),
    completedAt: day(-9, 3),
    balanceDueCents: 0,
    amountPaidCents: 60000,
  });
  const lead = {
    id: 81,
    artistName: "Lena Ortiz",
    description: "A second piece",
    status: "new",
    conversationId: 103,
  };
  it("stays on My booking though the same conversation has a finished booking", () => {
    const list = gatherBookings(
      { sittings: [finished], plans: [], requests: [lead] },
      NOW
    );
    expect(list.map(b => b.key)).toContain("request:81");
    const { focus, others } = pickFocus(list, NOW);
    expect(focus?.key).toBe("session:503");
    expect(others.map(b => b.key)).toEqual(["request:81"]);
  });
  it("is shown as the server sends it: the server leaves out a request its quote answers", () => {
    // appointments.getClientBookings drops a request once a quote or a sitting answers it, so a
    // request that still arrives here is a booking of its own and is never hidden a second time
    const quote = plan({ id: 310, conversationId: 103 });
    const list = gatherBookings(
      {
        sittings: [finished],
        plans: [quote],
        requests: [{ ...lead, status: "new" }],
      },
      NOW
    );
    expect(list.map(b => b.key)).toEqual([
      "session:503",
      "plan:310",
      "request:81",
    ]);
  });
});

describe("a deposit that could not be checked", () => {
  it("does not say the bank has it", () => {
    const b = gatherBookings(
      {
        sittings: [],
        plans: [
          plan({ id: 6, paymentState: "unverified", requiresDeposit: false }),
        ],
      },
      NOW
    )[0];
    expect(b.stage).toBe("confirming");
    const h = headline(b, NOW);
    expect(h.sentence).toMatch(/could not check this payment/);
    expect(h.sentence).toMatch(/do not pay again/);
  });
});

describe("an artist with no name", () => {
  it('is never cut to "Your"', () => {
    expect(firstName("Your artist")).toBe("Your artist");
    expect(artistWord(null)).toBe("your artist");
    expect(artistWord("Your artist")).toBe("your artist");
    expect(artistWord("Mia Rossi")).toBe("Mia");
    const b = gatherBookings(
      {
        sittings: [],
        plans: [plan({ id: 7, artist: { id: "a", name: null } })],
      },
      NOW
    )[0];
    expect(headline(b, NOW).sentence).toMatch(/^Your artist has quoted\./);
    expect(bookingSteps(b).labels[1]).toBe("Your artist quotes");
  });
});

describe("asking to move", () => {
  const free = (p: Record<string, unknown> = {}) => ({
    timeZone: "Australia/Melbourne",
    canAsk: true,
    reason: null,
    noticeHours: 72,
    starts: [day(8, 2), day(6), day(6, 2)],
    ...p,
  });
  const request = (p: Record<string, unknown> = {}) => ({
    id: 32,
    appointmentId: 7,
    initiator: "client" as const,
    startsAt: day(6, 2),
    expiresAt: day(1),
    ...p,
  });

  it("groups the free starts by day on the artist's clock, in time order", () => {
    expect(startsByDay(free().starts, "Australia/Melbourne")).toEqual([
      {
        key: "2026-12-24",
        label: "Thu 24 Dec",
        times: [
          { iso: day(6), label: "11:00 am" },
          { iso: day(6, 2), label: "1:00 pm" },
        ],
      },
      {
        key: "2026-12-26",
        label: "Sat 26 Dec",
        times: [{ iso: day(8, 2), label: "1:00 pm" }],
      },
    ]);
    // 11 pm UTC is the next morning in Melbourne
    expect(
      startsByDay(["2026-12-23T23:00:00.000Z"], "Australia/Melbourne")[0].key
    ).toBe("2026-12-24");
  });

  it("finds the live request on the sitting", () => {
    expect(moveRequestFor([request()], 7, NOW)?.id).toBe(32);
    expect(moveRequestFor([request()], 8, NOW)).toBeNull();
    expect(moveRequestFor([request({ expiresAt: day(-1) })], 7, NOW)).toBe(
      null
    );
    expect(moveRequestFor(undefined, 7, NOW)).toBeNull();
  });

  it("says where the move is up to", () => {
    const s = sitting({ id: 7 });
    expect(
      moveStage({ sitting: s, requests: [request()], free: null, now: NOW })
    ).toEqual({ kind: "asked", request: request() });
    expect(
      moveStage({
        sitting: s,
        requests: [request({ initiator: "artist" })],
        free: free(),
        now: NOW,
      }).kind
    ).toBe("proposed");
    expect(
      moveStage({ sitting: s, requests: [], free: undefined, now: NOW })
    ).toEqual({ kind: "loading" });
    expect(
      moveStage({
        sitting: s,
        requests: [],
        free: free({ canAsk: false, reason: "Too close", starts: [] }),
        now: NOW,
      })
    ).toEqual({ kind: "closed", reason: "Too close" });
    expect(
      moveStage({
        sitting: s,
        requests: [],
        free: free({ starts: [] }),
        now: NOW,
      })
    ).toEqual({ kind: "full" });
    const open = moveStage({
      sitting: s,
      requests: [],
      free: free(),
      now: NOW,
    });
    expect(open.kind === "open" && open.days.map(d => d.label)).toEqual([
      "Thu 24 Dec",
      "Sat 26 Dec",
    ]);
  });

  it("lists the free starts on the sitting's own clock, as its current time is shown", () => {
    // the artist has moved to Perth since; the sitting is still said in Melbourne time
    const s = sitting({ id: 7 });
    const open = moveStage({
      sitting: s,
      requests: [],
      free: free({ timeZone: "Australia/Perth" }),
      now: NOW,
    });
    expect(open.kind === "open" && open.days[0].times[0].label).toBe(
      "11:00 am"
    );
  });

  it("does not offer a move for a sitting not confirmed yet", () => {
    const s = sitting({
      id: 7,
      status: "pending",
      paymentStatus: "pending_deposit",
      depositPaidCents: 0,
    });
    const stage = moveStage({
      sitting: s,
      requests: [],
      free: free(),
      now: NOW,
    });
    expect(stage.kind).toBe("closed");
  });

  it("sums it up in one line", () => {
    expect(
      moveSummary(
        { kind: "asked", request: request() },
        "Kai Nakamura",
        "Australia/Melbourne"
      )
    ).toBe("Asked for Thu 24 Dec, 1:00 pm, waiting for Kai");
    expect(
      moveSummary(
        { kind: "proposed", request: request({ initiator: "artist" }) },
        "Kai Nakamura",
        "Australia/Melbourne"
      )
    ).toBe("Kai proposed Thu 24 Dec, 1:00 pm");
    expect(moveSummary({ kind: "loading" }, "Your artist")).toBe(
      "Ask your artist for another time"
    );
  });
});

describe("withdrawnWords", () => {
  const at = "2026-12-24T03:00:00.000Z";
  it("reads the server's answer, not the button that was tapped", () => {
    expect(
      withdrawnWords("withdrawn", "Kai Moana", at, "Australia/Brisbane")
    ).toBe("Request withdrawn. Your sitting stays as it is");
    expect(
      withdrawnWords("accepted", "Kai Moana", at, "Australia/Brisbane")
    ).toBe("Kai had already agreed. Your sitting is now Thu 24 Dec, 1:00 pm");
    for (const status of ["declined", "expired", undefined])
      expect(
        withdrawnWords(status, "Kai Moana", at, "Australia/Brisbane")
      ).toBe("This request had already closed. Your sitting stays as it is");
  });
});

describe("the deposit state", () => {
  it("is read from the payment state the server records", () => {
    const base = sitting({
      id: 1,
      status: "pending",
      depositPaidCents: 0,
      amountPaidCents: 0,
    });
    expect(isUnconfirmed({ ...base, paymentStatus: "pending_deposit" })).toBe(
      true
    );
    expect(isUnconfirmed({ ...base, paymentStatus: "deposit_paid" })).toBe(
      false
    );
    expect(isUnconfirmed({ ...base, paymentStatus: "fully_paid" })).toBe(false);
    // a row written before every confirm path set the state still counts its recorded deposit
    expect(
      isUnconfirmed({
        ...base,
        paymentStatus: "pending_deposit",
        depositPaidCents: 15000,
      })
    ).toBe(false);
  });
});

describe("in the chair", () => {
  // 11 am in Melbourne: the sitting started at 10:04 am and runs until 2 pm
  const chair = sitting({
    id: 701,
    startsAt: day(0, -1),
    endsAt: day(0, 3),
    arrived: true,
    startedAt: new Date(NOW - 56 * 6e4).toISOString(),
    arrivedAt: new Date(NOW - 56 * 6e4).toISOString(),
  });

  it("is the stage once the client is checked in, until the sitting is done", () => {
    const b = gatherBookings({ sittings: [chair], plans: [] }, NOW)[0];
    expect(b.stage).toBe("chair");
    expect(b.sitting?.id).toBe(701);
    const h = headline(b, NOW);
    expect(h.figure).toBe("In the chair");
    expect(h.caption).toBe("since 10:04 am");
    expect(h.sentence).toMatch(/under way/);
    expect(statusWords(b)).toBe("In the chair");
    expect(bookingSteps(b).current).toBe(3);
    expect(arrivalWords(chair)).toBe("In the chair since 10:04 am");
    expect(canCheckIn(chair, NOW)).toBe(false);
  });

  it("goes by the server's arrived: an Undo after the first minutes keeps the start time, not the check-in", () => {
    // the artist tapped Arrived at 10:04 and Undo at 10:20: clientArrived is 0, actualStartTime stays
    const undone = { ...chair, arrived: false };
    expect(checkedIn(undone)).toBe(false);
    expect(inChair(undone, NOW)).toBe(false);
    expect(arrivalWords(undone)).toBeNull();
    // so the client can check themselves in when they really arrive
    expect(canCheckIn(undone, NOW)).toBe(true);
    const b = gatherBookings({ sittings: [undone], plans: [] }, NOW)[0];
    expect(b.stage).not.toBe("chair");
    expect(inChair({ ...chair, arrived: true, startedAt: null }, NOW)).toBe(
      true
    );
  });

  it("falls back to the start time for a row sent without arrived", () => {
    const older = { ...chair, arrived: undefined };
    expect(checkedIn(older)).toBe(true);
    expect(inChair(older, NOW)).toBe(true);
    expect(checkedIn({ ...older, startedAt: null, arrivedAt: null })).toBe(
      false
    );
  });

  it("says everything is paid only when the price is covered", () => {
    const paid = {
      ...chair,
      amountPaidCents: 60000,
      estimateCents: 60000,
      balanceDueCents: 0,
    };
    const b = (s: ClientSitting) =>
      gatherBookings({ sittings: [s], plans: [] }, NOW)[0];
    expect(paidInFull(paid)).toBe(true);
    expect(headline(b(paid), NOW).sentence).toBe(
      "Your sitting is under way and everything is paid."
    );
    // priced on the day: nothing in cents yet, so nothing is called paid though no balance is stored
    const unpriced = {
      ...chair,
      amountPaidCents: 15000,
      estimateCents: 0,
      balanceDueCents: 0,
      paymentStatus: "deposit_paid",
    };
    expect(paidInFull(unpriced)).toBe(false);
    expect(headline(b(unpriced), NOW).sentence).toBe(
      "Your sitting is under way."
    );
    // a balance stored too low still has a state that says the deposit only
    const tooLow = {
      ...chair,
      balanceDueCents: 0,
      paymentStatus: "deposit_paid",
    };
    expect(headline(b(tooLow), NOW).sentence).toBe(
      "Your sitting is under way."
    );
    expect(paidInFull({ ...unpriced, paymentStatus: "fully_paid" })).toBe(true);
  });

  it("ends once the sitting is done, and is never a sitting not booked", () => {
    expect(inChair({ ...chair, completedAt: day(0) }, NOW)).toBe(false);
    expect(inChair({ ...chair, status: "completed" }, NOW)).toBe(false);
    expect(inChair({ ...chair, status: "pending" }, NOW)).toBe(false);
    const done = gatherBookings(
      {
        sittings: [
          {
            ...chair,
            status: "completed",
            completedAt: day(0),
            balanceDueCents: 0,
          },
        ],
        plans: [],
      },
      NOW
    )[0];
    expect(done.stage).toBe("healing");
  });

  it("does not stay in the chair days later when nobody marked it done", () => {
    const old = { ...chair, startsAt: day(-3), endsAt: day(-3, 4) };
    expect(inChair(old, NOW)).toBe(false);
  });

  it("asks for an open balance first, and comes before other bookings", () => {
    const owing = {
      ...chair,
      paymentRequest: { id: 3, amountCents: 45000, token: "t" },
    };
    expect(gatherBookings({ sittings: [owing], plans: [] }, NOW)[0].stage).toBe(
      "owing"
    );
    const quote = plan({ id: 320 });
    const { focus } = pickFocus(
      gatherBookings({ sittings: [chair], plans: [quote] }, NOW),
      NOW
    );
    expect(focus?.stage).toBe("chair");
  });
});

describe("a quote that holds its dates", () => {
  const held = plan({
    id: 330,
    items: [
      {
        id: 1,
        sessionIndex: 1,
        startsAt: day(20),
        durationMinutes: 240,
        estimateCents: 75000,
        depositCents: 18750,
      },
    ],
    // Sat 19 Dec, 9:00 am in Perth (1:00 am UTC)
    expiresAt: "2026-12-19T01:00:00Z",
  });

  it("says pay by when, on the artist's clock", () => {
    expect(planPayBy(held, NOW, "Australia/Perth")).toBe(
      "Pay by Sat 19 Dec, 9:00 am"
    );
    const b = gatherBookings(
      { sittings: [], plans: [held], zones: { mia: "Australia/Perth" } },
      NOW
    )[0];
    expect(b.stage).toBe("quote");
    expect(b.timeZone).toBe("Australia/Perth");
    expect(headline(b, NOW).sentence).toMatch(/by Sat 19 Dec, 9:00 am\.$/);
  });

  it("lapses once its hold runs out, before the server closes it", () => {
    const later = Date.parse("2026-12-19T01:00:00Z");
    expect(planPayBy(held, later, "Australia/Perth")).toBeNull();
    expect(planLapsed(held, later)).toBe(true);
    const b = gatherBookings(
      { sittings: [], plans: [held], zones: { mia: "Australia/Perth" } },
      later
    )[0];
    expect(b.stage).toBe("lapsed");
    expect(b.key).toBe("plan:330");
    const h = headline(b, later);
    expect(h.figure).toBe("Lapsed");
    expect(h.caption).toBe("the quote's dates were let go Sat 19 Dec, 9:00 am");
    expect(h.sentence).toMatch(/Ask Mia for new dates\.$/);
    expect(statusWords(b)).toBe("Quote lapsed");
    expect(bookingSteps(b).current).toBe(1);
  });

  it("is lapsed when the server says so", () => {
    const closed = {
      ...held,
      status: "lapsed",
      requiresDeposit: false,
      lapsed: true,
      lapsedAt: "2026-12-17T23:00:00Z",
    };
    const b = gatherBookings({ sittings: [], plans: [closed] }, NOW)[0];
    expect(b.stage).toBe("lapsed");
  });

  it("is never lapsed while its payment is on its way, or once its deposit is recorded", () => {
    const later = Date.parse("2026-12-20T00:00:00Z");
    const paying = {
      ...held,
      paymentState: "processing",
      requiresDeposit: false,
    };
    expect(planLapsed(paying, later)).toBe(false);
    expect(
      gatherBookings({ sittings: [], plans: [paying] }, later)[0].stage
    ).toBe("confirming");
    expect(
      planLapsed(
        { ...held, depositRecorded: true, requiresDeposit: false },
        later
      )
    ).toBe(false);
    expect(planLapsed({ ...held, expiresAt: null }, later)).toBe(false);
  });

  it("gives way to a newer quote or a live booking in the same conversation", () => {
    const closed = { ...held, status: "lapsed", requiresDeposit: false };
    const newer = plan({ id: 331, conversationId: held.conversationId });
    expect(
      gatherBookings({ sittings: [], plans: [closed, newer] }, NOW).map(
        b => b.key
      )
    ).toEqual(["plan:331"]);
    const booked = sitting({ id: 9, conversationId: held.conversationId! });
    expect(
      gatherBookings({ sittings: [booked], plans: [closed] }, NOW).map(
        b => b.key
      )
    ).toEqual(["session:9"]);
  });

  it("gives way to a newer quote that is waiting, paid or lapsed, not one withdrawn or declined", () => {
    const closed = {
      ...held,
      status: "lapsed",
      requiresDeposit: false,
      lapsedAt: "2026-12-17T23:00:00Z",
    };
    const keys = (plans: ClientPlan[]) =>
      gatherBookings({ sittings: [], plans }, NOW).map(b => b.key);
    for (const status of ["withdrawn", "declined", "refunded"])
      expect(
        keys([
          closed,
          plan({
            id: 331,
            conversationId: held.conversationId,
            status,
            requiresDeposit: false,
          }),
        ])
      ).toEqual(["plan:330"]);
    expect(
      keys([
        closed,
        plan({
          id: 331,
          conversationId: held.conversationId,
          status: "lapsed",
          requiresDeposit: false,
          lapsedAt: "2026-12-17T23:30:00Z",
        }),
      ])
    ).toEqual(["plan:331"]);
  });

  it("is shown for two weeks after it lapsed, as on the artist's board", () => {
    const closed = {
      ...held,
      status: "lapsed",
      requiresDeposit: false,
      lapsedAt: "2026-12-17T23:00:00Z",
    };
    const at = Date.parse("2026-12-17T23:00:00Z");
    const shown = (now: number) =>
      gatherBookings({ sittings: [], plans: [closed] }, now).length;
    expect(shown(at + LAPSED_SHOWN_DAYS * 864e5)).toBe(1);
    expect(shown(at + LAPSED_SHOWN_DAYS * 864e5 + 1)).toBe(0);
    // with no lapsedAt yet, the end of its hold is when it lapsed
    const ranOut = { ...closed, lapsedAt: null };
    const end = Date.parse(held.expiresAt!);
    expect(
      gatherBookings(
        { sittings: [], plans: [ranOut] },
        end + LAPSED_SHOWN_DAYS * 864e5 + 1
      )
    ).toEqual([]);
  });

  it("does not come back once a sitting booked after it is done", () => {
    // lapsed in March; booked directly (no quote) in April; finished in May
    const closed = {
      ...held,
      status: "lapsed",
      requiresDeposit: false,
      lapsedAt: "2026-12-10T00:00:00Z",
    };
    const direct = sitting({
      id: 12,
      conversationId: held.conversationId!,
      startsAt: day(-2),
      endsAt: day(-2, 4),
      status: "completed",
      completedAt: day(-2, 4),
      balanceDueCents: 0,
    });
    const list = gatherBookings({ sittings: [direct], plans: [closed] }, NOW);
    expect(list.map(b => b.stage)).toEqual(["healing"]);
    // nor once a later quote's sitting is there, whenever it starts
    const ofLater = sitting({
      id: 13,
      conversationId: held.conversationId!,
      sessionPlanId: 340,
      startsAt: day(-9),
      endsAt: day(-9, 4),
      status: "completed",
      completedAt: day(-9, 4),
      balanceDueCents: 0,
    });
    expect(
      gatherBookings({ sittings: [ofLater], plans: [closed] }, NOW).map(
        b => b.key
      )
    ).toEqual(["plan:340"]);
    // a cancelled sitting changes nothing
    expect(
      gatherBookings(
        {
          sittings: [{ ...direct, status: "cancelled", completedAt: null }],
          plans: [closed],
        },
        NOW
      ).some(b => b.stage === "lapsed")
    ).toBe(true);
  });

  it("stands for the request it answered, but not a request sent after it", () => {
    const closed = {
      ...held,
      status: "lapsed",
      requiresDeposit: false,
      lapsedAt: "2026-12-17T23:00:00Z",
      createdAt: "2026-12-10T00:00:00Z",
    };
    const request = {
      id: 71,
      artistId: "mia",
      artistName: "Mia Rossi",
      description: "Peonies",
      status: "proposal_sent",
      conversationId: held.conversationId,
      createdAt: "2026-12-09T00:00:00Z",
    };
    expect(
      gatherBookings(
        { sittings: [], plans: [closed], requests: [request] },
        NOW
      ).map(b => b.key)
    ).toEqual(["plan:330"]);
    const fresh = { ...request, id: 72, createdAt: "2026-12-17T23:30:00Z" };
    expect(
      gatherBookings({ sittings: [], plans: [closed], requests: [fresh] }, NOW)
        .map(b => b.key)
        .sort()
    ).toEqual(["plan:330", "request:72"]);
    // once the lapsed quote is no longer shown, the request is shown again
    expect(
      gatherBookings(
        { sittings: [], plans: [closed], requests: [request] },
        Date.parse("2027-01-10T00:00:00Z")
      ).map(b => b.key)
    ).toEqual(["request:71"]);
  });

  it("ranks below what is to pay or to come", () => {
    const closed = { ...held, status: "lapsed", requiresDeposit: false };
    const next = sitting({ id: 10, balanceDueCents: 0 });
    const { focus, others } = pickFocus(
      gatherBookings({ sittings: [next], plans: [closed] }, NOW),
      NOW
    );
    expect(focus?.key).toBe("session:10");
    expect(others.map(b => b.stage)).toEqual(["lapsed"]);
  });
});
