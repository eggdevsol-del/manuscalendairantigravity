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
import {
  practiceUsualOrder,
  savePracticeUsualOrder,
} from "./practiceBusinessControls";
import { supplierRecommendations } from "./reorderDue";
afterEach(() => vi.useRealTimers());
/** The code a practice refusal carries, as the app reads it (error.data.code). */
function codeOf(work: () => unknown): string | undefined {
  try {
    work();
  } catch (error) {
    return (error as any)?.error?.data?.code;
  }
  return undefined;
}
describe("a practice shop order", () => {
  const order = (s: any) => query(s, "storefront.getOrders", {})[0];
  it("is sent with its tracking, as the Orders page reads it", () => {
    let state = seedPractice();
    expect(order(state)).toMatchObject({
      status: "paid",
      totalAmountCents: 10000,
      items: [{ productName: "Cartridge needles", priceAtPurchaseCents: 3000 }],
    });
    state = mutate(state, "storefront.dispatchOrder", {
      orderId: 1,
      carrier: "Australia Post",
      trackingNumber: "33ABC",
    }).state;
    expect(order(state)).toMatchObject({
      status: "fulfilled",
      carrier: "Australia Post",
      trackingNumber: "33ABC",
    });
  });
  it("is refunded once, for the amount shown", () => {
    const start = seedPractice();
    const due = query(start, "storefront.refundPreview", { orderId: 1 });
    expect(due).toMatchObject({ amountCents: 10500, sent: false });
    expect(
      codeOf(() =>
        mutate(start, "storefront.refundOrder", {
          orderId: 1,
          expectedAmountCents: 1,
        })
      )
    ).toBe("CONFLICT");
    const { state } = mutate(start, "storefront.refundOrder", {
      orderId: 1,
      expectedAmountCents: due.amountCents,
    });
    expect(order(state)).toMatchObject({ status: "cancelled", refunded: true });
    expect(
      codeOf(() => mutate(state, "storefront.dispatchOrder", { orderId: 1 }))
    ).toBe("CONFLICT");
  });
});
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
    // as on the server, one paid order is not yet a rhythm (lane b10-supplies-usual)
    expect(
      query(state, "supplierOrders.getReorderRecommendations", {})
    ).toEqual([]);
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
      cancelledCount: 1,
      appointmentId: 1,
      linksClosed: 0,
      notified: true,
      refund: {
        status: "succeeded",
        amountCents: preview.amountCents,
        currency: "aud",
      },
    });
    expect(done.state.booking.status).toBe("cancelled");
    expect(done.state.booking.paid).toBe(0);
    // the calendar can say it was cancelled today, when asked for today's cancellations
    expect(query(done.state, "appointments.getArtistCalendar", {})).toEqual(
      []
    );
    const row = query(done.state, "appointments.getArtistCalendar", {
      includeCancelledSince: new Date(Date.now() - 3600000),
    })[0];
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
    ).toThrow("Send a quote first.");
    // the balance link is sent for the sitting, once it has started, as Finish sends it
    vi.useFakeTimers({ now: new Date(`${state.booking.dates[0]}T12:00:00+10:00`) });
    state = mutate(state, "dashboard.requestPayment", {
      appointmentId: 1,
      amountCents: 75000,
      completeSession: true,
    }).state;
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
    let state = mutate(nothingBooked(), "sessionPlans.create", {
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
    // Monday 14 December, 7 am in Brisbane: the seeded sitting starts at 9
    vi.useFakeTimers({ now: new Date("2026-12-13T21:00:00Z") });
    let state = seedPractice();
    // nothing to sign yet: the server says so
    expect(
      codeOf(() => mutate(state, "forms.remind", { appointmentId: 1 }))
    ).toBe("CONFLICT");
    state.booking.forms = "issued";
    const first = mutate(state, "forms.remind", { appointmentId: 1 });
    state = first.state;
    expect(typeof first.data.remindedAt).toBe("string");
    // the thread line the server posts, on the sitting's clock
    expect(state.messages.at(-1)?.text).toBe(
      "Reminder sent: 1 form to sign before the sitting on Mon 14 Dec, 9:00 am."
    );
    expect(state.sandbox.messageDetails[state.messages.length - 1]).toEqual({
      messageType: "system",
      metadata: { type: "forms_reminder", appointmentId: 1, pendingForms: 1 },
    });
    let refused: any;
    try {
      mutate(state, "forms.remind", { appointmentId: 1 });
    } catch (error) {
      refused = error;
    }
    expect(refused?.error?.data?.code).toBe("TOO_MANY_REQUESTS");
    expect(refused?.message).toBe(
      "You reminded them at 7:00 am on Mon 14 Dec."
    );
    // a sitting that is not there, or has started, is refused as the server refuses it
    expect(
      codeOf(() => mutate(state, "forms.remind", { appointmentId: 2 }))
    ).toBe("NOT_FOUND");
    vi.setSystemTime(new Date("2026-12-13T23:30:00Z"));
    expect(() => mutate(state, "forms.remind", { appointmentId: 1 })).toThrow(
      "That sitting has already started."
    );
  });
  it("signs the practice sitting's forms together, as forms.signForms does", () => {
    let state = seedPractice();
    expect(
      codeOf(() => mutate(state, "forms.signForms", { formIds: [1], signature: "x" }))
    ).toBe("NOT_FOUND");
    state.booking.forms = "issued";
    expect(
      codeOf(() => mutate(state, "forms.signForms", { formIds: [2], signature: "x" }))
    ).toBe("NOT_FOUND");
    const signed = mutate(state, "forms.signForms", {
      formIds: [1],
      signature: "x",
    });
    expect(signed.data).toEqual({ signed: 1 });
    state = signed.state;
    expect(state.booking.forms).toBe("signed");
    expect(
      codeOf(() => mutate(state, "forms.signForms", { formIds: [1], signature: "x" }))
    ).toBe("CONFLICT");
  });
  it("gives the tray the server's shipping flags and refuses a delivery option that no longer fits", () => {
    const state = seedPractice();
    const rates = query(state, "supplierOrders.getShippingRates", {
      supplierId: 1,
      subtotalCents: 4000,
    });
    expect(rates).toMatchObject({ hasZones: true, shipsToCountry: true });
    expect(rates.eligible.map((r: any) => r.name)).toEqual(["Standard delivery"]);
    const items = { items: [{ variantId: 1, quantity: 1 }] };
    expect(
      codeOf(() =>
        mutate(state, "supplierOrders.createSupplierCheckout", {
          ...items,
          shippingRateName: "Free delivery",
        })
      )
    ).toBe("CONFLICT");
    const order = mutate(state, "supplierOrders.createSupplierCheckout", items);
    expect(order.data.shippingRateName).toBe("Standard delivery");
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

/* ---------------------------------------------------------------- Twins of batches 1 to 5 */

/** Monday 14 December 2026, 7 am in Brisbane. */
const MONDAY = new Date("2026-12-13T21:00:00Z");
/** 9 am in Brisbane on that December day, as an ISO instant. */
const nine = (date: number) =>
  new Date(Date.UTC(2026, 11, date - 1, 23)).toISOString();
const sittings = (starts: string[]) =>
  starts.map((startsAt, i) => ({
    sessionIndex: i + 1,
    startsAt,
    durationMinutes: 480,
    estimateCents: 100000,
    depositCents: 25000,
  }));
const quote = (state: any, starts: string[], extra: object = {}) =>
  mutate(state, "sessionPlans.create", {
    conversationId: 1,
    serviceName: "Full-day tattoo",
    sessions: sittings(starts),
    ...extra,
  });
/** Practice with nothing booked yet, so a quote's own sittings are the only ones, from id 1. */
const nothingBooked = () => {
  const state = seedPractice();
  return { ...state, booking: { ...state.booking, status: "draft", paid: 0 } };
};
/** A practice booking with its deposit paid, on these days and nothing else. */
const booked = (starts: string[]) =>
  mutate(quote(nothingBooked(), starts).state, "practice.clientOutcome", {
    outcome: "deposit",
  }).state;
const calendar = (state: any, input: object = {}) =>
  query(state, "appointments.getArtistCalendar", input);
const lastLine = (state: any) => state.messages[state.messages.length - 1].text;

describe("practice free time, quotes and holds", () => {
  it("answers appointments.freeSlots from the practice diary, naming whose time is taken", () => {
    vi.useFakeTimers({ now: MONDAY });
    const state = booked([nine(16)]);
    const window = {
      from: new Date(nine(15)),
      to: new Date(nine(19)),
      minutes: 480,
    };
    const free = query(state, "appointments.freeSlots", window);
    expect(free.timeZone).toBe("Australia/Brisbane");
    // Wednesday is taken; the weekend is outside the practice hours
    expect(free.slots.map((x: any) => x.start)).toEqual([
      nine(15),
      nine(17),
      nine(18),
    ]);
    expect(free.busy).toEqual([
      expect.objectContaining({
        kind: "sitting",
        appointmentId: 1,
        clientId: "practice-client",
        clientName: "Alex Taylor",
      }),
    ]);
    // a sitting's own time is free for its own move
    expect(
      query(state, "appointments.freeSlots", {
        ...window,
        excludeAppointmentId: 1,
      }).slots.map((x: any) => x.start)
    ).toContain(nine(16));
    expect(
      codeOf(() =>
        query(state, "appointments.freeSlots", {
          from: new Date(nine(19)),
          to: new Date(nine(15)),
          minutes: 60,
        })
      )
    ).toBe("BAD_REQUEST");
    expect(() =>
      query(state, "appointments.freeSlots", {
        from: new Date(nine(15)),
        to: new Date(Date.parse(nine(15)) + 58 * 86400000),
        minutes: 60,
      })
    ).toThrow("Ask for 56 days or fewer at a time.");
    // with every day switched off the server asks for hours first, and the Move sheet says so
    const noHours = mutate(state, "artistSettings.upsert", {
      workSchedule: JSON.stringify(
        Object.fromEntries(
          ["monday", "tuesday", "wednesday", "thursday", "friday"].map(day => [
            day,
            { enabled: false, startTime: "09:00", endTime: "17:00" },
          ])
        )
      ),
    }).state;
    let refused: any;
    try {
      query(noHours, "appointments.freeSlots", window);
    } catch (error) {
      refused = error;
    }
    expect(refused?.error?.data?.code).toBe("PRECONDITION_FAILED");
    expect(refused?.message).toBe("Set your working hours first");
  });

  it("holds a quote's dates while the artist holds them, reminds once in 12 hours, and lets them lapse", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = mutate(nothingBooked(), "artistSettings.upsert", {
      quoteHoldHours: 48,
    }).state;
    state = quote(state, [nine(17)]).state;
    const week = { from: new Date(nine(14)), to: new Date(nine(21)) };
    // held until 48 hours from now: Wednesday 7 am
    const held = "2026-12-15T21:00:00.000Z";
    expect(query(state, "sessionPlans.artistBoard", week).items).toEqual([
      expect.objectContaining({
        planId: 1,
        conversationId: 1,
        clientName: "Alex Taylor",
        startsAt: nine(17),
        status: "pending",
        expiresAt: held,
        nudgedAt: null,
        lapsedAt: null,
        requoted: false,
      }),
    ]);
    // not a sitting until its deposit: the calendar leaves it to the board
    expect(calendar(state)).toEqual([]);
    const free = query(state, "appointments.freeSlots", {
      from: new Date(nine(17)),
      to: new Date(nine(18)),
      minutes: 480,
    });
    expect(free.slots).toEqual([]);
    expect(free.busy[0]).toMatchObject({
      kind: "quote",
      planId: 1,
      clientName: "Alex Taylor",
      expiresAt: held,
    });
    expect(
      query(state, "appointments.freeSlots", {
        from: new Date(nine(17)),
        to: new Date(nine(18)),
        minutes: 480,
        excludePlanId: 1,
      }).slots
    ).toHaveLength(1);
    // another quote over the held dates is refused; updating this one is the way
    expect(() =>
      quote(state, [], {
        sessions: sittings([nine(17)]).map(x => ({
          ...x,
          estimateCents: 90000,
        })),
      })
    ).toThrow("These dates are held for their other quote.");

    const reminded = mutate(state, "sessionPlans.remind", { sessionPlanId: 1 });
    state = reminded.state;
    expect(reminded.data.nudgedAt).toBe(MONDAY.toISOString());
    // the client reads the server's own line in the thread
    expect(lastLine(state)).toBe(
      "Reminder: this quote holds its dates until Wed 16 Dec, 7:00 am. Pay the deposit to book them."
    );
    expect(
      state.sandbox.messageDetails[state.messages.length - 1]
    ).toEqual({
      messageType: "system",
      metadata: { type: "quote_reminder", sessionPlanId: 1, expiresAt: held },
    });
    expect(
      query(state, "sessionPlans.artistBoard", week).items[0].nudgedAt
    ).toBe(MONDAY.toISOString());
    let refused: any;
    try {
      mutate(state, "sessionPlans.remind", { sessionPlanId: 1 });
    } catch (error) {
      refused = error;
    }
    expect(refused.error.data.code).toBe("TOO_MANY_REQUESTS");
    expect(refused.message).toBe("You reminded them at Mon 14 Dec, 7:00 am");

    // the hold runs out
    vi.setSystemTime(new Date(Date.parse(held) + 1000));
    expect(query(state, "sessionPlans.artistBoard", week).items).toEqual([]);
    expect(
      query(state, "sessionPlans.artistBoard", { ...week, includeLapsed: true })
        .items
    ).toEqual([
      expect.objectContaining({
        planId: 1,
        status: "lapsed",
        lapsedAt: held,
        requoted: false,
      }),
    ]);
    expect(
      query(state, "sessionPlans.getByConversation", { conversationId: 1 })[0]
        .status
    ).toBe("lapsed");
    expect(
      codeOf(() => mutate(state, "sessionPlans.remind", { sessionPlanId: 1 }))
    ).toBe("CONFLICT");
    expect(() =>
      mutate(state, "practice.clientOutcome", { outcome: "deposit" })
    ).toThrow("This quote has lapsed. Ask your artist to send it again.");
    // a lapsed quote holds nothing
    expect(
      query(state, "appointments.freeSlots", {
        from: new Date(nine(17)),
        to: new Date(nine(18)),
        minutes: 480,
      }).slots
    ).toHaveLength(1);
  });

  it("replaces a quote in one step, once, and recognises the same quote sent again", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = quote(nothingBooked(), [nine(17)]).state;
    const sent = quote(state, [nine(18)], { replacesPlanId: 1 });
    state = sent.state;
    expect(sent.data.sessionPlanId).toBe(2);
    expect(lastLine(state)).toBe("Quote updated");
    const plans = query(state, "sessionPlans.getByConversation", {
      conversationId: 1,
    });
    expect(plans.map((p: any) => [p.id, p.status])).toEqual([
      [2, "pending"],
      [1, "withdrawn"],
    ]);
    expect(
      query(state, "sessionPlans.getById", { sessionPlanId: 1 }).status
    ).toBe("withdrawn");
    expect(calendar({ ...state, booking: { ...state.booking } })).toEqual([]);
    // the old quote has moved on
    expect(() => quote(state, [nine(21)], { replacesPlanId: 1 })).toThrow(
      "That quote has already been paid, declined or replaced."
    );
    // the same quote sent again is the one already sent: nothing new in the thread
    const again = quote(state, [nine(18)]);
    expect(again.data.sessionPlanId).toBe(2);
    expect(again.state.messages).toHaveLength(state.messages.length);
    // a lapsed quote replaced stays on the board as re-quoted
    let lapsing = mutate(seedPractice(), "artistSettings.upsert", {
      quoteHoldHours: 24,
    }).state;
    lapsing = quote(lapsing, [nine(17)]).state;
    vi.setSystemTime(new Date(Date.parse(nine(15))));
    lapsing = quote(lapsing, [nine(18)], { replacesPlanId: 1 }).state;
    const board = query(lapsing, "sessionPlans.artistBoard", {
      includeLapsed: true,
    }).items;
    expect(board.map((i: any) => [i.planId, i.status, i.requoted])).toEqual([
      [1, "lapsed", true],
      [2, "pending", false],
    ]);
  });

  it("withdraws a waiting quote once", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = quote(nothingBooked(), [nine(17)]).state;
    state = mutate(state, "sessionPlans.withdraw", { sessionPlanId: 1 }).state;
    expect(
      query(state, "sessionPlans.getById", { sessionPlanId: 1 }).status
    ).toBe("withdrawn");
    expect(lastLine(state)).toBe("Quote withdrawn");
    expect(() =>
      mutate(state, "sessionPlans.withdraw", { sessionPlanId: 1 })
    ).toThrow("This quote is no longer pending.");
  });
});

describe("practice move requests from the client", () => {
  it("offers free starts, takes one ask, and lets the artist agree", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = booked([nine(18)]);
    const free = query(state, "reschedules.freeStarts", { appointmentId: 1 });
    expect(free).toMatchObject({
      timeZone: "Australia/Brisbane",
      canAsk: true,
      reason: null,
      noticeHours: 72,
    });
    expect(free.starts).toContain(nine(22));
    expect(free.starts).not.toContain(nine(18));
    // outside the artist's hours, and a time an offer holds, are refused as the server does
    expect(
      codeOf(() =>
        mutate(state, "reschedules.ask", {
          appointmentId: 1,
          startsAt: nine(20),
        })
      )
    ).toBe("PRECONDITION_FAILED");
    const held = structuredClone(state);
    held.sandbox!.waitlist = [
      {
        id: 7,
        name: "Sam Chen",
        clientId: "practice-sam",
        status: "offered",
        startsAt: nine(22),
        durationMinutes: 480,
        expiresAt: new Date(
          Date.parse(MONDAY.toISOString()) + 86400000
        ).toISOString(),
      },
    ];
    expect(() =>
      mutate(held, "reschedules.ask", { appointmentId: 1, startsAt: nine(22) })
    ).toThrow("That time is no longer free. Choose another.");

    const asked = mutate(state, "reschedules.ask", {
      appointmentId: 1,
      startsAt: nine(23),
    });
    state = asked.state;
    expect(asked.data).toMatchObject({ requestId: 101, status: "pending" });
    // the same ask again is the one waiting
    expect(
      mutate(state, "reschedules.ask", { appointmentId: 1, startsAt: nine(23) })
        .data.requestId
    ).toBe(101);
    expect(
      query(state, "reschedules.freeStarts", { appointmentId: 1 })
    ).toMatchObject({ canAsk: false, reason: "Withdraw your request first" });
    expect(query(state, "reschedules.list", undefined)).toEqual([
      expect.objectContaining({
        id: 101,
        appointmentId: 1,
        initiator: "client",
        startsAt: nine(23),
        otherName: "Alex Taylor",
        isClient: false,
      }),
    ]);
    expect(calendar(state)[0].pendingMove).toMatchObject({
      id: 101,
      initiator: "client",
      startsAt: nine(23),
    });
    expect(query(state, "reschedules.get", { id: 101 })).toMatchObject({
      status: "pending",
      initiator: "client",
      canAnswer: true,
      canWithdraw: false,
    });
    // the asked-for time is held while it waits
    expect(
      query(state, "appointments.freeSlots", {
        from: new Date(nine(23)),
        to: new Date(nine(24)),
        minutes: 480,
      }).busy.map((r: any) => r.kind)
    ).toEqual(["hold"]);
    expect(
      codeOf(() =>
        mutate(state, "reschedules.resolve", { id: 101, action: "withdraw" })
      )
    ).toBe("FORBIDDEN");
    const agreed = mutate(state, "reschedules.resolve", {
      id: 101,
      action: "accept",
    });
    state = agreed.state;
    expect(agreed.data).toEqual({ status: "accepted" });
    expect(calendar(state)[0]).toMatchObject({
      startsAt: nine(23),
      pendingMove: null,
    });
    expect(lastLine(state)).toBe(
      "Move agreed. Sitting 1 is now Wed 23 Dec, 9:00 am. Payments and the price are unchanged."
    );
    expect(query(state, "reschedules.list", undefined)).toEqual([]);
    // answering again changes nothing
    expect(
      mutate(state, "reschedules.resolve", { id: 101, action: "decline" }).data
    ).toEqual({ status: "accepted" });
  });

  it("waits an hour after a decline, and refuses a sitting inside the notice", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = booked([nine(18)]);
    state = mutate(state, "reschedules.ask", {
      appointmentId: 1,
      startsAt: nine(22),
    }).state;
    state = mutate(state, "reschedules.resolve", {
      id: 101,
      action: "decline",
    }).state;
    expect(lastLine(state)).toBe(
      "Sitting 1 stays as it is. The request to move to Tue 22 Dec, 9:00 am was declined."
    );
    expect(() =>
      mutate(state, "reschedules.ask", { appointmentId: 1, startsAt: nine(23) })
    ).toThrow("Message your artist about another time.");
    // the seeded sitting is today: too close to move here
    expect(
      query(seedPractice(), "reschedules.freeStarts", { appointmentId: 1 })
    ).toMatchObject({
      canAsk: false,
      reason:
        "Your sitting is less than 72 hours away, so it can no longer be moved here. Message your artist instead.",
    });
  });
});

describe("practice public openings", () => {
  it("shows nothing until the artist turns openings on, then start times only", () => {
    vi.useFakeTimers({ now: MONDAY });
    const off = seedPractice();
    expect(query(off, "artistSettings.get", {})).toMatchObject({
      publicOpenings: 0,
      quoteHoldHours: null,
      remindQuote: 0,
      remindForms: 0,
      remindAftercare: 0,
      reminderHour: 7,
    });
    expect(
      query(off, "booking.publicOpenings", { slug: "practice-artist" })
    ).toBeNull();
    // the Booking card sends the switch as a boolean; it is kept as the server keeps it
    const on = mutate(off, "artistSettings.upsert", {
      publicOpenings: true,
    }).state;
    expect(query(on, "artistSettings.get", {}).publicOpenings).toBe(1);
    expect(() =>
      mutate(off, "artistSettings.upsert", { reminderHour: 24 })
    ).toThrow("Choose an hour from 0 to 23.");
    expect(query(on, "booking.publicOpenings", { slug: "someone" })).toBeNull();
    const open = query(on, "booking.publicOpenings", {
      slug: "practice-artist",
      serviceName: "Half-day tattoo",
    });
    expect(open.timeZone).toBe("Australia/Brisbane");
    expect(open.services).toEqual([
      { serviceName: "Full-day tattoo", minutes: 480, nextOpening: nine(15) },
      { serviceName: "Half-day tattoo", minutes: 240, nextOpening: nine(15) },
      { serviceName: "Sleeve project", minutes: 480, nextOpening: nine(15) },
    ]);
    // a day's notice, three a day, nine working days in the next fortnight
    expect(open.starts.slice(0, 3)).toEqual([
      nine(15),
      new Date(Date.parse(nine(15)) + 1800000).toISOString(),
      new Date(Date.parse(nine(15)) + 3600000).toISOString(),
    ]);
    expect(open.starts).toHaveLength(27);
    expect(JSON.stringify(open)).not.toContain("Alex");
    const paused = mutate(on, "funnel.updateFunnelSettings", {
      funnelEnabled: 0,
    }).state;
    expect(
      query(paused, "booking.publicOpenings", { slug: "practice-artist" })
    ).toBeNull();
  });
});

describe("practice money twins", () => {
  it("pages the ledger with the payout fields, records cash within the balance, and writes refund rows", () => {
    let state = seedPractice();
    expect(query(state, "payouts.ledgerHistory", {})).toEqual({
      entries: [
        expect.objectContaining({
          id: 1,
          type: "deposit",
          bookingId: 1,
          bookingIds: [1],
          clientId: "practice-client",
          tier: "free",
          originalLedgerId: null,
          stripePayoutId: null,
          payoutArrivalDate: null,
          payoutPaidAt: null,
        }),
      ],
      nextCursor: null,
    });
    const cash = mutate(state, "dashboard.recordManualPayment", {
      appointmentId: 1,
      amountCents: 10000,
      paymentMethod: "cash",
    });
    state = cash.state;
    expect(cash.data).toEqual({
      success: true,
      newPaidCents: 35000,
      remainingCents: 65000,
      isFullyPaid: false,
      closedPaymentLinks: 0,
    });
    expect(
      codeOf(() =>
        mutate(state, "dashboard.recordManualPayment", {
          appointmentId: 1,
          amountCents: 65001,
          paymentMethod: "bank",
        })
      )
    ).toBe("CONFLICT");
    const first = query(state, "payouts.ledgerHistory", { limit: 1 });
    expect(first.entries.map((e: any) => e.id)).toEqual([2]);
    expect(first.entries[0]).toMatchObject({
      type: "balance",
      paymentMethod: "cash",
    });
    const second = query(state, "payouts.ledgerHistory", {
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second).toEqual({
      entries: [expect.objectContaining({ id: 1 })],
      nextCursor: null,
    });
    expect(() =>
      query(state, "payouts.ledgerHistory", { cursor: "nonsense" })
    ).toThrow("Refresh payment history");
    expect(query(state, "payouts.payoutHistory", { limit: 1 })).toMatchObject({
      connected: false,
      payouts: [],
      hasMore: true,
      entriesNextCursor: first.nextCursor,
    });
    // cash has nothing to refund here
    expect(
      query(state, "payouts.refundPreview", { ledgerId: 2 }).amountCents
    ).toBe(0);
    const preview = query(state, "payouts.refundPreview", { ledgerId: 1 });
    state = mutate(state, "payouts.refundTransaction", {
      ledgerId: 1,
      expectedAmountCents: preview.amountCents,
    }).state;
    const refund = query(state, "payouts.ledgerHistory", {}).entries.find(
      (e: any) => e.type === "refund"
    );
    expect(refund).toMatchObject({
      originalLedgerId: 1,
      amountCents: -25000,
      bookingIds: [1],
    });
    expect(
      query(state, "payouts.refundPreview", { ledgerId: refund.id }).amountCents
    ).toBe(0);
  });

  it("closes only the cash sitting's own link, and leaves an unfinished sitting unfinished", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = booked([nine(16), nine(17)]);
    state = mutate(state, "dashboard.requestPayment", {
      appointmentId: 1,
      amountCents: 75000,
    }).state;
    const row = (st: any, id: number) =>
      calendar(st).find((a: any) => a.id === id);
    expect(row(state, 1).pendingRequest).not.toBeNull();
    // cash on the second sitting leaves the first sitting's link open
    const second = mutate(state, "dashboard.recordManualPayment", {
      appointmentId: 2,
      amountCents: 1000,
      paymentMethod: "cash",
    });
    expect(second.data).toMatchObject({ closedPaymentLinks: 0 });
    expect(row(second.state, 1).pendingRequest).not.toBeNull();
    expect(row(second.state, 1).pendingRequest).toMatchObject({ id: 1 });
    expect(row(second.state, 1).status).toBe("confirmed");
    expect(row(second.state, 2).status).toBe("confirmed");
    // part cash on the first, unfinished sitting closes its link and leaves it booked, still owing
    const first = mutate(second.state, "dashboard.recordManualPayment", {
      appointmentId: 1,
      amountCents: 1000,
      paymentMethod: "cash",
    });
    expect(first.data).toEqual({
      success: true,
      newPaidCents: 26000,
      remainingCents: 74000,
      isFullyPaid: false,
      closedPaymentLinks: 1,
    });
    expect(first.state.booking.status).toBe("confirmed");
    for (const id of [1, 2])
      expect(row(first.state, id)).toMatchObject({
        status: "confirmed",
        pendingRequest: null,
      });
    expect(row(first.state, 1).remainingCents).toBe(74000);
    // a sitting finished with its request stays finished once its link closes
    const today = booked([nine(14)]);
    vi.setSystemTime(new Date(nine(14)));
    let done = mutate(today, "dashboard.requestPayment", {
      appointmentId: 1,
      amountCents: 75000,
      completeSession: true,
    }).state;
    done = mutate(done, "dashboard.recordManualPayment", {
      appointmentId: 1,
      amountCents: 1000,
      paymentMethod: "bank",
    }).state;
    expect(row(done, 1)).toMatchObject({
      status: "completed",
      pendingRequest: null,
    });
  });

  it("cancels one sitting of a bundled deposit with only its share refunded", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = booked([nine(16), nine(23)]);
    const deposit = query(state, "payouts.ledgerHistory", {}).entries[0];
    expect(deposit).toMatchObject({ bookingId: null, bookingIds: [1, 2] });
    const fee = deposit.platformFeeCents;
    const share = 25000 + Math.round(fee / 2);
    expect(
      query(state, "payouts.refundPreview", { ledgerId: 1 }).amountCents
    ).toBe(50000 + fee);
    const sittingPreview = query(state, "payouts.refundPreview", {
      ledgerId: 1,
      appointmentId: 2,
    });
    // the whole charge is still what is left; the sitting's share is what Cancel and refund sends
    expect(sittingPreview).toMatchObject({
      amountCents: 50000 + fee,
      shareCents: share,
      appointmentIds: [1, 2],
      share: {
        appointmentId: 2,
        shareCents: share,
        baseCents: 25000,
        feeCents: share - 25000,
        wholeCharge: false,
      },
    });
    expect(sittingPreview.share.payoutReductionCents).toBe(
      25000 - sittingPreview.share.artistFeeReversalCents
    );
    expect(() =>
      mutate(state, "appointments.cancelSession", {
        appointmentId: 2,
        reason: "Client moved away",
        refund: { expectedRefundCents: 50000 + fee },
      })
    ).toThrow(
      "The refundable amount changed. Review the latest amount before continuing."
    );
    const done = mutate(state, "appointments.cancelSession", {
      appointmentId: 2,
      reason: "Client moved away",
      refund: { expectedRefundCents: share },
    });
    state = done.state;
    expect(done.data.refund).toEqual({
      status: "succeeded",
      amountCents: share,
      currency: "aud",
    });
    // the other sitting goes ahead, still paid
    expect(state.booking.status).toBe("confirmed");
    const summary = query(state, "projects.summary", {}).sessions;
    expect(summary.map((a: any) => [a.status, a.paidCents])).toEqual([
      ["confirmed", 25000],
      ["cancelled", 0],
    ]);
    expect(calendar(state).map((a: any) => a.id)).toEqual([1]);
    expect(lastLine(state)).toBe(
      `Full-day tattoo on Wed 23 Dec, 9:00 am has been cancelled and refunded A$${(share / 100).toFixed(2)}.`
    );
    expect(state.sandbox!.cancelReasons).toEqual({ 2: "Client moved away" });
    expect(
      query(state, "payouts.ledgerHistory", {}).entries.find(
        (e: any) => e.type === "refund"
      )
    ).toMatchObject({ bookingIds: [2], amountCents: -25000 });
    // a retry refunds nothing twice
    expect(() =>
      mutate(state, "appointments.cancelSession", {
        appointmentId: 2,
        refund: { expectedRefundCents: share },
      })
    ).toThrow("This sitting is already cancelled.");
    expect(
      query(state, "payouts.refundPreview", { ledgerId: 1, appointmentId: 2 })
        .shareCents
    ).toBe(0);
    const left = 25000 + fee - (share - 25000);
    expect(
      query(state, "payouts.refundPreview", { ledgerId: 1 }).amountCents
    ).toBe(left);
    // the last sitting's share is everything left, so the two add up to the charge to the cent
    expect(
      query(state, "payouts.refundPreview", { ledgerId: 1, appointmentId: 1 })
        .shareCents
    ).toBe(left);
  });

  it("cancels the rest of a project from one sitting, telling the client once", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = booked([nine(16), nine(18), nine(23)]);
    const done = mutate(state, "appointments.cancelProjectSessions", {
      sessionPlanId: 1,
      fromAppointmentId: 2,
    });
    state = done.state;
    expect(done.data).toEqual({
      success: true,
      cancelledCount: 2,
      appointmentIds: [2, 3],
      notified: true,
    });
    expect(lastLine(state)).toBe("2 sittings cancelled, from Fri 18 Dec.");
    expect(state.booking.status).toBe("confirmed");
    expect(() =>
      mutate(state, "appointments.cancelProjectSessions", {
        sessionPlanId: 1,
        fromAppointmentId: 2,
      })
    ).toThrow("There are no booked sittings left to cancel in this project.");
    expect(() =>
      mutate(state, "appointments.cancelProjectSessions", {
        sessionPlanId: 1,
        fromAppointmentId: 9,
      })
    ).toThrow("That sitting is not part of this project.");
    state = mutate(state, "appointments.cancelSession", {
      appointmentId: 1,
    }).state;
    expect(state.booking.status).toBe("cancelled");
  });

  it("switches the practice plan without Stripe", () => {
    let state = seedPractice();
    expect(
      mutate(state, "billing.changeArtistPlan", { to: "pro" }).data
    ).toEqual({ checkout: true });
    expect(() =>
      mutate(state, "billing.changeArtistPlan", { to: "free" })
    ).toThrow("You are already on Free.");
    state = mutate(state, "billing.createArtistCheckoutSession", {
      tier: "pro",
    }).state;
    state = mutate(state, "practice.completeExternal", {}).state;
    const ending = mutate(state, "billing.changeArtistPlan", { to: "free" });
    state = ending.state;
    expect(ending.data).toMatchObject({ tier: "pro", cancelAtPeriodEnd: true });
    expect(query(state, "billing.subscriptionStatus", {})).toMatchObject({
      tier: "pro",
      cancelAtPeriodEnd: true,
      renewalDate: ending.data.endsAt,
    });
    // the same tap twice is one switch
    expect(
      mutate(state, "billing.changeArtistPlan", { to: "free" }).data
    ).toEqual(ending.data);
    expect(
      mutate(state, "billing.changeArtistPlan", { to: "pro" }).data
    ).toMatchObject({ cancelAtPeriodEnd: false });
  });
});

describe("practice sitting rules", () => {
  it("marks a no-show only once the sitting has started, on its own, telling the client only when asked", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = seedPractice();
    expect(() =>
      mutate(state, "appointments.update", { id: 1, status: "no-show" })
    ).toThrow("You can mark a no-show once the sitting has started.");
    vi.setSystemTime(new Date("2026-12-14T00:00:00Z"));
    expect(() =>
      mutate(state, "appointments.update", {
        id: 1,
        status: "no-show",
        clientArrived: 1,
      })
    ).toThrow("Mark the no-show on its own.");
    const arrived = mutate(state, "appointments.update", {
      id: 1,
      clientArrived: 1,
    }).state;
    expect(
      codeOf(() =>
        mutate(arrived, "appointments.update", { id: 1, status: "no-show" })
      )
    ).toBe("CONFLICT");
    const quiet = mutate(state, "appointments.update", {
      id: 1,
      status: "no-show",
    }).state;
    expect(quiet.messages).toHaveLength(state.messages.length);
    const told = mutate(state, "appointments.update", {
      id: 1,
      status: "no-show",
      tellClient: true,
    });
    state = told.state;
    expect(lastLine(state)).toBe("Marked as a no-show, deposit kept.");
    expect(calendar(state)[0].status).toBe("no-show");
    // the rest of its time is free again
    expect(
      query(state, "appointments.freeSlots", {
        from: new Date("2026-12-14T02:00:00Z"),
        to: new Date("2026-12-14T07:00:00Z"),
        minutes: 60,
      }).busy
    ).toEqual([]);
    const again = mutate(state, "appointments.update", {
      id: 1,
      status: "no-show",
      tellClient: true,
    }).state;
    expect(again.messages).toHaveLength(state.messages.length);
    expect(() =>
      mutate(state, "appointments.cancelSession", { appointmentId: 1 })
    ).toThrow(
      "This sitting is marked as a no-show, so it cannot be cancelled."
    );
  });

  it("checks a client in only on the sitting's day, and keeps cancelling and deposits to their own paths", () => {
    vi.useFakeTimers({ now: MONDAY });
    const state = booked([nine(16)]);
    expect(() =>
      mutate(state, "appointments.update", { id: 1, clientArrived: 1 })
    ).toThrow("You can check in on the day of your sitting.");
    expect(() =>
      mutate(state, "appointments.update", { id: 1, status: "cancelled" })
    ).toThrow("Use Cancel sitting.");
    expect(() =>
      mutate(state, "appointments.update", { id: 1, depositPaid: true })
    ).toThrow("Record the deposit with Take payment.");
    vi.setSystemTime(new Date(nine(16)));
    const arrived = mutate(state, "appointments.update", {
      id: 1,
      clientArrived: 1,
    }).state;
    expect(calendar(arrived)[0]).toMatchObject({ clientArrived: 1 });
    expect(() =>
      mutate(arrived, "appointments.cancelSession", { appointmentId: 1 })
    ).toThrow("The client has checked in");
  });
});

describe("practice waitlist, people and safety twins", () => {
  it("lists waitlist rows with every field, joins with a service and takes an earlier offer as a move", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = booked([nine(23)]);
    expect(query(state, "waitlist.list", {})[0]).toMatchObject({
      serviceName: "Full-day tattoo",
      durationHint: 480,
      source: "waitlist",
      offerGroupId: null,
      offeredAt: null,
      expired: false,
    });
    const joined = mutate(state, "waitlist.join", {
      conversationId: 1,
      serviceName: "Half-day tattoo",
    });
    expect(joined.data).toEqual({ id: 1, updated: true });
    expect(query(joined.state, "waitlist.list", {})[0]).toMatchObject({
      serviceName: "Half-day tattoo",
      durationHint: 240,
    });
    expect(() =>
      mutate(state, "waitlist.join", {
        conversationId: 1,
        serviceName: "Not a service",
      })
    ).toThrow("That service is not one this artist offers.");
    state = mutate(state, "waitlist.offer", {
      id: 1,
      startsAt: nine(16),
      durationMinutes: 480,
      estimateCents: 100000,
      depositCents: 25000,
      expiresInHours: 24,
    }).state;
    expect(query(state, "waitlist.list", {})[0]).toMatchObject({
      status: "offered",
      expired: false,
    });
    const moved = mutate(state, "waitlist.takeAsMove", {
      id: 1,
      appointmentId: 1,
    });
    expect(moved.data).toEqual({
      moved: true,
      appointmentId: 1,
      startsAt: nine(16),
    });
    expect(calendar(moved.state)[0].startsAt).toBe(nine(16));
    // a retry is the same answer
    expect(
      mutate(moved.state, "waitlist.takeAsMove", { id: 1, appointmentId: 1 })
        .data
    ).toEqual(moved.data);
    // an offer at a later time is a new booking, not a move
    const later = mutate(state, "waitlist.offer", {
      id: 1,
      startsAt: nine(24),
      durationMinutes: 480,
      expiresInHours: 24,
    }).state;
    expect(() =>
      mutate(later, "waitlist.takeAsMove", { id: 1, appointmentId: 1 })
    ).toThrow("This time is not earlier than your booking.");
    // an offer past its time drops a last-minute slot from the list
    const slot = mutate(state, "waitlist.offerSlot", {
      startsAt: nine(15),
      durationMinutes: 480,
      estimateCents: 80000,
      listEstimateCents: 100000,
      depositCents: 20000,
      expiresInHours: 2,
    }).state;
    expect(
      query(slot, "waitlist.list", {}).some(
        (r: any) => r.source === "slot_offer"
      )
    ).toBe(true);
    vi.setSystemTime(new Date(Date.parse(MONDAY.toISOString()) + 3 * 3600000));
    expect(
      query(slot, "waitlist.list", {}).some(
        (r: any) => r.source === "slot_offer"
      )
    ).toBe(false);
  });

  it("keeps private tags, finds duplicates and removes only an untouched new person", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = seedPractice();
    state = mutate(state, "clientProfile.setClientTag", {
      clientId: "practice-client",
      tag: " Latex allergy ",
      on: true,
    }).state;
    // the same tag again, in any case, is one tag
    expect(
      mutate(state, "clientProfile.setClientTag", {
        clientId: "practice-client",
        tag: "latex   ALLERGY",
        on: true,
      }).data
    ).toEqual({ tags: ["Latex allergy"] });
    // up to 20 a client
    let full = state;
    for (let i = 1; i < 20; i++)
      full = mutate(full, "clientProfile.setClientTag", {
        clientId: "practice-client",
        tag: `Tag ${i}`,
        on: true,
      }).state;
    expect(() =>
      mutate(full, "clientProfile.setClientTag", {
        clientId: "practice-client",
        tag: "One more",
        on: true,
      })
    ).toThrow("A client can have up to 20 tags. Remove one first.");
    expect(query(state, "conversations.getClients", {})[0].tags).toEqual([
      "Latex allergy",
    ]);
    expect(query(state, "projects.clientWorkspace", {}).tags).toEqual([
      "Latex allergy",
    ]);
    // never in what the client's own screens read
    expect(JSON.stringify(query(state, "projects.summary", {}))).not.toContain(
      "Latex"
    );
    expect(
      codeOf(() =>
        mutate(state, "clientProfile.setClientTag", {
          clientId: "someone-else",
          tag: "VIP",
          on: true,
        })
      )
    ).toBe("NOT_FOUND");
    expect(() =>
      mutate(state, "clientProfile.setClientTag", {
        clientId: "someone-else",
        tag: "VIP",
        on: true,
      })
    ).toThrow("This person is no longer in your list.");
    expect(
      mutate(state, "clientProfile.setClientTag", {
        clientId: "practice-client",
        tag: "Latex allergy",
        on: false,
      }).data
    ).toEqual({ tags: [] });

    expect(() =>
      mutate(state, "conversations.createClient", { name: "  " })
    ).toThrow("Add a name");
    expect(
      mutate(state, "conversations.createClient", {
        name: "  alex   TAYLOR ",
        checkDuplicates: true,
      }).data
    ).toEqual({
      duplicateOf: {
        clientId: "practice-client",
        name: "Alex Taylor",
        conversationId: 1,
      },
    });
    expect(
      mutate(state, "conversations.createClient", {
        name: "Someone new",
        phone: "+61400000000",
        checkDuplicates: true,
      }).data.duplicateOf.clientId
    ).toBe("practice-client");
    // the old shape still makes the person, twin or not
    expect(
      mutate(state, "conversations.createClient", { name: "Alex Taylor" }).data
    ).toMatchObject({ clientId: "client_practice_3" });
    const added = mutate(state, "conversations.createClient", {
      name: "Riley Park",
      email: " RILEY@Example.test ",
      checkDuplicates: true,
    });
    state = added.state;
    const person = query(state, "conversations.getClients", {}).find(
      (p: any) => p.id === added.data.clientId
    );
    expect(person).toMatchObject({
      name: "Riley Park",
      email: "riley@example.test",
      addedAt: MONDAY.toISOString(),
    });
    expect(
      codeOf(() =>
        mutate(state, "conversations.removeClient", {
          clientId: "practice-sam",
        })
      )
    ).toBe("NOT_FOUND");
    expect(() =>
      mutate(state, "conversations.removeClient", { clientId: "practice-sam" })
    ).toThrow("This person can't be removed from here.");
    // the artist's own note and tag do not keep someone: they go with them, as on the server
    let noted = mutate(state, "clientProfile.addClientNote", {
      clientId: added.data.clientId,
      note: "Prefers mornings",
    }).state;
    noted = mutate(noted, "clientProfile.setClientTag", {
      clientId: added.data.clientId,
      tag: "Walk-in",
      on: true,
    }).state;
    expect(
      query(noted, "projects.clientWorkspace", {
        clientId: added.data.clientId,
      }).notes
    ).toHaveLength(1);
    const unnoted = mutate(noted, "conversations.removeClient", {
      clientId: added.data.clientId,
    }).state;
    expect(
      (unnoted.sandbox.notes ?? []).filter(
        (n: any) => n.clientId === added.data.clientId
      )
    ).toEqual([]);
    expect(unnoted.sandbox.tags?.[added.data.clientId]).toBeUndefined();
    // money keeps someone
    const paid = structuredClone(noted);
    paid.sandbox.clients = paid.sandbox.clients.map((p: any) =>
      p.id === added.data.clientId ? { ...p, bookings: 1 } : p
    );
    let kept: any;
    try {
      mutate(paid, "conversations.removeClient", {
        clientId: added.data.clientId,
      });
    } catch (error) {
      kept = error;
    }
    expect(kept?.error?.data?.code).toBe("CONFLICT");
    expect(kept?.message).toBe(
      "Tattoi keeps people with messages, bookings or payments."
    );
    vi.setSystemTime(new Date(Date.parse(MONDAY.toISOString()) + 25 * 3600000));
    expect(
      codeOf(() =>
        mutate(state, "conversations.removeClient", {
          clientId: added.data.clientId,
        })
      )
    ).toBe("NOT_FOUND");
    vi.setSystemTime(MONDAY);
    const removed = mutate(state, "conversations.removeClient", {
      clientId: added.data.clientId,
    });
    expect(removed.data).toEqual({ removed: true });
    expect(
      query(removed.state, "conversations.getClients", {}).map((p: any) => p.id)
    ).not.toContain(added.data.clientId);
  });

  it("never hands a removed person's id or conversation to someone added later", () => {
    vi.useFakeTimers({ now: MONDAY });
    let state = seedPractice();
    const add = (name: string) => {
      const made = mutate(state, "conversations.createClient", { name });
      state = made.state;
      return made.data;
    };
    const conversationOf = (clientId: string) =>
      query(state, "projects.clientWorkspace", { clientId }).conversationId;
    const pat = add("Pat Lee");
    const kim = add("Kim Ng");
    const kimConversation = conversationOf(kim.clientId);
    expect(kimConversation).toBe(kim.id);
    state = mutate(state, "conversations.removeClient", {
      clientId: pat.clientId,
    }).state;
    // Kim's conversation stays where it was
    expect(conversationOf(kim.clientId)).toBe(kimConversation);
    const lee = add("Lee Park");
    const ids = query(state, "conversations.getClients", {}).map(
      (p: any) => p.id
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(pat.clientId);
    expect(lee.clientId).not.toBe(kim.clientId);
    expect(lee.clientId).not.toBe(pat.clientId);
    const conversations = ids.map(conversationOf);
    expect(new Set(conversations).size).toBe(conversations.length);
    expect(conversationOf(lee.clientId)).toBe(lee.id);
    expect([pat.id, kim.id]).not.toContain(lee.id);
    // removing Lee takes only Lee
    state = mutate(state, "conversations.removeClient", {
      clientId: lee.clientId,
    }).state;
    expect(
      query(state, "conversations.getClients", {}).map((p: any) => p.id)
    ).toContain(kim.clientId);
  });

  it("blocks and reports inside practice only", () => {
    let state = seedPractice();
    expect(
      query(state, "safety.conversationStatus", { conversationId: 1 })
    ).toEqual({
      otherUserId: "practice-client",
      blockedByMe: false,
      messagingBlocked: false,
    });
    state = mutate(state, "safety.block", { userId: "practice-client" }).state;
    expect(
      query(state, "safety.conversationStatus", { conversationId: 1 })
        .blockedByMe
    ).toBe(true);
    state = mutate(state, "safety.unblock", {
      userId: "practice-client",
    }).state;
    expect(
      query(state, "safety.conversationStatus", { conversationId: 1 })
        .blockedByMe
    ).toBe(false);
    const reported = mutate(state, "safety.report", {
      conversationId: 1,
      reason: "spam",
    });
    expect(reported.data).toEqual({ received: true });
    expect(reported.state.notifications.at(-1)).toContain("Nothing was sent");
  });
});

// lane b10-supplies-usual
describe("the practice usual supply order and its due date", () => {
  const paidOnce = () => {
    let state = seedPractice();
    state = mutate(state, "supplierOrders.createSupplierCheckout", {
      items: [{ variantId: 1, quantity: 3 }],
    }).state;
    state = mutate(state, "practice.completeExternal", {}).state;
    return mutate(state, "practice.completeExternal", {}).state;
  };

  it("is empty until saved, then reads back priced from the practice shelves", () => {
    const state = seedPractice();
    expect(practiceUsualOrder(state, { supplierId: 1 })).toEqual({
      items: [],
      coverHours: null,
    });
    expect(
      savePracticeUsualOrder(state, {
        supplierId: 1,
        items: [
          { variantId: 1, quantity: 3 },
          { variantId: 62, quantity: 1 },
        ],
        coverHours: 24,
      })
    ).toEqual({ saved: 2 });
    const usual = practiceUsualOrder(state, { supplierId: 1 });
    expect(usual.coverHours).toBe(24);
    expect(usual.items).toMatchObject([
      { variantId: 1, quantity: 3, available: true, stockExact: true },
      // sold out: flagged, not dropped
      { variantId: 62, quantity: 1, available: false },
    ]);
    // replace semantics; the hours stay unless sent
    savePracticeUsualOrder(state, {
      supplierId: 1,
      items: [{ variantId: 41, quantity: 2 }],
    });
    expect(practiceUsualOrder(state, { supplierId: 1 })).toMatchObject({
      coverHours: 24,
      items: [{ variantId: 41, quantity: 2 }],
    });
  });

  it("refuses what the server refuses", () => {
    const state = seedPractice();
    const refused = (raw: any) =>
      codeOf(() => savePracticeUsualOrder(state, raw));
    expect(
      refused({ supplierId: 1, items: [{ variantId: 999, quantity: 1 }] })
    ).toBe("BAD_REQUEST");
    expect(
      refused({ supplierId: 2, items: [{ variantId: 1, quantity: 1 }] })
    ).toBe("NOT_FOUND");
    expect(
      refused({
        supplierId: 1,
        items: [
          { variantId: 1, quantity: 1 },
          { variantId: 1, quantity: 2 },
        ],
      })
    ).toBe("BAD_REQUEST");
    expect(refused({ supplierId: 1, items: [], coverHours: 0 })).toBe(
      "BAD_REQUEST"
    );
    expect(practiceUsualOrder(state, { supplierId: 1 }).items).toEqual([]);
  });

  it("dates one paid order from the usual order's hours, as the server does", () => {
    const state = paidOnce();
    expect(
      query(state, "supplierOrders.getReorderRecommendations", {})
    ).toEqual([]);
    savePracticeUsualOrder(state, {
      supplierId: 1,
      items: [{ variantId: 1, quantity: 3 }],
      coverHours: 40,
    });
    const [r] = query(state, "supplierOrders.getReorderRecommendations", {});
    expect(r).toMatchObject({
      supplierId: 1,
      basis: "chair_hours",
      coverHours: 40,
      coverFrom: "usual",
      sampleOrders: 1,
    });
    expect(r.items[0].quantity).toBe(3);
    // the same answer the shared rule gives the server from the same record
    const sessions = query(state, "appointments.getArtistCalendar", {});
    const server = supplierRecommendations(
      state.sandbox!.supplyOrders,
      new Date(),
      {
        coverHoursBySupplier: { 1: 40 },
        sittings: sessions.map((a: any) => ({
          start: Date.parse(a.startTime),
          minutes: (Date.parse(a.endTime) - Date.parse(a.startTime)) / 60000,
          status: a.status,
        })),
      }
    );
    expect(
      Math.abs(+new Date(r.dueAt) - +new Date(server[0].dueAt))
    ).toBeLessThan(5000);
    expect(r.bookedHours14).toBe(server[0].bookedHours14);
  });
});
describe("the practice next payout", () => {
  it("names no payout until a bank is connected, then the amount after fees", () => {
    let state = seedPractice();
    const ledger = query(state, "payouts.ledgerHistory", {}).entries;
    const net = ledger
      .filter((e: any) =>
        ["deposit", "balance", "store_order"].includes(e.type)
      )
      .reduce(
        (sum: number, e: any) =>
          sum +
          e.amountCents -
          (e.artistFeeCents ?? 0) -
          (e.refundedCents ?? 0),
        0
      );
    expect(net).toBeGreaterThan(0);
    const off = query(state, "payouts.nextPayout", {});
    expect(off).toMatchObject({
      connected: false,
      pendingAmountCents: net,
      nextPayoutAmountCents: null,
    });
    state = mutate(state, "artistSettings.connectStripe", {}).state;
    const on = query(state, "payouts.nextPayout", {});
    expect(on).toMatchObject({
      connected: true,
      pendingAmountCents: 0,
      availableAmountCents: net,
      nextPayoutAmountCents: net,
    });
    // the gross charge is never named as the payout
    const gross = ledger
      .filter((e: any) => e.type === "deposit")
      .reduce((sum: number, e: any) => sum + e.amountCents, 0);
    expect(on.nextPayoutAmountCents).toBeLessThan(gross);
  });
});
describe("the practice artist overview", () => {
  afterEach(() => vi.useRealTimers());
  it("names as next only a confirmed sitting that has not started, as the server does", () => {
    const state = seedPractice();
    const [sitting] = query(state, "appointments.getArtistCalendar", {});
    const start = Date.parse(sitting.startsAt ?? sitting.startTime);
    vi.useFakeTimers();
    vi.setSystemTime(start - 60_000);
    expect(
      query(state, "dashboard.getArtistOverview", {}).nextAppointment?.id
    ).toBe(sitting.id);
    // once it has started it is no longer the next one
    vi.setSystemTime(start + 60_000);
    expect(
      query(state, "dashboard.getArtistOverview", {}).nextAppointment
    ).toBeNull();
    // a quote's dates are not a sitting until its deposit is paid
    vi.setSystemTime(start - 60_000);
    const quoted = {
      ...state,
      booking: { ...state.booking, status: "proposal sent" },
    } as typeof state;
    expect(
      query(quoted, "dashboard.getArtistOverview", {}).nextAppointment
    ).toBeNull();
  });
});

describe("the practice cancellation policy", () => {
  it("is the standard one until written, keeps one row, and goes back on delete", () => {
    let state = seedPractice();
    const read = () => query(state, "policies.cancellation", { artistId: "x" });
    const standard = { text: "Deposits are non-refundable.", custom: false };
    expect(read()).toEqual(standard);
    for (const content of ["First words.", "A week's notice."])
      state = mutate(state, "policies.upsert", {
        policyType: "cancellation",
        title: "Cancellation policy",
        content,
        enabled: true,
      }).state;
    const rows = query(state, "policies.list", undefined);
    expect(rows).toHaveLength(1);
    expect(read()).toEqual({ text: "A week's notice.", custom: true });
    state = mutate(state, "policies.delete", rows[0].id).state;
    expect(read()).toEqual(standard);
  });
});
