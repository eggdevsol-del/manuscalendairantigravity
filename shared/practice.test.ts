import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  PRACTICE_CHAPTERS,
  seedPractice,
  startPractice,
  advancePractice,
  type PracticeState,
} from "./practice";
import {
  CONTROL_MUTATIONS,
  CONTROL_QUERIES,
  PracticeRefusal,
  mutatePracticeControl,
  queryPracticeControl,
} from "./practiceControls";
function values(state: PracticeState) {
  const c = PRACTICE_CHAPTERS.find(c => c.id === state.chapterId)!;
  return Object.fromEntries(
    (c.steps[state.cursor].fields ?? []).map(f => [
      f.key,
      (f.key === "confirm" ? "true" : f.initial) ||
        (f.type === "date"
          ? "2026-10-05"
          : f.key === "month"
            ? "2026-10"
            : "test"),
    ])
  );
}
function complete(id: string) {
  let s = startPractice(seedPractice("2026-10-04"), id);
  const c = PRACTICE_CHAPTERS.find(c => c.id === id)!;
  while (s.cursor < c.steps.length) {
    let v = values(s);
    if (c.steps[s.cursor].id === "date") v.date = "2026-11-02";
    if (v.deadline) v.deadline = "2026-12-31";
    s = advancePractice(s, c.steps[s.cursor].id, v);
  }
  return s;
}
describe("artist practice isolation and lifecycle", () => {
  it("has unique chapters and step IDs", () => {
    expect(new Set(PRACTICE_CHAPTERS.map(c => c.id)).size).toBe(
      PRACTICE_CHAPTERS.length
    );
    for (const c of PRACTICE_CHAPTERS)
      expect(new Set(c.steps.map(s => s.id)).size).toBe(c.steps.length);
  });
  it("confirms only after deposit and keeps canonical cents", () => {
    const s = complete("enquiry");
    expect(s.booking.status).toBe("confirmed");
    expect(s.booking.paid).toBe(25000);
    expect(s.booking.price).toBe(100000);
    expect(s.client.reference).toBe(true);
  });
  it("completes a session after final payment", () => {
    const s = complete("session");
    expect(s.booking.status).toBe("completed");
    expect(s.booking.paid).toBe(s.booking.price);
    expect(s.booking.forms).toBe("signed");
  });
  it("records six weekly sittings and their full total", () => {
    const s = complete("project");
    expect(s.booking.dates).toHaveLength(6);
    expect(new Set(s.booking.dates).size).toBe(6);
    expect(s.booking.price).toBe(600000);
  });
  it("rejects deadline conflicts without changing the original state", () => {
    let s = startPractice(seedPractice(), "project");
    s = advancePractice(s, "client", values(s));
    s = advancePractice(s, "service", values(s));
    const original = structuredClone(s);
    expect(() =>
      advancePractice(s, "schedule", {
        date: "2026-10-05",
        deadline: "2026-10-06",
        frequency: "Weekly",
        sittings: "6",
      })
    ).toThrow("deadline");
    expect(s).toEqual(original);
  });
  it("rejects duplicate attempts at a completed action", () => {
    const s = startPractice(seedPractice(), "enquiry");
    const next = advancePractice(s, "request", {});
    expect(() => advancePractice(next, "request", {})).toThrow(
      "already changed"
    );
  });
  it("keeps original records when a simulated request fails", () => {
    const s = startPractice(seedPractice(), "enquiry");
    const original = structuredClone(s);
    expect(() => advancePractice(s, "request", {}, "failure")).toThrow(
      "nothing changed"
    );
    expect(s).toEqual(original);
  });
  it("reprices only following client approval, crediting the deposit", () => {
    let s = startPractice(seedPractice("2026-10-05"), "promo-reschedule");
    s = advancePractice(s, "select", {});
    s = advancePractice(s, "date", { date: "2026-11-02", keep: "false" });
    expect(s.booking.price).toBe(80000);
    expect(s.booking.dates).not.toEqual(["2026-11-02"]);
    s = advancePractice(s, "send", {});
    s = advancePractice(s, "approve", {});
    expect(s.booking.price).toBe(100000);
    expect(s.booking.paid).toBe(20000);
    expect(s.booking.dates).toEqual(["2026-11-02"]);
  });
  it("keeps the discount when explicitly retained", () => {
    let s = startPractice(seedPractice(), "promo-reschedule");
    s = advancePractice(s, "select", {});
    s = advancePractice(s, "date", { date: "2026-11-02", keep: "true" });
    s = advancePractice(s, "send", {});
    s = advancePractice(s, "approve", {});
    expect(s.booking.price).toBe(80000);
  });
  it("does not confirm or collect on decline", () => {
    let s = startPractice(seedPractice(), "enquiry");
    for (let i = 0; i < 8; i++) {
      const step = PRACTICE_CHAPTERS[0].steps[s.cursor];
      s = advancePractice(s, step.id, values(s));
    }
    const next = advancePractice(s, "accept", {}, "decline");
    expect(next.cursor).toBe(7);
    expect(next.booking.paid).toBe(0);
  });
  it("allows fractional percentages, rejects values over 100", () => {
    const s = startPractice(seedPractice(), "promotion");
    expect(() =>
      advancePractice(s, "create", {
        title: "Test",
        valueType: "Percent",
        value: "12.5",
        month: "2026-10",
      })
    ).not.toThrow();
    expect(() =>
      advancePractice(s, "create", {
        title: "Test",
        valueType: "Percent",
        value: "101",
        month: "2026-10",
      })
    ).toThrow("100%");
  });
  it("independent artists cannot share mutable fixtures", () => {
    const a = startPractice(seedPractice(), "enquiry");
    const b = startPractice(seedPractice(), "enquiry");
    const next = advancePractice(a, "request", {});
    expect(next.messages).toHaveLength(a.messages.length + 1);
    expect(b.messages).toEqual(seedPractice().messages);
  });
  it.each(PRACTICE_CHAPTERS.map(c => c.id))(
    "can finish %s with mock inputs",
    id => {
      const s = complete(id);
      expect(s.completed).toContain(id);
    }
  );
});

describe("practice audiences and issued offers", () => {
  it("filters mock clients by city, birthday, loyalty and lifetime value", () => {
    let s = startPractice(seedPractice(), "calendar-fill");
    s = advancePractice(s, "create", {
      title: "Test",
      value: "15",
      month: "2026-10",
      expiry: "24 hours",
    });
    s = advancePractice(s, "audience", {
      loyalty: "3 or more",
      lifetime: "$2000+",
      recency: "Over 30 days",
      birthday: "October",
      city: "Brisbane",
    });
    expect(s.audience).toEqual(["Alex Taylor"]);
  });
  it("keeps a deposit-confirmed offer while expiring the other recipient", () => {
    const s = complete("calendar-fill");
    expect(s.offers.find(o => o.client === "Alex Taylor")?.status).toBe(
      "confirmed with deposit"
    );
    expect(s.offers.find(o => o.client === "Sam Chen")?.status).toBe("expired");
  });
});

/* ---------------------------------------------------------------- Every procedure a Flow screen calls */

/** The procedures batches 1 to 10 added or changed, each with an input its screen sends. */
const NEW_QUERIES: [string, unknown][] = [
  [
    "appointments.freeSlots",
    {
      from: new Date(Date.now() + 86400000),
      to: new Date(Date.now() + 8 * 86400000),
      minutes: 60,
    },
  ],
  ["sessionPlans.artistBoard", { includeLapsed: true }],
  ["reschedules.freeStarts", { appointmentId: 1 }],
  ["reschedules.list", undefined],
  ["reschedules.get", { id: 1 }],
  ["booking.publicOpenings", { slug: "practice-artist" }],
  ["payouts.ledgerHistory", { limit: 50 }],
  ["payouts.payoutHistory", { limit: 50 }],
  ["payouts.refundPreview", { ledgerId: 1, appointmentId: 1 }],
  ["waitlist.list", undefined],
  ["waitlist.slotAudience", { hasUpcoming: false }],
  ["artistSettings.get", undefined],
  ["safety.conversationStatus", { conversationId: 1 }],
  ["safety.myReports", { conversationId: 1 }],
  ["aftercare.checkIns", { appointmentId: 1 }],
  ["clientProfile.getConsentForms", undefined],
  ["conversations.getClients", undefined],
  ["projects.clientWorkspace", { clientId: "practice-client" }],
  ["projects.clientConversationSummary", { clientId: "practice-client" }],
  // batches 6 to 10
  ["sessionPlans.getById", { sessionPlanId: 1 }],
  ["sessionPlans.getByConversation", { conversationId: 1 }],
  ["supplierOrders.getUsualOrder", { supplierId: 1 }],
  ["supplierOrders.getShippingRates", { supplierId: 1, subtotalCents: 5000 }],
  ["supplierOrders.getSupplierOrderStatus", { orderId: 1 }],
  ["artistSettings.getPublicByArtistId", { artistId: "practice-artist" }],
  ["conversations.search", { q: "practice" }],
];
const NEW_MUTATIONS = [
  "sessionPlans.remind",
  "sessionPlans.create",
  "sessionPlans.withdraw",
  "waitlist.offerMany",
  "waitlist.withdrawOffer",
  "waitlist.takeAsMove",
  "waitlist.offerSlot",
  "waitlist.join",
  "reschedules.ask",
  "reschedules.resolve",
  "forms.remind",
  "dashboard.resendPaymentRequest",
  "dashboard.recordManualPayment",
  "appointments.cancelSession",
  "appointments.cancelProjectSessions",
  "appointments.update",
  "billing.changeArtistPlan",
  "clientProfile.setClientTag",
  "conversations.createClient",
  "conversations.removeClient",
  "safety.block",
  "safety.unblock",
  "safety.report",
  "artistSettings.refreshStripeConnectStatus",
  // batches 6 to 10
  "artistSettings.upsert",
  "supplierOrders.setUsualOrder",
  "supplierOrders.markSupplierOrderDelivered",
  "supplierOrders.sendOrderToSupplier",
];
/**
 * Flow procedures only a client, a public visitor or a payer calls: their screens (My booking, the pay
 * pages, the public request sheet, claiming an account) are never part of the artist's practice.
 */
const NOT_ARTIST_SCREENS = new Set([
  "appointments.createBalancePaymentIntent",
  "appointments.getClientBookings",
  "auth.claimLead",
  "auth.resendClaimLink",
  "funnel.getBalanceInfo",
  "funnel.submitPublicBooking",
  "funnel.uploadPublicImage",
  "offers.balanceCheckout",
  "offers.balanceQuote",
  "offers.cancelBalanceCheckout",
  "sessionPlans.accept",
  // a client's own healing check-in from My booking's Aftercare sheet; the artist only reads them
  "aftercare.checkIn",
  // Book now: a client's Pick a time sheet; the artist's own page never offers it to them
  "sessionPlans.createFromService",
  "sessionPlans.getByClient",
]);

/** Every procedure the Flow screens call, by the three ways they call one. */
function flowProcedures() {
  const found = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        for (const m of text.matchAll(
          /\btrpc\.(\w+)\.(\w+)\.use(?:Query|Mutation|InfiniteQuery|SuspenseQuery)\b/g
        ))
          found.add(`${m[1]}.${m[2]}`);
        for (const m of text.matchAll(
          /\.client\.(\w+)\.(\w+)\.(?:query|mutate)\(/g
        ))
          found.add(`${m[1]}.${m[2]}`);
        for (const m of text.matchAll(/\bt\.(\w+)\.(\w+)\(/g))
          found.add(`${m[1]}.${m[2]}`);
      }
    }
  };
  walk(path.resolve(__dirname, "../client/src/app-v3/flow"));
  return found;
}

describe("practice twins for every new and changed procedure", () => {
  it("registers every new procedure", () => {
    for (const [p] of NEW_QUERIES) expect(CONTROL_QUERIES, p).toContain(p);
    for (const p of NEW_MUTATIONS) expect(CONTROL_MUTATIONS, p).toContain(p);
  });

  it("answers every new read from the practice record alone", () => {
    const s = seedPractice();
    for (const [p, input] of NEW_QUERIES)
      expect(() => queryPracticeControl(s, p, input), p).not.toThrow();
  });

  it("has a twin for every procedure an artist's Flow screen calls", () => {
    const called = flowProcedures();
    // the walk reads the screens themselves, so it cannot pass by finding nothing
    expect(called.size).toBeGreaterThan(60);
    expect(called).toContain("appointments.freeSlots");
    const missing = [...called].filter(
      p =>
        !NOT_ARTIST_SCREENS.has(p) &&
        !(CONTROL_QUERIES as readonly string[]).includes(p) &&
        !(CONTROL_MUTATIONS as readonly string[]).includes(p)
    );
    expect(missing).toEqual([]);
  });

  it("refuses with the live code and keeps the practice record as it was", () => {
    const s = seedPractice();
    let refused: any;
    try {
      mutatePracticeControl(s, "sessionPlans.remind", { sessionPlanId: 1 });
    } catch (error) {
      refused = error;
    }
    // the server's TRPCError, carrying the shape the in-browser practice link reads
    expect(refused).toBeInstanceOf(PracticeRefusal);
    expect(refused.code).toBe("NOT_FOUND");
    expect(refused.error.data.code).toBe("NOT_FOUND");
    expect(s.revision).toBe(0);
    expect(s.sandbox).toBeUndefined();
  });

  it("keeps every new mutation inside the practice record", () => {
    // whatever each does, the only thing that changes is the private copy handed in
    const s = seedPractice();
    const before = JSON.stringify(s);
    for (const p of NEW_MUTATIONS) {
      try {
        mutatePracticeControl(s, p, {});
      } catch (error) {
        expect(String((error as Error).message)).not.toContain(
          "not connected to practice"
        );
      }
    }
    expect(JSON.stringify(s)).toBe(before);
  });
});

/* ---------------------------------------------------------------- Batches 6 to 10 */

/** What a refused practice call threw, for its live code and words. */
function refusalOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    return error as PracticeRefusal;
  }
  throw new Error("Expected a refusal");
}
/** Thursday 17 December 2026, 9 am in Brisbane. */
const THURSDAY = new Date("2026-12-16T23:00:00Z");
/** 9 am in Brisbane on a day of December 2026, as ISO. */
const nineOn = (date: number) =>
  new Date(Date.UTC(2026, 11, date - 1, 23)).toISOString();
/** A practice quote for one sitting, sent with the artist's hold switched on. */
function quoted(holdHours: 24 | 48 | 72 | null = 48) {
  let s = seedPractice("2026-12-17");
  s = mutatePracticeControl(s, "artistSettings.upsert", {
    quoteHoldHours: holdHours,
  }).state;
  return mutatePracticeControl(s, "sessionPlans.create", {
    conversationId: 1,
    serviceName: "Full-day tattoo",
    sessions: [
      {
        sessionIndex: 1,
        startsAt: nineOn(22),
        durationMinutes: 480,
        estimateCents: 100000,
        depositCents: 25000,
      },
    ],
  }).state;
}

describe("practice twins of the batch 6 to 10 fields", () => {
  afterEach(() => vi.useRealTimers());

  it("starts every new setting off, as a new artist's row does", () => {
    const settings = queryPracticeControl(
      seedPractice(),
      "artistSettings.get",
      undefined
    );
    expect(settings).toMatchObject({
      showStudioAddress: 0,
      emailSupplierOrders: 0,
      wallpaper: null,
      shareWallpaper: 0,
      publicOpenings: 0,
    });
    const rows = JSON.parse(settings.services);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      // prices stay private and nothing is bookable without a quote until switched on
      expect(row.showPrice).toBe(false);
      expect(row.bookNowLive).toBe(false);
      expect(typeof row.name).toBe("string");
      expect(typeof row.price).toBe("number");
      expect(typeof row.duration).toBe("number");
    }
  });

  it("saves the new settings as the server stores them, and refuses what it refuses", () => {
    const s = seedPractice();
    const saved = mutatePracticeControl(s, "artistSettings.upsert", {
      wallpaper: "ocean",
      shareWallpaper: true,
      showStudioAddress: 1,
      emailSupplierOrders: 1,
    }).state;
    expect(
      queryPracticeControl(saved, "artistSettings.get", undefined)
    ).toMatchObject({
      wallpaper: "ocean",
      shareWallpaper: 1,
      showStudioAddress: 1,
      emailSupplierOrders: 1,
    });
    // null clears the wallpaper, so each device keeps its own again; false stops sharing
    const cleared = mutatePracticeControl(saved, "artistSettings.upsert", {
      wallpaper: null,
      shareWallpaper: false,
    }).state;
    expect(
      queryPracticeControl(cleared, "artistSettings.get", undefined)
    ).toMatchObject({ wallpaper: null, shareWallpaper: 0 });
    for (const bad of [
      { wallpaper: "neon" },
      { wallpaper: 3 },
      { shareWallpaper: 1 },
      { showStudioAddress: 2 },
      { emailSupplierOrders: true },
    ]) {
      const before = JSON.stringify(saved);
      const refused = refusalOf(() =>
        mutatePracticeControl(saved, "artistSettings.upsert", bad)
      );
      expect(refused, JSON.stringify(bad)).toBeInstanceOf(PracticeRefusal);
      expect(refused.code).toBe("BAD_REQUEST");
      expect(JSON.stringify(saved)).toBe(before);
    }
  });

  it("reads the artist's own page as the server sends it to them", () => {
    const s = mutatePracticeControl(seedPractice(), "artistSettings.upsert", {
      wallpaper: "forest",
    }).state;
    const own = queryPracticeControl(s, "artistSettings.getPublicByArtistId", {
      artistId: "practice-artist",
    });
    expect(Object.keys(own).sort()).toEqual(
      [
        "autoSendDepositInfo",
        "businessAddress",
        "businessCountry",
        "businessName",
        "depositAmount",
        "depositPercentage",
        "displayName",
        "rescheduleNoticePeriodHours",
        "services",
        "travelDates",
        "wallpaper",
      ].sort()
    );
    // their own wallpaper, shared or not; never bank details or private switches
    expect(own.wallpaper).toBe("forest");
    expect(own).not.toHaveProperty("bsb");
    expect(own).not.toHaveProperty("shareWallpaper");
    expect(typeof own.services).toBe("string");
    expect(
      queryPracticeControl(s, "artistSettings.getPublicByArtistId", {
        artistId: "someone-else",
      })
    ).toBeNull();
  });

  it("gives a quote its deadline, forms, offer and replacement as getById does", () => {
    vi.useFakeTimers({ now: THURSDAY, toFake: ["Date"] });
    const s = quoted(48);
    const plan = queryPracticeControl(s, "sessionPlans.getById", {
      sessionPlanId: 1,
    });
    expect(plan).toMatchObject({
      id: 1,
      status: "pending",
      expiresAt: "2026-12-18T23:00:00.000Z",
      lapsed: false,
      unsignedFormCount: 0,
      unsignedFormAppointmentId: null,
      offerSummary: null,
      replacedBy: null,
    });
    // the list reads the same deadline
    expect(
      queryPracticeControl(s, "sessionPlans.getByConversation", {
        conversationId: 1,
      })[0]
    ).toMatchObject({ expiresAt: plan.expiresAt, lapsed: false });
    // past the hold it lapses
    vi.setSystemTime(new Date("2026-12-19T00:00:00Z"));
    expect(
      queryPracticeControl(s, "sessionPlans.getById", { sessionPlanId: 1 })
    ).toMatchObject({ status: "lapsed", lapsed: true });
  });

  it("names the quote that replaced a withdrawn one", () => {
    vi.useFakeTimers({ now: THURSDAY, toFake: ["Date"] });
    const s = mutatePracticeControl(quoted(48), "sessionPlans.create", {
      conversationId: 1,
      serviceName: "Full-day tattoo",
      replacesPlanId: 1,
      sessions: [
        {
          sessionIndex: 1,
          startsAt: nineOn(23),
          durationMinutes: 480,
          estimateCents: 90000,
          depositCents: 20000,
        },
      ],
    }).state;
    expect(
      queryPracticeControl(s, "sessionPlans.getById", { sessionPlanId: 1 })
    ).toMatchObject({ status: "withdrawn", replacedBy: 2 });
    expect(
      queryPracticeControl(s, "sessionPlans.getById", { sessionPlanId: 2 })
    ).toMatchObject({ status: "pending", replacedBy: null });
  });

  it("counts a form still to sign once the deposit books the sitting", () => {
    vi.useFakeTimers({ now: THURSDAY, toFake: ["Date"] });
    const s = quoted(null);
    // the quote's deposit is paid and its sitting is the only one booked
    delete s.sandbox!.quote;
    delete s.sandbox!.sittings;
    s.booking.status = "confirmed";
    s.booking.dates = ["2026-12-21"];
    s.booking.forms = "issued";
    expect(
      queryPracticeControl(s, "sessionPlans.getById", { sessionPlanId: 1 })
    ).toMatchObject({
      unsignedFormCount: 1,
      unsignedFormAppointmentId: 1,
      expiresAt: null,
      lapsed: false,
    });
    s.booking.forms = "signed";
    expect(
      queryPracticeControl(s, "sessionPlans.getById", { sessionPlanId: 1 })
    ).toMatchObject({ unsignedFormCount: 0, unsignedFormAppointmentId: null });
  });

  it("sums the offer on a quote as offerSummary, whole and per sitting", () => {
    vi.useFakeTimers({ now: THURSDAY, toFake: ["Date"] });
    const s = quoted(48);
    // the deposit before the offer, as sessionPlans.setOffer keeps it
    s.sandbox!.originalPrices = [100000];
    s.sandbox!.originalDeposits = [25000];
    s.sandbox!.plans[0].items[0].depositCents = 22500;
    s.sandbox!.appliedOffer = {
      offerId: 3,
      discountCents: 10000,
      creditCents: 0,
    };
    const summary = queryPracticeControl(s, "sessionPlans.getById", {
      sessionPlanId: 1,
    }).offerSummary;
    expect(summary).toEqual({
      offerId: 3,
      originalTotalEstimateCents: 100000,
      discountCents: 10000,
      creditCents: 0,
      originalDepositTotalCents: 25000,
      items: [{ id: 1, originalDepositCents: 25000, depositCents: 22500 }],
    });
    // a new quote without an offer carries none
    const fresh = mutatePracticeControl(s, "sessionPlans.create", {
      conversationId: 1,
      serviceName: "Full-day tattoo",
      replacesPlanId: 1,
      sessions: [
        {
          sessionIndex: 1,
          startsAt: nineOn(23),
          durationMinutes: 480,
          estimateCents: 90000,
          depositCents: 20000,
        },
      ],
    }).state;
    expect(
      queryPracticeControl(fresh, "sessionPlans.getById", { sessionPlanId: 2 })
        .offerSummary
    ).toBeNull();
  });

  it("shows the fixture check-ins on a finished sitting, only for days that have come", () => {
    const s = seedPractice("2026-12-01");
    // not finished yet: none, as a real sitting starts
    vi.useFakeTimers({
      now: new Date("2026-12-02T00:00:00Z"),
      toFake: ["Date"],
    });
    expect(
      queryPracticeControl(s, "aftercare.checkIns", { appointmentId: 1 })
    ).toEqual([]);
    s.booking.status = "completed";
    // the sitting ended at 5 pm on 1 December in Brisbane; 2 December is healing day 2
    const second = queryPracticeControl(s, "aftercare.checkIns", {
      appointmentId: 1,
    });
    expect(second.map((r: any) => r.day)).toEqual([1, 2]);
    vi.setSystemTime(new Date("2026-12-05T03:00:00Z"));
    const fifth = queryPracticeControl(s, "aftercare.checkIns", {
      appointmentId: 1,
    });
    expect(fifth.map((r: any) => r.day)).toEqual([1, 2, 4]);
    for (const row of fifth) {
      expect(["good", "red", "worried"]).toContain(row.state);
      expect(row.note === null || typeof row.note === "string").toBe(true);
      expect(Date.parse(row.createdAt)).toBeLessThanOrEqual(Date.now());
    }
    expect(
      refusalOf(() =>
        queryPracticeControl(s, "aftercare.checkIns", { appointmentId: 99 })
      ).code
    ).toBe("NOT_FOUND");
    expect(
      refusalOf(() => queryPracticeControl(s, "aftercare.checkIns", {})).code
    ).toBe("BAD_REQUEST");
  });

  it("keeps a usual supply order: empty until saved, replaced whole, sold-out lines flagged", () => {
    const s = seedPractice();
    expect(
      queryPracticeControl(s, "supplierOrders.getUsualOrder", { supplierId: 1 })
    ).toEqual({ items: [], coverHours: null });
    const saved = mutatePracticeControl(s, "supplierOrders.setUsualOrder", {
      supplierId: 1,
      items: [
        { variantId: 21, quantity: 2 },
        { variantId: 62, quantity: 1 },
      ],
      coverHours: 40,
    });
    const usual = queryPracticeControl(
      saved.state,
      "supplierOrders.getUsualOrder",
      { supplierId: 1 }
    );
    expect(usual).toEqual({
      items: [
        {
          variantId: 21,
          productId: 2,
          title: "Lining black ink",
          variantTitle: "120 ml",
          priceCents: 1900,
          quantity: 2,
          available: true,
          stockExact: true,
          inventoryCount: 12,
        },
        {
          variantId: 62,
          productId: 6,
          title: "Nitrile gloves",
          variantTitle: "Large, box of 100",
          priceCents: 2200,
          quantity: 1,
          // out of stock: flagged, not dropped
          available: false,
          stockExact: true,
          inventoryCount: 0,
        },
      ],
      coverHours: 40,
    });
    // the server's answer: how many lines were saved
    expect(saved.data).toEqual({ saved: 2 });
    // kept where the reorder suggestions read it
    expect(saved.state.sandbox!.supplyUsual).toEqual({
      1: {
        items: [
          { variantId: 21, quantity: 2 },
          { variantId: 62, quantity: 1 },
        ],
        coverHours: 40,
      },
    });
    expect(saved.state.sandbox!.usualOrders).toBeUndefined();
    // the same save again changes nothing
    const again = mutatePracticeControl(
      saved.state,
      "supplierOrders.setUsualOrder",
      {
        supplierId: 1,
        items: [
          { variantId: 21, quantity: 2 },
          { variantId: 62, quantity: 1 },
        ],
        coverHours: 40,
      }
    );
    expect(again.data).toEqual({ saved: 2 });
    expect(again.state.sandbox!.supplyUsual).toEqual(
      saved.state.sandbox!.supplyUsual
    );
    // a new list replaces the old one; left-out cover hours stay, null clears them
    const replaced = mutatePracticeControl(
      saved.state,
      "supplierOrders.setUsualOrder",
      { supplierId: 1, items: [{ variantId: 71, quantity: 3 }] }
    ).state;
    const now = queryPracticeControl(replaced, "supplierOrders.getUsualOrder", {
      supplierId: 1,
    });
    expect(now.items.map((i: any) => [i.variantId, i.quantity])).toEqual([
      [71, 3],
    ]);
    expect(now.coverHours).toBe(40);
    const cleared = mutatePracticeControl(
      replaced,
      "supplierOrders.setUsualOrder",
      { supplierId: 1, items: [], coverHours: null }
    ).state;
    expect(
      queryPracticeControl(cleared, "supplierOrders.getUsualOrder", {
        supplierId: 1,
      })
    ).toEqual({ items: [], coverHours: null });
  });

  it("refuses a usual order the server would refuse, and keeps the record as it was", () => {
    const s = seedPractice();
    const before = JSON.stringify(s);
    const many = Array.from({ length: 101 }, (_, i) => ({
      variantId: i + 1,
      quantity: 1,
    }));
    for (const [input, code] of [
      [
        { supplierId: 1, items: [{ variantId: 999, quantity: 1 }] },
        "BAD_REQUEST",
      ],
      [
        {
          supplierId: 1,
          items: [
            { variantId: 21, quantity: 1 },
            { variantId: 21, quantity: 2 },
          ],
        },
        "BAD_REQUEST",
      ],
      [
        { supplierId: 1, items: [{ variantId: 21, quantity: 0 }] },
        "BAD_REQUEST",
      ],
      [
        { supplierId: 1, items: [{ variantId: 21, quantity: 10001 }] },
        "BAD_REQUEST",
      ],
      [{ supplierId: 1, items: many }, "BAD_REQUEST"],
      [{ supplierId: 1, items: [], coverHours: 2001 }, "BAD_REQUEST"],
      [{ supplierId: 1, items: [], coverHours: 1.5 }, "BAD_REQUEST"],
      [{ supplierId: 2, items: [] }, "NOT_FOUND"],
      [{}, "BAD_REQUEST"],
    ] as const) {
      const refused = refusalOf(() =>
        mutatePracticeControl(s, "supplierOrders.setUsualOrder", input)
      );
      expect(refused, JSON.stringify(input)).toBeInstanceOf(PracticeRefusal);
      expect(refused.code, JSON.stringify(input)).toBe(code);
    }
    expect(JSON.stringify(s)).toBe(before);
    expect(
      refusalOf(() =>
        queryPracticeControl(s, "supplierOrders.getUsualOrder", {})
      ).code
    ).toBe("BAD_REQUEST");
  });

  it("refuses a usual order in the server's words", () => {
    const s = seedPractice();
    const said = (input: any) =>
      refusalOf(() =>
        mutatePracticeControl(s, "supplierOrders.setUsualOrder", input)
      );
    expect(
      said({ supplierId: 1, items: [{ variantId: 999, quantity: 1 }] })
    ).toMatchObject({
      code: "BAD_REQUEST",
      message:
        "Some of these items aren’t in this supplier’s catalogue any more. Refresh and try again.",
    });
    expect(
      said({
        supplierId: 1,
        items: [
          { variantId: 21, quantity: 1 },
          { variantId: 21, quantity: 2 },
        ],
      })
    ).toMatchObject({
      code: "BAD_REQUEST",
      message: "Combine duplicate variants into one line.",
    });
    expect(said({ supplierId: 2, items: [] })).toMatchObject({
      code: "NOT_FOUND",
      message: "This supplier is no longer available for new orders.",
    });
  });

  it("dates the reorder suggestion from cover hours saved through practice", () => {
    let s = seedPractice();
    s = mutatePracticeControl(s, "supplierOrders.createSupplierCheckout", {
      items: [{ variantId: 21, quantity: 3 }],
    }).state;
    s = mutatePracticeControl(s, "practice.completeExternal", {}).state;
    s = mutatePracticeControl(s, "practice.completeExternal", {}).state;
    // one paid order and no usual order: no suggestion yet
    expect(
      queryPracticeControl(s, "supplierOrders.getReorderRecommendations", {})
    ).toEqual([]);
    s = mutatePracticeControl(s, "supplierOrders.setUsualOrder", {
      supplierId: 1,
      items: [{ variantId: 21, quantity: 3 }],
      coverHours: 40,
    }).state;
    const [r] = queryPracticeControl(
      s,
      "supplierOrders.getReorderRecommendations",
      {}
    );
    expect(r).toMatchObject({
      supplierId: 1,
      basis: "chair_hours",
      coverHours: 40,
      coverFrom: "usual",
    });
    // clearing the hours through practice takes the suggestion away again
    s = mutatePracticeControl(s, "supplierOrders.setUsualOrder", {
      supplierId: 1,
      items: [{ variantId: 21, quantity: 3 }],
      coverHours: null,
    }).state;
    expect(
      queryPracticeControl(s, "supplierOrders.getReorderRecommendations", {})
    ).toEqual([]);
  });

  it("answers the supplier fields batches 8 and 9 added, with the right types", () => {
    const s = seedPractice();
    const rates = queryPracticeControl(s, "supplierOrders.getShippingRates", {
      supplierId: 1,
      subtotalCents: 5000,
    });
    expect(typeof rates.hasZones).toBe("boolean");
    expect(typeof rates.shipsToCountry).toBe("boolean");
    expect(Array.isArray(rates.eligible)).toBe(true);
    const status = queryPracticeControl(
      s,
      "supplierOrders.getSupplierOrderStatus",
      { orderId: 1 }
    );
    for (const key of [
      "fulfilmentStatus",
      "supplierNotifiedAt",
      "trackingNumber",
      "trackingUrl",
      "trackingCompany",
      "shippedAt",
      "estimatedDeliveryAt",
      "deliveredAt",
    ])
      expect(status, key).toHaveProperty(key, null);
    expect(
      queryPracticeControl(s, "safety.myReports", { conversationId: 1 })
    ).toEqual([]);
    // a practice order never reaches a supplier, and an unknown one is not found
    expect(
      refusalOf(() =>
        mutatePracticeControl(s, "supplierOrders.sendOrderToSupplier", {
          orderId: 1,
        })
      ).code
    ).toBe("NOT_FOUND");
    expect(
      refusalOf(() =>
        mutatePracticeControl(s, "supplierOrders.markSupplierOrderDelivered", {
          orderId: 1,
        })
      ).code
    ).toBe("NOT_FOUND");
  });
});
