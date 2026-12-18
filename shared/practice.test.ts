import { describe, it, expect } from "vitest";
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

/** The procedures batches 1 to 5 added or changed, each with an input its screen sends. */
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
