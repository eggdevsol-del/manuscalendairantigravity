import { describe, expect, it } from "vitest";
import { ago, trackRequest } from "./requestTracker";

const now = new Date("2026-12-18T04:00:00Z"); // 3 pm in Melbourne
const ZONE = "Australia/Melbourne";
const minutesAgo = (n: number) =>
  new Date(now.getTime() - n * 60000).toISOString();

describe("ago", () => {
  it("speaks briefly, counting days on the artist's clock", () => {
    expect(ago(new Date(now.getTime() - 20_000), now, ZONE)).toBe("just now");
    expect(ago(new Date(now.getTime() - 5 * 60000), now, ZONE)).toBe(
      "5 min ago"
    );
    expect(ago(new Date(now.getTime() - 130 * 60000), now, ZONE)).toBe(
      "2 h ago"
    );
    // 11 pm the night before in Melbourne
    expect(ago(new Date("2026-12-17T12:00:00Z"), now, ZONE)).toBe("yesterday");
    expect(ago(new Date("2026-12-15T02:00:00Z"), now, ZONE)).toBe("Tue 15 Dec");
  });
});

describe("trackRequest", () => {
  const pending = (o = {}) => ({
    id: 9,
    amountCents: 60000,
    createdAt: minutesAgo(130),
    lastSentAt: minutesAgo(130),
    sendCount: 1,
    seenAt: null,
    expiresAt: "2026-12-20 02:00:00",
    ...o,
  });

  it("says when the link went", () => {
    expect(trackRequest({ pending: pending() }, now, ZONE)).toMatchObject({
      state: "sent",
      label: "Link sent 2 h ago",
      step: 1,
      requestId: 9,
      canSendAgain: true,
      sendCount: 1,
    });
  });

  it("says when it was seen, which outranks sent", () => {
    expect(
      trackRequest({ pending: pending({ seenAt: minutesAgo(5) }) }, now, ZONE)
    ).toMatchObject({ state: "seen", label: "Seen 5 min ago", step: 2 });
  });

  it("reads a database time (UTC, no zone) as well as ISO", () => {
    expect(
      trackRequest(
        { pending: pending({ lastSentAt: "2026-12-18 03:00:00" }) },
        now,
        ZONE
      )?.label
    ).toBe("Link sent 1 h ago");
  });

  it("an open link past its expiry is lapsed and cannot be sent again", () => {
    expect(
      trackRequest(
        { pending: pending({ expiresAt: "2026-12-18 03:00:00" }) },
        now,
        ZONE
      )
    ).toMatchObject({ state: "lapsed", label: "Lapsed", canSendAgain: false });
  });

  it("says Paid or Lapsed from the newest link once none is open", () => {
    expect(
      trackRequest({ latest: { id: 4, status: "paid" } }, now)
    ).toMatchObject({ state: "paid", label: "Paid", step: 3 });
    expect(
      trackRequest({ latest: { id: 4, status: "expired" } }, now)
    ).toMatchObject({ state: "lapsed", label: "Lapsed" });
    expect(
      trackRequest(
        {
          latest: {
            id: 4,
            status: "pending",
            expiresAt: "2026-12-18T03:00:00.000Z",
          },
        },
        now
      )?.state
    ).toBe("lapsed");
  });

  it("says nothing for a closed link, no link, or a client's view", () => {
    expect(trackRequest({ latest: { id: 4, status: "cancelled" } }, now)).toBe(
      null
    );
    expect(trackRequest({}, now)).toBeNull();
    // the client's summary has the link but none of the tracking fields
    expect(
      trackRequest(
        {
          pending: {
            id: 9,
            amountCents: 60000,
            expiresAt: "2026-12-18 03:00:00",
          },
        },
        now
      )
    ).toBeNull();
  });
});
