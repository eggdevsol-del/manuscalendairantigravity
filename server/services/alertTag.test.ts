import { describe, expect, it } from "vitest";
import { alertTag } from "./alertTag";

// The payloads are the ones the server queues: messages.ts, consultationService.ts, rescheduleApproval.ts.
const message = (from: string, conversationId: number, messageId: number) => ({
  title: from,
  body: `Message ${messageId}`,
  url: `/chat/${conversationId}`,
  data: { conversationId, messageId },
  dedupeKey: `outbox-${messageId}`,
});
const request = {
  title: "New booking request",
  body: "You have a new booking request",
  url: "/chat/12",
  data: { consultationId: 3, conversationId: 12, url: "/chat/12" },
  dedupeKey: "outbox-90",
};
const sitting = (type: string, appointmentId: number) => ({
  title: "Sitting time changed",
  body: "Now 10:00 am",
  url: "/chat/12",
  data: { type, appointmentId, conversationId: 12 },
});

describe("alertTag", () => {
  it("a chat message never replaces a booking request, even in the same chat", () => {
    expect(alertTag(message("Mia Chen", 12, 1))).not.toBe(alertTag(request));
  });
  it("a newer message replaces the older one in its own chat only", () => {
    const first = alertTag(message("Mia Chen", 12, 1));
    expect(alertTag(message("Mia Chen", 12, 2))).toBe(first);
    expect(alertTag(message("Mia Chen", 13, 3))).not.toBe(first);
  });
  it("keeps two sittings of one chat, and two kinds of news about one sitting, apart", () => {
    const moved = alertTag(sitting("appointment_retimed", 5));
    expect(alertTag(sitting("appointment_retimed", 5))).toBe(moved);
    expect(alertTag(sitting("appointment_retimed", 6))).not.toBe(moved);
    expect(alertTag(sitting("appointment_cancelled", 5))).not.toBe(moved);
  });
  it("an alert that does not say what it is about replaces nothing, but a retry is the same alert", () => {
    const gift = {
      title: "A gift voucher is waiting",
      body: "Accept or decline your gift in My Tattoos.",
      url: "/bookings",
    };
    const tag = alertTag({ ...gift, dedupeKey: "outbox-1" });
    expect(alertTag({ ...gift, dedupeKey: "outbox-1" })).toBe(tag);
    expect(alertTag({ ...gift, dedupeKey: "outbox-2" })).not.toBe(tag);
  });
  it("keeps a label the sender chose", () => {
    expect(
      alertTag({
        title: "Ana",
        body: "15% off",
        url: "/bookings",
        data: { tag: "offer-4" },
      })
    ).toBe("offer-4");
  });
});
