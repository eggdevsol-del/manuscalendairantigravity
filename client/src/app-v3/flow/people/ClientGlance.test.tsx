import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import type { ClientGlance } from "@shared/clientGlance";

const m = vi.hoisted(() => ({
  workspace: null as any,
  summary: { data: null as any, isLoading: false },
  summaryInput: [] as unknown[],
}));
vi.mock("../quote", () => ({ openQuote: vi.fn() }));
vi.mock("../sitting", () => ({ openSitting: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    projects: {
      clientConversationSummary: {
        useQuery: (input: unknown, options: unknown) => {
          m.summaryInput.push({ input, options });
          return m.summary;
        },
      },
      clientWorkspace: {
        useQuery: () => ({
          data: m.workspace,
          error: null,
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
    },
    clientProfile: {
      addClientNote: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
      },
      deleteClientNote: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
  },
}));

import { ClientCardBody, resetNoteDrafts } from "./ClientCard";
import { GlanceStrip, agoWords } from "./ClientGlance";

// Fri 18 Dec 2026, 9:00 am in Brisbane
const NOW = Date.parse("2026-12-17T23:00:00.000Z");
const HOUR = 3600_000;
const iso = (hours: number) => new Date(NOW + hours * HOUR).toISOString();

const empty: ClientGlance = {
  timeZone: "Australia/Brisbane",
  idea: null,
  stage: null,
  next: null,
  waiting: { unsignedForms: 0, openLink: null, moveAsked: null },
  lastContact: null,
};
const strip = (
  over: Partial<ClientGlance>,
  name = "Mara Lind",
  shownNextId: number | null = null
) =>
  render(
    <div className="tf-root">
      <GlanceStrip
        glance={{ ...empty, ...over }}
        name={name}
        timeZone="Australia/Brisbane"
        now={NOW}
        shownNextId={shownNextId}
      />
    </div>
  );
const region = () => screen.getByRole("region", { name: "At a glance" });
/** The words of one line, by its label, each of its parts split by " | ". */
const line = (label: string) => {
  const term = within(region()).getByText(label);
  return [...term.parentElement!.querySelectorAll("dd")]
    .map(d => d.textContent)
    .join(" | ");
};

beforeEach(() => resetNoteDrafts());
afterEach(() => vi.useRealTimers());

describe("At a glance", () => {
  it("shows nothing at all when the records have nothing to say", () => {
    strip({});
    expect(screen.queryByRole("region", { name: "At a glance" })).toBeNull();
    render(
      <GlanceStrip
        glance={null}
        name="Mara"
        timeZone="Australia/Brisbane"
        now={NOW}
      />
    );
    expect(screen.queryByText("At a glance")).toBeNull();
  });

  it("gives the idea: style, size, placement and their own first line", () => {
    strip({
      idea: {
        style: "fine line, Botanical",
        size: "Medium",
        placement: "Forearm",
        firstLine: "A fern wrapping my forearm",
      },
    });
    expect(line("The idea")).toBe(
      "Fine line, Botanical · Medium · Forearm | “A fern wrapping my forearm”"
    );
    expect(screen.getByText("“A fern wrapping my forearm”")).toBeTruthy();
  });

  it("gives the idea from their own words alone when no request has facts", () => {
    strip({
      idea: { style: null, size: null, placement: null, firstLine: "Hi!" },
    });
    expect(line("The idea")).toBe("“Hi!”");
  });

  it("gives the idea with only the facts there are", () => {
    strip({
      idea: { style: null, size: null, placement: "Calf", firstLine: null },
    });
    expect(line("The idea")).toBe("Calf");
  });

  it.each([
    [{ kind: "request", heldUntil: null }, "Request"],
    [
      { kind: "quoted", heldUntil: iso(24 * 6) },
      "Quoted, held until Thu 24 Dec, 9:00 am",
    ],
    [
      { kind: "quoted", heldUntil: iso(24 + 8) },
      "Quoted, held until tomorrow 5:00 pm",
    ],
    [
      { kind: "quoted", heldUntil: iso(3) },
      "Quoted, held until today 12:00 pm",
    ],
    [{ kind: "quoted", heldUntil: null }, "Quoted"],
    [{ kind: "lapsed", heldUntil: null }, "Quote lapsed"],
    [{ kind: "deposit", heldUntil: null }, "Deposit paid"],
    [{ kind: "booked", heldUntil: null }, "Booked"],
    [{ kind: "finished", heldUntil: null }, "Finished"],
    [
      { kind: "finished", heldUntil: null, owingCents: 60000 },
      "Finished, A$600 still to pay",
    ],
    [{ kind: "done", heldUntil: null }, "Last sitting not marked finished"],
  ] as const)("says where it stands: %o", (stage, words) => {
    strip({ stage: { ...stage } });
    expect(line("Where it stands")).toBe(words);
  });

  it("gives the next sitting on the artist's clock, and what is still owed", () => {
    strip({
      timeZone: "Australia/Perth",
      next: {
        appointmentId: 3,
        // 10:00 am Brisbane is 8:00 am in Perth
        startsAt: "2026-12-21T00:00:00.000Z",
        timeZone: "Australia/Perth",
        paidCents: 20000,
        remainingCents: 60000,
        confirmed: true,
      },
    });
    expect(line("Next sitting")).toBe(
      "Mon 21 Dec, 8:00 am | A$600 still to pay"
    );
  });

  it("says a next date is not confirmed yet", () => {
    strip({
      next: {
        appointmentId: 3,
        startsAt: iso(5),
        timeZone: "Australia/Brisbane",
        paidCents: 0,
        remainingCents: 80000,
        confirmed: false,
      },
    });
    expect(line("Next sitting")).toBe(
      "Today 2:00 pm | Not confirmed yet | A$800 still to pay"
    );
  });

  it("leaves out the next sitting the card's own Next sitting row already shows", () => {
    const next = {
      appointmentId: 3,
      startsAt: iso(5),
      timeZone: "Australia/Brisbane",
      paidCents: 0,
      remainingCents: 80000,
      confirmed: true,
    };
    strip({ next, stage: { kind: "booked", heldUntil: null } }, "Mara", 3);
    expect(within(region()).queryByText("Next sitting")).toBeNull();
    expect(line("Where it stands")).toBe("Booked");
  });

  it("runs each label beside exactly as many values as its line has", () => {
    strip({
      idea: {
        style: "Botanical",
        size: null,
        placement: null,
        firstLine: "Hi",
      },
      stage: { kind: "request", heldUntil: null },
    });
    const span = (label: string) =>
      (within(region()).getByText(label) as HTMLElement).style.gridRowEnd;
    expect(span("The idea")).toBe("span 2");
    expect(span("Where it stands")).toBe("span 1");
  });

  it("says a next sitting is paid in full, and says nothing of money with no price set", () => {
    strip({
      next: {
        appointmentId: 3,
        startsAt: iso(5),
        timeZone: "Australia/Brisbane",
        paidCents: 80000,
        remainingCents: 0,
        confirmed: true,
      },
    });
    expect(line("Next sitting")).toBe("Today 2:00 pm | Paid in full");
  });

  it("lists what it is waiting on: forms, an open link with Sent and Seen, a move they asked for", () => {
    strip({
      waiting: {
        unsignedForms: 2,
        openLink: {
          amountCents: 60000,
          sentAt: iso(-50),
          seenAt: iso(-3),
        },
        moveAsked: { appointmentId: 3, startsAt: "2026-12-22T00:00:00.000Z" },
      },
    });
    const items = within(region())
      .getAllByRole("definition")
      .map(d => d.textContent);
    expect(items).toEqual([
      "2 forms to sign",
      "Payment link for A$600, not paid yet (sent 2 days ago, seen 3 hours ago)",
      "Mara asked to move a sitting to Tue 22 Dec, 10:00 am",
    ]);
  });

  it("says a move for tomorrow in the middle of a sentence in lower case", () => {
    strip({
      waiting: {
        unsignedForms: 0,
        openLink: null,
        moveAsked: { appointmentId: 3, startsAt: iso(24 + 7.67) },
      },
    });
    expect(line("Waiting on")).toBe(
      "Mara asked to move a sitting to tomorrow 4:40 pm"
    );
  });

  it("says a link has not been opened yet, and one form in the singular", () => {
    strip({
      waiting: {
        unsignedForms: 1,
        openLink: { amountCents: 15050, sentAt: iso(-0.5), seenAt: null },
        moveAsked: null,
      },
    });
    expect(screen.getByText("1 form to sign")).toBeTruthy();
    expect(
      screen.getByText(
        "Payment link for A$150.50, not paid yet (sent 30 minutes ago, not opened yet)"
      )
    ).toBeTruthy();
  });

  it("hides Waiting on when nothing is waiting", () => {
    strip({ stage: { kind: "booked", heldUntil: null } });
    expect(within(region()).queryByText("Waiting on")).toBeNull();
    expect(within(region()).queryByText("The idea")).toBeNull();
    expect(within(region()).queryByText("Next sitting")).toBeNull();
    expect(within(region()).queryByText("Last contact")).toBeNull();
  });

  it("says who wrote last and when", () => {
    strip({ lastContact: { from: "client", at: iso(-49) } });
    expect(line("Last contact")).toBe("Mara wrote last, 2 days ago");
  });

  it("says when the artist wrote last", () => {
    strip({ lastContact: { from: "artist", at: iso(-2) } });
    expect(line("Last contact")).toBe("You wrote last, 2 hours ago");
  });

  it("puts relative times in plain words", () => {
    const tz = "Australia/Brisbane";
    expect(agoWords(NOW - 20_000, NOW, tz)).toBe("just now");
    expect(agoWords(NOW - 60_000, NOW, tz)).toBe("1 minute ago");
    expect(agoWords(NOW - HOUR, NOW, tz)).toBe("1 hour ago");
    expect(agoWords(NOW - 25 * HOUR, NOW, tz)).toBe("yesterday");
    expect(agoWords(NOW - 24 * 20 * HOUR, NOW, tz)).toBe("2 weeks ago");
    expect(agoWords(NOW - 24 * 90 * HOUR, NOW, tz)).toBe("19 Sep");
    // last year's date says its year
    expect(agoWords(NOW - 24 * 400 * HOUR, NOW, tz)).toBe("13 Nov 2025");
  });

  it("says contact from last year with its year", () => {
    strip({ lastContact: { from: "artist", at: iso(-24 * 400) } });
    expect(line("Last contact")).toBe("You wrote last, 13 Nov 2025");
  });
});

describe("At a glance on the client card", () => {
  const workspace = {
    client: {
      id: "c1",
      name: "Mara Lind",
      email: "m@example.com",
      phone: null,
    },
    profileAvailable: true,
    conversationId: 7,
    sessions: [],
    notes: [],
    forms: [],
  };
  const mount = () => {
    const location = memoryLocation({ path: "/clients" });
    render(
      <Router hook={location.hook} searchHook={location.searchHook}>
        <div className="tf-root">
          <ClientCardBody
            clientId="c1"
            listed={{ id: "c1", name: "Mara Lind" }}
          />
        </div>
      </Router>
    );
  };

  it("sits at the top of the card, above what they have paid, and keeps every section", () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    m.workspace = {
      ...workspace,
      glance: {
        ...empty,
        stage: { kind: "request", heldUntil: null },
        lastContact: { from: "client", at: iso(-1) },
      },
    };
    mount();
    const strip = region();
    const paid = screen.getByText("nothing paid yet");
    expect(
      strip.compareDocumentPosition(paid) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(line("Where it stands")).toBe("Request");
    expect(line("Last contact")).toBe("Mara wrote last, 1 hour ago");
    for (const section of ["Notes", "Sittings", "Forms"])
      expect(screen.getAllByText(section).length).toBeGreaterThan(0);
  });

  it("does not say the next sitting twice, and gives the card's Next sitting on the artist's clock", () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    // 8:00 am in Perth, 10:00 am in Brisbane
    const startsAt = "2026-12-21T00:00:00.000Z";
    m.workspace = {
      ...workspace,
      sessions: [
        {
          id: 3,
          conversationId: 7,
          status: "confirmed",
          startTime: startsAt,
          endTime: "2026-12-21T04:00:00.000Z",
          projectName: "Fern",
          title: "Fern",
          paidCents: 20000,
        },
      ],
      glance: {
        ...empty,
        timeZone: "Australia/Perth",
        stage: { kind: "deposit", heldUntil: null },
        next: {
          appointmentId: 3,
          startsAt,
          timeZone: "Australia/Perth",
          paidCents: 20000,
          remainingCents: 60000,
          confirmed: true,
        },
      },
    };
    mount();
    expect(line("Where it stands")).toBe("Deposit paid");
    expect(within(region()).queryByText("Next sitting")).toBeNull();
    expect(screen.getAllByText("Next sitting")).toHaveLength(1);
    expect(screen.getByText("Mon 21 Dec, 8:00 am")).toBeTruthy();
  });

  it("is left out for an older server that sends no glance", () => {
    m.workspace = workspace;
    mount();
    expect(screen.queryByRole("region", { name: "At a glance" })).toBeNull();
    expect(screen.getByText("nothing paid yet")).toBeTruthy();
  });
});

describe("the AI summary of the conversation", () => {
  const SUMMARY = {
    idea: "A fine-line fern on the left forearm.",
    points: ["Wants it soft, no heavy black", "Has sensitive skin"],
    next: "Mara is choosing between two sizes",
    writtenAt: iso(-0.5),
  };
  const withIdea: Partial<ClientGlance> = {
    idea: {
      style: "fine line",
      size: null,
      placement: "Forearm",
      firstLine: "Hi! I was wondering if you do ferns",
    },
    stage: { kind: "quoted", heldUntil: null },
    waiting: {
      unsignedForms: 0,
      openLink: { amountCents: 25000, sentAt: null, seenAt: null },
      moveAsked: null,
    },
  };
  const summaryRegion = () =>
    screen.getByRole("region", { name: "Summary of the conversation" });
  const stripWith = (
    summary: unknown,
    summaryLoading = false,
    over: Partial<ClientGlance> = withIdea
  ) =>
    render(
      <div className="tf-root">
        <GlanceStrip
          glance={{ ...empty, ...over }}
          name="Mara Lind"
          timeZone="Australia/Brisbane"
          now={NOW}
          summary={summary as any}
          summaryLoading={summaryLoading}
        />
      </div>
    );
  afterEach(() => {
    m.summary = { data: null, isLoading: false };
    m.summaryInput = [];
  });

  it("shows a quiet line while it is being written, and the facts do not wait for it", () => {
    stripWith(null, true);
    const wait = within(region()).getByRole("status");
    expect(wait.textContent).toBe("Summarising the conversation…");
    expect(line("Where it stands")).toBe("Quoted");
    expect(line("The idea")).toBe(
      "Fine line · Forearm | “Hi! I was wondering if you do ferns”"
    );
  });

  it("replaces their quoted first words with the summary, marked as written by AI and when", () => {
    stripWith(SUMMARY);
    const s = summaryRegion();
    expect(within(s).getByText(SUMMARY.idea)).toBeTruthy();
    const points = within(s)
      .getAllByRole("listitem")
      .map(li => li.textContent);
    expect(points).toEqual(SUMMARY.points);
    expect(within(s).getByText("Next")).toBeTruthy();
    expect(within(s).getByText(SUMMARY.next)).toBeTruthy();
    expect(
      within(s).getByText(/Written by AI from your messages, check the thread/)
        .textContent
    ).toBe(
      "Written by AI from your messages, check the thread. Updated 30 minutes ago."
    );
    // their first words give way; what their request form says stays, as a fact
    expect(screen.queryByText(/I was wondering/)).toBeNull();
    expect(within(region()).queryByText("The idea")).toBeNull();
    expect(line("Their request")).toBe("Fine line · Forearm");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("leaves money, dates and status to the facts lines", () => {
    stripWith({ ...SUMMARY, points: [], next: null });
    expect(line("Where it stands")).toBe("Quoted");
    expect(line("Waiting on")).toBe("Payment link for A$250, not paid yet");
    const s = summaryRegion();
    expect(within(s).queryByRole("list")).toBeNull();
    expect(within(s).queryByText("Next")).toBeNull();
    expect(s.textContent).not.toMatch(/\$|Quoted|paid/);
  });

  it("keeps today's facts-only idea line when there is no summary", () => {
    stripWith(null, false);
    expect(
      screen.queryByRole("region", { name: "Summary of the conversation" })
    ).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(line("The idea")).toBe(
      "Fine line · Forearm | “Hi! I was wondering if you do ferns”"
    );
  });

  it("shows the summary even when the facts have nothing else to say", () => {
    stripWith(SUMMARY, false, {});
    expect(summaryRegion()).toBeTruthy();
    expect(region().querySelector("dl")).toBeNull();
  });

  it("does not wait for a summary when their details are held back (no idea to give way)", () => {
    stripWith(null, true, { stage: { kind: "request", heldUntil: null } });
    expect(screen.queryByRole("status")).toBeNull();
  });

  describe("on the client card", () => {
    const workspace = {
      client: { id: "c1", name: "Mara Lind", email: null, phone: null },
      profileAvailable: true,
      conversationId: 7,
      sessions: [],
      notes: [],
      forms: [],
      glance: { ...empty, ...withIdea },
    };
    const mount = (listed: Record<string, unknown> = {}) => {
      const location = memoryLocation({ path: "/clients" });
      render(
        <Router hook={location.hook} searchHook={location.searchHook}>
          <div className="tf-root">
            <ClientCardBody
              clientId="c1"
              listed={{ id: "c1", name: "Mara Lind", ...listed } as any}
            />
          </div>
        </Router>
      );
    };

    it("reads the summary in its own query and shows the card while it loads", () => {
      m.workspace = workspace;
      m.summary = { data: undefined, isLoading: true };
      mount();
      expect(m.summaryInput[0]).toMatchObject({
        input: { clientId: "c1" },
        options: { enabled: true, retry: false },
      });
      expect(within(region()).getByRole("status").textContent).toBe(
        "Summarising the conversation…"
      );
      expect(line("Where it stands")).toBe("Quoted");
      expect(screen.getByText("nothing paid yet")).toBeTruthy();
    });

    it("shows the summary once it is read", () => {
      m.workspace = workspace;
      m.summary = { data: SUMMARY, isLoading: false };
      mount();
      expect(within(summaryRegion()).getByText(SUMMARY.idea)).toBeTruthy();
      expect(line("Their request")).toBe("Fine line · Forearm");
    });

    it("falls back to the facts when the summary is null", () => {
      m.workspace = workspace;
      m.summary = { data: null, isLoading: false };
      mount();
      expect(
        screen.queryByRole("region", { name: "Summary of the conversation" })
      ).toBeNull();
      expect(line("The idea")).toMatch(/I was wondering/);
    });

    it("does not ask for a summary when the client list holds their details back", () => {
      m.workspace = { ...workspace, profileAvailable: false };
      m.summary = { data: SUMMARY, isLoading: false };
      mount({ profileAvailable: false });
      expect(m.summaryInput[0]).toMatchObject({
        options: { enabled: false },
      });
      expect(
        screen.queryByRole("region", { name: "Summary of the conversation" })
      ).toBeNull();
    });
  });
});
