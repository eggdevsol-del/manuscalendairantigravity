import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { FlowHost } from "../flow/FlowHost";
import { FlowSheet } from "../flow/Sheet";
import { ToastHost, resetToasts } from "../flow/Toast";
import { resetHeld } from "../flow/useConfirmed";
import { closeQuote, openQuote, quoteStore } from "../flow/quote/quoteStore";

/* The browser's own history, as the live app has it: sheets that are not named in the address
   (Add someone, Quote) keep a history entry of their own while they are open. */

const mocks = vi.hoisted(() => ({
  clients: [] as any[],
  createClient: vi.fn(),
}));
// the real Quote sheet is a FlowSheet with its own history entry; its form is not needed here
vi.mock("../flow/quote", async () => {
  const store = await vi.importActual<object>("../flow/quote/quoteStore");
  return store;
});
vi.mock("../flow/sitting", () => ({ openSitting: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    conversations: {
      getClients: {
        useQuery: () => ({
          data: mocks.clients,
          isLoading: false,
          error: null,
          refetch: vi.fn(),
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
        useQuery: ({ clientId }: { clientId: string }) => ({
          data: {
            client: {
              id: clientId,
              name: mocks.clients.find(c => c.id === clientId)?.name,
              email: null,
              phone: null,
              avatar: null,
            },
            profileAvailable: true,
            conversationId: 7,
            sessions: [],
            notes: [],
            forms: [],
          },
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
    appointments: {
      getArtistCalendar: {
        useQuery: () => ({ data: [], error: null, refetch: vi.fn() }),
      },
    },
  },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist-1", role: "artist" } }),
}));

import Clients, { resetPeople } from "./Clients";

function QuoteHost() {
  const open = useSyncExternalStore(quoteStore.subscribe, quoteStore.get);
  return (
    <FlowSheet open={!!open} onClose={closeQuote} title="Quote">
      <p>Quote form</p>
    </FlowSheet>
  );
}

function mount() {
  return render(
    <Router>
      <FlowHost>
        <ToastHost />
        <Clients />
        <QuoteHost />
      </FlowHost>
    </Router>
  );
}
const settle = () =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, 80));
  });

beforeEach(() => {
  mocks.clients = [{ id: "c1", name: "Mara Lind" }];
  mocks.createClient.mockReset();
  window.history.replaceState(null, "", "/other");
  window.history.pushState(null, "", "/clients");
});
afterEach(() => {
  act(() => {
    closeQuote();
    resetHeld();
    resetToasts();
  });
  resetPeople();
});

describe("People with the browser's history", () => {
  it("keeps the Quote sheet open over a card opened from the list", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: /^Mara Lind/ }));
    expect(window.location.search).toBe("?client=c1");
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Mara Lind" })).getByRole(
        "button",
        { name: "Book in" }
      )
    );
    expect(quoteStore.get()).toEqual({ conversationId: 7 });
    await settle();
    await settle();
    expect(screen.getByRole("dialog", { name: "Quote" })).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Mara Lind" })
    ).toBeInTheDocument();
    expect(window.location.search).toBe("?client=c1");

    // Back closes the quote and leaves the card where it was
    act(() => window.history.back());
    await waitFor(() => expect(quoteStore.get()).toBeNull());
    expect(window.location.search).toBe("?client=c1");
    expect(
      screen.getByRole("dialog", { name: "Mara Lind" })
    ).toBeInTheDocument();
  });

  it("adds someone, and after their card is closed one Back leaves People", async () => {
    mocks.createClient.mockImplementation(async () => {
      mocks.clients = [...mocks.clients, { id: "c9", name: "Theo Grant" }];
      return { id: 9, clientId: "c9" };
    });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Add someone" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Theo Grant" },
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Add to your people" })
      );
    });
    await waitFor(() => expect(window.location.search).toBe("?client=c9"));
    const theo = await screen.findByRole("dialog", { name: "Theo Grant" });
    fireEvent.click(within(theo).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(window.location.search).toBe(""));
    await settle();
    expect(window.location.pathname).toBe("/clients");

    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe("/other"));
  });
});
