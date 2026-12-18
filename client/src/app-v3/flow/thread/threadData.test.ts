import { describe, expect, it } from "vitest";
import { isOwnMessage, isWritten, kindOf } from "./messageKind";
import { savedPlanMoney } from "./planMoney";
import {
  clockTime,
  dayTime,
  layoutStream,
  listFigure,
  listTime,
  moveRequestView,
  pillTone,
  pinnedLine,
  quickReplies,
  readRequestSummary,
  rowPreview,
} from "./threadData";

const now = new Date(2026, 11, 18, 15, 0);
const local = (d: number, h: number, m = 0) =>
  new Date(2026, 11, 18 + d, h, m).toISOString();

describe("times", () => {
  it("writes list times as today, yesterday or a date", () => {
    expect(listTime(local(0, 10, 40), now)).toBe("10:40 am");
    expect(listTime(local(-1, 22), now)).toBe("Yesterday");
    expect(listTime(local(-3, 9), now)).toBe("Tue 15 Dec");
    expect(listTime(new Date(2025, 5, 2).toISOString(), now)).toBe(
      "Mon 2 Jun 2025"
    );
    expect(listTime(null, now)).toBe("");
  });
  it("puts a comma only after a written date", () => {
    expect(dayTime(new Date(2026, 11, 19, 10), now)).toBe("Tomorrow 10:00 am");
    expect(dayTime(new Date(2026, 11, 24, 12, 30), now)).toBe(
      "Thu 24 Dec, 12:30 pm"
    );
    expect(clockTime(new Date(2026, 0, 1, 0, 5))).toBe("12:05 am");
  });
  it("reads the server's UTC strings", () => {
    const at = listTime("2026-12-18 03:00:00", now);
    expect(at).toMatch(/am|pm/);
  });
});

describe("the Messages list", () => {
  it("counts what is unread and names who from", () => {
    expect(
      listFigure(
        [
          { name: "Kai Nakamura", unreadCount: 2 },
          { name: "Mia Rossi", unreadCount: 1 },
          { name: "Lena Ortiz", unreadCount: 0 },
        ],
        "client"
      )
    ).toEqual({ figure: "3 unread", caption: "From Kai and Mia" });
    expect(
      listFigure(
        [
          { name: "A One", unreadCount: 1 },
          { name: "B Two", unreadCount: 1 },
          { name: "C Three", unreadCount: 1 },
          { name: "D Four", unreadCount: 1 },
        ],
        "artist"
      ).caption
    ).toBe("From A, B and 2 more");
    expect(
      listFigure([{ name: "Mia Rossi", unreadCount: 0 }], "client")
    ).toEqual({
      figure: "All read",
      caption: "Your conversation with Mia",
    });
    expect(listFigure([], "artist").figure).toBe("No messages");
  });
  it("marks the reader's own words only", () => {
    expect(
      rowPreview("Hi", { senderId: "me", messageType: "text" }, "me")
    ).toBe("You: Hi");
    expect(
      rowPreview("Photo", { senderId: "me", messageType: "image" }, "me")
    ).toBe("You: Photo");
    expect(
      rowPreview(
        "Booking update",
        { senderId: "me", messageType: "system" },
        "me"
      )
    ).toBe("Booking update");
    expect(
      rowPreview("Hi", { senderId: "them", messageType: "text" }, "me")
    ).toBe("Hi");
  });
});

describe("the stream", () => {
  const msg = (
    id: number,
    senderId: string,
    at: string,
    messageType = "text"
  ) => ({
    id,
    senderId,
    createdAt: at,
    messageType,
  });
  it("adds day lines and shows one time per run of words", () => {
    const list = [
      msg(1, "a", local(-1, 9)),
      msg(2, "a", local(0, 9)),
      msg(3, "a", local(0, 9, 5)),
      msg(4, "b", local(0, 9, 6)),
      msg(5, "b", local(0, 9, 30)),
      msg(6, "b", local(0, 9, 31), "system"),
    ];
    const out = layoutStream(list, now, m => m.messageType !== "system");
    expect(
      out.filter(e => e.kind === "day").map(e => e.kind === "day" && e.label)
    ).toEqual(["Yesterday", "Today"]);
    const ends = out.flatMap(e =>
      e.kind === "message" && e.endsRun ? [e.run.map(r => r.id)] : []
    );
    // a new day, another person, and a ten-minute gap each start a run; a system line stands alone
    expect(ends).toEqual([[1], [2, 3], [4], [5]]);
  });
});

describe("what a message is", () => {
  it("reads cards by the server's metadata before anything else", () => {
    expect(
      kindOf({
        messageType: "session_plan",
        content: "",
        metadata: '{"sessionPlanId":3}',
      })
    ).toEqual({ kind: "plan", planId: 3 });
    expect(
      kindOf({
        messageType: "system",
        content: "x",
        metadata: '{"type":"payment_request","bookingId":7}',
      })
    ).toEqual({ kind: "payreq", bookingId: 7 });
    expect(
      kindOf({ messageType: "studio_invite", content: "", metadata: null }).kind
    ).toBe("invite");
    expect(
      kindOf({
        messageType: "text",
        content: "x",
        metadata: '{"type":"project_proposal"}',
      }).kind
    ).toBe("legacy");
    expect(
      kindOf({
        messageType: "system",
        content: "x",
        metadata: '{"type":"reschedule_request","requestId":31}',
      })
    ).toEqual({ kind: "reschedule", requestId: 31 });
    expect(
      kindOf({
        messageType: "system",
        content: "Reminder sent: 2 forms to sign before the sitting.",
        metadata:
          '{"type":"forms_reminder","appointmentId":4,"pendingForms":2}',
      })
    ).toEqual({ kind: "forms", appointmentId: 4 });
  });
  it("tells photos, pills, requests and words apart", () => {
    const grid = kindOf({
      messageType: "system",
      content: JSON.stringify({
        type: "reference_grid",
        images: ["https://x.test/a.jpg"],
      }),
      metadata: null,
    });
    expect(grid).toEqual({
      kind: "grid",
      urls: ["https://x.test/a.jpg"],
      label: "Reference photos",
      fromRequest: true,
    });
    // part of the request the server writes: no Report link, no folding, no runs
    expect(isWritten(grid)).toBe(false);
    const shared = kindOf({
      messageType: "image",
      content: JSON.stringify({ images: ["https://x.test/c.jpg"] }),
      metadata: null,
    });
    expect(shared).toMatchObject({ kind: "grid", fromRequest: false });
    expect(isWritten(shared)).toBe(true);
    expect(
      kindOf({
        messageType: "image",
        content: "https://x.test/b.jpg",
        metadata: null,
      })
    ).toEqual({
      kind: "photo",
      url: "https://x.test/b.jpg",
    });
    // a photo message without a link is words saying it is unavailable, never a broken image
    expect(
      kindOf({ messageType: "image", content: "nope", metadata: null }).kind
    ).toBe("text");
    expect(
      kindOf({
        messageType: "balance_paid",
        content: "Balance paid",
        metadata: null,
      }).kind
    ).toBe("pill");
    const pill = kindOf({
      messageType: "system",
      content: "Session plan withdrawn",
      metadata: null,
    });
    expect(pill.kind).toBe("pill");
    expect(isWritten(pill)).toBe(false);
    expect(
      kindOf({ messageType: "text", content: "Hello", metadata: null }).kind
    ).toBe("text");
  });
  it("gives a request's photos to the client, though the server sends them from the artist", () => {
    for (const type of ["reference_grid", "placement_grid"]) {
      const k = kindOf({
        messageType: "system",
        content: JSON.stringify({ type, images: ["https://x.test/a.jpg"] }),
        metadata: null,
      });
      expect(isOwnMessage(k, "artist-kai", "client-sam", "client")).toBe(true);
      expect(isOwnMessage(k, "artist-kai", "artist-kai", "artist")).toBe(false);
    }
    const words = kindOf({
      messageType: "text",
      content: "Hi",
      metadata: null,
    });
    expect(isOwnMessage(words, "artist-kai", "artist-kai", "artist")).toBe(
      true
    );
    expect(isOwnMessage(words, "artist-kai", "client-sam", "client")).toBe(
      false
    );
    expect(isOwnMessage(words, "artist-kai", undefined, "client")).toBe(false);
  });
  it("reads the request summary the server writes", () => {
    const summary = readRequestSummary(
      "New booking request from Sam Carter\n\nPeonies on the forearm.\nSecond line.\nStyle: Fine line, Botanical\nPlacement: Left forearm\nSize: To discuss\nTimeframe: Next two months"
    );
    expect(summary).toEqual({
      idea: "Peonies on the forearm.\nSecond line.",
      facts: [
        { label: "Style", value: "Fine line, Botanical" },
        { label: "Placement", value: "Left forearm" },
        { label: "Timeframe", value: "Next two months" },
      ],
    });
    expect(readRequestSummary("Session plan withdrawn")).toBeNull();
  });
  it("colours a system line only when its words name a state", () => {
    expect(pillTone("Deposit paid · 2 sittings booked")).toBe("paid");
    expect(pillTone("Session plan withdrawn")).toBe("attention");
    expect(pillTone("Payment link sent again")).toBeNull();
    expect(pillTone("I’d like to use this voucher")).toBeNull();
  });
});

describe("the pinned line", () => {
  const base = { side: "client" as const, plans: [], next: null, now };
  const sitting = {
    id: 9,
    status: "confirmed",
    startsAt: new Date(2026, 11, 24, 10).toISOString(),
    sessionIndex: 1,
    sessionTotal: 2,
    remainingCents: 60000,
    pendingRequest: null,
  };
  it("puts money asked for first", () => {
    const pin = pinnedLine({
      ...base,
      sessions: [{ ...sitting, pendingRequest: { amountCents: 60000 } }],
      next: sitting,
    });
    expect(pin).toMatchObject({
      text: "Balance due, A$600.00",
      tone: "waiting",
      sessionId: 9,
    });
  });
  it("says a deposit is confirming, never paid, until the server records it", () => {
    const pin = pinnedLine({
      ...base,
      sessions: [],
      plans: [
        {
          id: 1,
          status: "pending",
          requiresDeposit: false,
          paymentState: "succeeded",
        },
      ],
    });
    expect(pin.text).toBe("Deposit confirming");
  });
  it("names the next sitting, then a waiting quote", () => {
    expect(
      pinnedLine({ ...base, sessions: [sitting], next: sitting })
    ).toMatchObject({
      text: "Thu 24 Dec, 10:00 am, sitting 1 of 2",
      calendar: true,
    });
    expect(
      pinnedLine({
        ...base,
        side: "artist",
        clientName: "Sam Carter",
        sessions: [],
        plans: [{ id: 1, status: "pending", requiresDeposit: true }],
      }).text
    ).toBe("Quote sent, Sam has not paid the deposit yet");
    expect(pinnedLine({ ...base, sessions: [] }).text).toBe(
      "No sitting booked"
    );
  });
});

describe("quick words", () => {
  it("fit the moment", () => {
    const today = {
      id: 1,
      status: "confirmed",
      startsAt: new Date(2026, 11, 18, 17).toISOString(),
      remainingCents: 0,
    };
    expect(
      quickReplies({
        side: "client",
        next: today,
        pendingQuote: false,
        balanceDue: false,
        now,
      })[0]
    ).toBe("On my way");
    expect(
      quickReplies({
        side: "artist",
        next: null,
        pendingQuote: true,
        balanceDue: false,
        now,
      })
    ).toContain("Any questions about the quote?");
  });
});

describe("a saved quote as the proposal drawing", () => {
  const item = {
    durationMinutes: 180,
    estimateCents: 80000,
    depositCents: 20000,
  };
  it("uses the server's own figures: pay today is deposit plus booking fee", () => {
    const out = savedPlanMoney({
      totalEstimateCents: 160000,
      depositTotalCents: 40000,
      platformFeeCents: 1360,
      items: [item, item],
    });
    expect(out?.minutes).toBe(180);
    expect(out?.money).toMatchObject({
      totalCents: 160000,
      eachCents: 80000,
      depositCents: 40000,
      feeCents: 1360,
      payTodayCents: 41360,
      pct: 25,
      onDayCents: 0,
    });
  });
  it("draws nothing for sittings that differ, or no sittings", () => {
    expect(
      savedPlanMoney({
        totalEstimateCents: 150000,
        depositTotalCents: 37500,
        platformFeeCents: 1275,
        items: [item, { ...item, durationMinutes: 240 }],
      })
    ).toBeNull();
    expect(
      savedPlanMoney({
        totalEstimateCents: 0,
        depositTotalCents: 0,
        platformFeeCents: 0,
        items: [],
      })
    ).toBeNull();
  });
});

describe("move requests", () => {
  it("reads who asked from the message", () => {
    expect(
      kindOf({
        messageType: "system",
        content: "Sam asked to move sitting 2",
        metadata:
          '{"type":"reschedule_request","requestId":32,"initiator":"client"}',
      })
    ).toEqual({ kind: "reschedule", requestId: 32, initiator: "client" });
    expect(
      kindOf({
        messageType: "system",
        content: "x",
        metadata: '{"type":"reschedule_request","requestId":31}',
      })
    ).toStrictEqual({ kind: "reschedule", requestId: 31 });
    // a later line about the same request is a pill, not a second card
    expect(
      kindOf({
        messageType: "system",
        content: "Move agreed. Sitting 2 is now Wed 13 Jan, 10:00 am.",
        metadata: '{"type":"reschedule_update","requestId":32}',
      }).kind
    ).toBe("pill");
  });

  it("gives the artist Agree and Decline on a client's ask", () => {
    expect(
      moveRequestView({
        status: "pending",
        initiator: "client",
        isClient: false,
        canAnswer: true,
        canWithdraw: false,
      })
    ).toEqual({
      over: "Move request",
      words: "Waiting for your answer",
      tone: "waiting",
      actions: ["accept", "decline"],
      fromLabel: "Now",
      toLabel: "Asked for",
      struck: "from",
    });
  });

  it("gives the client only Withdraw on their own ask", () => {
    const view = moveRequestView({
      status: "pending",
      initiator: "client",
      isClient: true,
      canAnswer: false,
      canWithdraw: true,
    });
    expect(view).toMatchObject({
      over: "Your move request",
      words: "Waiting for your artist’s answer",
      actions: ["withdraw"],
    });
  });

  it("keeps the artist's proposal as before", () => {
    expect(
      moveRequestView({ status: "pending", isClient: true })
    ).toMatchObject({
      over: "Reschedule proposal",
      words: "Waiting for your answer",
      actions: ["accept", "decline"],
      fromLabel: "From",
      toLabel: "To",
    });
    expect(
      moveRequestView({ status: "pending", isClient: false })
    ).toMatchObject({
      words: "Waiting for the client’s answer",
      actions: ["withdraw"],
    });
    expect(
      moveRequestView({ status: "expired", isClient: true })
    ).toMatchObject({
      words: "Expired, the original booking is unchanged",
      fromLabel: "Stays",
      struck: "to",
      actions: [],
    });
    expect(moveRequestView({ status: "accepted", isClient: true }).words).toBe(
      "Accepted, the date and balance are updated"
    );
  });

  it("closes a client's ask in plain words, with no buttons", () => {
    const view = (status: string) =>
      moveRequestView({ status, initiator: "client", isClient: false });
    expect(view("accepted")).toMatchObject({
      words: "Agreed, the sitting has moved",
      tone: "paid",
      fromLabel: "From",
      struck: "from",
      actions: [],
    });
    expect(view("declined").words).toBe("Declined, the sitting stays as it is");
    expect(view("withdrawn").words).toBe(
      "Withdrawn, the sitting stays as it is"
    );
    expect(view("expired")).toMatchObject({
      words: "Ran out, the sitting stays as it is",
      tone: "attention",
      struck: "to",
    });
  });

  it("works out the buttons from who asked when the server sends none", () => {
    expect(
      moveRequestView({
        status: "pending",
        initiator: "client",
        isClient: false,
      }).actions
    ).toEqual(["accept", "decline"]);
    expect(
      moveRequestView({
        status: "pending",
        initiator: "client",
        isClient: true,
      }).actions
    ).toEqual(["withdraw"]);
  });
});
