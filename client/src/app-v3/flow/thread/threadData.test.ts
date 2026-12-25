import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { beforeEach, describe, expect, it, vi } from "vitest";

// the thread's cards and composer, as the client sees them
const ui = vi.hoisted(() => ({
  rows: [] as unknown[],
  appointments: [] as unknown[],
  accepted: [] as unknown[],
  moved: [] as unknown[],
  bookingsAsked: 0,
  // the Messages list's search (conversations.search)
  searchAsked: [] as { q: string; limit: number }[],
  searchHits: [] as unknown[],
  searchFails: false,
  user: { id: "artist", role: "artist" },
  conversations: [] as unknown[],
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    waitlist: {
      list: {
        useQuery: (_: unknown, opts?: { enabled?: boolean }) => ({
          data: opts?.enabled === false ? undefined : ui.rows,
        }),
      },
      accept: {
        useMutation: () => ({
          isPending: false,
          error: null,
          mutate: (input: unknown) => ui.accepted.push(input),
        }),
      },
      takeAsMove: {
        useMutation: (opts?: { onSuccess?: () => void }) => ({
          isPending: false,
          error: null,
          mutate: (input: unknown) => {
            ui.moved.push(input);
            opts?.onSuccess?.();
          },
        }),
      },
    },
    conversations: {
      search: {
        useQuery: (
          input: { q: string; limit: number },
          opts?: { enabled?: boolean }
        ) => {
          if (opts?.enabled === false) return { data: undefined };
          ui.searchAsked.push(input);
          return ui.searchFails
            ? { data: undefined, error: new Error("down"), refetch: () => {} }
            : { data: ui.searchHits, error: null, refetch: () => {} };
        },
      },
      getOrCreate: {
        useMutation: () => ({ mutate: () => {}, error: null }),
      },
    },
    dashboard: {
      getArtistOverview: { useQuery: () => ({ data: undefined }) },
    },
    funnel: { getLeads: { useQuery: () => ({ data: undefined }) } },
    appointments: {
      getClientBookings: {
        useQuery: () => {
          ui.bookingsAsked++;
          return { data: { appointments: ui.appointments } };
        },
      },
    },
  },
}));
vi.mock("../../pages/Checkout", () => ({ BalanceCheckoutSheet: () => null }));
// the Messages list (pages/Inbox.tsx) around its search; the thread itself is drawn plainly
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: ui.user }),
}));
vi.mock("@/hooks/useConversations", () => ({
  useConversations: () => ({
    data: ui.conversations,
    isLoading: false,
    error: null,
    refetch: async () => {},
  }),
}));
vi.mock("@/features/chat/hooks/useInboxRequests", () => ({
  useInboxRequests: () => ({
    requestItems: [],
    isLoading: false,
    error: null,
    refetch: async () => {},
  }),
}));
vi.mock("@/features/chat/useArtistReferral", () => ({
  useArtistReferral: () => {},
}));
vi.mock("../../design/LockParts", () => ({ RequestPostcards: () => null }));
vi.mock("../sitting", () => ({ openSitting: () => {} }));
vi.mock("../../pages/Thread", async () => {
  const { createElement: h, useState } = await import("react");
  return {
    // the thread's last 100 messages hold 50 and 51; "Load older messages" adds 9
    Thread: ({ id }: { id: number }) => {
      const [older, setOlder] = useState(false);
      return h(
        "div",
        { "data-thread": id },
        older
          ? null
          : h(
              "button",
              {
                type: "button",
                className: "tf-thr-older",
                onClick: () => setOlder(true),
              },
              "Load older messages"
            ),
        older ? h("div", { "data-message-id": 9 }, "Old words") : null,
        h("div", { "data-message-id": 50 }, "Friday works"),
        h("div", { "data-message-id": 51 }, "See you then")
      );
    },
  };
});

import Inbox from "../../pages/Inbox";
import { PhotoMessage, WaitlistOfferCard } from "./Cards";
import { Composer } from "./Composer";
import { isOwnMessage, isWritten, kindOf } from "./messageKind";
import { savedPlanMoney } from "./planMoney";
import {
  clockTime,
  artistTime,
  layoutStream,
  listFigure,
  listTime,
  markMatches,
  messageFromSearch,
  messageHref,
  messageSearchRows,
  messageSearchTerm,
  moveRequestView,
  payByLine,
  pillTone,
  pinnedLine,
  quickReplies,
  readRequestSummary,
  rowPreview,
} from "./threadData";

// the samples are written on the device's clock, so the artist's zone is the device's here
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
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
    expect(artistTime(new Date(2026, 11, 19, 10), now, ZONE)).toBe(
      "Tomorrow 10:00 am"
    );
    expect(artistTime(new Date(2026, 11, 24, 12, 30), now, ZONE)).toBe(
      "Thu 24 Dec, 12:30 pm"
    );
    expect(clockTime(new Date(2026, 0, 1, 0, 5))).toBe("12:05 am");
  });
  it.each([
    ["Australia/Sydney", "Tomorrow 10:00 am"],
    ["Australia/Perth", "Sat 9 Jan, 7:00 am"],
    ["Pacific/Auckland", "Tomorrow 12:00 pm"],
  ])("says a sitting on the artist's clock in %s", (zone, words) => {
    // 10 am on Saturday 9 January in Sydney, read at 2 am there the day before (11 pm on the 7th in Perth)
    const sitting = new Date(Date.UTC(2027, 0, 8, 23));
    const read = new Date(Date.UTC(2027, 0, 7, 15));
    expect(artistTime(sitting, read, zone)).toBe(words);
    expect(payByLine(sitting, "client", read, zone).toLowerCase()).toContain(
      words.toLowerCase()
    );
  });
  it("says the year of a sitting when it is not this year", () => {
    expect(
      artistTime(
        new Date(Date.UTC(2027, 0, 8, 23)),
        new Date(Date.UTC(2026, 11, 18)),
        "Australia/Sydney"
      )
    ).toBe("Sat 9 Jan 2027, 10:00 am");
  });
  it("reads the server's UTC strings", () => {
    const at = listTime(now.toISOString().slice(0, 19).replace("T", " "), now);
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
  it("reads the request card from the server's booking_request metadata", () => {
    const k = kindOf({
      messageType: "system",
      senderId: "artist-kai",
      content:
        "New booking request from Sam Carter\n\nPeonies on the forearm.\nStyle: Old words\nPlacement: Old place\nSize: To discuss\nTimeframe: Flexible",
      metadata: JSON.stringify({
        type: "booking_request",
        leadId: 4,
        consultationId: 9,
        size: "Palm",
        timeframe: "Next month",
        styles: ["Fine line", "Botanical"],
        placement: "Left forearm",
        photoCount: 2,
        from: "client",
      }),
    });
    expect(k).toEqual({
      kind: "request",
      summary: {
        idea: "Peonies on the forearm.",
        facts: [
          { label: "Style", value: "Fine line, Botanical" },
          { label: "Placement", value: "Left forearm" },
          { label: "Size", value: "Palm" },
          { label: "Timeframe", value: "Next month" },
        ],
      },
    });
    // the request is the client's, whoever the row names as sender (the artist before a claim)
    expect(isOwnMessage(k, "artist-kai", "client-sam", "client")).toBe(true);
    expect(isOwnMessage(k, "client-sam", "artist-kai", "artist")).toBe(false);
    expect(isWritten(k)).toBe(false);
  });
  it("leaves out details the metadata does not give", () => {
    const k = kindOf({
      messageType: "system",
      content: "New booking request from Sam Carter\n\nA fern",
      metadata: JSON.stringify({
        type: "booking_request",
        size: null,
        timeframe: "Flexible",
        styles: [],
        placement: "",
      }),
    });
    expect(k).toEqual({
      kind: "request",
      summary: { idea: "A fern", facts: [] },
    });
  });
  it("still reads an older request with no metadata from its words", () => {
    const k = kindOf({
      messageType: "system",
      content:
        "New booking request from Sam Carter\n\nPeonies.\nStyle: Fine line\nSize: Palm",
      metadata: null,
    });
    expect(k).toEqual({
      kind: "request",
      summary: {
        idea: "Peonies.",
        facts: [
          { label: "Style", value: "Fine line" },
          { label: "Size", value: "Palm" },
        ],
      },
    });
  });
  it("reads a signed-in request as the card only when the client sent it", () => {
    const request = {
      messageType: "text",
      content:
        "Booking request from Sam\n\nStyle: Fine line\nSize: Palm\n\nDescription:\nA small fern\nRequested service: Flash",
      metadata: JSON.stringify({
        type: "booking_request",
        consultationId: 9,
        bookingRequestId: "abc",
        size: "Palm",
        timeframe: null,
        styles: ["Fine line"],
        placement: null,
      }),
    };
    expect(
      kindOf({ ...request, senderId: "client-sam" }, { clientId: "client-sam" })
    ).toEqual({
      kind: "request",
      summary: {
        idea: "A small fern\nRequested service: Flash",
        facts: [
          { label: "Style", value: "Fine line" },
          { label: "Size", value: "Palm" },
        ],
      },
    });
    // the artist's own message can carry metadata: it never poses as the client's request
    expect(
      kindOf({ ...request, senderId: "artist-kai" }, { clientId: "client-sam" })
        .kind
    ).toBe("text");
    // without knowing the client, it stays words, as before
    expect(kindOf({ ...request, senderId: "client-sam" }).kind).toBe("text");
  });
  it("shows the words a photo was sent with, and nothing else from its metadata", () => {
    expect(
      kindOf({
        messageType: "image",
        content: "https://x.test/b.jpg",
        metadata: JSON.stringify({ type: "photo", caption: "  The spot  " }),
      })
    ).toEqual({
      kind: "photo",
      url: "https://x.test/b.jpg",
      caption: "The spot",
    });
    expect(
      kindOf({
        messageType: "image",
        content: "https://x.test/b.jpg",
        metadata: JSON.stringify({ type: "photo", caption: "   " }),
      })
    ).toEqual({ kind: "photo", url: "https://x.test/b.jpg" });
    expect(
      kindOf({
        messageType: "image",
        content: "https://x.test/b.jpg",
        metadata: JSON.stringify({ type: "other", caption: "Hidden" }),
      })
    ).toEqual({ kind: "photo", url: "https://x.test/b.jpg" });
    // a caption on words is not a photo
    expect(
      kindOf({
        messageType: "text",
        content: "Hello",
        metadata: JSON.stringify({ type: "photo", caption: "x" }),
      })
    ).toEqual({ kind: "text" });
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
    timeZone: ZONE,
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
    const waiting = {
      ...sitting,
      status: "pending",
      paymentStatus: "pending_deposit",
    };
    expect(
      pinnedLine({ ...base, sessions: [waiting], next: waiting })
    ).toMatchObject({
      text: "Thu 24 Dec, 10:00 am, not confirmed yet",
      tone: "waiting",
      sessionId: 9,
    });
  });
});

describe("an older sitting once the artist corrects their zone", () => {
  // 11:30 pm on 18 December in Brisbane, 12:30 am on the 19th in Sydney
  const at = new Date("2026-12-18T13:30:00Z");
  const next = {
    id: 9,
    timeZone: "Australia/Brisbane",
    status: "confirmed",
    startsAt: "2026-12-19T00:00:00Z",
    sessionIndex: 1,
    sessionTotal: 1,
    remainingCents: 60000,
    pendingRequest: null,
  };
  const pin = (side: "artist" | "client", artistZone?: string) =>
    pinnedLine({ side, sessions: [next], plans: [], next, artistZone, now: at })
      .text;
  const words = (side: "artist" | "client", artistZone?: string) =>
    quickReplies({
      side,
      next,
      pendingQuote: false,
      balanceDue: false,
      artistZone,
      now: at,
    })[0];
  it("is read by the artist on their saved zone, like Home and Messages", () => {
    expect(pin("artist", "Australia/Sydney")).toBe(
      "Today 11:00 am, next sitting"
    );
    expect(words("artist", "Australia/Sydney")).toBe("Running 10 minutes late");
    expect(pin("artist")).toBe("Tomorrow 10:00 am, next sitting");
  });
  it("stays on the sitting's own zone for the client", () => {
    expect(pin("client", "Australia/Sydney")).toBe(
      "Tomorrow 10:00 am, next sitting"
    );
    expect(words("client", "Australia/Sydney")).toBe("Thanks");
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

describe("a photo with its caption", () => {
  it("shows the caption under the photo as plain words", () => {
    render(
      createElement(PhotoMessage, {
        url: "https://x.test/b.jpg",
        caption: "<b>The spot</b>",
        label: "Photo from Sam, open full size",
      })
    );
    const link = screen.getByRole("link", {
      name: "Photo from Sam, open full size",
    });
    expect(link.getAttribute("href")).toBe("https://x.test/b.jpg");
    expect(screen.getByText("<b>The spot</b>").tagName).toBe("FIGCAPTION");
  });
  it("is the photo alone without one", () => {
    const { container } = render(
      createElement(PhotoMessage, {
        url: "https://x.test/b.jpg",
        label: "Your photo, open full size",
      })
    );
    expect(container.querySelector("figcaption")).toBeNull();
  });
});

describe("sending a photo with a caption", () => {
  const props = (over: Record<string, unknown> = {}) => ({
    id: 3,
    name: "Sam",
    value: "",
    onChange: () => {},
    onSend: () => {},
    sending: false,
    onPhoto: vi.fn(),
    uploading: false,
    replies: [],
    messagingBlocked: false,
    blockedByMe: false,
    ...over,
  });
  const choose = (container: HTMLElement, file: File) =>
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
  const photo = () => new File(["x"], "fern.jpg", { type: "image/jpeg" });

  it("holds a chosen photo for a caption, then sends both", () => {
    const onSendPhoto = vi.fn();
    const p = props({ onSendPhoto });
    const { container } = render(createElement(Composer, p));
    const file = photo();
    choose(container, file);
    expect(onSendPhoto).not.toHaveBeenCalled();
    expect(p.onPhoto).not.toHaveBeenCalled();
    const box = screen.getByLabelText("Caption (optional)");
    expect(box.getAttribute("maxlength")).toBe("300");
    fireEvent.change(box, { target: { value: "  The spot  " } });
    fireEvent.click(screen.getByRole("button", { name: "Send photo" }));
    expect(onSendPhoto).toHaveBeenCalledWith(file, "The spot");
    expect(screen.queryByLabelText("Caption (optional)")).toBeNull();
  });

  it("sends with Enter, sends no caption when none is typed, and can be removed", () => {
    const onSendPhoto = vi.fn();
    const { container } = render(
      createElement(Composer, props({ onSendPhoto }))
    );
    choose(container, photo());
    fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));
    expect(onSendPhoto).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Photo to send" })).toBeNull();
    choose(container, photo());
    fireEvent.keyDown(screen.getByLabelText("Caption (optional)"), {
      key: "Enter",
    });
    expect(onSendPhoto).toHaveBeenCalledWith(expect.any(File), "");
  });

  it("sends a photo at once, as before, where no caption can be sent", () => {
    const p = props();
    const { container } = render(createElement(Composer, p));
    choose(container, photo());
    expect(p.onPhoto).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Caption (optional)")).toBeNull();
  });
});

describe("taking an earlier time as a move", () => {
  const meta = {
    type: "waitlist_offer",
    entryId: 45,
    startsAt: "2099-09-10T00:00:00.000Z",
    durationMinutes: 120,
    estimateCents: 30000,
    depositCents: 7500,
    expiresAt: "2099-09-09T12:00:00.000Z",
  };
  const sitting = (over: Record<string, unknown> = {}) => ({
    id: 50,
    conversationId: 3,
    status: "confirmed",
    startsAt: "2099-10-01T00:00:00.000Z",
    endsAt: "2099-10-01T02:00:00.000Z",
    timeZone: "Australia/Brisbane",
    ...over,
  });
  beforeEach(() => {
    ui.rows = [
      { id: 45, status: "offered", expired: false, conversationId: 3 },
    ];
    ui.appointments = [];
    ui.accepted = [];
    ui.moved = [];
    ui.bookingsAsked = 0;
  });

  it("offers the move when a booked sitting with this artist could take the time", () => {
    ui.appointments = [sitting()];
    const onChange = vi.fn();
    render(
      createElement(WaitlistOfferCard, {
        metadata: meta,
        side: "client",
        onChange,
      })
    );
    const move = screen.getByRole("button", {
      name: "Take it, move my sitting",
    });
    expect(move.getAttribute("aria-describedby")).toBe("offer-45-move");
    expect(
      screen.getByText(/Moving keeps what you paid for your Thu 1 Oct sitting/)
    ).toBeTruthy();
    // booking it as well is still there
    expect(
      screen.getByRole("button", { name: "Take it, review the deposit" })
    ).toBeTruthy();
    fireEvent.click(move);
    expect(ui.moved).toEqual([{ id: 45, appointmentId: 50 }]);
    expect(ui.accepted).toEqual([]);
    expect(onChange).toHaveBeenCalled();
  });

  it("offers no move without a confirmed, later sitting of the same length in this thread", () => {
    for (const other of [
      sitting({ status: "pending" }),
      sitting({ conversationId: 4 }),
      sitting({ endsAt: "2099-10-01T03:00:00.000Z" }),
      sitting({
        startsAt: "2099-09-01T00:00:00.000Z",
        endsAt: "2099-09-01T02:00:00.000Z",
      }),
    ]) {
      ui.appointments = [other];
      const { unmount } = render(
        createElement(WaitlistOfferCard, {
          metadata: meta,
          side: "client",
          onChange: () => {},
        })
      );
      expect(
        screen.queryByRole("button", { name: "Take it, move my sitting" })
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Take it, review the deposit" })
      ).toBeTruthy();
      unmount();
    }
  });

  it("never reads the client's bookings for the artist, or once the offer has closed", () => {
    render(
      createElement(WaitlistOfferCard, {
        metadata: meta,
        side: "artist",
        onChange: () => {},
      })
    );
    ui.rows = [{ id: 45, status: "cancelled", conversationId: 3 }];
    render(
      createElement(WaitlistOfferCard, {
        metadata: meta,
        side: "client",
        onChange: () => {},
      })
    );
    expect(ui.bookingsAsked).toBe(0);
    expect(
      screen.queryByRole("button", { name: "Take it, move my sitting" })
    ).toBeNull();
  });
});

describe("searching message words", () => {
  it("asks the server only from 2 characters, trimmed, up to 100", () => {
    expect(messageSearchTerm("")).toBeNull();
    expect(messageSearchTerm(" a ")).toBeNull();
    expect(messageSearchTerm("  fr ")).toBe("fr");
    expect(messageSearchTerm("x".repeat(150))).toBe("x".repeat(100));
  });

  it("measures the 100 limit as the server does, never splitting an emoji", () => {
    const emoji = "\u{1F600}".repeat(60);
    const term = messageSearchTerm(emoji)!;
    // 50 emoji are 100 UTF-16 units: the server's max(100) takes them
    expect(term).toBe("\u{1F600}".repeat(50));
    expect(term.length).toBe(100);
    const mixed = messageSearchTerm(`${"x".repeat(99)}\u{1F600}yz`)!;
    expect(mixed).toBe("x".repeat(99));
    expect(mixed).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it("marks every match, ignoring case, and leaves odd text unmarked", () => {
    expect(markMatches("Friday or friday?", "FRIDAY")).toEqual([
      { text: "Friday", match: true },
      { text: " or ", match: false },
      { text: "friday", match: true },
      { text: "?", match: false },
    ]);
    expect(markMatches("50% off", "%")).toEqual([
      { text: "50", match: false },
      { text: "%", match: true },
      { text: " off", match: false },
    ]);
    expect(markMatches("İstanbul trip", "trip")).toEqual([
      { text: "İstanbul trip", match: false },
    ]);
  });

  it("marks words typed with extra spaces in the folded snippet", () => {
    expect(markMatches("…see you Friday", " see  \tyou ")).toEqual([
      { text: "…", match: false },
      { text: "see you", match: true },
      { text: " Friday", match: false },
    ]);
  });

  it("opens a match at its message, and reads only a whole number back", () => {
    expect(messageHref(2, 50)).toBe("/chat/2?message=50");
    expect(messageFromSearch("?message=50")).toBe(50);
    expect(messageFromSearch("message=50&x=1")).toBe(50);
    for (const bad of [
      "",
      "?message=",
      "?message=0",
      "?message=5x",
      "?message=-1",
    ])
      expect(messageFromSearch(bad)).toBeNull();
  });

  it("names each match from the reader's own list, never from the server", () => {
    const rows = messageSearchRows(
      [
        {
          messageId: 50,
          conversationId: 2,
          createdAt: local(0, 10, 40),
          fromMe: true,
          snippet: "Friday works",
        },
        {
          messageId: 7,
          conversationId: 99,
          createdAt: null,
          fromMe: false,
          snippet: "friday?",
        },
      ],
      [{ id: 2, otherUser: { name: "Mia Wong", avatar: "m.png" } }],
      "friday",
      now
    );
    expect(rows[0]).toMatchObject({
      key: "2-50",
      name: "Mia Wong",
      avatar: "m.png",
      time: "10:40 am",
      prefix: "You: ",
      label: "Mia Wong, 10:40 am: You: Friday works",
      href: "/chat/2?message=50",
    });
    expect(rows[1]).toMatchObject({
      name: "Conversation",
      avatar: null,
      time: "",
      prefix: "",
      label: "Conversation: friday?",
    });
  });
});

describe("the Messages list's search", () => {
  const mia = {
    id: 2,
    artistId: "artist",
    clientId: "mia",
    otherUser: { name: "Mia Wong", role: "client" },
    unreadCount: 0,
    lastMessage: {
      content: "See you then",
      messageType: "text",
      senderId: "mia",
      createdAt: local(0, 9),
    },
  };
  const hit = {
    messageId: 9,
    conversationId: 2,
    createdAt: local(-3, 9),
    fromMe: false,
    snippet: "Could we do a Friday instead?",
  };
  const show = (path = "/conversations") => {
    const location = memoryLocation({ path, record: true });
    render(
      createElement(
        Router,
        { hook: location.hook, searchHook: location.searchHook },
        createElement(Inbox)
      )
    );
    return location;
  };
  const type = (words: string) =>
    fireEvent.change(screen.getByLabelText("Search names and messages"), {
      target: { value: words },
    });

  beforeEach(() => {
    ui.searchAsked = [];
    ui.searchHits = [hit];
    ui.searchFails = false;
    ui.conversations = [mia];
  });

  it("filters names at once and asks for message words after a pause, from 2 characters", async () => {
    show();
    type("f");
    expect(screen.queryByRole("heading", { name: "Messages" })).toBeNull();
    type("fr");
    // still typing: nothing asked yet
    expect(ui.searchAsked).toEqual([]);
    expect(screen.getByText("Searching your messages…")).toBeTruthy();
    const row = await screen.findByRole(
      "link",
      { name: /^Mia Wong, .*: Could we do a Friday instead\?$/ },
      { timeout: 2000 }
    );
    expect(ui.searchAsked.at(-1)).toEqual({ q: "fr", limit: 20 });
    expect(row.getAttribute("href")).toBe("/chat/2?message=9");
    expect(row.querySelector("mark")?.textContent).toBe("Fr");
    expect(screen.getByRole("heading", { name: "Messages" })).toBeTruthy();
  });

  it("says calmly when no message matches, and when the search fails", async () => {
    ui.searchHits = [];
    show();
    type("zebra");
    expect(
      await screen.findByText(
        "No names or messages match “zebra”.",
        undefined,
        { timeout: 2000 }
      )
    ).toBeTruthy();
    ui.searchFails = true;
    type("zebras");
    expect(
      await screen.findByText("Message search couldn’t load.", undefined, {
        timeout: 2000,
      })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("opens the thread at the message, loading older messages to reach it", async () => {
    const location = show();
    type("friday");
    const row = await screen.findByRole(
      "link",
      { name: /Could we do a Friday instead/ },
      { timeout: 2000 }
    );
    fireEvent.click(row);
    expect(location.history?.at(-1)).toBe("/chat/2?message=9");
    const found = await screen.findByText("Old words", undefined, {
      timeout: 3000,
    });
    await screen.findByText(
      "Showing the message you searched for.",
      undefined,
      { timeout: 3000 }
    );
    expect(document.activeElement).toBe(found);
    expect(found.style.outline).toContain("var(--tf-accent)");
    // coming back to the list keeps the words, until the box is cleared
    cleanup();
    show();
    const box = screen.getByLabelText(
      "Search names and messages"
    ) as HTMLInputElement;
    expect(box.value).toBe("friday");
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    cleanup();
    show();
    expect(
      (screen.getByLabelText("Search names and messages") as HTMLInputElement)
        .value
    ).toBe("");
  });

  it("says so when the message is not in the conversation", async () => {
    vi.useFakeTimers();
    try {
      show("/chat/2?message=77");
      await act(async () => {
        vi.advanceTimersByTime(20000);
      });
      expect(
        screen.getByText("That message couldn’t be found in this conversation.")
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
