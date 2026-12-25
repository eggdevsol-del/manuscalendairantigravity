import { describe, expect, it } from "vitest";
import { calculateTransactionFees } from "@shared/fees";
import {
  adjustRange,
  balanceMoney,
  bookedRing,
  canArrive,
  chairNumbers,
  chairRing,
  fmtDuration,
  liveRequest,
  miniDays,
  moveNeeds,
  needsTally,
  needsYou,
  nowCards,
  nowPhase,
  pickNow,
  quoteCards,
  readCalendar,
  receivedThisWeek,
  requestCards,
  sittingHref,
  toCollect,
  toSitting,
  whoNext,
  type HomeSitting,
} from "./homeData";
import { fmtAgo, fmtDayTime } from "./zoneTime";
import * as scheduling from "../scheduling";

// The samples are written on the device's clock, so the artist's zone is the device's here.
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
// Tuesday 15 December 2026
const at = (h: number, m = 0, d = 15) => new Date(2026, 11, d, h, m).getTime();
const iso = (h: number, m = 0, d = 15) => new Date(at(h, m, d)).toISOString();
const row = (o: Record<string, unknown> = {}) => ({
  id: 1,
  timeZone: ZONE,
  conversationId: 11,
  clientId: "hana",
  clientName: "Hana Sato",
  serviceName: "Half sleeve",
  sessionIndex: 2,
  sessionTotal: 4,
  startTime: iso(10),
  endTime: iso(14),
  status: "confirmed",
  clientArrived: 0,
  totalExpectedAmountCents: 80000,
  totalPaidAmountCents: 20000,
  remainingBalanceCents: 60000,
  ...o,
});
const hana = (o: Record<string, unknown> = {}) => toSitting(row(o));
const kenji = (o: Record<string, unknown> = {}) =>
  toSitting(
    row({
      id: 2,
      conversationId: 12,
      clientId: "kenji",
      clientName: "Kenji Mori",
      serviceName: "Flash piece",
      sessionIndex: 1,
      sessionTotal: 1,
      startTime: iso(15),
      endTime: iso(17),
      totalExpectedAmountCents: 40000,
      totalPaidAmountCents: 10000,
      remainingBalanceCents: 30000,
      ...o,
    })
  );
const week = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].map(
  day => ({ day, enabled: true, start: "09:00", end: "17:00" })
);

describe("reading the calendar", () => {
  it("reads a row's times and money the way the server does, and keeps blocked time apart", () => {
    const { sittings, busy } = readCalendar([
      row({ id: 2, startTime: iso(15), endTime: iso(17) }),
      row(),
      { id: -4, title: "Busy", startTime: iso(12), endTime: iso(13) },
    ]);
    expect(sittings.map(s => s.id)).toEqual([1, 2]);
    expect(sittings[0]).toMatchObject({
      first: "Hana",
      service: "Half sleeve",
      minutes: 240,
      remainingCents: 60000,
      arrived: false,
    });
    expect(busy).toEqual([{ start: at(12), end: at(13) }]);
  });

  it("opens the sitting's own page, or the calendar for a sitting with no conversation", () => {
    expect(sittingHref(hana(), ZONE)).toBe("/projects/11?session=1");
    expect(sittingHref(hana({ conversationId: null }), ZONE)).toBe(
      "/calendar?date=2026-12-15T12:00&appointment=1"
    );
  });
});

describe("the big figure", () => {
  const list = [hana(), kenji()];
  it("counts down inside ninety minutes and names the day's balance", () => {
    expect(whoNext(list, at(8, 40), ZONE)).toMatchObject({
      kind: "soon",
      figure: "1 h 20 m",
      caption: "until Hana, 10:00 am to 2:00 pm. A$900 to collect today",
    });
  });
  it("names who is next when they are further off", () => {
    expect(whoNext(list, at(7), ZONE)).toMatchObject({
      kind: "later",
      figure: "Hana at 10:00",
    });
  });
  it("says who is due once their time has come", () => {
    expect(whoNext(list, at(10, 5), ZONE)).toMatchObject({
      kind: "due",
      figure: "Hana is due",
      caption: "Booked for 10:00 am. A$900 to collect today",
    });
  });
  it("shows the time left once someone is in the chair, and when it is up", () => {
    const chair = [hana({ clientArrived: 1 }), kenji()];
    expect(whoNext(chair, at(11, 30), ZONE)).toMatchObject({
      kind: "chair",
      figure: "2 h 30 m left",
      caption: "Hana, sitting 2 of 4. A$600 to collect",
    });
    expect(whoNext(chair, at(14, 10), ZONE).figure).toBe("Time is up");
  });
  it("looks past today when the day is done or empty", () => {
    const tomorrow = hana({
      startTime: iso(10, 0, 16),
      endTime: iso(14, 0, 16),
    });
    expect(whoNext([tomorrow], at(9), ZONE)).toMatchObject({
      kind: "free",
      figure: "Free until tomorrow",
      caption: "Next is Hana, Tomorrow 10:00 am. Nothing to collect today",
    });
    expect(whoNext([], at(9), ZONE)).toMatchObject({
      figure: "Nothing booked",
      caption: "Nothing to collect today",
    });
    // the day's only sitting is finished and nothing comes after it: done, not "Nothing booked"
    const finished = hana({ status: "completed", clientArrived: 1 });
    expect(whoNext([finished], at(15), ZONE)).toMatchObject({
      kind: "free",
      figure: "Done for today",
      caption: "A$600 to collect today",
    });
  });
});

describe("rings", () => {
  it("measures the booked chair time against today's working hours, and what is done inside it", () => {
    const before = chairRing([hana(), kenji()], week, at(8), ZONE);
    expect(before).toMatchObject({
      bookedMinutes: 360,
      wholeMinutes: 480,
      progress: 0.75,
      done: 0,
      label: "6 of 8 h",
    });
    const during = chairRing(
      [hana({ clientArrived: 1 }), kenji()],
      week,
      at(11, 30),
      ZONE
    );
    expect(during.doneMinutes).toBe(90);
    expect(during.done).toBeCloseTo(90 / 480);
    const after = chairRing(
      [hana({ status: "completed", clientArrived: 1 }), kenji()],
      week,
      at(14, 30),
      ZONE
    );
    expect(after.doneMinutes).toBe(240);
  });
  it("uses the booked time as the whole on a day off, and says so when nothing is booked", () => {
    expect(chairRing([hana()], [], at(8), ZONE)).toMatchObject({
      progress: 1,
      label: "4 of 4 h",
    });
    expect(chairRing([], [], at(8), ZONE).label).toBe("Day off");
    expect(chairRing([], week, at(8), ZONE).label).toBe("Nothing booked");
  });
  it("fills the booked ring by how much of the next eight weeks' working time is taken", () => {
    const ring = bookedRing([hana(), kenji()], week, "pro", at(8), ZONE);
    // 40 working days of 8 hours; 6 hours booked
    expect(ring.progress).toBeCloseTo(360 / (40 * 480));
    expect(ring).toMatchObject({ cents: 90000, label: "A$900" });
    expect(bookedRing([hana()], week, "free", at(8), ZONE).cents).toBe(
      calculateTransactionFees(60000, "free").artistPayoutCents
    );
  });
});

describe("the Now card", () => {
  it("knows each phase of a sitting's day", () => {
    expect(nowPhase(hana(), at(8))).toBe("today");
    expect(nowPhase(hana(), at(10, 1))).toBe("due");
    expect(nowPhase(hana({ clientArrived: 1 }), at(10, 1))).toBe("chair");
    expect(nowPhase(hana({ status: "completed" }), at(15))).toBe("owing");
    expect(
      nowPhase(hana({ status: "completed", remainingBalanceCents: 0 }), at(15))
    ).toBe("paid");
    expect(nowPhase(hana(), at(9, 0, 16))).toBe("missed");
    expect(nowPhase(hana(), at(9, 0, 14))).toBe("ahead");
  });

  it("picks the chair first, then a finished sitting that owes, then whoever is next", () => {
    expect(pickNow([hana(), kenji()], at(8), ZONE)?.id).toBe(1);
    expect(
      pickNow([hana(), kenji({ clientArrived: 1 })], at(15, 5), ZONE)?.id
    ).toBe(2);
    expect(
      pickNow([hana({ status: "completed" }), kenji()], at(14, 30), ZONE)?.id
    ).toBe(1);
    expect(pickNow([], at(8), ZONE)).toBeNull();
  });

  it("shows whoever is next beside a finished sitting, and shrinks a paid one to a line", () => {
    const owing = nowCards(
      [hana({ status: "completed" }), kenji()],
      at(14, 30),
      ZONE
    );
    expect(owing.cards.map(s => s.id)).toEqual([1, 2]);
    expect(owing.paidLine).toBeNull();
    const paid = nowCards(
      [
        hana({
          status: "completed",
          remainingBalanceCents: 0,
          actualEndTime: iso(14),
        }),
        kenji(),
      ],
      at(14, 10),
      ZONE
    );
    expect(paid.paidLine?.id).toBe(1);
    expect(paid.cards.map(s => s.id)).toEqual([2]);
    expect(nowCards([hana()], at(8), ZONE).cards.map(s => s.id)).toEqual([1]);
  });

  it("gives the next client a card while the chair overruns into their arrival window", () => {
    const chair = hana({ clientArrived: 1 });
    // Kenji is due at 3:00 pm: no card for him until 2:45 pm
    expect(
      nowCards([chair, kenji()], at(14, 30), ZONE).cards.map(s => s.id)
    ).toEqual([1]);
    const overrun = nowCards([chair, kenji()], at(14, 50), ZONE);
    expect(overrun.cards.map(s => s.id)).toEqual([1, 2]);
    expect(overrun.paidLine).toBeNull();
    expect(
      nowCards([chair, kenji()], at(15, 20), ZONE).cards.map(s => s.id)
    ).toEqual([1, 2]);
  });

  it("opens the arrival 15 minutes before the start", () => {
    expect(canArrive(hana(), at(9, 44))).toBe(false);
    expect(canArrive(hana(), at(9, 45))).toBe(true);
    expect(canArrive(hana({ clientArrived: 1 }), at(10))).toBe(false);
  });

  it("reads the chair's progress from the booked time and the arrival", () => {
    const s = hana({ clientArrived: 1, actualStartTime: iso(10, 2) });
    expect(chairNumbers(s, at(11, 30), ZONE)).toMatchObject({
      progress: 0.375,
      inText: "1 h 28 m in the chair",
      leftText: "Ends 2:00 pm",
      over: false,
    });
    expect(chairNumbers(s, at(14, 20), ZONE)).toMatchObject({
      leftText: "20 m over",
      over: true,
    });
  });

  it("takes a balance's fees from the shared rules", () => {
    const fees = calculateTransactionFees(60000, "free");
    expect(balanceMoney(60000, "free")).toEqual({
      clientPaysCents: fees.clientTotalCents,
      artistGetsCents: fees.artistPayoutCents,
    });
    expect(balanceMoney(60000, "free")).toEqual({
      clientPaysCents: 62040,
      artistGetsCents: 58800,
    });
    expect(balanceMoney(0, "pro")).toEqual({
      clientPaysCents: 0,
      artistGetsCents: 0,
    });
  });

  it("never lets the total be adjusted below what has been paid", () => {
    expect(adjustRange(hana())).toEqual({
      step: 5000,
      min: 20000,
      max: 200000,
      value: 80000,
    });
    expect(adjustRange(hana({ totalPaidAmountCents: 22000 })).min).toBe(25000);
  });
});

describe("needs you", () => {
  const none = new Map<number, number>();
  it("lists a client half an hour late, for a day", () => {
    expect(needsYou([hana()], none, at(10, 20), ZONE)).toEqual([]);
    const late = needsYou([hana()], none, at(10, 31), ZONE);
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({
      kind: "late",
      title: "Hana has not arrived",
      detail: "Booked for 10:00 am",
    });
    expect(needsYou([hana({ clientArrived: 1 })], none, at(11), ZONE)).toEqual(
      []
    );
    expect(needsYou([hana()], none, at(11, 0, 16), ZONE)).toEqual([]);
  });
  it("lists a finished sitting still owing twenty hours on", () => {
    const done = hana({ status: "completed", actualEndTime: iso(14) });
    expect(needsYou([done], none, at(20), ZONE)).toEqual([]);
    expect(needsYou([done], none, at(11, 0, 16), ZONE)[0]).toMatchObject({
      kind: "unpaid",
      title: "Hana still owes A$600.00",
      detail: "Half sleeve, Yesterday",
      short: "Hana owes A$600",
    });
  });
  it("lists unsigned forms only for sittings that were checked, inside 48 hours", () => {
    const list = [hana(), kenji()];
    expect(needsYou(list, new Map([[2, 1]]), at(8), ZONE)).toMatchObject([
      {
        kind: "forms",
        title: "Kenji has not signed the forms",
        detail: "Flash piece, Today 3:00 pm",
        short: "Kenji’s forms",
      },
    ]);
    expect(needsYou(list, new Map([[2, 0]]), at(8), ZONE)).toEqual([]);
    expect(needsYou(list, new Map([[2, 1]]), at(8, 0, 12), ZONE)).toEqual([]);
  });
  it("adds up what finished sittings still owe", () => {
    const owed = toCollect([
      hana({ status: "completed" }),
      kenji({ status: "completed" }),
      kenji({ id: 3 }),
    ]);
    expect(owed).toMatchObject({ cents: 90000, from: "from 2 clients" });
    expect(toCollect([hana({ status: "completed" })]).from).toBe("from Hana");
  });
});

describe("the calendar miniature", () => {
  it("lays out three days on shared hours with the open stretches of two hours or more", () => {
    const { days, lo, hi } = miniDays(
      [hana(), kenji()],
      [],
      week,
      at(8, 40),
      ZONE
    );
    expect([lo, hi]).toEqual([540, 1020]);
    expect(days.map(d => d.key)).toEqual([
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
    ]);
    // today: 9:00 to 10:00 is passing and short, 2:00 to 3:00 is short; nothing of two hours
    expect(days[0]).toMatchObject({
      isToday: true,
      open: true,
      cents: 120000,
      free: [],
      freeMinutes: 120,
      words: "2 sittings, A$1,200, 2 h free",
    });
    expect(days[1]).toMatchObject({
      free: [{ startMin: 540, minutes: 480 }],
      words: "nothing booked, 8 h free",
    });
  });
  it("names a closed day and takes blocked time out of what is free", () => {
    const friday = at(8, 0, 18);
    const { days } = miniDays(
      [],
      [{ start: at(12, 0, 18), end: at(13, 0, 18) }],
      week,
      friday,
      ZONE
    );
    expect(days[0].free).toEqual([
      { startMin: 540, minutes: 180 },
      { startMin: 780, minutes: 240 },
    ]);
    expect(days[1]).toMatchObject({
      open: false,
      closed: "Day off",
      words: "day off",
    });
  });
});

describe("Home's hours on the artist's clock", () => {
  it("reads the day, its hours and its free time in the artist's zone, not the device's", () => {
    const zone = "Pacific/Auckland";
    // 8:00 am on Tuesday 15 December in Auckland, whatever the device's zone
    const now = scheduling.instantAt("2026-12-15", 480, zone);
    const { days, lo } = miniDays([], [], week, now, zone);
    expect(days[0]).toMatchObject({ key: "2026-12-15", open: true });
    expect(days[0].day).toBe(scheduling.instantAt("2026-12-15", 0, zone));
    expect(days[0].free).toEqual([{ startMin: 540, minutes: 480 }]);
    expect(lo).toBe(540);
    expect(chairRing([], week, now, zone).wholeMinutes).toBe(480);
  });
  it("keeps breaks out of free time and working time, as the server books them", () => {
    const withLunch = week.map(d => ({
      ...d,
      breaks: [{ start: "12:00", end: "13:00" }],
    }));
    const { days } = miniDays([], [], withLunch, at(8, 0, 16), ZONE);
    expect(days[0].free).toEqual([
      { startMin: 540, minutes: 180 },
      { startMin: 780, minutes: 240 },
    ]);
    expect(days[0].freeMinutes).toBe(420);
    expect(chairRing([hana()], withLunch, at(8), ZONE)).toMatchObject({
      wholeMinutes: 420,
      label: "4 of 7 h",
    });
  });
  it("starts today's free time at the next start mark Calendar would offer", () => {
    // 9:40 on a free Wednesday: the first time offered is 10:00
    const { days } = miniDays([], [], week, at(9, 40, 16), ZONE);
    expect(days[0].free).toEqual([{ startMin: 600, minutes: 420 }]);
  });
});

describe("requests and money", () => {
  it("turns new requests into postcards, newest first, in the client's own words", () => {
    const now = at(9);
    const cards = requestCards(
      [
        {
          id: 1,
          status: "new",
          clientName: "Sofia Bianchi",
          estimatedSize: "tiny",
          preferredTimeframe: "as-soon-as-possible",
          referenceImages: ["/a.jpg"],
          createdAt: new Date(now - 12 * 3600000).toISOString(),
        },
        {
          id: 2,
          status: "new",
          clientName: "Rory Vale",
          clientFirstName: "Rory",
          estimatedSize: "medium",
          preferredTimeframe: "within a month",
          referenceImages: [],
          projectDescription: "A peony",
          createdAt: new Date(now - 2 * 3600000).toISOString(),
        },
        { id: 3, status: "contacted", clientName: "Gone" },
      ],
      now,
      ZONE
    );
    expect(cards.map(c => c.id)).toEqual([2, 1]);
    expect(cards[0]).toMatchObject({
      first: "Rory",
      sub: "Medium, within a month",
      ago: "2 h ago",
      photo: null,
      idea: "A peony",
    });
    expect(cards[1]).toMatchObject({
      first: "Sofia",
      sub: "Tiny, as soon as possible",
      photo: "/a.jpg",
    });
  });
  it("adds up what was received since Monday", () => {
    expect(
      receivedThisWeek(
        [
          { date: "2026-12-13", netCents: 900 },
          { date: "2026-12-14", netCents: 100 },
          { date: "2026-12-15", netCents: 50 },
        ],
        at(9),
        ZONE
      )
    ).toBe(150);
  });
  it("writes durations, days and ages in plain words", () => {
    expect(fmtDuration(80)).toBe("1 h 20 m");
    expect(fmtDuration(240)).toBe("4 h");
    expect(fmtDayTime(at(15), at(9), ZONE)).toBe("Today 3:00 pm");
    expect(fmtDayTime(at(15, 0, 18), at(9), ZONE)).toBe("Fri 18 Dec, 3:00 pm");
    expect(fmtAgo(at(8, 59, 15) + 30000, at(9), ZONE)).toBe("Just now");
    expect(fmtAgo(at(9, 0, 12), at(9), ZONE)).toBe("3 d ago");
  });
});

// the type is part of the kit's surface: a sitting can be built by hand in other tests
const _shape: HomeSitting = hana();
void _shape;

describe("quotes waiting for a deposit", () => {
  const NOW = Date.parse("2027-03-10T02:00:00Z");
  const H = 3600000;
  const iso = (t: number) => new Date(t).toISOString();
  const row = (planId: number, over: Record<string, unknown> = {}) => ({
    planId,
    conversationId: 40 + planId,
    clientId: `c${planId}`,
    clientName: "Mia Rowe",
    sessionIndex: 1,
    startsAt: iso(NOW + 10 * 24 * H),
    durationMinutes: 180,
    createdAt: iso(NOW - 10 * H),
    expiresAt: null,
    nudgedAt: null,
    hasCheckout: false,
    status: "pending",
    lapsedAt: null,
    requoted: false,
    ...over,
  });

  it("reads each quote's phase from its hold, most pressing first, one card per quote", () => {
    const cards = quoteCards(
      [
        row(1),
        row(1, { sessionIndex: 2, startsAt: iso(NOW + 17 * 24 * H) }),
        // 48 h hold, 10 h in
        row(2, { expiresAt: iso(NOW + 38 * H) }),
        // 48 h hold, 30 h in: past half-way
        row(3, { createdAt: iso(NOW - 30 * H), expiresAt: iso(NOW + 18 * H) }),
        // run out, not yet closed by the server
        row(4, { expiresAt: iso(NOW - H) }),
        row(5, { status: "lapsed", lapsedAt: iso(NOW - 24 * H) }),
        row(6, { status: "lapsed", requoted: true }),
      ],
      NOW,
      ZONE
    );
    expect(cards.map(c => [c.planId, c.phase, c.tone])).toEqual([
      [4, "lapsed", "attention"],
      [5, "lapsed", "attention"],
      [3, "ending", "attention"],
      [2, "held", "waiting"],
      [1, "waiting", "waiting"],
      [6, "requoted", null],
    ]);
    expect(cards.find(c => c.planId === 1)!.sittings).toBe(2);
    expect(cards.find(c => c.planId === 5)!).toMatchObject({
      title: "Mia’s quote lapsed",
      detail: "The dates are free again. Send it again if they still want it",
    });
    expect(cards.find(c => c.planId === 1)!.title).toBe(
      "Mia has not paid the deposit yet"
    );
  });

  it("says when a hold ends and whether the client was reminded", () => {
    const [ending] = quoteCards(
      [row(3, { createdAt: iso(NOW - 30 * H), expiresAt: iso(NOW + 18 * H) })],
      NOW,
      ZONE
    );
    expect(ending.title).toBe(
      `Mia’s hold ends ${fmtDayTime(NOW + 18 * H, NOW, ZONE).replace(/^(Today|Tomorrow)/, d => d.toLowerCase())}`
    );
    expect(ending.detail).toBe("No deposit yet, not reminded");
    const [reminded] = quoteCards(
      [
        row(3, {
          createdAt: iso(NOW - 30 * H),
          expiresAt: iso(NOW + 18 * H),
          nudgedAt: iso(NOW - 2 * H),
        }),
      ],
      NOW,
      ZONE
    );
    expect(reminded.detail).toBe(
      `No deposit yet, reminded ${fmtAgo(NOW - 2 * H, NOW, ZONE).toLowerCase()}`
    );
    // 12 hours or less left is ending, whatever the half-way point
    const [late] = quoteCards(
      [row(7, { createdAt: iso(NOW - H), expiresAt: iso(NOW + 11 * H) })],
      NOW,
      ZONE
    );
    expect(late.phase).toBe("ending");
  });

  it("names no money, and ignores rows it cannot read", () => {
    const cards = quoteCards(
      [row(1), row(2, { startsAt: "soon" }), { planId: "x" }],
      NOW,
      ZONE
    );
    expect(cards.map(c => c.planId)).toEqual([1]);
    for (const c of cards) expect(`${c.title} ${c.detail}`).not.toMatch(/\$/);
  });
});

describe("clients asking to move", () => {
  const NOW = new Date(2027, 0, 4, 10, 0).getTime();
  const at = (d: number, h: number) =>
    new Date(2027, 0, 4 + d, h, 0).toISOString();
  const row = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    appointmentId: 40 + id,
    conversationId: 9,
    initiator: "client" as const,
    startsAt: at(9, 10),
    endsAt: at(9, 12),
    expiresAt: at(1, 9),
    oldStartsAt: at(8, 10),
    sessionIndex: 2,
    isClient: false,
    otherName: "Sam Carter",
    ...over,
  });

  it("lists each client waiting for an answer, the soonest to run out first", () => {
    const needs = moveNeeds(
      [row(1), row(2, { otherName: "Noor Haddad", expiresAt: at(0, 15) })],
      NOW,
      ZONE
    );
    expect(needs.map(n => n.title)).toEqual([
      "Noor asked to move",
      "Sam asked to move",
    ]);
    expect(needs[1]).toEqual({
      id: "move-1",
      requestId: 1,
      conversationId: 9,
      tone: "waiting",
      title: "Sam asked to move",
      detail: `From ${fmtDayTime(Date.parse(at(8, 10)), NOW, ZONE)} to ${fmtDayTime(Date.parse(at(9, 10)), NOW, ZONE)}. Answer by tomorrow 9:00 am`,
      short: "Sam asked to move",
    });
  });

  it("leaves out the artist's own proposals, a client's view and anything run out", () => {
    expect(
      moveNeeds(
        [
          row(1, { initiator: "artist" }),
          row(2, { isClient: true }),
          row(3, { expiresAt: at(0, 9) }),
        ],
        NOW,
        ZONE
      )
    ).toEqual([]);
    expect(moveNeeds(undefined, NOW, ZONE)).toEqual([]);
  });

  it("names someone without a name calmly", () => {
    const [need] = moveNeeds(
      [row(1, { otherName: null, oldStartsAt: null })],
      NOW,
      ZONE
    );
    expect(need.title).toBe("Client asked to move");
    expect(need.detail).toMatch(/^To /);
  });
});

describe("needsTally", () => {
  it("counts a client's move ask with the other needs", () => {
    expect(needsTally([], [{ short: "Sam asked to move" }])).toEqual({
      count: 1,
      summary: "Sam asked to move",
      tone: "attention",
    });
    expect(
      needsTally([{ short: "Noor is late" }], [{ short: "Sam asked to move" }])
    ).toEqual({
      count: 2,
      summary: "Noor is late, Sam asked to move",
      tone: "attention",
    });
  });

  it("is all clear only when nothing waits", () => {
    expect(needsTally([], [])).toEqual({
      count: 0,
      summary: "All clear",
      tone: undefined,
    });
    expect(needsTally([], [], true).summary).toBe(
      "No one late, nothing overdue"
    );
  });
});

describe("the balance link from the calendar row", () => {
  const link = (o: Record<string, unknown> = {}) => ({
    id: 9,
    amountCents: 60000,
    createdAt: "2026-12-15 03:00:00",
    lastSentAt: "2026-12-15 03:00:00",
    sendCount: 2,
    seenAt: null,
    expiresAt: iso(14, 0, 17),
    expired: false,
    // anything else the row carries is left behind
    token: "never-here",
    ...o,
  });

  it("is read from the row when the row carries it, and left out when it does not", () => {
    expect(hana({ pendingRequest: link() }).request).toEqual({
      id: 9,
      amountCents: 60000,
      createdAt: "2026-12-15 03:00:00",
      lastSentAt: "2026-12-15 03:00:00",
      sendCount: 2,
      seenAt: null,
      expiresAt: iso(14, 0, 17),
      expired: false,
    });
    expect(hana({ pendingRequest: null }).request).toBeNull();
    // a row from a server that does not say: the project summary is asked instead
    expect("request" in hana()).toBe(false);
  });

  it("is live only until it lapses, by the row's flag or its time", () => {
    const now = at(15);
    expect(liveRequest(hana({ pendingRequest: link() }), now)).toMatchObject({
      id: 9,
    });
    expect(
      liveRequest(hana({ pendingRequest: link({ expired: true }) }), now)
    ).toBeNull();
    expect(
      liveRequest(hana({ pendingRequest: link({ expiresAt: iso(14) }) }), now)
    ).toBeNull();
    expect(liveRequest(hana({ pendingRequest: null }), now)).toBeNull();
    expect(liveRequest(hana(), now)).toBeNull();
  });
});
