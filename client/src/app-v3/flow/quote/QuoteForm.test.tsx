import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { outsideHoursKey } from "@shared/businessHours";
import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import type { QuoteMocks } from "./quoteTestKit";

const m = vi.hoisted(
  () => ({ native: false }) as QuoteMocks & { native: boolean }
);
vi.mock("@/lib/trpc", async () =>
  (await import("./quoteTestKit")).trpcModule(m)
);
vi.mock("../../data/useSavedDays", async () =>
  (await import("./quoteTestKit")).savedDaysModule(m)
);
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist-1", role: "artist" } }),
}));
vi.mock("@/lib/platform", () => ({ isNativeApp: () => m.native }));
vi.mock("../calendar/CalendarPick", () => ({ CalendarPick: () => null }));

import { NOW, ZONE, at, freshMocks } from "./quoteTestKit";
import { QuoteForm, type QuoteFormProps } from "./QuoteForm";
import { hasQuoteOpener } from "../calendar/entryPoints";
import { ArtistQuoteHost, QuoteSheetHost, closeQuote, openQuote } from ".";

const MIN = 60000;

function mount(props: QuoteFormProps = {}) {
  const location = memoryLocation({ path: "/calendar" });
  return render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <ToastHost />
      <div className="tf-root">
        <QuoteForm mode="inline" {...props} />
      </div>
    </Router>
  );
}
const chosen = () =>
  screen
    .getByRole("group", { name: "Suggested times" })
    .querySelector('[aria-pressed="true"]')?.textContent;
const thumb = () =>
  screen.getByRole("button", { name: /Press Enter to confirm$/ });
const slide = () => fireEvent.keyDown(thumb(), { key: "Enter" });
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
};
const hold = async () => {
  act(() => {
    vi.advanceTimersByTime(UNDO_MS);
  });
  await settle();
};
const rory = () => ({
  id: 12,
  clientName: "Rory Bennett",
  clientFirstName: "Rory",
  clientEmail: "rory@example.com",
  clientPhone: null,
  clientId: "rory",
  conversationId: 21,
  estimatedSize: "medium",
  preferredTimeframe: "within-a-month",
  placement: "forearm",
  stylePreferences: ["Fine line"],
  referenceImages: ["/uploads/peony.jpg"],
  projectDescription: "A fine-line peony on my inner forearm.",
  createdAt: new Date(NOW - 2 * 3600000).toISOString(),
  status: "new",
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  freshMocks(m);
  m.native = false;
});
afterEach(() => {
  act(() => {
    resetHeld();
    resetToasts();
    closeQuote();
  });
  vi.useRealTimers();
});

describe("a quote for a request", () => {
  it("opens filled in: the request, a likely service and the next free time in the artist's hours", () => {
    m.lead = rory();
    m.conversation = {
      id: 21,
      clientId: "rory",
      otherUser: { name: "Rory Bennett" },
    };
    mount({ leadId: 12 });
    expect(
      screen.getByText("A fine-line peony on my inner forearm.")
    ).toBeTruthy();
    expect(screen.getByText("Asked 2 h ago")).toBeTruthy();
    expect(
      screen.getByRole("img", { name: "Reference 1 from Rory" })
    ).toBeTruthy();
    // a medium request starts from the two-hour service
    expect(
      screen
        .getByRole("button", { name: /Flash piece/ })
        .getAttribute("aria-pressed")
    ).toBe("true");
    // Tuesday is booked until 1 and breaks from 1 to 2, so the first free time is 2:00 pm
    const times = screen.getByRole("group", { name: "Suggested times" });
    const first = times.querySelector('[aria-pressed="true"]');
    expect(first?.textContent).toBe("Tomorrow2:00 pm");
    expect(
      screen.getByText("Dates are not held until Rory pays the deposit")
    ).toBeTruthy();
    // the money is the shared split on the Free plan's fixed deposit
    expect(screen.getByText(/Fixed at 25% on Free/)).toBeTruthy();
    expect(screen.getByText("Rory pays today")).toBeTruthy();
  });

  it("starts from the service the request asked for, from the lead or from the thread's request", () => {
    m.lead = {
      ...rory(),
      estimatedSize: "Small (5-10 cm)",
      projectDescription: "Koi and waves\nRequested service: Half sleeve",
    };
    m.conversation = {
      id: 21,
      clientId: "rory",
      otherUser: { name: "Rory Bennett" },
    };
    const pressed = (name: RegExp) =>
      screen.getByRole("button", { name }).getAttribute("aria-pressed");
    const { unmount } = mount({ leadId: 12 });
    expect(pressed(/Half sleeve/)).toBe("true");
    unmount();
    // a signed-in request has no lead: its words and size come with the quote opened from its card
    m.lead = null;
    mount({
      conversationId: 21,
      request: {
        projectDescription: "A dragon",
        estimatedSize: "Large (20-30 cm)",
      },
    });
    expect(pressed(/Day session/)).toBe("true");
  });

  it.each(["limit", "off"])("says so when a client with no account could not be emailed about the quote (%s)", async clientEmail => {
    m.lead = { ...rory(), clientId: null };
    m.conversation = {
      id: 21,
      clientId: null,
      otherUser: { name: "Rory Bennett" },
    };
    m.create.mockResolvedValue({
      sessionPlanId: 70,
      messageId: 3,
      clientEmail,
    });
    const onSent = vi.fn();
    mount({ leadId: 12, onSent });
    slide();
    await hold();
    expect(
      screen.getByText(
        "Quote saved, but we could not email them. Contact them yourself."
      )
    ).toBeTruthy();
    expect(screen.queryByText(/Quote sent/)).toBeNull();
    expect(onSent).toHaveBeenCalledWith(21);
  });

  it("sends nothing for 8 seconds, then the composer's own inputs, and marks the request quoted", async () => {
    m.lead = rory();
    m.conversation = {
      id: 21,
      clientId: "rory",
      otherUser: { name: "Rory Bennett" },
    };
    const onSent = vi.fn();
    mount({ leadId: 12, onSent });
    slide();
    act(() => {
      vi.advanceTimersByTime(UNDO_MS - 1);
    });
    expect(m.create).not.toHaveBeenCalled();
    await hold();
    const start = at("2026-03-03", 14);
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.create).toHaveBeenCalledWith({
      conversationId: 21,
      offerId: undefined,
      clientId: "rory",
      serviceName: "Flash piece",
      sessions: [
        {
          sessionIndex: 1,
          startsAt: new Date(start).toISOString(),
          durationMinutes: 120,
          estimateCents: 40000,
          depositCents: 10000,
        },
      ],
      scheduling: { frequency: "weekly", timeZone: ZONE, autoScheduled: true },
      confirmedOutsideHours: [],
    });
    expect(m.updateLead).toHaveBeenCalledWith({
      leadId: 12,
      status: "proposal_sent",
    });
    expect(onSent).toHaveBeenCalledWith(21);
  });

  it("is taken back by Undo and never reaches the server", async () => {
    m.lead = rory();
    mount({ leadId: 12 });
    slide();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await hold();
    await hold();
    expect(m.create).not.toHaveBeenCalled();
    expect(m.updateLead).not.toHaveBeenCalled();
  });

  it("says what to do instead when the request has no conversation", () => {
    m.lead = { ...rory(), conversationId: null };
    m.conversation = null;
    mount({ leadId: 12 });
    expect(
      screen.getByText("No conversation to send a quote into")
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Email Rory/ }).getAttribute("href")
    ).toMatch(/^mailto:rory@example\.com/);
    expect(
      screen.queryByRole("button", { name: /Press Enter to confirm$/ })
    ).toBeNull();
  });

  it("offers no blank email when the request left no address", () => {
    m.lead = {
      ...rory(),
      conversationId: null,
      clientEmail: "",
      clientPhone: "0400 000 000",
    };
    m.conversation = null;
    mount({ leadId: 12 });
    expect(screen.queryByRole("link", { name: /Email Rory/ })).toBeNull();
    expect(
      screen
        .getByRole("link", { name: /Call 0400 000 000/ })
        .getAttribute("href")
    ).toBe("tel:0400 000 000");
  });

  it("leaves a converted request as it is, and still sends the quote", async () => {
    m.lead = { ...rory(), status: "converted" };
    mount({ leadId: 12 });
    slide();
    await hold();
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.updateLead).not.toHaveBeenCalled();
  });

  it("says so when the quote went but the request could not be marked quoted", async () => {
    m.lead = rory();
    m.updateLead.mockRejectedValueOnce(new Error("Lead not found"));
    const onSent = vi.fn();
    mount({ leadId: 12, onSent });
    slide();
    await hold();
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("Quote sent. The request could not be marked quoted")
    ).toBeTruthy();
    expect(onSent).toHaveBeenCalledWith(21);
  });
});

describe("a quote in a conversation", () => {
  it("asks to slide anyway for a time outside hours, and confirms that sitting when sent", async () => {
    // Friday 6 March at 5 pm runs an hour past closing
    const late = at("2026-03-06", 17);
    mount({ conversationId: 9, start: late });
    await settle();
    expect(
      screen.getByText("Fri 6 Mar ends 1 h after you close at 6:00 pm")
    ).toBeTruthy();
    expect(thumb().getAttribute("aria-label")).toMatch(/^Slide to send anyway/);
    slide();
    await hold();
    expect(m.create.mock.calls[0][0].confirmedOutsideHours).toEqual([
      outsideHoursKey(new Date(late), new Date(late + 120 * MIN)),
    ]);
  });

  it("does not contradict a calendar time it kept outside hours", async () => {
    // Wednesday is a design day: nothing fits, but the time from the calendar is kept
    const design = at("2026-03-04", 11);
    mount({ conversationId: 9, start: design });
    await settle();
    expect(chosen()).toBe("Wed 4 Mar11:00 am");
    expect(
      screen.getByText(
        "Wed 4 Mar 11:00 am is outside your hours. The others are your next free times"
      )
    ).toBeTruthy();
    expect(screen.queryByText(/^Nothing of/)).toBeNull();
  });

  it("says plainly that an open quote is not taken back", () => {
    m.plans = [{ id: 4, status: "pending", items: [] }];
    mount({ conversationId: 9 });
    expect(
      screen.getByText("A quote is already waiting for Sam’s deposit")
    ).toBeTruthy();
    expect(
      screen.getByText(/Sending this one does not take it back/)
    ).toBeTruthy();
  });

  it("updates the waiting quote the artist chose in the same call, and counts only the others as staying", async () => {
    m.plans = [
      { id: 4, status: "pending", items: [] },
      { id: 5, status: "pending", items: [] },
    ];
    mount({ conversationId: 9, replacesPlanId: 4 });
    await settle();
    expect(
      screen.getByText("This updates the quote waiting for Sam’s deposit")
    ).toBeTruthy();
    // quote 5 is not the one being updated, so it is still said to stay open
    expect(
      screen.getByText("A quote is already waiting for Sam’s deposit")
    ).toBeTruthy();
    slide();
    await hold();
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.create.mock.calls[0][0]).toMatchObject({
      conversationId: 9,
      replacesPlanId: 4,
    });
  });

  it("replaces nothing unless the artist chose a quote to update", async () => {
    m.plans = [{ id: 4, status: "pending", items: [] }];
    mount({ conversationId: 9 });
    await settle();
    expect(screen.queryByText(/This updates the quote/)).toBeNull();
    slide();
    await hold();
    expect(m.create.mock.calls[0][0].replacesPlanId).toBeUndefined();
  });

  it("says by the slide that dates are held while the artist holds quoted dates", async () => {
    m.settings = { ...m.settings, quoteHoldHours: 48 };
    mount({ conversationId: 9 });
    await settle();
    expect(
      screen.getByText("Dates are held for 48 hours once sent")
    ).toBeTruthy();
    expect(screen.queryByText(/Dates are not held/)).toBeNull();
  });

  it("plans several sittings on the artist's days, every two weeks when weekly is not free", () => {
    m.calendar = [
      ...m.calendar,
      {
        id: 2,
        startTime: new Date(at("2026-03-13", 10))
          .toISOString()
          .slice(0, 19)
          .replace("T", " "),
        endTime: new Date(at("2026-03-13", 18))
          .toISOString()
          .slice(0, 19)
          .replace("T", " "),
        status: "confirmed",
      },
    ];
    mount({ conversationId: 9, day: "2026-03-06" });
    fireEvent.click(screen.getByRole("button", { name: /Half sleeve/ }));
    expect(screen.getByText("4 sittings")).toBeTruthy();
    expect(
      screen.getByText(
        /^Every two weeks, Fridays at 10:00 am\. Weekly was not free/
      )
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "See or change each date" })
    );
    const list = screen.getByRole("list", { name: "Every sitting" });
    expect(list.textContent).toContain("Fri 20 Mar");
    expect(list.textContent).toContain("Fri 3 Apr");
  });

  it("keeps plan names and upgrade words out of the native app", () => {
    m.native = true;
    mount({ conversationId: 9 });
    expect(screen.getByText("Your plan keeps the deposit at 25%")).toBeTruthy();
    expect(screen.queryByText(/on Free|on Pro/)).toBeNull();
  });

  it("lets a Pro artist change the deposit for this quote and go back to their own", () => {
    m.tier = "pro";
    m.settings = { ...m.settings, subscriptionTier: "pro" };
    mount({ conversationId: 9 });
    expect(
      screen.getByText(/^30% of each sitting, for this quote/)
    ).toBeTruthy();
    const bar = screen.getByRole("slider", { name: /Deposit/ });
    fireEvent.keyDown(bar, { key: "ArrowRight" });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByText(/^35% of each sitting/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to 30%" }));
    expect(screen.getByText(/^30% of each sitting/)).toBeTruthy();
  });

  it("shows the server's refusal and sends nothing more", async () => {
    m.create.mockRejectedValueOnce(
      new Error(
        "This offer already has a quote. Review that quote instead."
      )
    );
    mount({ conversationId: 9 });
    slide();
    await hold();
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toMatch(
      /^This offer already has a quote/
    );
    // not a taken time: the quote is kept as it was
    expect(chosen()).toBe("Tomorrow2:00 pm");
    expect(
      screen.getByText("Nothing was sent. Check the quote and send it again.")
    ).toBeTruthy();
  });

  it("moves off a time the server refused as taken, so the next slide does not hit it again", async () => {
    m.create.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "A proposed sitting conflicts with an existing booking or reserved reschedule. Choose another time."
        ),
        { data: { code: "CONFLICT" } }
      )
    );
    mount({ conversationId: 9 });
    expect(chosen()).toBe("Tomorrow2:00 pm");
    slide();
    await hold();
    expect(screen.getByRole("alert").textContent).toMatch(
      /^Tomorrow 2:00 pm is already taken, by a booking your calendar does not show yet/
    );
    // the refused time is kept out: the next free time on Tuesday takes its place
    expect(chosen()).toBe("Tomorrow4:00 pm");
    slide();
    await hold();
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(m.create.mock.calls[1][0].sessions[0].startsAt).toBe(
      new Date(at("2026-03-03", 16)).toISOString()
    );
  });

  it("never suggests a time the server holds for a move request", () => {
    // the diary shows nothing at 2:00 pm on Tuesday, but a move request holds it until 4
    m.serverBusy = [
      {
        kind: "hold",
        start: new Date(at("2026-03-03", 14)).toISOString(),
        end: new Date(at("2026-03-03", 16)).toISOString(),
        appointmentId: 5,
        planId: null,
        entryId: null,
        offerGroupId: null,
        clientId: null,
        clientName: null,
        expiresAt: null,
      },
    ];
    mount({ conversationId: 9 });
    expect(chosen()).toBe("Tomorrow4:00 pm");
  });

  it("clears the refusal once the artist changes the quote", async () => {
    m.create.mockRejectedValueOnce(new Error("Your hours have changed"));
    mount({ conversationId: 9 });
    slide();
    await hold();
    expect(screen.getByRole("alert").textContent).toMatch(
      /Your hours have changed/
    );
    const times = screen.getByRole("group", { name: "Suggested times" });
    fireEvent.click(times.querySelectorAll("button")[1]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a quote from a free slot", () => {
  it("asks who it is for, then opens a conversation when sending", async () => {
    m.conversation = null;
    m.clients = [{ id: "ava", name: "Ava Chen" }];
    mount({ day: "2026-03-06" });
    expect(thumb().getAttribute("aria-label")).toMatch(/^Slide to send\./);
    fireEvent.click(screen.getByRole("button", { name: "Quote for Ava Chen" }));
    expect(screen.getByText("Goes to your conversation with Ava")).toBeTruthy();
    slide();
    await hold();
    expect(m.getOrCreate).toHaveBeenCalledWith({
      artistId: "artist-1",
      clientId: "ava",
    });
    expect(m.create.mock.calls[0][0]).toMatchObject({
      conversationId: 31,
      clientId: "ava",
    });
  });
});

describe("a signed-in client's request from a free slot", () => {
  const signedIn = {
    id: 6,
    leadId: null,
    conversationId: 9,
    clientId: "sam",
    client: { id: "sam", name: "Sam Rivers" },
    subject: "Booking request from Sam Rivers",
    // as consultations.create writes it
    description:
      "Placement: Upper arm\nSize: Large\n\nDescription:\nA koi and waves\nRequested service: Half sleeve",
    status: "pending",
    viewed: 0,
    createdAt: new Date(NOW - 2 * 3600000).toISOString(),
  };
  beforeEach(() => {
    m.clients = [
      { id: "sam", name: "Sam Rivers" },
      { id: "ava", name: "Ava Chen" },
    ];
    m.lead = null;
    m.consultations = [signedIn];
  });

  it("is offered, quoted into their conversation, and marked answered", async () => {
    mount({ day: "2026-03-06" });
    expect(screen.queryByText(/No requests are waiting/)).toBeNull();
    // they are a request here, not one of the people under it as well
    fireEvent.click(
      screen.getByRole("button", { name: "Quote for Sam Rivers, large" })
    );
    expect(screen.getByText(/A koi and waves/)).toBeTruthy();
    slide();
    await hold();
    expect(m.create.mock.calls[0][0]).toMatchObject({
      conversationId: 9,
      serviceName: "Half sleeve",
    });
    expect(m.getOrCreate).not.toHaveBeenCalled();
    expect(m.updateLead).not.toHaveBeenCalled();
    expect(m.updateConsultation).toHaveBeenCalledWith({
      id: 6,
      status: "responded",
    });
  });

  it("is still offered after the artist has looked at it", () => {
    m.consultations = [{ ...signedIn, viewed: 1 }];
    mount({ day: "2026-03-06" });
    expect(screen.queryByText(/No requests are waiting/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Quote for Sam Rivers, large" })
    ).toBeTruthy();
  });

  it.each([
    ["waiting", "is marked answered"],
    ["answered", "keeps its status"],
  ])("opened from their conversation, one %s %s", async state => {
    m.consultations = state === "waiting" ? [{ ...signedIn, viewed: 1 }] : [];
    mount({
      conversationId: 9,
      consultationId: 6,
      request: { projectDescription: "Koi\nRequested service: Half sleeve" },
    });
    slide();
    await hold();
    expect(m.create.mock.calls[0][0]).toMatchObject({
      conversationId: 9,
      serviceName: "Half sleeve",
    });
    expect(m.updateConsultation!.mock.calls).toEqual(
      state === "waiting" ? [[{ id: 6, status: "responded" }]] : []
    );
  });

  it("is offered once when it is the public form's request again", () => {
    m.leads = [
      {
        id: 3,
        status: "new",
        clientName: "Sam Rivers",
        clientId: "sam",
        conversationId: 9,
        consultationId: 6,
        createdAt: signedIn.createdAt,
      },
    ];
    m.consultations = [{ ...signedIn, leadId: 3 }];
    mount({ day: "2026-03-06" });
    expect(
      screen.getAllByRole("button", { name: /^Quote for Sam Rivers/ })
    ).toHaveLength(1);
  });
});

describe("the Quote sheet", () => {
  it("opens with openQuote, titled for the client", async () => {
    const location = memoryLocation({ path: "/dashboard" });
    render(
      <Router hook={location.hook} searchHook={location.searchHook}>
        <ToastHost />
        <QuoteSheetHost />
        <QuoteSheetHost />
      </Router>
    );
    act(() => openQuote({ conversationId: 9 }));
    await settle();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Book in Sam" })).toBeTruthy();
  });

  function sheet() {
    const location = memoryLocation({ path: "/calendar" });
    render(
      <Router hook={location.hook} searchHook={location.searchHook}>
        <ToastHost />
        <QuoteSheetHost />
      </Router>
    );
  }
  const pickSecond = () => {
    const times = screen.getByRole("group", { name: "Suggested times" });
    fireEvent.click(times.querySelectorAll("button")[1]);
    return chosen();
  };

  it("stays open as it was when Undo comes before the slide's tick has closed it", async () => {
    sheet();
    act(() => openQuote({ conversationId: 9 }));
    await settle();
    const picked = pickSecond();
    slide();
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    await settle();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(chosen()).toBe(picked);
    expect(thumb().getAttribute("aria-label")).toMatch(/^Slide to send to Sam/);
    await hold();
    expect(m.create).not.toHaveBeenCalled();
  });

  it("opens again as it was when Undo comes after the sheet has closed", async () => {
    sheet();
    act(() => openQuote({ conversationId: 9 }));
    await settle();
    const picked = pickSecond();
    slide();
    // the tick, then the fall
    for (const ms of [600, 600]) {
      act(() => {
        vi.advanceTimersByTime(ms);
      });
      await settle();
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settle();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(chosen()).toBe(picked);
  });

  it("is drawn by a page's own host before the app shell's, and wires the calendar in", async () => {
    const location = memoryLocation({ path: "/chat/9" });
    const view = render(
      <Router hook={location.hook} searchHook={location.searchHook}>
        <ToastHost />
        <ArtistQuoteHost />
        <QuoteSheetHost />
      </Router>
    );
    expect(hasQuoteOpener()).toBe(true);
    act(() => openQuote({ conversationId: 9 }));
    await settle();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    view.unmount();
    expect(hasQuoteOpener()).toBe(false);
  });
});
