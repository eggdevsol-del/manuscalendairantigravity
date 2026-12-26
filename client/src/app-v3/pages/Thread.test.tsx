import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/* The open chat itself, with the shapes projects.summary, offers.conversation and messages.list send.
   The sittings were booked while the artist's zone was Brisbane; they have since corrected it to Sydney,
   an hour ahead in January. */
const m = vi.hoisted(() => ({
  user: { id: "artist", role: "artist", name: "Kai" },
  data: {} as Record<string, unknown>,
  asked: {} as Record<string, number>,
  openQuote: vi.fn(),
}));
vi.mock("../flow/quote", () => ({
  openQuote: m.openQuote,
  QuoteSheetHost: () => null,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: m.user, loading: false, refresh: () => {} }),
}));
vi.mock("@/lib/trpc", () => {
  // one refetch per procedure, as React Query keeps it between renders
  const refetches = new Map<string, () => Promise<unknown>>();
  const refetch = (key: string) => {
    if (!refetches.has(key))
      refetches.set(key, async () => {
        m.asked[key] = (m.asked[key] ?? 0) + 1;
        return {};
      });
    return refetches.get(key)!;
  };
  // any procedure a test does not name answers with nothing
  const node = (key: string): any =>
    new Proxy(() => undefined, {
      apply: () => undefined,
      get: (_t, name: string) => {
        if (name === "useQuery")
          return (_input?: unknown, o?: { enabled?: boolean }) => ({
            data: o?.enabled === false ? undefined : m.data[key],
            isLoading: false,
            error: null,
            refetch: refetch(key),
          });
        if (name === "useMutation")
          return () => ({
            isPending: false,
            error: null,
            mutate: vi.fn(),
            mutateAsync: vi.fn(),
            reset: () => {},
          });
        if (name === "useUtils") return () => node("utils");
        return node(key ? `${key}.${name}` : name);
      },
    });
  return { trpc: node("") };
});
vi.mock("@/components/modals/EditBookingModal", () => ({
  EditBookingModal: () => null,
}));
vi.mock("./Checkout", () => ({
  SessionPlanCheckoutSheet: () => null,
  BalanceCheckoutSheet: () => null,
}));

import { Thread } from "./Thread";

const sitting = (over = {}) => ({
  id: 501,
  timeZone: "Australia/Brisbane",
  title: "Koi sleeve",
  projectName: "Koi sleeve",
  startsAt: "2027-01-12T00:00:00Z",
  endsAt: "2027-01-12T03:00:00Z",
  status: "pending",
  sessionPlanId: null,
  sessionIndex: 1,
  sessionTotal: 1,
  paymentStatus: "pending_deposit",
  pendingRequest: null,
  lapsedRequest: null,
  rescheduled: false,
  estimateCents: 40000,
  paidCents: 0,
  remainingCents: 40000,
  ...over,
});
const summary = (sessions: object[]) => ({
  conversationId: 101,
  artist: { id: "artist", name: "Kai", avatar: null },
  client: { id: "sam", name: "Sam Carter", avatar: null },
  location: null,
  artistTimeZone: "Australia/Sydney",
  sessions,
  plans: [],
  history: [],
  forms: [],
  briefs: [],
});
const message = (over = {}) => ({
  id: 7,
  conversationId: 101,
  senderId: "artist",
  content: "Booking proposal",
  messageType: "text",
  metadata: null as string | null,
  readBy: null,
  createdAt: "2027-01-10 01:00:00",
  ...over,
});
const as = (side: "artist" | "client") => {
  m.user =
    side === "artist"
      ? { id: "artist", role: "artist", name: "Kai" }
      : { id: "sam", role: "client", name: "Sam Carter" };
  m.data["auth.me"] = m.user;
  m.data["conversations.getById"] = {
    id: 101,
    artistId: "artist",
    clientId: "sam",
    leadId: null,
    otherUser:
      side === "artist"
        ? { id: "sam", name: "Sam Carter" }
        : { id: "artist", name: "Kai Nakamura" },
  };
};
const { hook, searchHook } = memoryLocation({ path: "/chat/101" });
const ui = () => (
  <Router hook={hook} searchHook={searchHook}>
    <Thread id={101} />
  </Router>
);
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // jsdom has none; nothing here depends on what is scrolled into view
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  at("2027-01-10T02:00:00Z");
  m.asked = {};
  m.data = {
    "messages.list": [],
    "projects.summary": summary([sitting()]),
    "offers.conversation": { offers: [] },
    "safety.conversationStatus": {
      blockedByMe: false,
      messagingBlocked: false,
    },
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the clock in the open chat", () => {
  it.each([
    ["artist", /12 Jan,? 11:00 am/, /10:00/],
    ["client", /12 Jan,? 10:00 am/, /11:00/],
  ] as const)(
    "is one clock for the %s on the pinned line, the proposal card and its review",
    (side, right, wrong) => {
      as(side);
      m.data["messages.list"] = [
        message({
          metadata: JSON.stringify({
            type: "project_proposal",
            status: "pending",
            serviceName: "Koi sleeve",
            totalCost: 400,
            depositAmount: 100,
            sittings: 1,
            serviceDuration: 180,
            dates: ["2027-01-12T00:00:00.000Z"],
            appointmentIds: [501],
          }),
        }),
      ];
      render(ui());
      expect(
        screen.getByRole("button", { name: /Open the sitting|Open my booking/ })
      ).toHaveTextContent(right);
      const card = screen.getByRole("list", { name: "Sitting dates" });
      expect(card).toHaveTextContent(right);
      fireEvent.click(screen.getByRole("button", { name: "Review quote" }));
      const time = side === "artist" ? "11:00 am" : "10:00 am";
      expect(screen.getByText(new RegExp(`^${time}.*180m$`))).toBeTruthy();
      expect(document.body.textContent).not.toMatch(wrong);
    }
  );

  it("counts today on that clock for the quick replies", () => {
    // 12:30 am tomorrow in Sydney, 11:30 pm tonight in Brisbane
    at("2027-01-11T12:00:00Z");
    m.data["projects.summary"] = summary([
      sitting({
        status: "confirmed",
        startsAt: "2027-01-11T13:30:00Z",
        endsAt: "2027-01-11T15:30:00Z",
      }),
    ]);
    as("artist");
    const view = render(ui());
    expect(screen.getByText("See you then")).toBeTruthy();
    expect(screen.queryByText("Running 10 minutes late")).toBeNull();
    view.unmount();
    as("client");
    render(ui());
    expect(screen.getByText("On my way")).toBeTruthy();
  });

  it("says an offer's deadline on the artist's clock to both people", () => {
    m.data["offers.conversation"] = {
      offers: [
        {
          id: 3,
          rules: {
            name: "Summer offer",
            description: "",
            kind: "discount",
            valueType: "percentage",
            value: 10,
            currency: "AUD",
            eligibility: "new",
            expiresAt: "2027-02-17T12:59:59.000Z",
            sittingFrom: null,
            sittingUntil: null,
            backgroundImageUrl: "",
          },
          remainingValue: 10,
          issuedAt: "2027-01-09T00:00:00.000Z",
          requestedAt: "2027-01-09T01:00:00.000Z",
          status: "discussing",
          planId: null,
        },
      ],
    };
    const elsewhere =
      Intl.DateTimeFormat().resolvedOptions().timeZone !== "Australia/Sydney";
    for (const side of ["artist", "client"] as const) {
      as(side);
      const view = render(ui());
      expect(screen.getByText(/Confirm by Wed 17 Feb, 11:59 pm/)).toBeTruthy();
      expect(screen.queryAllByText("Times are in Sydney time.")).toHaveLength(
        elsewhere ? 1 : 0
      );
      view.unmount();
    }
  });
});

describe("a request nobody has claimed", () => {
  beforeEach(() => {
    as("artist");
    m.data["conversations.getById"] = {
      id: 101,
      artistId: "artist",
      clientId: null,
      leadId: 9,
      otherUser: { name: "Sam Carter" },
    };
    m.data["projects.summary"] = summary([]);
  });
  const key = "sessionPlans.clientNotEmailed";

  it("says the client was not emailed, and asks again after each send", async () => {
    m.data[key] = { notEmailed: false };
    m.data["messages.list"] = [message({ content: "Hi Sam" })];
    const view = render(ui());
    expect(screen.getByText(/email them a link to read it/)).toBeTruthy();
    const before = m.asked[key];
    // still on its way to the server: nothing to ask yet
    m.data["messages.list"] = [
      message({ content: "Hi Sam" }),
      message({ id: -5, content: "Still keen?" }),
    ];
    await act(async () => view.rerender(ui()));
    expect(m.asked[key]).toBe(before);
    m.data["messages.list"] = [
      message({ content: "Hi Sam" }),
      message({ id: 8, content: "Still keen?" }),
    ];
    await act(async () => view.rerender(ui()));
    expect(m.asked[key]).toBe(before + 1);
    m.data[key] = { notEmailed: true };
    await act(async () => view.rerender(ui()));
    expect(screen.getByRole("note")).toHaveTextContent(
      /saved, but we could not email them.*Contact them yourself\./
    );
    expect(screen.queryByText(/email them a link to read it/)).toBeNull();
    m.data[key] = { notEmailed: true, emailOff: true };
    await act(async () => view.rerender(ui()));
    expect(screen.getByRole("note")).toHaveTextContent(
      /Tattoi can’t send email right now, so contact them yourself\./
    );
  });

  it("is never asked about once the client has an account", () => {
    m.data[key] = { notEmailed: true };
    m.data["messages.list"] = [message()];
    as("artist");
    render(ui());
    expect(m.asked[key]).toBeUndefined();
    expect(screen.queryByText(/could not email/)).toBeNull();
  });
});

describe("quoting a request from the open chat", () => {
  // the client's own message, as consultations.create writes it
  const request = (over = {}) =>
    message({
      id: 20,
      senderId: "sam",
      content:
        "Booking request from Sam Carter\n\nPlacement: Arm\nSize: Large\n\nDescription:\nKoi and waves\nRequested service: Full sleeve",
      metadata: JSON.stringify({
        type: "booking_request",
        consultationId: 6,
        size: "Large",
        timeframe: null,
        styles: null,
        placement: "Arm",
      }),
      createdAt: "2027-01-09 01:00:00",
      ...over,
    });
  // as projects.summary sends a quote
  const plan = (over = {}) => ({
    id: 70,
    status: "accepted",
    requiresDeposit: false,
    depositRecorded: true,
    paymentState: null,
    projectName: "Old piece",
    estimateCents: 40000,
    depositCents: 10000,
    createdAt: "2026-06-01 01:00:00",
    ...over,
  });
  const theirs = {
    conversationId: 101,
    leadId: null,
    consultationId: 6,
    request: {
      projectDescription: "Koi and waves\nRequested service: Full sleeve",
      estimatedSize: "Large",
      placement: "Arm",
    },
  };
  const withPlans = (plans: object[]) => {
    m.data["projects.summary"] = { ...summary([]), plans };
  };
  const topBar = () =>
    fireEvent.click(screen.getByRole("button", { name: "Quote Sam" }));
  beforeEach(() => {
    m.openQuote.mockClear();
    as("artist");
    m.data["messages.list"] = [request()];
  });

  it("offers it on a returning client's request, and sends its words from every opener", () => {
    withPlans([plan()]);
    render(ui());
    fireEvent.click(screen.getByRole("button", { name: "Quote this" }));
    expect(m.openQuote).toHaveBeenLastCalledWith(theirs);
    topBar();
    expect(m.openQuote).toHaveBeenLastCalledWith(theirs);
    fireEvent.click(screen.getByRole("button", { name: "Conversation tools" }));
    fireEvent.click(screen.getByRole("button", { name: "Book in" }));
    expect(m.openQuote).toHaveBeenCalledTimes(3);
    expect(m.openQuote).toHaveBeenLastCalledWith(theirs);
  });

  it("stops offering it on the card once quoted, and starts afresh once that quote is accepted", () => {
    withPlans([plan({ status: "pending", createdAt: "2027-01-09 05:00:00" })]);
    const view = render(ui());
    expect(screen.queryByRole("button", { name: "Quote this" })).toBeNull();
    topBar();
    expect(m.openQuote).toHaveBeenLastCalledWith(theirs);
    view.unmount();
    withPlans([plan({ createdAt: "2027-01-09 05:00:00" })]);
    render(ui());
    topBar();
    expect(m.openQuote).toHaveBeenLastCalledWith({ conversationId: 101 });
  });

  it("quotes the public form's request by its lead", () => {
    withPlans([]);
    m.data["messages.list"] = [
      request({
        senderId: "artist",
        messageType: "system",
        content:
          "New booking request from Sam Carter\n\nA fern\nStyle: \nPlacement: Arm\nSize: Small\nTimeframe: Flexible",
        metadata: JSON.stringify({
          type: "booking_request",
          leadId: 9,
          consultationId: 7,
          size: "Small",
          placement: "Arm",
        }),
      }),
    ];
    render(ui());
    topBar();
    expect(m.openQuote).toHaveBeenLastCalledWith(
      expect.objectContaining({ leadId: 9, consultationId: null })
    );
  });

  it("stays folded away when the artist blocked them", () => {
    withPlans([]);
    m.data["safety.conversationStatus"] = {
      blockedByMe: true,
      messagingBlocked: true,
    };
    render(ui());
    expect(screen.queryByText(/Koi and waves/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show messages" }));
    expect(screen.getByText(/Koi and waves/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Quote this" })).toBeNull();
  });
});
