import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

type Hit = {
  messageId: number;
  conversationId: number;
  createdAt: string | null;
  fromMe: boolean;
  snippet: string;
};

const m = vi.hoisted(() => ({
  user: { id: "artist-a", role: "artist" } as { id: string; role: string },
  hits: [] as Hit[],
  requests: [] as Record<string, unknown>[],
  nobody: false,
  searched: [] as string[],
  thread: "plain" as "plain" | "folded" | "slow" | "pages" | "absent",
  loadsAsked: 0,
  zone: "Australia/Brisbane",
  overviewZone: "",
  next: null as null | Record<string, unknown>,
}));

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: m.user }),
}));
vi.mock("@/hooks/useConversations", () => ({
  useConversations: () => ({
    data: m.nobody ? [] : [
      {
        id: 5,
        otherUser: { name: "Mia Hart", avatar: null, role: "client" },
        unreadCount: 0,
        lastMessage: { content: "See you then", messageType: "text" },
        updatedAt: "2026-12-10T09:00:00.000Z",
      },
    ],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/features/chat/hooks/useInboxRequests", () => ({
  useInboxRequests: () => ({
    requestItems: m.requests,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/features/chat/useArtistReferral", () => ({
  useArtistReferral: () => undefined,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    artistSettings: {
      get: {
        useQuery: (_input?: unknown, options?: { enabled?: boolean }) => ({
          data: options?.enabled === false ? undefined : { timeZone: m.zone },
          isLoading: false,
        }),
      },
    },
    dashboard: {
      getArtistOverview: {
        useQuery: (input: { timeZone: string }) => {
          m.overviewZone = input.timeZone;
          return { data: { nextAppointment: m.next } };
        },
      },
    },
    funnel: { getLeads: { useQuery: () => ({ data: undefined }) } },
    conversations: {
      search: {
        useQuery: (input: { q: string }, options: { enabled: boolean }) => {
          if (options.enabled) m.searched.push(input.q);
          return {
            data: options.enabled ? m.hits : undefined,
            isFetching: false,
            isPlaceholderData: false,
            error: null,
            refetch: vi.fn(),
          };
        },
      },
      getOrCreate: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
  },
}));

/** A stand-in for the real thread with the states the jump has to read. */
function FakeThread() {
  const [unfolded, setUnfolded] = useState(false);
  const [ready, setReady] = useState(m.thread !== "slow");
  const [pages, setPages] = useState(1);
  const [loadingOlder, setLoadingOlder] = useState(false);
  useEffect(() => {
    if (m.thread !== "slow") return;
    // a first load on a slow connection: 8 seconds
    const timer = setTimeout(() => setReady(true), 8000);
    return () => clearTimeout(timer);
  }, []);
  if (!ready)
    return (
      <p className="tf-thr-start" role="status">
        Loading the conversation…
      </p>
    );
  if (m.thread === "folded")
    return (
      <div>
        <div className="tf-thr-msg" data-message-id="800">
          Mine
        </div>
        {unfolded ? (
          <div className="tf-thr-msg" data-message-id="812">
            The deposit is in
          </div>
        ) : (
          <div className="tf-thr-msg">
            <div className="tf-thr-bubble tf-thr-bubble--hidden">
              Hidden because you blocked Mia Hart.{" "}
              <button
                type="button"
                className="tf-thr-link"
                onClick={() => setUnfolded(true)}
              >
                Show messages
              </button>
            </div>
          </div>
        )}
      </div>
    );
  if (m.thread === "pages") {
    // 15 pages of history, each taking 1 second to arrive; the match is on the oldest
    const rows = Array.from({ length: pages * 3 }, (_, i) => 1000 - i);
    return (
      <div>
        {pages < 15 ? (
          <button
            type="button"
            className="tf-thr-older"
            disabled={loadingOlder}
            onClick={() => {
              m.loadsAsked++;
              setLoadingOlder(true);
              setTimeout(() => {
                setPages(p => p + 1);
                setLoadingOlder(false);
              }, 1000);
            }}
          >
            Load older messages
          </button>
        ) : null}
        {(pages >= 15 ? [812, ...rows] : rows).map(id => (
          <div key={id} className="tf-thr-msg" data-message-id={id}>
            Message {id}
          </div>
        ))}
      </div>
    );
  }
  return (
    <div>
      <div className="tf-thr-msg" data-message-id="800">
        Hello
      </div>
      {m.thread === "absent" ? null : (
        <div className="tf-thr-msg" data-message-id="812">
          The deposit is in
        </div>
      )}
    </div>
  );
}
vi.mock("./Thread", () => ({ Thread: () => <FakeThread /> }));

import Inbox from "./Inbox";

const scrolls = vi.fn();
const hit = (patch: Partial<Hit> = {}): Hit => ({
  messageId: 812,
  conversationId: 5,
  createdAt: "2026-12-09T09:00:00.000Z",
  fromMe: false,
  snippet: "The deposit is in",
  ...patch,
});

function mount(path: string) {
  const location = memoryLocation({ path, record: true });
  const view = render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <Route path="/conversations" component={Inbox} />
      <Route path="/chat/:id" component={Inbox} />
    </Router>
  );
  return { ...view, location };
}

const box = () =>
  screen.getByRole("searchbox", {
    name: "Search names and messages",
  }) as HTMLInputElement;

const tick = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

/** Moves time on in small steps, so each timer the thread starts runs at its own time. */
async function wait(ms: number) {
  for (let t = 0; t < ms; t += 100) tick(100);
}

beforeEach(() => {
  vi.useFakeTimers();
  m.user = { id: "artist-a", role: "artist" };
  m.hits = [hit()];
  m.nobody = false;
  m.searched = [];
  m.thread = "plain";
  m.loadsAsked = 0;
  scrolls.mockClear();
  Element.prototype.scrollIntoView = scrolls;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Types the words, waits for the pause, and opens the first message match. */
function search(words: string) {
  fireEvent.change(box(), { target: { value: words } });
  tick(300);
}

const matchRow = () =>
  screen.getByRole("link", { name: /Mia Hart, .*The deposit is in/ });

describe("opening a message from search", () => {
  it("opens a message folded because the reader blocked its sender", async () => {
    m.thread = "folded";
    mount("/chat/5?message=812");
    await wait(1000);
    expect(
      screen.getByText("Showing the message you searched for.")
    ).toBeTruthy();
    const row = document.querySelector('[data-message-id="812"]');
    expect(row).toBeTruthy();
    expect(document.activeElement).toBe(row);
    expect(
      screen.queryByText("That message couldn’t be found in this conversation.")
    ).toBeNull();
  });

  it("waits for a slow first load instead of calling the message missing", async () => {
    m.thread = "slow";
    mount("/chat/5?message=812");
    await wait(7900);
    expect(
      screen.queryByText("That message couldn’t be found in this conversation.")
    ).toBeNull();
    expect(screen.getByText("Finding that message…")).toBeTruthy();
    await wait(1500);
    expect(
      screen.getByText("Showing the message you searched for.")
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      document.querySelector('[data-message-id="812"]')
    );
  });

  it("keeps loading older pages while they arrive, past 12 seconds", async () => {
    m.thread = "pages";
    mount("/chat/5?message=812");
    await wait(30000);
    expect(m.loadsAsked).toBe(14);
    expect(
      screen.getByText("Showing the message you searched for.")
    ).toBeTruthy();
    expect(
      screen.queryByText("That message couldn’t be found in this conversation.")
    ).toBeNull();
  });

  it("says calmly when the message is not in the thread, after a few idle seconds", async () => {
    m.thread = "absent";
    mount("/chat/5?message=812");
    await wait(4000);
    expect(
      screen.queryByText("That message couldn’t be found in this conversation.")
    ).toBeNull();
    await wait(2000);
    expect(
      screen.getByText("That message couldn’t be found in this conversation.")
    ).toBeTruthy();
  });

  it("scrolls back to the message when the open match is tapped again", async () => {
    mount("/conversations");
    search("deposit");
    fireEvent.click(matchRow());
    await wait(1000);
    expect(
      screen.getByText("Showing the message you searched for.")
    ).toBeTruthy();
    const before = scrolls.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    // the reader scrolls away to reply, then taps the same match
    (document.activeElement as HTMLElement | null)?.blur();
    expect(matchRow().getAttribute("aria-current")).toBe("page");
    fireEvent.click(matchRow());
    await wait(1000);
    expect(scrolls.mock.calls.length).toBeGreaterThan(before);
    expect(document.activeElement).toBe(
      document.querySelector('[data-message-id="812"]')
    );
  });
});

describe("the words kept between the list and a match", () => {
  it("are given back only to the account that typed them", async () => {
    const first = mount("/conversations");
    m.hits = [hit({ snippet: "The tax invoice is attached" })];
    search("tax invoice");
    fireEvent.click(
      screen.getByRole("link", { name: /tax invoice is attached/ })
    );
    first.unmount();

    // the same artist coming back to the list keeps the words
    const again = mount("/conversations");
    expect(box().value).toBe("tax invoice");
    again.unmount();

    // another person signs in on the same device: an empty box, nothing searched for them
    m.user = { id: "artist-b", role: "artist" };
    m.searched = [];
    mount("/conversations");
    await wait(500);
    expect(box().value).toBe("");
    expect(m.searched).toEqual([]);
  });
});

describe("the next sitting on Messages", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2027, 0, 4));
    // a new account: words kept from an earlier search are not theirs
    m.user = { id: "artist-z", role: "artist" };
    m.next = {
      id: 9,
      conversationId: 5,
      title: "Koi",
      client: { name: "Mia Hart" },
      // 10 am on Saturday 9 January in Sydney
      startTime: "2027-01-08T23:00:00.000Z",
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    m.next = null;
    m.zone = "Australia/Brisbane";
  });
  it.each([
    ["Australia/Sydney", "10:00 am"],
    ["Australia/Perth", "7:00 am"],
    ["Pacific/Auckland", "12:00 pm"],
  ])("is on the artist's saved clock in %s", (zone, time) => {
    m.zone = zone;
    const { hook, searchHook } = memoryLocation({ path: "/conversations" });
    render(
      <Router hook={hook} searchHook={searchHook}>
        <Inbox />
      </Router>
    );
    expect(m.overviewZone).toBe(zone);
    expect(
      screen.getByRole("button", {
        name: `Next sitting: Mia Hart, Sat 9 Jan, ${time}`,
      })
    ).toBeTruthy();
  });
});

describe("an empty Messages page", () => {
  const empty = (role: string) => {
    m.user = { id: `none-${role}`, role };
    m.nobody = true;
    mount("/conversations");
  };
  it("a supplier is not sent to look for an artist", () => {
    empty("merchant");
    expect(screen.queryByText("Find an artist")).toBeNull();
    expect(document.querySelector('a[href="/discover"]')).toBeNull();
    expect(
      screen.getByText("Messages from artists about their orders will appear here.")
    ).toBeVisible();
  });
  it("a client still is", () => {
    empty("client");
    expect(screen.getAllByText("Find an artist").length).toBeGreaterThan(0);
  });
});

describe("requests waiting for an answer", () => {
  // as useInboxRequests lists a consultations.list row and a funnel.getLeads row
  const signedIn = (viewed: number) => ({
    type: "consultation",
    id: 6,
    leadId: null,
    name: "Mia Hart",
    subject: "Booking request from Mia Hart",
    description: "Placement: Forearm\n\nDescription:\nA wren",
    date: "2026-12-15 01:00:00",
    data: { id: 6, conversationId: 5, clientId: "mia", viewed },
  });
  const lead = {
    type: "lead",
    id: 6,
    leadId: 6,
    name: "Alex Taylor",
    subject: "Tattoo",
    description: "A fern",
    date: "2026-12-14 01:00:00",
    data: {
      id: 6,
      clientName: "Alex Taylor",
      projectDescription: "A fern",
      referenceImages: [],
    },
  };
  const open = () => {
    const location = memoryLocation({ path: "/conversations", record: true });
    render(
      <Router hook={location.hook} searchHook={location.searchHook}>
        <Inbox />
      </Router>
    );
    return location;
  };
  beforeEach(() => {
    // their own account, so no words kept by a search above come with it
    m.user = { id: "artist-requests", role: "artist" };
    m.nobody = false;
    m.next = null;
  });
  afterEach(() => {
    cleanup();
    m.requests = [];
  });

  it("are postcards from both lists, each opening its own place", () => {
    m.requests = [signedIn(0), lead];
    open();
    expect(screen.getByText("A wren").closest("a")).toHaveAttribute(
      "href",
      "/chat/5?consultationId=6"
    );
    expect(screen.getByText("A fern").closest("a")).toHaveAttribute(
      "href",
      "/lead/6"
    );
    expect(document.querySelectorAll(".iosm-post")).toHaveLength(2);
  });

  it("stay under Requests once looked at, without being called new", () => {
    m.requests = [signedIn(1)];
    const location = open();
    expect(screen.queryByText("New requests")).toBeNull();
    fireEvent.click(screen.getByText("Requests"));
    expect(screen.queryByText("No requests waiting.")).toBeNull();
    expect(screen.getByText("Requests waiting")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Mia Hart.*Waiting/ }));
    expect(location.history.at(-1)).toBe("/chat/5?consultationId=6");
  });
});
