import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { ToastHost, UNDO_MS, resetToasts } from "../flow/Toast";
import { resetHeld } from "../flow/useConfirmed";

const mocks = vi.hoisted(() => ({
  clients: [] as any[],
  calendar: [] as any[],
  calendarError: null as any,
  workspace: { data: undefined as any, error: null as any },
  workspaceInput: null as any,
  createClient: vi.fn(),
  addNote: vi.fn(),
  deleteNote: vi.fn(),
  refetchClients: vi.fn(),
  refetchWorkspace: vi.fn(),
  openQuote: vi.fn(),
  openSitting: vi.fn(),
}));
vi.mock("../flow/quote", () => ({ openQuote: mocks.openQuote }));
vi.mock("../flow/sitting", () => ({ openSitting: mocks.openSitting }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    conversations: {
      getClients: {
        useQuery: () => ({
          data: mocks.clients,
          isLoading: false,
          error: null,
          refetch: mocks.refetchClients,
        }),
      },
      createClient: {
        useMutation: () => ({
          mutateAsync: mocks.createClient,
          isPending: false,
        }),
      },
    },
    projects: {
      clientConversationSummary: {
        useQuery: () => ({ data: null, isLoading: false }),
      },
      clientWorkspace: {
        useQuery: (input: unknown) => {
          mocks.workspaceInput = input;
          return {
            ...mocks.workspace,
            isLoading: false,
            refetch: mocks.refetchWorkspace,
          };
        },
      },
    },
    clientProfile: {
      addClientNote: {
        useMutation: (opts: { onSuccess?: () => void }) => ({
          mutate: (v: unknown) => {
            mocks.addNote(v);
            (
              opts?.onSuccess as ((d: unknown, v: unknown) => void) | undefined
            )?.(undefined, v);
          },
          isPending: false,
          error: null,
        }),
      },
      deleteClientNote: {
        useMutation: () => ({ mutateAsync: mocks.deleteNote }),
      },
    },
    appointments: {
      getArtistCalendar: {
        useQuery: () => ({
          data: mocks.calendarError ? undefined : mocks.calendar,
          error: mocks.calendarError,
          refetch: vi.fn(),
        }),
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist-1", role: "artist" } }),
}));

import Clients, { resetPeople } from "./Clients";
import { resetNoteDrafts } from "../flow/people/ClientCard";
import {
  CLIENT_DETAILS_PENDING,
  CLIENT_NOTES_PENDING,
} from "../design/ClientNotes";

const workspace = {
  client: {
    id: "c1",
    name: "Mara Lind",
    email: "mara@example.com",
    phone: "+64 21 000 111",
    avatar: null,
    birthday: null,
  },
  conversationId: 7,
  sessions: [
    {
      id: 41,
      title: "Fern",
      projectName: "Fern sleeve",
      startTime: "2026-01-10 00:00:00",
      timeZone: "Australia/Brisbane",
      status: "completed",
      conversationId: 7,
      paidCents: 45000,
    },
  ],
  notes: [{ id: "n1", note: "Prefers mornings", createdAt: null }],
  forms: [
    { id: 3, title: "Medical form", status: "signed", appointmentId: 41 },
  ],
};

function mount(path = "/clients") {
  const location = memoryLocation({ path, record: true });
  const view = render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <ToastHost />
      <Clients />
    </Router>
  );
  return { ...view, location };
}
const card = () => screen.getByRole("dialog");

beforeEach(() => {
  mocks.clients = [];
  mocks.calendar = [];
  mocks.calendarError = null;
  mocks.workspace = { data: undefined, error: null };
  for (const fn of [
    mocks.createClient,
    mocks.addNote,
    mocks.deleteNote,
    mocks.openQuote,
    mocks.openSitting,
    mocks.refetchClients,
  ])
    fn.mockReset();
});
afterEach(() => {
  act(() => {
    resetHeld();
    resetToasts();
  });
  resetPeople();
  resetNoteDrafts();
  vi.useRealTimers();
});

describe("the client card", () => {
  it("opens from a ?client= link and explains calmly when the person is not the artist's client", () => {
    mocks.workspace.error = {
      data: { code: "FORBIDDEN" },
      message: "This client is not in your client list.",
    };
    mount("/clients?client=c1");
    expect(mocks.workspaceInput).toEqual({ clientId: "c1" });
    expect(
      within(card()).getByText(/isn’t one of your clients yet/)
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /try again/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("This client is not in your client list.")
    ).not.toBeInTheDocument();
  });

  it("hides contact details and the note field while the relationship is not proven", () => {
    mocks.clients = [{ id: "c1", name: "Mara Lind", profileAvailable: false }];
    mocks.workspace.data = workspace;
    mount("/clients?client=c1");
    const sheet = card();
    expect(within(sheet).getByText(CLIENT_DETAILS_PENDING)).toBeInTheDocument();
    expect(sheet.querySelector('a[href^="mailto:"]')).toBeNull();
    expect(sheet.querySelector('a[href^="tel:"]')).toBeNull();
    expect(within(sheet).queryByText("mara@example.com")).toBeNull();
    // messaging stays open
    expect(sheet.querySelector('a[href="/chat/7"]')).not.toBeNull();
    expect(
      within(sheet).getByText(/New notes open up once they reply/)
    ).toBeInTheDocument();
    expect(within(sheet).queryByLabelText("Add a note")).toBeNull();
    expect(within(sheet).getByText("Prefers mornings")).toBeInTheDocument();
  });

  it("also holds details back when the workspace answer itself says so", () => {
    mocks.clients = [{ id: "c1", name: "Mara Lind", profileAvailable: true }];
    mocks.workspace.data = { ...workspace, profileAvailable: false };
    mount("/clients?client=c1");
    expect(
      within(card()).getByText(CLIENT_DETAILS_PENDING)
    ).toBeInTheDocument();
    expect(card().querySelector('a[href^="mailto:"]')).toBeNull();
  });

  it("shows a proven client's details, what they paid, notes, history and forms", () => {
    mocks.clients = [{ id: "c1", name: "Mara Lind", profileAvailable: true }];
    mocks.workspace.data = workspace;
    mount("/clients?client=c1");
    const sheet = card();
    expect(within(sheet).queryByText(CLIENT_DETAILS_PENDING)).toBeNull();
    expect(
      sheet.querySelector('a[href="mailto:mara@example.com"]')
    ).not.toBeNull();
    expect(sheet.querySelector('a[href^="tel:"]')).not.toBeNull();
    expect(within(sheet).getAllByText("A$450").length).toBeGreaterThan(0);
    expect(
      within(sheet).getByText(
        "paid by them towards their sittings, before fees"
      )
    ).toBeInTheDocument();

    fireEvent.change(within(sheet).getByLabelText("Add a note"), {
      target: { value: "  Left-handed " },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Add note" }));
    expect(mocks.addNote).toHaveBeenCalledWith({
      clientId: "c1",
      note: "Left-handed",
    });

    const history = within(sheet).getByRole("button", { name: /Sittings/ });
    expect(history).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(history);
    fireEvent.click(within(sheet).getByRole("button", { name: /Fern sleeve/ }));
    expect(mocks.openSitting).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: 41, conversationId: 7 })
    );
    fireEvent.click(within(sheet).getByRole("button", { name: /Forms/ }));
    expect(
      sheet.querySelector('a[href="/projects/7?session=41"]')
    ).not.toBeNull();
  });

  it("holds a note's removal for Undo, and sends nothing when it is undone", () => {
    vi.useFakeTimers();
    mocks.clients = [{ id: "c1", name: "Mara Lind", profileAvailable: true }];
    mocks.workspace.data = workspace;
    mount("/clients?client=c1");
    fireEvent.click(screen.getByRole("button", { name: "Remove this note" }));
    expect(screen.queryByText("Prefers mornings")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /undo/i }));
    expect(screen.getByText("Prefers mornings")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(UNDO_MS + 500);
    });
    expect(mocks.deleteNote).not.toHaveBeenCalled();

    mocks.deleteNote.mockResolvedValue({ success: true });
    fireEvent.click(screen.getByRole("button", { name: "Remove this note" }));
    act(() => {
      vi.advanceTimersByTime(UNDO_MS + 500);
    });
    expect(mocks.deleteNote).toHaveBeenCalledWith({ noteId: "n1" });
  });

  it("books in through the Quote sheet with their conversation", () => {
    mocks.clients = [{ id: "c1", name: "Mara Lind", profileAvailable: true }];
    mocks.workspace.data = workspace;
    mount("/clients?client=c1");
    fireEvent.click(within(card()).getByRole("button", { name: "Book in" }));
    expect(mocks.openQuote).toHaveBeenCalledWith({ conversationId: 7 });
    // the Quote sheet opens over the card: the card is not closed under it
    expect(
      screen.getByRole("dialog", { name: "Mara Lind" })
    ).toBeInTheDocument();
  });
});

describe("People", () => {
  it("searches names only, never contact details the server may hold back", () => {
    mocks.clients = [
      { id: "c1", name: "Mara Lind", email: null, phone: null },
      { id: "c2", name: "Nulla Byrne", email: "n@example.com", phone: null },
      { id: "c3", name: "Ivo Park", email: "mara@example.com", phone: null },
    ];
    mount();
    fireEvent.change(screen.getByLabelText("Search clients"), {
      target: { value: "null" },
    });
    expect(screen.queryByRole("button", { name: /^Mara Lind/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: /^Nulla Byrne/ })
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search clients"), {
      target: { value: "mara@" },
    });
    expect(screen.queryByRole("button", { name: /^Ivo Park/ })).toBeNull();
    expect(screen.getByText("No one called “mara@”")).toBeInTheDocument();
  });

  it("shows how many are booked in the next 8 weeks, with no size by spend", () => {
    const soon = new Date(Date.now() + 3 * 86400000).toISOString();
    mocks.clients = [
      { id: "c1", name: "Mara Lind", tlv: 9000 },
      { id: "c2", name: "Nulla Byrne", tlv: 10 },
    ];
    mocks.calendar = [
      {
        id: 5,
        clientId: "c1",
        clientName: "Mara Lind",
        startTime: soon,
        endTime: soon,
        status: "confirmed",
        sessionIndex: 2,
        sessionTotal: 4,
        serviceName: "Half sleeve",
      },
    ];
    const { container } = mount();
    expect(container.querySelector(".tf-figure")).toHaveTextContent(/^1$/);
    expect(
      screen.getByText("client booked in the next 8 weeks")
    ).toBeInTheDocument();
    const week = screen.getByRole("region", { name: "This week" });
    expect(
      within(week).getByRole("button", {
        name: /^Mara Lind, Half sleeve, 1 of 4/,
      })
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Not booked yet" })).getByRole(
        "button",
        { name: /^Nulla Byrne/ }
      )
    ).toBeInTheDocument();
  });

  it("adds someone by name and opens their card", async () => {
    mocks.clients = [{ id: "c1", name: "Mara Lind" }];
    mocks.createClient.mockResolvedValue({ id: 9, clientId: "c9" });
    const { location } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Add someone" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: " Theo  Grant " },
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Add to your people" })
      );
    });
    expect(mocks.createClient).toHaveBeenCalledWith({
      name: "Theo Grant",
      email: null,
      phone: null,
      checkDuplicates: true,
      allowDuplicate: false,
    });
    await waitFor(() =>
      expect(location.history?.at(-1)).toBe("/clients?client=c9")
    );
  });

  it("puts someone just added first in their row", async () => {
    mocks.clients = [
      { id: "c1", name: "Ada Moss" },
      { id: "c2", name: "Bo Lane" },
    ];
    mocks.createClient.mockImplementation(async () => {
      mocks.clients = [...mocks.clients, { id: "c9", name: "Zed Hart" }];
      return { id: 9, clientId: "c9" };
    });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Add someone" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Zed Hart" },
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Add to your people" })
      );
    });
    const row = screen.getByRole("region", { name: "Not booked yet" });
    expect(
      within(row)
        .getAllByRole("button")
        .map(b => b.getAttribute("aria-label")?.split(",")[0])
    ).toEqual(["Zed Hart", "Ada Moss", "Bo Lane"]);
  });

  it("offers the card of someone already there instead of adding the same name twice", async () => {
    mocks.clients = [{ id: "c1", name: "Mara Lind" }];
    const { location } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Add someone" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "mara  LIND" },
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Add to your people" })
      );
    });
    expect(mocks.createClient).not.toHaveBeenCalled();
    // the sheet asks first: open the card that is there, or add a separate record
    expect(screen.getByText("Already in your list")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add anyway" })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open card" }));
    await waitFor(() =>
      expect(location.history?.at(-1)).toBe("/clients?client=c1")
    );
    expect(mocks.createClient).not.toHaveBeenCalled();
  });
});

const inDays = (days: number, hour = 10) => {
  const d = new Date(Date.now() + days * 86400000);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};
const sittingRow = (over: Record<string, unknown> = {}) => ({
  id: 5,
  clientId: "c1",
  clientName: "Mara Lind",
  startTime: inDays(3),
  endTime: inDays(3, 13),
  status: "confirmed",
  sessionIndex: 1,
  sessionTotal: 1,
  serviceName: "Flash piece",
  conversationId: 7,
  ...over,
});

describe("the client card, read with the calendar", () => {
  it("says nothing about payment for an upcoming sitting with no price and nothing paid", () => {
    mocks.clients = [{ id: "c1", name: "Mara Lind", hasUpcoming: true }];
    mocks.calendar = [sittingRow()];
    mocks.workspace.data = { ...workspace, sessions: [] };
    mount("/clients?client=c1");
    const next = within(card()).getByText("Next sitting").closest("button")!;
    expect(next).toHaveTextContent("Flash piece");
    expect(next).not.toHaveTextContent("Paid in full");
    expect(next).not.toHaveTextContent("still to pay");
  });

  it("says Paid in full only when something was paid and nothing is left", () => {
    mocks.clients = [{ id: "c1", name: "Mara Lind", hasUpcoming: true }];
    mocks.calendar = [
      sittingRow({
        totalExpectedAmountCents: 30000,
        totalPaidAmountCents: 30000,
      }),
    ];
    mocks.workspace.data = { ...workspace, sessions: [] };
    mount("/clients?client=c1");
    expect(
      within(card()).getByText("Next sitting").closest("button")
    ).toHaveTextContent("Paid in full");
  });

  it("shows a sitting at the same time in Next sitting and in the history list", () => {
    const at = inDays(4, 11);
    mocks.clients = [{ id: "c1", name: "Mara Lind", hasUpcoming: true }];
    mocks.calendar = [sittingRow({ startTime: at, endTime: inDays(4, 14) })];
    mocks.workspace.data = {
      ...workspace,
      sessions: [
        {
          id: 5,
          title: "Flash piece",
          projectName: null,
          startTime: at,
          timeZone: "Pacific/Auckland",
          status: "confirmed",
          conversationId: 7,
          paidCents: 0,
        },
      ],
    };
    mount("/clients?client=c1");
    const sheet = card();
    const when = sheet.querySelector(".tf-ppl-next-when")!.textContent!;
    fireEvent.click(within(sheet).getByRole("button", { name: /Sittings/ }));
    expect(sheet.querySelector(".tf-ppl-more-body button")).toHaveTextContent(
      when
    );
  });

  it("does not call a confirmed sitting unconfirmed while the calendar is loading", () => {
    mocks.calendarError = null;
    mocks.calendar = undefined as any;
    mocks.clients = [{ id: "c1", name: "Mara Lind", hasUpcoming: true }];
    mocks.workspace.data = {
      ...workspace,
      sessions: [
        {
          id: 5,
          title: "Flash piece",
          projectName: "Rose",
          startTime: inDays(3),
          timeZone: "Australia/Brisbane",
          status: "confirmed",
          conversationId: 7,
          paidCents: 0,
        },
      ],
    };
    mount();
    expect(screen.getByText("Loading your people")).toBeInTheDocument();
    expect(screen.queryByText("Not confirmed yet")).toBeNull();
  });

  it("uses neutral words and their own record when the calendar fails", () => {
    mocks.calendarError = new Error("down");
    mocks.clients = [{ id: "c1", name: "Mara Lind", hasUpcoming: true }];
    mocks.workspace.data = {
      ...workspace,
      sessions: [
        {
          id: 5,
          title: "Flash piece",
          projectName: "Rose",
          startTime: inDays(3),
          timeZone: "Australia/Brisbane",
          status: "confirmed",
          conversationId: 7,
          paidCents: 0,
        },
      ],
    };
    const { location } = mount();
    expect(screen.queryByRole("region", { name: "Not booked yet" })).toBeNull();
    const row = screen.getByRole("region", { name: "Your people" });
    const orb = within(row).getByRole("button", { name: /^Mara Lind/ });
    expect(orb).toHaveTextContent("Has a sitting coming up");
    expect(screen.queryByText("Not confirmed yet")).toBeNull();
    fireEvent.click(orb);
    expect(location.history?.at(-1)).toBe("/clients?client=c1");
    const sheet = card();
    expect(within(sheet).queryByText(/waiting to be confirmed/)).toBeNull();
    expect(
      within(sheet).getByText("Next sitting").closest("button")
    ).toHaveTextContent("Rose");
  });
});

describe("notes on the card", () => {
  it("keeps a note typed but not added when the card closes and opens again", () => {
    mocks.clients = [{ id: "c1", name: "Mara Lind", profileAvailable: true }];
    mocks.workspace.data = workspace;
    const first = mount("/clients?client=c1");
    fireEvent.change(within(card()).getByLabelText("Add a note"), {
      target: { value: "Bring the stencil" },
    });
    first.unmount();
    mount("/clients?client=c1");
    expect(within(card()).getByLabelText("Add a note")).toHaveValue(
      "Bring the stencil"
    );
    expect(mocks.addNote).not.toHaveBeenCalled();
    fireEvent.click(within(card()).getByRole("button", { name: "Add note" }));
    expect(within(card()).getByLabelText("Add a note")).toHaveValue("");
  });

  it("says plainly that notes open up later when there are none yet", () => {
    mocks.clients = [{ id: "c1", name: "Mara Lind", profileAvailable: false }];
    mocks.workspace.data = { ...workspace, notes: [] };
    mount("/clients?client=c1");
    expect(within(card()).getByText(CLIENT_NOTES_PENDING)).toBeInTheDocument();
    expect(within(card()).queryByLabelText("Add a note")).toBeNull();
  });

  it("lets another note be removed while the first is held for Undo", () => {
    vi.useFakeTimers();
    mocks.clients = [{ id: "c1", name: "Mara Lind", profileAvailable: true }];
    mocks.workspace.data = {
      ...workspace,
      notes: [
        { id: "n1", note: "Prefers mornings", createdAt: null },
        { id: "n2", note: "Left-handed", createdAt: null },
      ],
    };
    mocks.deleteNote.mockResolvedValue({ success: true });
    mount("/clients?client=c1");
    const [one, two] = screen.getAllByRole("button", {
      name: "Remove this note",
    });
    fireEvent.click(one);
    expect(two).not.toBeDisabled();
  });
});

describe("the card's name and booking", () => {
  it("titles the card from their own record before the client list catches up", () => {
    mocks.clients = [];
    mocks.workspace.data = {
      ...workspace,
      client: { ...workspace.client, id: "c9", name: "Theo Grant" },
    };
    mount("/clients?client=c9");
    expect(
      screen.getByRole("dialog", { name: "Theo Grant" })
    ).toBeInTheDocument();
  });

  it("books in someone with no conversation by who they are, and says why Message is off", () => {
    mocks.clients = [{ id: "c1", name: "Mara Lind" }];
    mocks.workspace.data = { ...workspace, conversationId: null };
    mount("/clients?client=c1");
    const sheet = card();
    expect(
      within(sheet).getByText(/no conversation with them yet/)
    ).toBeInTheDocument();
    expect(sheet.querySelector('a[href^="/chat/"]')).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: "Book in" }));
    expect(mocks.openQuote).toHaveBeenCalledWith({ clientId: "c1" });
  });
});
