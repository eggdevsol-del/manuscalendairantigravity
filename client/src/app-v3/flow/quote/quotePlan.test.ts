import { describe, expect, it } from "vitest";
import {
  calculateTransactionFees,
  resolveDepositPercentage,
} from "@shared/fees";
import { checkBusinessHours, outsideHoursKey } from "@shared/businessHours";
import {
  dayKeyOf,
  instantAt,
  minuteOfDay,
  slotFits,
  type ScheduleContext,
} from "../scheduling";
import {
  checkHandTime,
  clearOfBookings,
  leadAwaitsQuote,
  outsideHours,
  outsideHoursKeys,
  outsideSummary,
  planDates,
  planSessions,
  priceRange,
  quoteDepositPct,
  quoteMoney,
  readQuoteServices,
  refusedAsTaken,
  refusedNotice,
  serviceForRequest,
  stripDays,
  suggestStarts,
  whyLine,
  withOverrides,
} from "./quotePlan";
import { SIZES } from "../public/request";

const ZONE = "Australia/Sydney";
const MIN = 60000;

/* Tuesday and Friday 10 to 6 with a 1 to 2 break on Tuesday; Wednesday a design day; the rest off. */
const HOURS = {
  tuesday: {
    enabled: true,
    start: "10:00",
    end: "18:00",
    breaks: [{ start: "13:00", end: "14:00" }],
  },
  wednesday: { enabled: true, type: "design", start: "10:00", end: "18:00" },
  friday: { enabled: true, start: "10:00", end: "18:00" },
};
// Monday 2 March 2026, 9:00 am in Sydney
const NOW = instantAt("2026-03-02", 540, ZONE);
const at = (day: string, hh: number, mm = 0) =>
  instantAt(day, hh * 60 + mm, ZONE);
const ctx = (busy: ScheduleContext["busy"] = []): ScheduleContext => ({
  workSchedule: HOURS,
  timeZone: ZONE,
  now: NOW,
  busy,
});

describe("services", () => {
  it("reads saved services and leaves out the unnamed", () => {
    const services = readQuoteServices(
      JSON.stringify([
        { name: "Flash piece", duration: 120, price: 400, sittings: 1 },
        { name: "", duration: 60, price: 100 },
        { name: "Half sleeve", duration: 240, price: 800, sittings: 4 },
        { name: "Odd", duration: 0, price: "x", sittings: 99 },
      ])
    );
    expect(services).toEqual([
      {
        index: 0,
        name: "Flash piece",
        minutes: 120,
        priceCents: 40000,
        sittings: 1,
      },
      {
        index: 2,
        name: "Half sleeve",
        minutes: 240,
        priceCents: 80000,
        sittings: 4,
      },
      { index: 3, name: "Odd", minutes: 60, priceCents: 0, sittings: 52 },
    ]);
    expect(readQuoteServices("not json")).toEqual([]);
  });

  it("picks a likely service from the request's size and placement", () => {
    const services = readQuoteServices([
      { name: "Flash piece", duration: 120, price: 400, sittings: 1 },
      { name: "Day session", duration: 360, price: 1200, sittings: 1 },
      { name: "Half sleeve", duration: 240, price: 800, sittings: 4 },
    ]);
    const pick = (r: object) => serviceForRequest(services, r)?.name;
    expect(pick({ estimatedSize: "medium" })).toBe("Flash piece");
    expect(pick({ estimatedSize: "large" })).toBe("Day session");
    expect(pick({ estimatedSize: "extra-large" })).toBe("Half sleeve");
    expect(pick({ placement: "half-sleeve", estimatedSize: "small" })).toBe(
      "Half sleeve"
    );
    expect(pick({})).toBe("Flash piece");
    expect(serviceForRequest([], {})).toBeNull();
  });

  it("starts from the service the client chose by name, whatever its size", () => {
    const services = readQuoteServices([
      { name: "Flash piece", duration: 60, price: 200, sittings: 1 },
      { name: "Day session", duration: 360, price: 1200, sittings: 1 },
      { name: "Full Sleeve", duration: 360, price: 1500, sittings: 6 },
    ]);
    const pick = (projectDescription: string, estimatedSize = "") =>
      serviceForRequest(services, { projectDescription, estimatedSize })?.name;
    // what the public form's description says, and the same with a picked time after it in the thread
    const asked = "Koi and waves\nRequested service: Day session";
    expect(pick(asked, "Small (5-10 cm)")).toBe("Day session");
    expect(
      pick(
        `${asked}\nPreferred time: Day session, Tue 3 Mar, 10:00 am (not held)`
      )
    ).toBe("Day session");
    // the client's own words are never read as a choice, and a service since renamed goes by size
    expect(
      pick("Requested service: Day session\nor anything", "Tiny (under 5 cm)")
    ).toBe("Flash piece");
    expect(pick("Koi\nRequested service: Old name", "Full sleeve")).toBe(
      "Full Sleeve"
    );
  });

  it("knows every size the request form offers", () => {
    const services = readQuoteServices([
      { name: "Flash", duration: 60, price: 200, sittings: 1 },
      { name: "Two hours", duration: 120, price: 400, sittings: 1 },
      { name: "Full day", duration: 420, price: 1500, sittings: 1 },
      { name: "Back piece", duration: 360, price: 1500, sittings: 8 },
      { name: "Forearm project", duration: 240, price: 900, sittings: 2 },
    ]);
    const picks = SIZES.map(size => [
      size.label,
      serviceForRequest(services, { estimatedSize: size.value })?.name,
    ]);
    expect(picks).toEqual([
      ["Tiny", "Two hours"],
      ["Small", "Two hours"],
      ["Medium", "Two hours"],
      ["Large", "Full day"],
      ["Half sleeve", "Forearm project"],
      ["Full sleeve", "Back piece"],
    ]);
  });

  it("never starts a full sleeve from the first, one-hour service", () => {
    const pick = (list: object[], estimatedSize: string) =>
      serviceForRequest(readQuoteServices(list), { estimatedSize })?.name;
    const flash = { name: "Flash", duration: 60, price: 200, sittings: 1 };
    const day = { name: "Full day", duration: 420, price: 1500, sittings: 1 };
    const half = {
      name: "Half sleeve",
      duration: 300,
      price: 900,
      sittings: 3,
    };
    const sleeve = { name: "Sleeve", duration: 300, price: 900, sittings: 6 };
    expect(pick([flash, day], "Full sleeve")).toBe("Full day");
    expect(pick([flash, half, sleeve], "Full sleeve")).toBe("Sleeve");
    expect(pick([flash, sleeve, half], "Half sleeve")).toBe("Half sleeve");
    expect(pick([flash, { ...day, duration: 180 }], "Large (20-30 cm)")).toBe(
      "Full day"
    );
  });
});

describe("suggested first sittings", () => {
  it("are on working days, inside hours, clear of the break and of bookings", () => {
    const busy = [{ start: at("2026-03-03", 10), end: at("2026-03-03", 13) }];
    const { starts } = suggestStarts(ctx(busy), 180);
    expect(starts).toHaveLength(3);
    for (const s of starts) {
      expect(slotFits(ctx(busy), s, 180)).toBe(true);
      expect(
        checkBusinessHours(HOURS, ZONE, new Date(s), new Date(s + 180 * MIN))
      ).toBeNull();
    }
    // Tuesday's morning is booked and its afternoon after the break has room; then Friday
    expect(starts.map(s => dayKeyOf(s, ZONE))).toEqual([
      "2026-03-03",
      "2026-03-06",
      "2026-03-10",
    ]);
    expect(minuteOfDay(starts[0], ZONE)).toBe(14 * 60);
  });

  it("start with the day asked for, and say when it has no room", () => {
    const asked = suggestStarts(ctx(), 120, { day: "2026-03-06" });
    expect(asked.starts.slice(0, 2).map(s => minuteOfDay(s, ZONE))).toEqual([
      600, 720,
    ]);
    expect(asked.note).toBeNull();
    const closed = suggestStarts(ctx(), 120, { day: "2026-03-04" });
    expect(closed.note).toMatch(/^Nothing of 2 h fits on Wed 4 Mar/);
    expect(closed.starts.length).toBe(3);
  });

  it("can be narrowed, for an offer's dates", () => {
    const from = at("2026-03-20", 0);
    const { starts } = suggestStarts(ctx(), 120, {
      from,
      accept: s => s >= from,
    });
    expect(starts.every(s => s >= from)).toBe(true);
    expect(dayKeyOf(starts[0], ZONE)).toBe("2026-03-20");
  });
});

describe("the dates of every sitting", () => {
  it("keep a weekly rhythm when every week is free", () => {
    const plan = planDates(ctx(), at("2026-03-06", 10), 4, 240, "auto");
    expect(plan.rhythm).toBe("weekly");
    expect(plan.starts.map(s => dayKeyOf(s, ZONE))).toEqual([
      "2026-03-06",
      "2026-03-13",
      "2026-03-20",
      "2026-03-27",
    ]);
    expect(plan.sameTime).toBe(true);
    expect(plan.clashes).toEqual([]);
  });

  it("fall back to every two weeks when a week is taken", () => {
    const busy = [{ start: at("2026-03-13", 10), end: at("2026-03-13", 18) }];
    const plan = planDates(ctx(busy), at("2026-03-06", 10), 3, 240, "auto");
    expect(plan.rhythm).toBe("biweekly");
    expect(plan.starts.map(s => dayKeyOf(s, ZONE))).toEqual([
      "2026-03-06",
      "2026-03-20",
      "2026-04-03",
    ]);
  });

  it("move a taken date to the next free time on a fixed rhythm, never into the break", () => {
    const busy = [{ start: at("2026-03-13", 10), end: at("2026-03-13", 18) }];
    const plan = planDates(ctx(busy), at("2026-03-06", 10), 3, 180, "weekly");
    expect(plan.adjusted).toEqual([1]);
    expect(plan.shifted).toEqual([1]);
    for (const s of plan.starts) expect(slotFits(ctx(busy), s, 180)).toBe(true);
  });

  it("let only a first sitting picked by hand after hours stay outside hours", () => {
    const late = at("2026-03-06", 17);
    const plan = planDates(ctx(), late, 3, 180, "auto", true);
    expect(plan.starts[0]).toBe(late);
    // the later Fridays were not picked: they keep to the hours, from the start of the day
    expect(plan.starts.slice(1)).toEqual([
      at("2026-03-13", 10),
      at("2026-03-20", 10),
    ]);
    expect(plan.clashes).toEqual([]);
    const issues = outsideHours(HOURS, ZONE, plan.starts, 180);
    expect(issues.map(i => i.index)).toEqual([0]);
    expect(outsideSummary(issues, 3, ZONE, NOW)).toBe(
      "Fri 6 Mar ends 2 h after you close at 6:00 pm"
    );
    expect(outsideHoursKeys(HOURS, ZONE, plan.starts, 180)).toEqual([
      outsideHoursKey(new Date(late), new Date(late + 180 * MIN)),
    ]);
  });

  it("put the sittings after a hand-picked closed day on working days", () => {
    // Sunday 8 pm, with the studio closed on Sundays
    const sunday = at("2026-03-08", 20);
    for (const choice of ["auto", "weekly"] as const) {
      const plan = planDates(ctx(), sunday, 4, 180, choice, true);
      expect(plan.starts[0]).toBe(sunday);
      for (const s of plan.starts.slice(1))
        expect(slotFits(ctx(), s, 180)).toBe(true);
      expect(plan.starts.slice(1).map(s => dayKeyOf(s, ZONE))).toEqual([
        "2026-03-17",
        "2026-03-24",
        "2026-03-31",
      ]);
      expect(outsideHours(HOURS, ZONE, plan.starts, 180)).toHaveLength(1);
    }
  });

  it("keep a sitting moved by hand only while it is free and in order", () => {
    const planned = [
      at("2026-03-06", 10),
      at("2026-03-13", 10),
      at("2026-03-20", 10),
    ];
    const kept = withOverrides(ctx(), planned, 180, {
      1: at("2026-03-17", 14),
    });
    expect(kept.moved).toEqual([1]);
    expect(kept.starts[1]).toBe(at("2026-03-17", 14));
    // into the break, out of order, or on a booking: back to the planned date
    for (const bad of [
      at("2026-03-17", 12),
      at("2026-03-27", 10),
      at("2026-03-03", 10),
    ]) {
      const back = withOverrides(ctx(), planned, 180, { 1: bad });
      expect(back.moved).toEqual([]);
      expect(back.starts).toEqual(planned);
    }
  });
});

describe("the reason a sitting is outside hours", () => {
  it("leads with its date", () => {
    expect(
      whyLine(
        at("2026-03-04", 10),
        "Wednesday is a design day, not a tattooing day",
        ZONE,
        NOW
      )
    ).toBe("Wed 4 Mar is a design day, not a tattooing day");
    expect(
      whyLine(at("2026-03-08", 10), "You’re closed on Sundays", ZONE, NOW)
    ).toBe("Sun 8 Mar, you’re closed on Sundays");
  });
});

describe("a time set by hand", () => {
  it("says inside hours, outside hours, taken or passed", () => {
    const busy = [{ start: at("2026-03-06", 10), end: at("2026-03-06", 12) }];
    expect(checkHandTime(ctx(busy), at("2026-03-06", 13), 120)).toMatchObject({
      ok: true,
      outside: false,
      text: "Inside your hours, 1:00 pm to 3:00 pm",
    });
    expect(checkHandTime(ctx(busy), at("2026-03-06", 17), 120)).toMatchObject({
      ok: true,
      outside: true,
      text: "Ends 1 h after you close at 6:00 pm. You can still send it",
    });
    expect(checkHandTime(ctx(busy), at("2026-03-06", 11), 120)).toMatchObject({
      ok: false,
    });
    expect(checkHandTime(ctx(busy), at("2026-03-02", 8), 60)).toMatchObject({
      ok: false,
      text: "That time has already passed",
    });
    expect(clearOfBookings(ctx(busy), at("2026-03-07", 20), 60)).toBe(true);
  });
});

describe("the Other day strip", () => {
  it("marks each day free, full or closed on the artist's hours", () => {
    const busy = [{ start: at("2026-03-06", 10), end: at("2026-03-06", 18) }];
    const days = stripDays(ctx(busy), 180, 7);
    expect(days.map(d => `${d.dayKey.slice(8)} ${d.state}`)).toEqual([
      "02 closed",
      "03 free",
      "04 closed",
      "05 closed",
      "06 full",
      "07 closed",
      "08 closed",
    ]);
    // the break splits Tuesday: three-hour sittings fit 10 to 1 and from 2
    expect(days[1].slots.map(s => minuteOfDay(s, ZONE))).toEqual([
      600, 840, 870, 900,
    ]);
  });
});

describe("money", () => {
  it("is the shared split, with the booking fee the server charges on the deposit", () => {
    const money = quoteMoney({
      priceCents: 80000,
      sittings: 4,
      tier: "free",
      depositPct: 25,
    });
    expect(money.totalCents).toBe(320000);
    expect(money.depositCents).toBe(80000);
    const fees = calculateTransactionFees(80000, "free");
    expect(money.feeCents).toBe(fees.platformFeeCents);
    expect(money.payTodayCents).toBe(fees.clientTotalCents);
    expect(money.receiveCents).toBe(fees.artistPayoutCents);
    expect(money.artistFeeCents).toBe(1600);
  });

  it("holds the deposit on a plan that fixes it", () => {
    expect(quoteDepositPct("free", 40, 50)).toBe(
      resolveDepositPercentage("free", 50)
    );
    expect(quoteDepositPct("pro", 40, null)).toBe(40);
    expect(quoteDepositPct("pro", 40, 15)).toBe(15);
  });

  it("reprices with an offer as the shared offer rules do", () => {
    const money = quoteMoney({
      priceCents: 10000,
      sittings: 2,
      tier: "pro",
      depositPct: 25,
      offer: {
        remainingValue: 15,
        rules: {
          name: "Feb",
          description: "",
          kind: "discount",
          valueType: "percentage",
          value: 15,
          currency: "AUD",
          eligibility: "any",
          expiresAt: null,
          sittingMonths: null,
          sittingFrom: null,
          sittingUntil: null,
          backgroundImageUrl: "",
        } as never,
      },
    });
    expect(money.originalCents).toBe(20000);
    expect(money.offerCents).toBe(3000);
    expect(money.totalCents).toBe(17000);
    expect(money.depositCents).toBe(4250);
    expect(money.offerLabel).toBe("Promotion discount");
  });

  it("sends one price and one deposit per sitting", () => {
    const starts = [at("2026-03-06", 10), at("2026-03-13", 10)];
    expect(planSessions(starts, 240, 80050, 25)).toEqual([
      {
        sessionIndex: 1,
        startsAt: new Date(starts[0]).toISOString(),
        durationMinutes: 240,
        estimateCents: 80050,
        depositCents: 20013,
      },
      {
        sessionIndex: 2,
        startsAt: new Date(starts[1]).toISOString(),
        durationMinutes: 240,
        estimateCents: 80050,
        depositCents: 20013,
      },
    ]);
  });

  it("keeps the usual price on a step of the price bar", () => {
    expect(priceRange(40000, 40000)).toEqual({ min: 50, max: 2000, step: 50 });
    expect(priceRange(42000, 42000).step).toBe(10);
    expect(priceRange(42500, 42500).step).toBe(1);
    expect(priceRange(42550, 42550).step).toBe(0.5);
    expect(priceRange(150000, 150000).max).toBe(3000);
  });
});

describe("sending", () => {
  it("marks only a request still waiting for a quote", () => {
    for (const status of ["new", "contacted", "qualified"])
      expect(leadAwaitsQuote(status)).toBe(true);
    for (const status of ["proposal_sent", "converted", "lost", "archived"])
      expect(leadAwaitsQuote(status)).toBe(false);
  });

  it("knows a refusal for a taken time from the offer's own conflict", () => {
    expect(
      refusedAsTaken(
        new Error(
          "A proposed sitting conflicts with an existing booking or reserved reschedule. Choose another time."
        )
      )
    ).toBe(true);
    expect(
      refusedAsTaken(
        new Error(
          "This offer already has a quote. Review that quote instead."
        )
      )
    ).toBe(false);
    expect(refusedNotice([at("2026-03-03", 14)], ZONE, NOW)).toMatch(
      /^Tomorrow 2:00 pm is already taken/
    );
    expect(
      refusedNotice([at("2026-03-06", 10), at("2026-03-13", 10)], ZONE, NOW)
    ).toMatch(
      /^One of Fri 6 Mar 10:00 am, Fri 13 Mar 10:00 am is already taken/
    );
  });
});
