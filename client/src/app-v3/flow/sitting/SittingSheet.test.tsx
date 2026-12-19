import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  summary: null as any,
  rows: [] as any[] | null,
  calError: null as Error | null,
  notes: [] as any[] | null,
  notesFor: [] as unknown[],
  remind: vi.fn(),
  checkIns: [] as any[] | null,
  checkInsFor: [] as unknown[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "mara", role: "artist" } }),
}));
vi.mock("@/lib/trpc", () => {
  const query = (
    read: () => unknown,
    fail: () => Error | null = () => null
  ) => ({
    useQuery: () => ({
      data: read() ?? undefined,
      isLoading: read() == null && !fail(),
      error: fail(),
      refetch: () => {},
    }),
  });
  const mutation = {
    useMutation: () => ({
      isPending: false,
      mutate: () => {},
      mutateAsync: async () => ({}),
      reset: () => {},
    }),
  };
  return {
    trpc: {
      useUtils: () => ({
        appointments: {
          getArtistCalendar: { invalidate: async () => {} },
          invalidate: () => {},
        },
        projects: {
          summary: { invalidate: async () => {} },
          invalidate: () => {},
        },
        payouts: { invalidate: () => {} },
      }),
      artistSettings: {
        get: query(() => ({
          workSchedule: "[]",
          timeZone: "Australia/Brisbane",
          subscriptionTier: "free",
        })),
      },
      projects: { summary: query(() => m.summary) },
      aftercare: {
        checkIns: {
          useQuery: (input: unknown) => {
            m.checkInsFor.push(input);
            return {
              data: m.checkIns ?? undefined,
              isLoading: !m.checkIns,
              error: null,
            };
          },
        },
      },
      clientProfile: {
        getClientNotes: {
          useQuery: (input: unknown) => {
            m.notesFor.push(input);
            return { data: m.notes ?? undefined, isLoading: !m.notes };
          },
        },
      },
      forms: {
        remind: {
          useMutation: () => ({
            isPending: false,
            mutate: (
              vars: unknown,
              opts: {
                onSuccess?: (d: unknown) => void;
                onError?: (e: unknown) => void;
              }
            ) => {
              try {
                opts.onSuccess?.(m.remind(vars));
              } catch (error) {
                opts.onError?.(error);
              }
            },
          }),
        },
      },
      appointments: {
        getArtistCalendar: query(
          () => m.rows,
          () => m.calError
        ),
        update: mutation,
        reschedule: mutation,
        cancelSession: mutation,
      },
      dashboard: {
        requestPayment: mutation,
        recordManualPayment: mutation,
        resendPaymentRequest: mutation,
      },
      payouts: {
        refundPreview: query(() => undefined),
        refundTransaction: mutation,
      },
    },
  };
});

import { PracticeContext } from "@/features/practice/PracticeContext";
import { resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import { SittingContent, SittingSheetHost, nowExtras } from "./SittingSheet";
import { readSitting } from "./sittingData";
import { openSitting, resetSittingStore } from "./sittingStore";

const zone = "Australia/Brisbane";
const bne = (day: number, h: number, m = 0) =>
  Date.UTC(2027, 1, day, h - 10, m);
const db = (t: number) =>
  new Date(t).toISOString().slice(0, 19).replace("T", " ");
const iso = (t: number) => new Date(t).toISOString();
const row = (o: Record<string, unknown> = {}) => ({
  id: 1,
  conversationId: 11,
  clientName: "Hana Sato",
  projectName: "Half sleeve",
  sessionIndex: 2,
  sessionTotal: 4,
  sessionPlanId: 5,
  startTime: db(bne(4, 10)),
  endTime: db(bne(4, 14)),
  status: "confirmed",
  clientArrived: 0,
  totalExpectedAmountCents: 80000,
  totalPaidAmountCents: 20000,
  remainingBalanceCents: 60000,
  ...o,
});
const summary = (status = "confirmed") => ({
  conversationId: 11,
  client: { id: "hana", name: "Hana Sato", avatar: null },
  sessions: [
    {
      id: 1,
      timeZone: zone,
      projectName: "Half sleeve",
      startsAt: iso(bne(4, 10)),
      endsAt: iso(bne(4, 14)),
      status,
      sessionPlanId: 5,
      sessionIndex: 2,
      sessionTotal: 4,
      estimateCents: 80000,
      paidCents: status === "pending" ? 0 : 20000,
      remainingCents: status === "pending" ? 80000 : 60000,
      pendingRequest: null,
    },
  ],
  forms: [{ id: 1, appointmentId: 1, status: "signed" }],
  history: [],
});

function mount(children: React.ReactNode, path = "/calendar") {
  const location = memoryLocation({ path, record: true });
  render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <div className="tf-root">{children}</div>
    </Router>
  );
  return location;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(bne(4, 10, 20));
  m.summary = summary();
  m.rows = [row()];
  m.calError = null;
  m.notes = [];
  m.notesFor = [];
  m.checkIns = [];
  m.checkInsFor = [];
  m.remind.mockReset();
  m.remind.mockReturnValue({ remindedAt: new Date().toISOString() });
  resetSittingStore();
});
afterEach(() => {
  resetHeld();
  resetToasts();
  resetSittingStore();
  vi.useRealTimers();
});

describe("the Sitting sheet", () => {
  it("is drawn once, by the first host on the page, wherever it is opened from", async () => {
    mount(
      <>
        <SittingSheetHost />
        <SittingSheetHost />
      </>
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => openSitting({ appointmentId: 1, conversationId: 11 }));
    expect(screen.getAllByRole("dialog", { name: "Sitting" })).toHaveLength(1);
    const sheet = screen.getByRole("dialog", { name: "Sitting" });
    expect(
      within(sheet).getByRole("heading", { name: "Hana Sato" })
    ).toBeTruthy();
    expect(sheet).toHaveTextContent("Half sleeve, sitting 2 of 4");
    expect(sheet).toHaveTextContent("Today, 10:00 am to 2:00 pm");
  });

  it("closes when a link inside it leads to another page", async () => {
    mount(<SittingSheetHost />);
    act(() => openSitting({ appointmentId: 1, conversationId: 11 }));
    fireEvent.click(screen.getByRole("link", { name: "Message Hana" }));
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.queryByRole("dialog", { name: "Sitting" })).toBeNull();
  });
});

describe("the sitting's content", () => {
  it("shows who, when, what is ready and the money, with the Now card's step and no second way back in", () => {
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    const ready = screen.getByRole("group", { name: "Ready for the sitting" });
    expect(ready).toHaveTextContent("DepositA$200 paid");
    expect(ready).toHaveTextContent("FormsSigned");
    expect(ready).toHaveTextContent("ArrivedNot yet");
    expect(screen.getByText("to collect today")).toBeTruthy();
    expect(
      screen.getByRole("img", { name: /Paid A\$200, To pay today A\$600/ })
    ).toBeTruthy();
    expect(
      screen.getByRole("region", { name: /Now: Hana, Due now/ })
    ).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: /Open Hana’s sitting/ })
    ).toBeNull();
    const acts = screen.getByRole("group", { name: "More for Hana’s sitting" });
    expect(
      within(acts)
        .getAllByRole("link")
        .map(a => a.getAttribute("href"))
    ).toEqual(["/chat/11", "/projects/11?session=1"]);
    expect(
      within(acts).getByRole("button", { name: "Move Hana’s sitting" })
    ).toBeTruthy();
  });

  it("asks about a no-show in the More sheet, with No-show chosen", () => {
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Mark Hana as a no-show" })
    );
    expect(
      screen.getByRole("dialog", { name: "Cancel or change" })
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^No-show/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  it("opens straight onto the no-show question when Home asks for it", async () => {
    mount(
      <SittingContent
        sitting={{ appointmentId: 1, conversationId: 11, then: "noshow" }}
      />
    );
    // the same Flow sheet as the sitting's own No-show button, not a second, older confirmation
    expect(
      screen.getByRole("dialog", { name: "Cancel or change" })
    ).toBeTruthy();
    expect(
      await screen.findByRole("radio", { name: /^No-show/ })
    ).toHaveAttribute("aria-checked", "true");
  });

  it("does not offer Move until a sitting waiting for its deposit is confirmed", () => {
    m.summary = summary("pending");
    m.rows = [];
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(screen.getByText("Hana has not paid yet")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Move Hana’s sitting" })
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Cancel or change Hana’s sitting" })
    ).toBeTruthy();
  });

  it("on its own page, has no link back to that page and sends Message where the page asks", () => {
    mount(
      <SittingContent
        sitting={{ appointmentId: 1, conversationId: 11 }}
        inPage
        messageHref="/projects/11?session=1&view=Messages"
      />
    );
    const acts = screen.getByRole("group", { name: "More for Hana’s sitting" });
    expect(
      within(acts)
        .getAllByRole("link")
        .map(a => a.getAttribute("href"))
    ).toEqual(["/projects/11?session=1&view=Messages"]);
  });

  it("says plainly when the sitting is no longer there", () => {
    m.summary = { ...summary(), sessions: [] };
    m.rows = [];
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(screen.getByText("This sitting is no longer here")).toBeTruthy();
  });

  it("leaves a blocked time from another calendar to that calendar", () => {
    m.summary = null;
    m.rows = [row({ id: -3, clientName: "Dentist", conversationId: 0 })];
    mount(
      <SittingContent
        sitting={{ appointmentId: -3, startsAt: db(bne(4, 10)) }}
      />
    );
    expect(screen.getByText(/Manage it in that calendar/)).toBeTruthy();
  });
});

describe("a cancelled sitting still ahead", () => {
  const cancelled = () => {
    vi.setSystemTime(bne(2, 9));
    m.summary = summary("cancelled");
  };

  it("fills the time on the calendar it was opened from, closing the sheet, when the opener handles it", async () => {
    cancelled();
    m.rows = [];
    const onFill = vi.fn();
    const location = mount(<SittingSheetHost />, "/calendar");
    act(() => openSitting({ appointmentId: 1, conversationId: 11, onFill }));
    const sheet = screen.getByRole("dialog", { name: "Sitting" });
    expect(sheet).toHaveTextContent("This time is free again");
    fireEvent.click(
      within(sheet).getByRole("button", { name: "Fill this time" })
    );
    expect(onFill).toHaveBeenCalledWith(bne(4, 10), "2027-02-04");
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.queryByRole("dialog", { name: "Sitting" })).toBeNull();
    // nothing was asked of the address: the calendar opens Fill this day itself
    expect(location.history).toEqual(["/calendar"]);
  });

  it("links to the calendar's Fill this day when the opener does not handle it", () => {
    cancelled();
    m.rows = [];
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(
      screen.getByRole("link", { name: /Fill this time/ })
    ).toHaveAttribute("href", "/calendar?date=2027-02-04T12:00&fill=1");
  });

  it("makes no claim about the time while the day's calendar is loading", () => {
    cancelled();
    m.rows = null;
    mount(
      <SittingContent
        sitting={{
          appointmentId: 1,
          conversationId: 11,
          startsAt: iso(bne(4, 10)),
        }}
      />
    );
    expect(screen.getByText("Checking your calendar")).toBeTruthy();
    expect(screen.queryByText("The time has been filled")).toBeNull();
    expect(screen.queryByText(/Fill this time/)).toBeNull();
  });

  it("says only that it was cancelled when the day's calendar could not be read", () => {
    cancelled();
    m.rows = null;
    m.calError = new Error("Network down");
    mount(
      <SittingContent
        sitting={{
          appointmentId: 1,
          conversationId: 11,
          startsAt: iso(bne(4, 10)),
        }}
      />
    );
    expect(screen.getByText("This sitting was cancelled")).toBeTruthy();
    expect(screen.queryByText("The time has been filled")).toBeNull();
    expect(screen.queryByText("Checking your calendar")).toBeNull();
  });

  it("says the time has been filled only when another booking holds it", () => {
    cancelled();
    m.rows = [
      row({
        id: 9,
        clientName: "Theo Park",
        conversationId: 12,
        status: "confirmed",
      }),
    ];
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(screen.getByText("The time has been filled")).toBeTruthy();
  });
});

describe("a client in the chair", () => {
  it("is offered no No-show or Cancel, so there is no More", () => {
    m.rows = [row({ clientArrived: 1, actualStartTime: db(bne(4, 10, 17)) })];
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(
      screen.getByRole("group", { name: "Ready for the sitting" })
    ).toHaveTextContent("Arrived10:17 am");
    expect(
      screen.queryByRole("button", { name: "Cancel or change Hana’s sitting" })
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Move Hana’s sitting" })
    ).toBeNull();
  });
});

describe("before the sitting", () => {
  // Wednesday 3 February, the day before Hana's sitting
  beforeEach(() => {
    vi.setSystemTime(bne(3, 15));
    m.summary = {
      ...summary(),
      forms: [
        { id: 1, appointmentId: 1, status: "signed" },
        { id: 2, appointmentId: 1, status: "pending" },
        { id: 3, appointmentId: 1, status: "pending" },
      ],
    };
  });

  it("shows the artist's newest note about the client, read when the sheet opens", () => {
    m.notes = [
      {
        id: "n2",
        note: "Prefers a break every hour",
        createdAt: "2027-02-01 01:00:00",
      },
      { id: "n1", note: "Old note", createdAt: "2026-11-01 01:00:00" },
    ];
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    const note = screen.getByRole("region", { name: "Your note" });
    expect(note).toHaveTextContent("Prefers a break every hour");
    expect(note).toHaveTextContent("Only you see this.");
    expect(note).not.toHaveTextContent("Old note");
    expect(m.notesFor).toContainEqual({ clientId: "hana" });
  });

  it("shows no note card when there are no notes", () => {
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(screen.queryByRole("region", { name: "Your note" })).toBeNull();
  });

  it("reminds the client to sign, once, and says so", () => {
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(screen.getByText("2 forms to sign")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Remind Hana to sign the forms" })
    );
    expect(m.remind).toHaveBeenCalledWith({ appointmentId: 1 });
    expect(screen.getByRole("status")).toHaveTextContent("Reminder sent");
    expect(
      screen.getByRole("button", { name: "Reminder sent to Hana" })
    ).toBeDisabled();
  });

  it("shows the server's words when they were reminded today", () => {
    m.remind.mockImplementation(() => {
      throw Object.assign(
        new Error("You reminded them at 9:00 am on Wed 3 Feb."),
        { data: { code: "TOO_MANY_REQUESTS" } }
      );
    });
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Remind Hana to sign the forms" })
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "You reminded them at 9:00 am on Wed 3 Feb."
    );
    // it can be tried again later; nothing claims it was sent
    expect(
      screen.getByRole("button", { name: "Remind Hana to sign the forms" })
    ).not.toBeDisabled();
  });

  it("offers no reminder once every form is signed, or for a sitting not confirmed", () => {
    m.summary = summary();
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(screen.queryByRole("button", { name: /Remind Hana/ })).toBeNull();
  });
});

describe("the payment link from the calendar row", () => {
  const link = (o: Record<string, unknown> = {}) => ({
    id: 9,
    amountCents: 60000,
    createdAt: iso(bne(4, 14, 5)),
    lastSentAt: iso(bne(4, 14, 5)),
    sendCount: 1,
    seenAt: iso(bne(4, 14, 20)),
    expiresAt: iso(bne(6, 14)),
    expired: false,
    ...o,
  });

  it("tracks the link as Sent, Seen and Paid before the project summary has loaded", () => {
    vi.setSystemTime(bne(4, 14, 30));
    m.summary = null;
    m.rows = [
      row({
        status: "completed",
        clientArrived: 1,
        timeZone: zone,
        pendingRequest: link(),
      }),
    ];
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(
      screen.getByRole("region", { name: /Now: Hana, Balance requested/ })
    ).toBeTruthy();
    expect(
      screen.getByRole("list", {
        name: "Balance request: sent and seen, not paid yet",
      })
    ).toBeTruthy();
    expect(screen.getByText(/Seen 10 min ago/)).toBeTruthy();
  });

  it("shows an open link sent before the day as a tracker line, on the sitting's clock", () => {
    vi.setSystemTime(bne(2, 12));
    m.summary = null;
    m.rows = [
      row({
        timeZone: zone,
        pendingRequest: link({
          createdAt: iso(bne(2, 9)),
          lastSentAt: iso(bne(2, 9)),
          seenAt: null,
        }),
      }),
    ];
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(screen.getByText("Payment link: Link sent 3 h ago")).toBeTruthy();
  });

  it("tells the Now card what the row says, with or without a conversation", () => {
    const r = row({ status: "completed", pendingRequest: link() });
    const v = readSitting({ id: 1, row: r, now: bne(4, 15) })!;
    expect(
      nowExtras(v, { dayRows: [r], summaryLoading: true, error: null })
    ).toMatchObject({ pendingRequest: { id: 9 }, requestLoad: "ready" });
    const alone = readSitting({
      id: 1,
      row: { ...r, conversationId: null },
      now: bne(4, 15),
    })!;
    expect(
      nowExtras(alone, {
        dayRows: [{ ...r, conversationId: null }],
        summaryLoading: false,
        error: null,
      })
    ).toMatchObject({ pendingRequest: { id: 9 }, requestLoad: "ready" });
    // a row from before rows carried the link: wait for the summary, as before
    expect(
      nowExtras(v, { dayRows: [row()], summaryLoading: true, error: null })
    ).toEqual({ requestLoad: "loading" });
    // the summary has loaded and says nothing is open; the row names the lapsed link
    const lapsed = row({
      status: "completed",
      pendingRequest: link({ expired: true }),
    });
    expect(
      nowExtras(
        { ...v, pendingRequest: null },
        { dayRows: [lapsed], summaryLoading: false, error: null }
      )
    ).toMatchObject({ pendingRequest: null, lapsedRequest: { id: 9 } });
  });
});

describe("a finished sitting's healing check-ins", () => {
  beforeEach(() => {
    vi.setSystemTime(bne(6, 10));
    m.summary = summary("completed");
    m.rows = [row({ status: "completed", remainingBalanceCents: 0 })];
  });

  it("shows the client's check-ins day by day, with their note", () => {
    m.checkIns = [
      { day: 1, state: "good", note: null, createdAt: iso(bne(4, 20)) },
      {
        day: 2,
        state: "worried",
        note: "Quite warm around the edge",
        createdAt: iso(bne(5, 9)),
      },
    ];
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    const strip = screen.getByRole("region", { name: "Healing check-ins" });
    const items = within(strip).getAllByRole("listitem");
    expect(items.map(i => i.textContent)).toEqual([
      "Day 1: All good",
      "Day 2: Worried Quite warm around the edge",
    ]);
    expect(strip).toHaveTextContent("Only you and Hana see these.");
    expect(m.checkInsFor).toContainEqual({ appointmentId: 1 });
  });

  it("says so when the client has not checked in yet", () => {
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(
      screen.getByRole("region", { name: "Healing check-ins" })
    ).toHaveTextContent("Hana has not checked in yet.");
  });

  it("draws nothing while the check-ins load", () => {
    m.checkIns = null;
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(
      screen.queryByRole("region", { name: "Healing check-ins" })
    ).toBeNull();
  });

  it("is hidden in practice, which has no stored check-ins", () => {
    mount(
      <PracticeContext.Provider value={{ exit: () => {}, simulate: () => {} }}>
        <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
      </PracticeContext.Provider>
    );
    expect(
      screen.queryByRole("region", { name: "Healing check-ins" })
    ).toBeNull();
    expect(m.checkInsFor).toEqual([]);
  });

  it("is not shown before the sitting is finished", () => {
    vi.setSystemTime(bne(4, 10, 20));
    m.summary = summary();
    m.rows = [row()];
    mount(
      <SittingContent sitting={{ appointmentId: 1, conversationId: 11 }} />
    );
    expect(
      screen.queryByRole("region", { name: "Healing check-ins" })
    ).toBeNull();
    expect(m.checkInsFor).toEqual([]);
  });
});
