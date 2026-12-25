import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  workspace: null as any,
  refetch: vi.fn(),
  deleteNote: vi.fn(),
}));
vi.mock("../quote", () => ({ openQuote: vi.fn() }));
vi.mock("../sitting", () => ({ openSitting: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    projects: {
      clientConversationSummary: {
        useQuery: () => ({ data: null, isLoading: false }),
      },
      clientWorkspace: {
        useQuery: () => ({
          data: m.workspace,
          error: null,
          isLoading: false,
          refetch: m.refetch,
        }),
      },
    },
    clientProfile: {
      addClientNote: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
      },
      deleteClientNote: {
        useMutation: () => ({ mutateAsync: m.deleteNote }),
      },
    },
  },
}));

import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import { ClientCardBody, resetNoteDrafts } from "./ClientCard";
import { readPeople } from "./peopleData";

const NOW = new Date(2026, 11, 18, 9, 0).getTime();
const ZONE = "Australia/Brisbane";
const workspace = {
  client: { id: "c1", name: "Mara Lind", email: null, phone: null },
  conversationId: 7,
  sessions: [],
  notes: [{ id: "n1", note: "Prefers mornings", createdAt: null }],
  forms: [],
};

function mount(listed: Record<string, unknown>) {
  const people = readPeople([{ id: "c1", ...listed }], [], NOW, ZONE);
  const location = memoryLocation({ path: "/clients" });
  render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <div className="tf-root">
        <ToastHost />
        <ClientCardBody
          clientId="c1"
          listed={{ id: "c1", ...listed }}
          summary={people.byId.get("c1")}
        />
      </div>
    </Router>
  );
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  m.workspace = workspace;
  m.refetch.mockReset();
  m.deleteNote.mockReset();
  resetNoteDrafts();
});
afterEach(() => {
  resetHeld();
  act(() => resetToasts());
  vi.useRealTimers();
});

describe("the client card", () => {
  it("says a quote is out and waiting on them", () => {
    mount({ name: "Mara Lind", quoteSent: true, profileAvailable: true });
    expect(screen.getByText("Quote sent, not accepted yet")).toBeTruthy();
    expect(screen.getByText("Quote sent")).toBeTruthy();
    expect(
      screen.getByText(
        "Waiting for them to accept it. The date is theirs once they do."
      )
    ).toBeTruthy();
  });

  it("says a sitting is coming up when it is further out than the calendar reaches", () => {
    // a three-sitting project, one done, the next confirmed 14 months out
    mount({
      name: "Mara Lind",
      hasUpcoming: true,
      quoteSent: false,
      project: { sessionPlanId: 4, name: "Koi", done: 1, total: 3 },
      profileAvailable: true,
    });
    expect(screen.getByText("Koi, 1 of 3 sittings done")).toBeTruthy();
    expect(screen.getByText("Has a sitting coming up")).toBeTruthy();
    expect(
      screen.getByText("It is further out than your calendar shows.")
    ).toBeTruthy();
    expect(screen.queryByText("Due back")).toBeNull();
    expect(screen.queryByText("Nothing booked yet")).toBeNull();
  });

  it("shows the date from their own record when the calendar does not reach it", () => {
    const at = new Date(NOW + 425 * 86400000).toISOString();
    m.workspace = {
      ...workspace,
      sessions: [
        {
          id: 31,
          conversationId: 7,
          status: "confirmed",
          startTime: at,
          endTime: at,
          projectName: "Koi",
          title: "Koi",
        },
      ],
    };
    mount({ name: "Mara Lind", hasUpcoming: true, profileAvailable: true });
    expect(screen.getByText("Next sitting")).toBeTruthy();
    expect(screen.queryByText("Nothing booked")).toBeNull();
  });

  it("says they are on the waitlist", () => {
    mount({ name: "Mara Lind", onWaitlist: true, profileAvailable: true });
    expect(screen.getAllByText("On the waitlist").length).toBeGreaterThan(0);
  });

  it("lets a note already deleted elsewhere go without a word, and reads the notes again", async () => {
    m.deleteNote.mockRejectedValue(
      Object.assign(new Error("That note was already deleted."), {
        data: { code: "NOT_FOUND" },
      })
    );
    mount({ name: "Mara Lind", profileAvailable: true });
    fireEvent.click(screen.getByRole("button", { name: "Remove this note" }));
    expect(screen.queryByText("Prefers mornings")).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 500);
    });
    expect(m.deleteNote).toHaveBeenCalledWith({ noteId: "n1" });
    expect(m.refetch).toHaveBeenCalled();
    expect(screen.queryByText("That note was already deleted.")).toBeNull();
    expect(screen.queryByText("Prefers mornings")).toBeNull();
  });

  it("puts a note back and says so when the removal fails for another reason", async () => {
    m.deleteNote.mockRejectedValue(
      Object.assign(new Error("Check the connection"), {
        data: { code: "INTERNAL_SERVER_ERROR" },
      })
    );
    mount({ name: "Mara Lind", profileAvailable: true });
    fireEvent.click(screen.getByRole("button", { name: "Remove this note" }));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 500);
    });
    expect(screen.getByText("Prefers mornings")).toBeTruthy();
    expect(screen.getByText("Check the connection")).toBeTruthy();
  });
});
