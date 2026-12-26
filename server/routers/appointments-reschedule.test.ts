// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OutsideHoursError } from "../../shared/businessHours";
const m = vi.hoisted(() => ({
  appointment: {} as any,
  update: vi.fn(),
  message: vi.fn(),
  overlap: vi.fn(),
  conflict: vi.fn(),
  insert: vi.fn(),
  settings: {} as any,
  offer: {} as any,
  closeMoves: vi.fn(),
  order: [] as string[],
  blocks: [] as unknown[],
}));
// the artist's own move answers a waiting move request; the closing itself is rescheduleApproval's
vi.mock("../services/rescheduleApproval", async importOriginal => ({
  ...(await importOriginal<typeof import("../services/rescheduleApproval")>()),
  closePendingMoveRequests: m.closeMoves,
}));
vi.mock("../db", () => ({
  getAppointment: async () => m.appointment,
  getArtistSettings: async () => m.settings,
  updateAppointment: (...args: unknown[]) => {
    m.order.push("update");
    return m.update(...args);
  },
  createMessage: m.message,
  checkAppointmentOverlap: m.overlap,
  findAppointmentConflict: m.conflict,
}));
vi.mock("../services/core", () => ({
  withDatabaseTransaction: async (fn: any) =>
    fn({
      select: () => ({
        // the block between the two people is the only read with a limit
        from: () => ({
          where: () => ({ for: async () => [], limit: async () => m.blocks }),
        }),
      }),
      query: {
        offerApplications: {
          findFirst: async () => ({
            id: 1,
            offerId: 7,
            originalJson: JSON.stringify({
              items: [{ id: 2, estimateCents: 100000 }],
            }),
            quoteJson: JSON.stringify({
              items: [{ id: 2, estimateCents: 75000 }],
            }),
          }),
        },
        sessionPlanItems: { findFirst: async () => ({ id: 2 }) },
        clientOffers: { findFirst: async () => m.offer },
      },
      insert: () => ({ values: m.insert }),
    }),
}));
import { appointmentsRouter } from "./appointments";
const input = {
  appointmentId: 4,
  newStartTime: "2027-02-02T23:00:00Z",
  newEndTime: "2027-02-03T00:00:00Z",
};
const caller = () =>
  appointmentsRouter.createCaller({
    user: { id: "artist", role: "artist" },
  } as any);
beforeEach(() => {
  vi.clearAllMocks();
  m.order = [];
  m.blocks = [];
  m.closeMoves.mockImplementation(async () => {
    m.order.push("close");
    return 1;
  });
  m.appointment = {
    id: 4,
    artistId: "artist",
    clientId: "client",
    conversationId: 9,
    sessionPlanId: 3,
    sessionIndex: 2,
    status: "confirmed",
    totalExpectedAmountCents: 75000,
    totalPaidAmountCents: 20000,
    timeZone: "Australia/Brisbane",
    startTime: "2027-01-04T23:00:00Z",
    endTime: "2027-01-05T00:00:00Z",
  };
  m.overlap.mockResolvedValue(false);
  m.conflict.mockResolvedValue(null);
  m.settings = { workSchedule: "{}", timeZone: "Australia/Brisbane" };
  m.offer = {
    rulesJson: JSON.stringify({
      name: "January",
      kind: "discount",
      valueType: "percentage",
      value: 10,
      currency: "AUD",
      expiresAt: "2026-01-01T00:00:00Z",
      sittingMonths: ["2027-01"],
      sittingFrom: null,
      sittingUntil: null,
    }),
  };
});
// every real function still runs (email is off here, so nothing is queued); calls can be read
vi.mock("../services/clientEmails", { spy: true });
import { emailMoved } from "../services/clientEmails";
it("previews revised terms without changing the appointment or sending messages", async () => {
  expect(await caller().reschedule(input)).toMatchObject({
    requiresApproval: true,
    success: false,
    terms: { removedDiscountCents: 25000 },
  });
  expect(m.update).not.toHaveBeenCalled();
  expect(m.insert).not.toHaveBeenCalled();
});
it("keeps confirmed pricing with explicit override and queues a client push", async () => {
  await caller().reschedule({ ...input, allowOutsideOfferDates: true });
  expect(emailMoved).toHaveBeenCalledOnce();
  expect(m.update).toHaveBeenCalledWith(
    4,
    { startTime: input.newStartTime, endTime: input.newEndTime },
    "artist"
  );
  expect(m.message.mock.calls[0][0].content).toContain("Sitting 2");
  const job = m.insert.mock.calls[0][0];
  expect(job.eventType).toBe("push_message");
  expect(JSON.parse(job.payloadJson)).toMatchObject({
    targetUserId: "client",
    data: { appointmentId: 4 },
  });
});
it("a block stops the alert, and the move still shows in the conversation", async () => {
  m.blocks = [{ blockerId: "client" }];
  await caller().reschedule({ ...input, allowOutsideOfferDates: true });
  expect(m.update).toHaveBeenCalledOnce();
  expect(m.message.mock.calls[0][0].content).toContain("rescheduled from");
  expect(m.insert).not.toHaveBeenCalled();
});
it("rejects an occupied slot before any write", async () => {
  m.overlap.mockResolvedValue(true);
  m.conflict.mockResolvedValue({ kind: "sitting" });
  await expect(caller().reschedule(input)).rejects.toMatchObject({
    code: "CONFLICT",
    message: "This time is already booked.",
  });
  expect(m.update).not.toHaveBeenCalled();
  // the sitting being moved never clashes with itself
  expect(m.overlap).toHaveBeenCalledWith(
    "artist",
    new Date(input.newStartTime),
    new Date(input.newEndTime),
    4
  );
});
it("says a held move request holds the time, until when, on the artist's clock", async () => {
  m.overlap.mockResolvedValue(true);
  m.conflict.mockResolvedValue({
    kind: "hold",
    expiresAt: new Date("2027-02-01T05:00:00Z"),
  });
  const zone = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    await expect(caller().reschedule(input)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This time is held for a move request until Mon 1 Feb, 3:00 pm.",
    });
  } finally {
    process.env.TZ = zone;
  }
  expect(m.update).not.toHaveBeenCalled();
});
it("still refuses calmly when the clash has gone by the time it is described", async () => {
  m.overlap.mockResolvedValue(true);
  m.conflict.mockResolvedValue(null);
  await expect(caller().reschedule(input)).rejects.toMatchObject({
    code: "CONFLICT",
    message: "This time is already booked.",
  });
});
describe("outside business hours", () => {
  // The new time is Wednesday 9:00–10:00 am in Brisbane; the artist only works Mondays.
  const key = "2027-02-02T23:00:00.000Z/2027-02-03T00:00:00.000Z";
  beforeEach(() => {
    m.settings = {
      timeZone: "Australia/Brisbane",
      workSchedule: JSON.stringify({
        monday: { enabled: true, start: "09:00", end: "17:00", type: "work" },
      }),
    };
  });
  it("refuses an unconfirmed sitting with machine-readable detail and writes nothing", async () => {
    const error = await caller()
      .reschedule({ ...input, allowOutsideOfferDates: true })
      .catch(e => e);
    expect(error).toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(error.cause).toBeInstanceOf(OutsideHoursError);
    expect(error.cause.issues).toMatchObject([
      { key, reason: "closed", day: "Wednesday", sessionIndex: 2 },
    ]);
    expect(m.update).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
  });
  it("judges a sitting that kept its old zone on the artist's saved clock", async () => {
    // booked while the artist worked in Perth; they now work in Auckland, Mondays 9 to 5
    m.appointment.timeZone = "Australia/Perth";
    m.settings.timeZone = "Pacific/Auckland";
    // Monday 1 February 2027, 9:00 to 10:00 am in Auckland; Monday 4:00 am in Perth
    const monday = {
      ...input,
      newStartTime: "2027-01-31T20:00:00Z",
      newEndTime: "2027-01-31T21:00:00Z",
      allowOutsideOfferDates: true,
    };
    await caller().reschedule(monday);
    expect(m.update).toHaveBeenCalledOnce();
    // Monday 4:00 to 5:00 pm in Perth is Monday 9:00 pm in Auckland
    const late = await caller()
      .reschedule({
        ...monday,
        newStartTime: "2027-02-01T08:00:00Z",
        newEndTime: "2027-02-01T09:00:00Z",
      })
      .catch(e => e);
    expect(late.cause.issues).toMatchObject([
      { reason: "hours", minutesAfter: 300 },
    ]);
    expect(m.update).toHaveBeenCalledOnce();
  });
  it("is not satisfied by a confirmation given for another time", async () => {
    await expect(
      caller().reschedule({
        ...input,
        allowOutsideOfferDates: true,
        confirmedOutsideHours: [
          "2027-02-03T23:00:00.000Z/2027-02-04T00:00:00.000Z",
          "2027-02-02T23:00:00.000Z/2027-02-03T01:00:00.000Z",
        ],
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(m.update).not.toHaveBeenCalled();
  });
  it("moves the sitting once that sitting is confirmed", async () => {
    await caller().reschedule({
      ...input,
      allowOutsideOfferDates: true,
      confirmedOutsideHours: [key],
    });
    expect(m.update).toHaveBeenCalledWith(
      4,
      { startTime: input.newStartTime, endTime: input.newEndTime },
      "artist"
    );
  });
  it("asks before a client approval request is prepared", async () => {
    await expect(caller().reschedule(input)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(
      await caller().reschedule({ ...input, confirmedOutsideHours: [key] })
    ).toMatchObject({ requiresApproval: true, success: false });
  });
  it("judges hours in the artist's zone and books inside them without asking", async () => {
    // The same instant is Wednesday 9:00 am in Brisbane.
    m.settings.workSchedule = JSON.stringify([
      { day: "Wednesday", enabled: true, startTime: "09:00", endTime: "10:00" },
    ]);
    await caller().reschedule({ ...input, allowOutsideOfferDates: true });
    expect(m.update).toHaveBeenCalled();
  });
});
it("allows a confirmed sitting within eligible months after campaign expiry", async () => {
  m.offer.rulesJson = JSON.stringify({
    ...JSON.parse(m.offer.rulesJson),
    sittingMonths: ["2027-02"],
  });
  await caller().reschedule(input);
  expect(m.update).toHaveBeenCalledOnce();
  expect(m.insert).toHaveBeenCalledOnce();
});
it("does not queue notification when saving the conversation message fails", async () => {
  m.message.mockRejectedValueOnce(new Error("message failed"));
  await expect(
    caller().reschedule({ ...input, allowOutsideOfferDates: true })
  ).rejects.toThrow("message failed");
  expect(m.insert).not.toHaveBeenCalled();
});

it("rejects an unchanged sitting without recording or notifying a reschedule", async () => {
  await expect(
    caller().reschedule({
      appointmentId: 4,
      newStartTime: new Date(m.appointment.startTime).toISOString(),
      newEndTime: new Date(m.appointment.endTime).toISOString(),
    })
  ).rejects.toThrow("Choose a different date or time");
  expect(m.update).not.toHaveBeenCalled();
  expect(m.message).not.toHaveBeenCalled();
  expect(m.insert).not.toHaveBeenCalled();
});

describe("a plain move and the move request waiting on the sitting", () => {
  it("closes the waiting request in the same transaction, after the move is saved, and names it once in the move's line", async () => {
    await caller().reschedule({ ...input, allowOutsideOfferDates: true });
    // quietly: the move's own line and push say it, so the client hears once
    expect(m.closeMoves).toHaveBeenCalledWith(
      expect.anything(),
      4,
      "artist",
      undefined,
      { quiet: true }
    );
    expect(m.order).toEqual(["update", "close"]);
    expect(m.message).toHaveBeenCalledOnce();
    expect(m.message.mock.calls[0][0].content).toMatch(
      / The move request is closed\.$/
    );
    expect(m.insert).toHaveBeenCalledOnce();
    expect(JSON.parse(m.insert.mock.calls[0][0].payloadJson).body).toMatch(
      / The move request is closed\.$/
    );
  });

  it("says nothing of a move request when none was waiting", async () => {
    m.closeMoves.mockResolvedValue(0);
    await caller().reschedule({ ...input, allowOutsideOfferDates: true });
    expect(m.message.mock.calls[0][0].content).not.toContain("move request");
  });

  it("moves into the time its own request held: the sitting's request never blocks it", async () => {
    await caller().reschedule({ ...input, allowOutsideOfferDates: true });
    // the check excludes the sitting itself, and with it the hold of its own request
    expect(m.overlap).toHaveBeenCalledWith(
      "artist",
      new Date(input.newStartTime),
      new Date(input.newEndTime),
      4
    );
  });

  it("closes nothing when the move is refused or only proposed to the client", async () => {
    m.overlap.mockResolvedValue(true);
    await expect(
      caller().reschedule({ ...input, allowOutsideOfferDates: true })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    m.overlap.mockResolvedValue(false);
    // outside the promotion's dates: terms go to the client, the sitting stays
    await caller().reschedule(input);
    expect(m.closeMoves).not.toHaveBeenCalled();
  });

  it("still refuses an unpaid (pending) sitting, so Move stays for booked ones", async () => {
    m.appointment.status = "pending";
    await expect(
      caller().reschedule({ ...input, allowOutsideOfferDates: true })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Only confirmed sittings can be rescheduled.",
    });
    expect(m.update).not.toHaveBeenCalled();
    expect(m.closeMoves).not.toHaveBeenCalled();
  });

  it("rolls the move back when closing the request fails", async () => {
    m.closeMoves.mockRejectedValueOnce(new Error("lost connection"));
    await expect(
      caller().reschedule({ ...input, allowOutsideOfferDates: true })
    ).rejects.toThrow("lost connection");
    // nothing is told to the client for a move that did not commit
    expect(m.message).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
  });
});
