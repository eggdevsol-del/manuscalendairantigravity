import { describe, it, expect, vi, afterEach } from "vitest";
import {
  PRACTICE_CHAPTERS,
  advancePractice,
  seedPractice,
  startPractice,
  previousPractice,
  type PracticeState,
} from "./practice";
import {
  mutatePracticeControl,
  queryPracticeControl,
  practiceSessions,
  PRACTICE_REFERENCE,
} from "./practiceControls";
import { outsideHoursFromError } from "./businessHours";
import { conversationMedia } from "../client/src/app-v3/data/messagePresentation";
afterEach(() => vi.useRealTimers());
describe("production controls connected to private practice state", () => {
  it("answers the move request reads with nothing live and a full proposal shape", () => {
    const s = seedPractice();
    expect(queryPracticeControl(s, "reschedules.list", undefined)).toEqual([]);
    expect(
      queryPracticeControl(s, "reschedules.freeStarts", { appointmentId: 1 })
    ).toMatchObject({ canAsk: false, starts: [] });
    const r = queryPracticeControl(s, "reschedules.get", { id: 1 });
    expect(r).toMatchObject({
      initiator: "artist",
      isClient: false,
      canAnswer: false,
      canWithdraw: false,
    });
    expect(r.terms).toMatchObject({
      kind: "reschedule",
      sessionIndex: 1,
      timeZone: "Australia/Brisbane",
    });
  });
  it("fails closed for unregistered provider and production operations", () => {
    const s = seedPractice();
    for (const path of [
      "auth.logout",
      "supplierOrders.sendToProvider",
      "upload.realProviderUpload",
      "billing.liveCharge",
    ])
      expect(() => mutatePracticeControl(s, path, {})).toThrow(
        "No live request"
      );
    expect(() => queryPracticeControl(s, "admin.users", {})).toThrow(
      "No live request"
    );
    expect(s.revision).toBe(0);
  });
  it("does not change revision when marking a mock conversation read", () => {
    const s = seedPractice();
    expect(
      mutatePracticeControl(s, "conversations.markAsRead", {
        conversationId: 1,
      }).state
    ).toEqual(s);
  });
  it("keeps another practice copy unchanged after a message", () => {
    const a = seedPractice(),
      b = seedPractice();
    const next = mutatePracticeControl(a, "messages.send", {
      content: "Where on your forearm?",
    });
    expect(next.state.messages.at(-1)?.text).toBe("Where on your forearm?");
    expect(a).toEqual(b);
    expect(next.state.revision).toBe(1);
  });
  it("derives message references from the same bundled media fixture", () => {
    const s = mutatePracticeControl(seedPractice(), "messages.send", {
      content: "Fixture reference",
      messageType: "image",
    }).state;
    const messages = queryPracticeControl(s, "messages.list", {});
    expect(conversationMedia(messages)).toEqual([PRACTICE_REFERENCE]);
    expect(
      queryPracticeControl(s, "projects.summary", {}).references[0].url
    ).toBe(PRACTICE_REFERENCE);
  });
  it("preserves every cent when a project has uneven sitting allocations", () => {
    const s = seedPractice();
    s.booking.dates = ["2026-10-05", "2026-10-12", "2026-10-19"];
    s.booking.price = 100001;
    s.booking.paid = 25001;
    s.booking.deposit = 25001;
    const rows = practiceSessions(s);
    expect(rows.reduce((n, r) => n + r.estimateCents, 0)).toBe(100001);
    expect(rows.reduce((n, r) => n + r.paidCents, 0)).toBe(25001);
    expect(rows.reduce((n, r) => n + r.remainingCents, 0)).toBe(75000);
  });
  it("uses canonical work windows and avoids the occupied full-day slot", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-05T00:00:00Z"));
    const s = seedPractice("2026-10-05");
    const result = queryPracticeControl(s, "booking.checkAvailability", {
      startDate: "2026-10-05T00:00:00Z",
      serviceDuration: 480,
      sittings: 2,
      frequency: "consecutive",
      timeZone: "Australia/Brisbane",
    });
    expect(result.dates).toEqual([
      "2026-10-05T23:00:00.000Z",
      "2026-10-06T23:00:00.000Z",
    ]);
  });
  it("asks for a confirmation before proposing a sitting outside work hours", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-04T00:00:00Z"));
    const s = seedPractice();
    const before = structuredClone(s);
    const proposal = {
      serviceName: "Full day",
      sessions: [
        {
          startsAt: "2026-10-05T12:00:00Z",
          durationMinutes: 480,
          estimateCents: 100000,
          depositCents: 25000,
        },
      ],
    };
    let refusal: any;
    try {
      mutatePracticeControl(s, "sessionPlans.create", proposal);
    } catch (e) {
      refusal = e;
    }
    const issues = outsideHoursFromError(refusal)!;
    expect(issues).toMatchObject([
      { reason: "hours", minutesAfter: 780, sessionIndex: 1 },
    ]);
    expect(s).toEqual(before);
    expect(() =>
      mutatePracticeControl(s, "sessionPlans.create", {
        ...proposal,
        confirmedOutsideHours: [
          "2026-10-06T12:00:00.000Z/2026-10-06T20:00:00.000Z",
        ],
      })
    ).toThrow("outside your business hours");
    expect(s).toEqual(before);
    const result = mutatePracticeControl(s, "sessionPlans.create", {
      ...proposal,
      confirmedOutsideHours: [issues[0].key],
    });
    // the quote waits beside the sitting already booked, which keeps its day
    expect(
      queryPracticeControl(result.state, "sessionPlans.getById", {
        sessionPlanId: 1,
      })
    ).toMatchObject({
      status: "pending",
      items: [{ startsAt: proposal.sessions[0].startsAt }],
    });
    expect(result.state.booking).toEqual(s.booking);
  });
  it("creates a structured proposal using the real booking payload", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-04T00:00:00Z"));
    const s = startPractice(seedPractice(), "enquiry");
    const result = mutatePracticeControl(s, "sessionPlans.create", {
      conversationId: 1,
      serviceName: "Full-day tattoo",
      sessions: [
        {
          startsAt: "2026-10-04T23:00:00Z",
          durationMinutes: 480,
          estimateCents: 100000,
          depositCents: 25000,
        },
      ],
    });
    expect(result.data.sessionPlanId).toBe(1);
    expect(result.state.messages.at(-1)!.text).toBe(
      "Practice quote sent: 1 sittings · $1000"
    );
    expect(
      queryPracticeControl(result.state, "sessionPlans.getById", {
        sessionPlanId: 1,
      }).status
    ).toBe("pending");
    const message = queryPracticeControl(result.state, "messages.list", {}).at(
      -1
    );
    expect(message.messageType).toBe("session_plan");
    expect(JSON.parse(message.metadata).sessionPlanId).toBe(1);
    expect(previousPractice(result.state).booking).toEqual(s.booking);
  });
  it("holds a quote's dates only while the artist holds quoted dates, as the server does", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-04T00:00:00Z"));
    const quote = {
      conversationId: 1,
      serviceName: "Full-day tattoo",
      sessions: [
        {
          startsAt: "2026-10-05T23:00:00Z",
          durationMinutes: 480,
          estimateCents: 100000,
          depositCents: 25000,
        },
      ],
    };
    const plan = (state: PracticeState) =>
      queryPracticeControl(state, "sessionPlans.getById", {
        sessionPlanId: 1,
      });
    const s = startPractice(seedPractice(), "enquiry");
    const plain = mutatePracticeControl(s, "sessionPlans.create", quote).state;
    expect(plan(plain).expiresAt).toBeNull();
    const holding = mutatePracticeControl(s, "artistSettings.upsert", {
      quoteHoldHours: 48,
    }).state;
    // 48 hours would pass the first sitting, so the hold ends when it starts
    const held = mutatePracticeControl(holding, "sessionPlans.create", quote);
    expect(plan(held.state).expiresAt).toBe("2026-10-05T23:00:00.000Z");
    const reminded = mutatePracticeControl(held.state, "sessionPlans.remind", {
      sessionPlanId: 1,
    });
    expect(plan(reminded.state).nudgedAt).toBe(reminded.data.nudgedAt);
  });
  it("rejects an invalid campaign without mutating existing records", () => {
    const s = seedPractice();
    expect(() =>
      mutatePracticeControl(s, "offers.save", { rules: { value: -1 } })
    ).toThrow();
    expect(s.sandbox).toBeUndefined();
  });
  it("simulates bank verification, payout schedule and disconnection without credentials", () => {
    let s = seedPractice();
    expect(
      queryPracticeControl(s, "artistSettings.getStripeConnectStatus", {})
        .connected
    ).toBe(false);
    s = mutatePracticeControl(s, "artistSettings.connectStripe", {}).state;
    expect(
      queryPracticeControl(s, "artistSettings.getStripeConnectStatus", {})
        .pendingVerification
    ).toBe(true);
    s = mutatePracticeControl(
      s,
      "artistSettings.submitStripeOnboarding",
      {}
    ).state;
    expect(
      queryPracticeControl(s, "artistSettings.getStripeConnectStatus", {})
        .payoutsEnabled
    ).toBe(true);
    s = mutatePracticeControl(s, "artistSettings.updatePayoutSchedule", {
      interval: "weekly",
      weeklyAnchor: "friday",
    }).state;
    expect(
      queryPracticeControl(s, "artistSettings.getPayoutSchedule", {})
        .weeklyAnchor
    ).toBe("friday");
    s = mutatePracticeControl(s, "artistSettings.disconnectStripe", {}).state;
    expect(
      queryPracticeControl(s, "artistSettings.getStripeConnectStatus", {})
        .connected
    ).toBe(false);
  });
});
describe("practice Add an hour", () => {
  it("keeps a new end on the sitting, as the server stores it, and refuses an end before the start", () => {
    const s = startPractice(seedPractice(), "session");
    const before = practiceSessions(s)[0];
    const end = new Date(Date.parse(before.endsAt) + 3600000).toISOString();
    const longer = mutatePracticeControl(s, "appointments.update", {
      id: 1,
      endTime: end,
    }).state;
    const after = queryPracticeControl(
      longer,
      "appointments.getArtistCalendar",
      {}
    ).find((a: any) => a.id === 1);
    expect(Date.parse(after.endTime)).toBe(Date.parse(end));
    expect(Date.parse(after.startTime)).toBe(Date.parse(before.startsAt));
    expect(practiceSessions(longer)[0].durationMinutes).toBe(
      before.durationMinutes + 60
    );
    expect(() =>
      mutatePracticeControl(s, "appointments.update", {
        id: 1,
        endTime: before.startsAt,
      })
    ).toThrow("Choose an end after the start.");
  });
});
describe("practice arrival reads as the server reports it", () => {
  const sitting = (s: ReturnType<typeof seedPractice>) =>
    queryPracticeControl(s, "appointments.getArtistCalendar", {}).find(
      (a: any) => a.id === 1
    );
  it("reports clientArrived and the arrival time after Arrived, and takes them back on Undo", () => {
    const s = startPractice(seedPractice(), "session");
    expect(sitting(s)).toMatchObject({ status: "confirmed", clientArrived: 0 });
    const at = "2026-12-17T08:55:00.000Z";
    const arrived = mutatePracticeControl(s, "appointments.update", {
      id: 1,
      clientArrived: 1,
      actualStartTime: at,
      status: "confirmed",
    }).state;
    expect(arrived.booking.status).toBe("arrived");
    // the server keeps status confirmed and sets clientArrived and actualStartTime
    expect(sitting(arrived)).toMatchObject({
      status: "confirmed",
      clientArrived: 1,
      actualStartTime: at,
    });
    // the server's project summary and client workspace do not select the arrival columns
    const summary = queryPracticeControl(arrived, "projects.summary", {});
    expect(summary.sessions[0]).toMatchObject({ status: "confirmed" });
    for (const key of ["clientArrived", "actualStartTime", "actualEndTime"]) {
      expect(summary.sessions[0]).not.toHaveProperty(key);
      expect(
        queryPracticeControl(arrived, "projects.clientWorkspace", {})
          .sessions[0]
      ).not.toHaveProperty(key);
    }
    const undone = mutatePracticeControl(arrived, "appointments.update", {
      id: 1,
      clientArrived: 0,
    }).state;
    expect(undone.booking.status).toBe("confirmed");
    // Undo sets clientArrived = 0; the server leaves actualStartTime as it was
    expect(sitting(undone)).toMatchObject({
      status: "confirmed",
      clientArrived: 0,
      actualStartTime: at,
    });
    const again = mutatePracticeControl(undone, "appointments.update", {
      id: 1,
      clientArrived: 1,
      actualStartTime: "2026-12-17T09:05:00.000Z",
    }).state;
    expect(sitting(again)).toMatchObject({
      clientArrived: 1,
      actualStartTime: "2026-12-17T09:05:00.000Z",
    });
  });
  it("keeps the arrival through the session chapter's balance request and balance", () => {
    const values = (state: PracticeState) => {
      const c = PRACTICE_CHAPTERS.find(c => c.id === state.chapterId)!;
      return Object.fromEntries(
        (c.steps[state.cursor].fields ?? []).map(f => [
          f.key,
          (f.key === "confirm" ? "true" : f.initial) || "test",
        ])
      );
    };
    const chapter = PRACTICE_CHAPTERS.find(c => c.id === "session")!;
    let s = startPractice(seedPractice(), "session");
    const seen: Record<string, any> = {};
    while (s.cursor < chapter.steps.length) {
      const id = chapter.steps[s.cursor].id;
      s = advancePractice(s, id, values(s));
      seen[id] = { status: s.booking.status, row: sitting(s) };
    }
    expect(seen.arrival.row).toMatchObject({ clientArrived: 1 });
    expect(seen.finish.status).toBe("awaiting final payment");
    // the server keeps clientArrived = 1 once the balance is requested
    expect(seen.finish.row).toMatchObject({
      clientArrived: 1,
      actualStartTime: seen.arrival.row.actualStartTime,
    });
    expect(seen.balance.row).toMatchObject({
      status: "completed",
      clientArrived: 1,
    });
  });
  it("reads a sitting in progress as arrived", () => {
    const s = startPractice(seedPractice(), "session");
    s.booking.status = "in progress";
    expect(sitting(s)).toMatchObject({ status: "confirmed", clientArrived: 1 });
    s.booking.status = "in_progress";
    expect(sitting(s)).toMatchObject({ status: "confirmed", clientArrived: 1 });
  });
  it("finishing with the balance request completes the sitting and keeps the arrival", () => {
    vi.useFakeTimers({ now: new Date("2026-12-14T00:00:00Z") });
    const s = startPractice(seedPractice(), "session");
    const arrived = mutatePracticeControl(s, "appointments.update", {
      id: 1,
      clientArrived: 1,
      actualStartTime: new Date().toISOString(),
    }).state;
    const finished = mutatePracticeControl(
      arrived,
      "dashboard.requestPayment",
      {
        appointmentId: 1,
        amountCents: sitting(arrived).remainingCents,
        completeSession: true,
      }
    ).state;
    expect(finished.booking.status).toBe("awaiting final payment");
    const row = sitting(finished);
    expect(row).toMatchObject({ status: "completed", clientArrived: 1 });
    expect(row.actualEndTime).toEqual(expect.any(String));
    expect(row.pendingRequest).toMatchObject({ id: 1 });
  });
  it("sends a balance link again with the server's hour and five-send limits", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T00:00:00Z"));
    const s = startPractice(seedPractice(), "session");
    let sent = mutatePracticeControl(s, "dashboard.requestPayment", {
      appointmentId: 1,
      amountCents: sitting(s).remainingCents,
    }).state;
    expect(sitting(sent).pendingRequest).toMatchObject({
      lastSentAt: "2026-12-18T00:00:00.000Z",
      sendCount: 1,
      seenAt: null,
    });
    expect(() =>
      mutatePracticeControl(sent, "dashboard.resendPaymentRequest", {
        requestId: 1,
      })
    ).toThrow("less than an hour ago");
    for (let send = 2; send <= 5; send++) {
      vi.setSystemTime(new Date(Date.now() + 61 * 60 * 1000));
      const next = mutatePracticeControl(
        sent,
        "dashboard.resendPaymentRequest",
        { requestId: 1, sendCount: send - 1 }
      );
      expect(next.data).toMatchObject({ sendCount: send });
      sent = next.state;
    }
    expect(sitting(sent).pendingRequest).toMatchObject({ sendCount: 5 });
    vi.setSystemTime(new Date(Date.now() + 61 * 60 * 1000));
    expect(() =>
      mutatePracticeControl(sent, "dashboard.resendPaymentRequest", {
        requestId: 1,
      })
    ).toThrow("5 times");
  });
});

describe("practice client notes and cards", () => {
  it("keeps note ids unique, newest first and per client, as the server does", () => {
    let s = seedPractice();
    const add = (clientId: string, note: string) => {
      s = mutatePracticeControl(s, "clientProfile.addClientNote", {
        clientId,
        note,
      }).state;
    };
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    add("practice-client", "First");
    vi.setSystemTime(new Date("2026-12-01T11:00:00Z"));
    add("practice-client", "Second");
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
    add("practice-sam", "For Sam");
    const first = queryPracticeControl(s, "clientProfile.getClientNotes", {
      clientId: "practice-client",
    });
    expect(first.map((n: any) => n.note)).toEqual(["Second", "First"]);
    s = mutatePracticeControl(s, "clientProfile.deleteClientNote", {
      noteId: first[1].id,
    }).state;
    vi.setSystemTime(new Date("2026-12-01T13:00:00Z"));
    add("practice-client", "Third");
    const ids = (s.sandbox?.notes ?? []).map((n: any) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      queryPracticeControl(s, "projects.clientWorkspace", {
        clientId: "practice-client",
      }).notes.map((n: any) => n.note)
    ).toEqual(["Third", "Second"]);
  });

  it("refuses a card for someone who is not the artist's client", () => {
    const s = seedPractice();
    let refused: any = null;
    try {
      queryPracticeControl(s, "projects.clientWorkspace", {
        clientId: "someone-else",
      });
    } catch (error) {
      refused = error;
    }
    expect(refused?.error?.data?.code).toBe("FORBIDDEN");
  });
});
describe("the client card's At a glance in practice", () => {
  it("answers with the same facts the server gives: the request, where it stands, the next sitting, who wrote last", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T22:00:00Z"));
    const s = seedPractice("2026-12-21");
    const { glance } = queryPracticeControl(s, "projects.clientWorkspace", {
      clientId: "practice-client",
    });
    expect(glance).toMatchObject({
      timeZone: "Australia/Brisbane",
      idea: {
        style: "Black and grey",
        size: null,
        placement: null,
        firstLine: "Black and grey botanical forearm",
      },
      // A$250 deposit of A$1,000 is in
      stage: { kind: "deposit", heldUntil: null },
      next: {
        appointmentId: 1,
        startsAt: "2026-12-20T23:00:00.000Z",
        timeZone: "Australia/Brisbane",
        paidCents: 25000,
        remainingCents: 75000,
        confirmed: true,
      },
      waiting: { unsignedForms: 0, openLink: null, moveAsked: null },
      lastContact: { from: "artist" },
    });
  });

  it("gives only status facts for someone whose details are held back", () => {
    const s = seedPractice();
    const card = queryPracticeControl(s, "projects.clientWorkspace", {
      clientId: "practice-sam",
    });
    expect(card.profileAvailable).toBe(false);
    expect(card.glance.idea).toBeNull();
    expect(card.glance).toMatchObject({ stage: null, next: null });
  });

  it("says a quote is out while the practice booking is a proposal", () => {
    const s = seedPractice();
    s.booking.status = "proposal sent";
    s.sandbox = { plans: [{ id: 1, status: "pending", expiresAt: null }] };
    const { glance } = queryPracticeControl(s, "projects.clientWorkspace", {
      clientId: "practice-client",
    });
    expect(glance.stage).toEqual({ kind: "quoted", heldUntil: null });
    expect(glance.next).toBeNull();
  });
});
describe("the practice request in the inbox", () => {
  it("is one request: its consultation is shaped as the server sends it and linked to the lead", () => {
    const s = seedPractice();
    const [consult] = queryPracticeControl(s, "consultations.list", {});
    expect(consult).toMatchObject({
      subject: expect.any(String),
      description: expect.any(String),
      viewed: 0,
      client: { name: s.client.name },
    });
    const { leads } = queryPracticeControl(s, "funnel.getLeads", {
      status: "new",
    });
    // the inbox folds a consultation into the lead that names it, so no "Unknown Client" twin
    expect(leads[0].consultationId).toBe(consult.id);
    expect(
      queryPracticeControl(s, "funnel.getLead", { id: 1 }).consultationId
    ).toBe(consult.id);
  });
  it("lists the conversation with its newest message, as the server does", () => {
    const s = seedPractice();
    const [c] = queryPracticeControl(s, "conversations.list", {});
    const all = queryPracticeControl(s, "messages.list", {});
    expect(c.lastMessage).toEqual(all.at(-1));
    expect(c.lastMessage.content).toBe(s.messages.at(-1)!.text);
  });
  it("keeps a quote's booking fee, so the thread's quote says what the client pays today", () => {
    const sent = mutatePracticeControl(seedPractice(), "sessionPlans.create", {
      conversationId: 1,
      serviceName: "Full-day tattoo",
      sessions: [
        {
          startsAt: "2030-01-07T23:00:00.000Z",
          durationMinutes: 480,
          estimateCents: 100000,
          depositCents: 25000,
        },
      ],
      scheduling: { timeZone: "Australia/Brisbane" },
    });
    const [plan] = queryPracticeControl(
      sent.state,
      "sessionPlans.getByConversation",
      { conversationId: 1 }
    );
    // 3.4% of the A$250 deposit, as the server stores it with the plan
    expect(plan.platformFeeCents).toBe(850);
  });
});
describe("the client card's conversation summary in practice", () => {
  it("answers with a fixed sample that passes the server's own checks, never the AI", async () => {
    const { parseConversationSummary } = await import("./conversationSummary");
    const s = seedPractice();
    const summary = queryPracticeControl(
      s,
      "projects.clientConversationSummary",
      { clientId: "practice-client" }
    );
    expect(summary.idea).toMatch(/botanical/);
    expect(summary.points.length).toBeGreaterThan(0);
    expect(summary.points.length).toBeLessThanOrEqual(4);
    expect(Date.parse(summary.writtenAt)).not.toBeNaN();
    // the sample is exactly what the server would let through: no money, dates or times
    const { writtenAt, ...body } = summary;
    expect(parseConversationSummary(body, writtenAt)).toEqual(summary);
    // and it only says what the seeded practice thread says: no invented notes or decisions
    const thread = s.messages.map((m: any) => m.text).join(" ").toLowerCase();
    for (const word of ["black", "grey", "botanical", "forearm", "full-day"])
      expect(thread).toContain(word);
    expect(JSON.stringify(summary)).not.toMatch(/linework|bruise|break|arm it/i);
  });

  it("refuses someone who is not the artist's client, as the server does", () => {
    let refused: any = null;
    try {
      queryPracticeControl(
        seedPractice(),
        "projects.clientConversationSummary",
        {
          clientId: "someone-else",
        }
      );
    } catch (error) {
      refused = error;
    }
    expect(refused?.error?.data?.code).toBe("FORBIDDEN");
  });
});
