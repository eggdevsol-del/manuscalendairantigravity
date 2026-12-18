import { describe, it, expect, vi, afterEach } from "vitest";
import {
  seedPractice,
  startPractice,
  advancePractice,
  PRACTICE_CHAPTERS,
} from "./practice";
import {
  mutatePracticeControl as mutate,
  queryPracticeControl as query,
} from "./practiceControls";
afterEach(() => vi.useRealTimers());
describe("connected artist practice outcomes", () => {
  it("keeps checkout pending until simulated payment and consumes stock once", () => {
    let state = seedPractice();
    const input = { items: [{ variantId: 1, quantity: 3 }] };
    const first = mutate(state, "supplierOrders.createSupplierCheckout", input);
    state = first.state;
    const repeated = mutate(
      state,
      "supplierOrders.createSupplierCheckout",
      input
    );
    state = repeated.state;
    expect(repeated.data.orderId).toBe(first.data.orderId);
    expect(query(state, "supplierOrders.getSupplierOrders", {})).toHaveLength(
      1
    );
    expect(first.data.totalCents).toBe(
      first.data.subtotalCents +
        first.data.shippingCents +
        first.data.platformFeeCents
    );
    expect(
      query(state, "supplierOrders.getSupplierOrderStatus", { orderId: 1 })
        .success
    ).toBe(false);
    expect(
      query(state, "suppliers.getSupplierProducts", {})[0].variants[0]
        .inventoryCount
    ).toBe(10);
    state = mutate(state, "practice.completeExternal", {}).state;
    state = mutate(state, "practice.completeExternal", {}).state;
    expect(
      query(state, "supplierOrders.getSupplierOrderStatus", { orderId: 1 })
        .success
    ).toBe(true);
    expect(
      query(state, "suppliers.getSupplierProducts", {})[0].variants[0]
        .inventoryCount
    ).toBe(7);
    // the practice supplier runs no store, so, as the webhook does, nothing is passed on to one
    expect(
      query(state, "supplierOrders.getSupplierOrderStatus", { orderId: 1 })
    ).toMatchObject({ shopifyDraftOrderId: null, shopifyDraftOrderName: null });
    expect(
      query(state, "supplierOrders.getReorderRecommendations", {})[0].items[0]
        .quantity
    ).toBe(3);
  });
  it("rejects stock overflow and duplicate variants without creating an order", () => {
    const state = seedPractice();
    expect(() =>
      mutate(state, "supplierOrders.createSupplierCheckout", {
        items: [{ variantId: 1, quantity: 11 }],
      })
    ).toThrow("stock");
    expect(() =>
      mutate(state, "supplierOrders.createSupplierCheckout", {
        items: [
          { variantId: 1, quantity: 6 },
          { variantId: 1, quantity: 6 },
        ],
      })
    ).toThrow("duplicate");
    expect(state.sandbox).toBeUndefined();
  });
  it("records a refund once and updates the shared booking balance", () => {
    let state = seedPractice();
    const preview = query(state, "payouts.refundPreview", { ledgerId: 1 });
    state = mutate(state, "payouts.refundTransaction", {
      ledgerId: 1,
      expectedAmountCents: preview.amountCents,
    }).state;
    expect(state.booking.paid).toBe(0);
    expect(query(state, "payouts.earningsBreakdown", {}).netCents).toBe(0);
    expect(query(state, "projects.summary", {}).sessions[0].paidCents).toBe(0);
    expect(() =>
      mutate(state, "payouts.refundTransaction", {
        ledgerId: 1,
        expectedAmountCents: preview.amountCents,
      })
    ).toThrow("Review");
  });
  it("cancels and refunds a sitting in one step, as the server does, and refuses a changed amount", () => {
    const seeded = seedPractice();
    const preview = query(seeded, "payouts.refundPreview", { ledgerId: 1 });
    expect(() =>
      mutate(seeded, "appointments.cancelSession", {
        appointmentId: 1,
        refund: { expectedRefundCents: preview.amountCents + 1 },
      })
    ).toThrow("Review");
    const done = mutate(seeded, "appointments.cancelSession", {
      appointmentId: 1,
      refund: { expectedRefundCents: preview.amountCents },
    });
    expect(done.data).toEqual({
      success: true,
      refund: {
        status: "succeeded",
        amountCents: preview.amountCents,
        currency: "aud",
      },
    });
    expect(done.state.booking.status).toBe("cancelled");
    expect(done.state.booking.paid).toBe(0);
    // the calendar can say it was cancelled today
    const row = query(done.state, "appointments.getArtistCalendar", {})[0];
    expect(row.status).toBe("cancelled");
    expect(Date.parse(row.updatedAt)).toBeGreaterThan(Date.now() - 60000);
    expect(
      query(done.state, "payouts.refundPreview", { ledgerId: 1 }).amountCents
    ).toBe(0);
    // without a refund it only cancels, as before
    const plain = mutate(seeded, "appointments.cancelSession", {
      appointmentId: 1,
    });
    expect(plain.state.booking.status).toBe("cancelled");
    expect(plain.state.booking.paid).toBe(seeded.booking.paid);
  });
  it("offers a time to several waiting people as one group and takes it back", () => {
    let state = seedPractice();
    const two = [
      { id: 1, conversationId: 1, clientName: "Mia Chen", status: "waiting" },
      { id: 2, conversationId: 2, clientName: "Leo Park", status: "waiting" },
      {
        id: 3,
        conversationId: 3,
        clientName: "Ana Ruiz",
        status: "offered",
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      },
    ];
    state = { ...state, sandbox: { ...state.sandbox, waitlist: two } };
    const sent = mutate(state, "waitlist.offerMany", {
      ids: [1, 2, 3, 9],
      startsAt: "2027-01-12T00:00:00.000Z",
      durationMinutes: 120,
      estimateCents: 50000,
      depositCents: 10000,
      expiresInHours: 24,
      confirmedOutsideHours: [],
      timeZone: "Australia/Brisbane",
    });
    expect(sent.data.offered).toEqual([1, 2]);
    expect(sent.data.skipped).toEqual([
      { id: 3, reason: "live_offer" },
      { id: 9, reason: "not_found" },
    ]);
    const rows = query(sent.state, "waitlist.list", {});
    expect(
      rows
        .filter((r: any) => r.offerGroupId === sent.data.offerGroupId)
        .map((r: any) => r.id)
    ).toEqual([1, 2]);
    expect(rows[0].status).toBe("offered");
    // open no later than the offered start, as the server sets it
    expect(Date.parse(rows[0].expiresAt)).toBeLessThanOrEqual(
      Date.parse("2027-01-12T00:00:00.000Z")
    );
    const back = mutate(sent.state, "waitlist.withdrawOffer", {
      offerGroupId: sent.data.offerGroupId,
    });
    expect(back.data).toEqual({ withdrawn: [1, 2], stillPaying: 0 });
    const after = query(back.state, "waitlist.list", {});
    expect(
      after.slice(0, 2).map((r: any) => [r.status, r.offerGroupId, r.startsAt])
    ).toEqual([
      ["waiting", null, null],
      ["waiting", null, null],
    ]);
    expect(() =>
      mutate(back.state, "waitlist.withdrawOffer", { id: 1 })
    ).toThrow("already closed");
  });
  it("posts a last-minute time to the sample clients as one row, and takes it back for everyone", () => {
    const state = seedPractice();
    const everyone = query(state, "waitlist.slotAudience", {});
    expect(everyone.max).toBe(50);
    expect(everyone.count).toBeGreaterThan(0);
    const free = query(state, "waitlist.slotAudience", { hasUpcoming: false });
    const booked = query(state, "waitlist.slotAudience", { hasUpcoming: true });
    expect(free.count + booked.count).toBe(everyone.count);
    const sent = mutate(state, "waitlist.offerSlot", {
      startsAt: "2099-01-12T00:00:00.000Z",
      durationMinutes: 120,
      serviceName: "Half day",
      listEstimateCents: 50000,
      estimateCents: 40000,
      depositCents: 10000,
      expiresInHours: 24,
      audience: {},
      confirmedOutsideHours: [],
      timeZone: "Australia/Brisbane",
    });
    expect(sent.data).toEqual({
      offerGroupId: expect.any(String),
      count: everyone.count,
    });
    const slot = query(sent.state, "waitlist.list", {}).find(
      (r: any) => r.source === "slot_offer"
    );
    expect(slot).toMatchObject({
      status: "offered",
      offerGroupId: sent.data.offerGroupId,
      slot: { count: everyone.count, paying: 0, discountCents: 10000 },
    });
    const back = mutate(sent.state, "waitlist.withdrawOffer", {
      offerGroupId: sent.data.offerGroupId,
    });
    expect(back.data.withdrawn).toEqual([slot.id]);
    expect(
      query(back.state, "waitlist.list", {}).some(
        (r: any) => r.source === "slot_offer"
      )
    ).toBe(false);
  });
  it("checks a link name as the server does: own, reserved, bad format, taken or free", () => {
    const state = seedPractice();
    const check = (slug: string) =>
      query(state, "funnel.checkSlugAvailability", { slug });
    expect(check("Practice-Artist")).toEqual({ available: true, reason: "own" });
    expect(check("settings")).toEqual({ available: false, reason: "reserved" });
    expect(check("a--b")).toEqual({ available: false, reason: "format" });
    expect(check("taken")).toEqual({ available: false, reason: "taken" });
    expect(check("fresh-name")).toEqual({ available: true });
  });
  it("enforces studio permission branches and keeps invitations fictional", () => {
    let state = mutate(seedPractice(), "studios.createStudio", {
      name: "Practice studio",
    }).state;
    state = mutate(state, "practice.setStudioRole", { role: "artist" }).state;
    expect(() =>
      mutate(state, "studios.inviteArtist", {
        artistEmail: "demo@example.test",
        role: "artist",
      })
    ).toThrow("owner or manager");
    state = mutate(state, "practice.setStudioRole", { role: "manager" }).state;
    state = mutate(state, "studios.inviteArtist", {
      artistEmail: "demo@example.test",
      role: "artist",
    }).state;
    expect(query(state, "studios.getStudioMembers", {})).toHaveLength(2);
    expect(state.notifications.at(-1)).toContain("No email sent");
    expect(() =>
      mutate(state, "studios.removeMember", { userId: "practice-artist" })
    ).toThrow("themselves");
  });
  it("only completes confirmed client outcomes after their prerequisite", () => {
    let state = seedPractice();
    expect(() =>
      mutate(state, "practice.clientOutcome", { outcome: "deposit" })
    ).toThrow("proposal");
    state = mutate(state, "dashboard.requestPayment", {}).state;
    state = mutate(state, "practice.clientOutcome", {
      outcome: "balance",
    }).state;
    expect(state.booking.status).toBe("completed");
    expect(state.booking.paid).toBe(state.booking.price);
    expect(
      query(state, "projects.summary", {}).sessions[0].remainingCents
    ).toBe(0);
  });
  it("uses the selected sitting duration and rejects collisions when rescheduling", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-04T00:00:00Z"));
    let state = mutate(seedPractice(), "sessionPlans.create", {
      serviceName: "Half day",
      sessions: [
        {
          startsAt: "2026-10-05T03:00:00Z",
          durationMinutes: 240,
          estimateCents: 60000,
          depositCents: 15000,
        },
        {
          startsAt: "2026-10-06T03:00:00Z",
          durationMinutes: 240,
          estimateCents: 60000,
          depositCents: 15000,
        },
      ],
    }).state;
    state = mutate(state, "practice.clientOutcome", {
      outcome: "deposit",
    }).state;
    expect(
      query(state, "projects.summary", {}).sessions[0].durationMinutes
    ).toBe(240);
    expect(() =>
      mutate(state, "appointments.reschedule", {
        appointmentId: 2,
        newStartTime: "2026-10-05T03:00:00Z",
      })
    ).toThrow("booked");
    state = mutate(state, "appointments.reschedule", {
      appointmentId: 2,
      newStartTime: "2026-10-07T03:00:00Z",
    }).state;
    expect(state.booking.status).toBe("confirmed");
    expect(query(state, "projects.summary", {}).sessions[1].startsAt).toBe(
      "2026-10-07T03:00:00.000Z"
    );
    expect(state.booking.dates).toEqual(["2026-10-05", "2026-10-07"]);
  });
  it("projects guided service changes into the real booking controls", () => {
    let state = startPractice(seedPractice(), "availability");
    const chapter = PRACTICE_CHAPTERS.find(c => c.id === "availability")!;
    const step = chapter.steps.find(s => s.id === "service-add")!;
    state.cursor = chapter.steps.indexOf(step);
    state = advancePractice(state, step.id, {
      name: "Mock custom service",
      duration: "120",
      price: "333",
      sittings: "1",
    });
    const settings = query(state, "artistSettings.get", {});
    expect(JSON.parse(settings.services).at(-1)).toMatchObject({
      name: "Mock custom service",
      duration: 120,
      price: 333,
    });
  });
  it("retains completed control progress across workflow chapters", () => {
    let state = mutate(seedPractice(), "practice.recordAction", {
      id: "example",
      label: "Create offer",
      screen: "/dashboard",
      kind: "mutation",
    }).state;
    state = startPractice(state, "promotion");
    expect(state.sandbox?.actionProgress.example.label).toBe("Create offer");
  });
});
describe("practice answers for the free-times, forms and People additions", () => {
  it("answers appointments.freeSlots and sessionPlans.artistBoard as the server shapes them", () => {
    const state = seedPractice();
    const from = new Date(Date.now() + 86400000).toISOString();
    const to = new Date(Date.now() + 8 * 86400000).toISOString();
    const free = query(state, "appointments.freeSlots", {
      from,
      to,
      minutes: 60,
    });
    expect(typeof free.timeZone).toBe("string");
    expect(Array.isArray(free.slots)).toBe(true);
    expect(Array.isArray(free.busy)).toBe(true);
    for (const slot of free.slots) {
      expect(slot.start >= from && slot.start < to).toBe(true);
      expect(Date.parse(slot.end) - Date.parse(slot.start)).toBe(3600000);
    }
    expect(query(state, "sessionPlans.artistBoard", { from, to })).toEqual({
      items: [],
    });
  });
  it("reminds about forms once a sitting, refusing the second calmly", () => {
    let state = seedPractice();
    const first = mutate(state, "forms.remind", { appointmentId: 1 });
    state = first.state;
    expect(typeof first.data.remindedAt).toBe("string");
    let refused: any;
    try {
      mutate(state, "forms.remind", { appointmentId: 1 });
    } catch (error) {
      refused = error;
    }
    expect(refused?.error?.data?.code).toBe("TOO_MANY_REQUESTS");
    // another sitting is its own reminder
    expect(
      mutate(state, "forms.remind", { appointmentId: 2 }).data.remindedAt
    ).toBeTruthy();
  });
  it("gives People the getClients fields", () => {
    const [person] = query(seedPractice(), "conversations.getClients", {});
    expect(person).toMatchObject({
      hasPendingBooking: false,
      addedAt: null,
      project: null,
      quoteSent: false,
      onWaitlist: false,
    });
  });
});
