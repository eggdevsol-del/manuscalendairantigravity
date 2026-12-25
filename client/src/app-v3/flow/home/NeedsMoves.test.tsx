import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { PracticeContext } from "@/features/practice/PracticeContext";

const m = vi.hoisted(() => ({
  rows: [] as any[],
  options: [] as any[],
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    reschedules: {
      list: {
        useQuery: (_input: unknown, options: any) => {
          m.options.push(options);
          return { data: options?.enabled === false ? undefined : m.rows };
        },
      },
    },
  },
}));
vi.mock("../quote", () => ({ openQuote: vi.fn() }));
vi.mock("../sitting/RemindForms", () => ({ RemindForms: () => null }));
import { NeedsBody, useMoveNeeds } from "./HomeGroups";
import { needsTally } from "./homeData";

const ZONE = "Australia/Brisbane";
const H = 3600000;
const ask = (over: Record<string, unknown> = {}) => ({
  id: 32,
  appointmentId: 41,
  conversationId: 9,
  initiator: "client",
  startsAt: new Date(Date.now() + 9 * 24 * H).toISOString(),
  endsAt: new Date(Date.now() + 9 * 24 * H + 2 * H).toISOString(),
  expiresAt: new Date(Date.now() + 20 * H).toISOString(),
  oldStartsAt: new Date(Date.now() + 8 * 24 * H).toISOString(),
  sessionIndex: 2,
  isClient: false,
  otherName: "Sam Carter",
  ...over,
});
const mount = (ui: React.ReactNode) =>
  render(
    <Router hook={memoryLocation({ path: "/home" }).hook}>
      <div className="tf-root">{ui}</div>
    </Router>
  );

beforeEach(() => {
  m.rows = [];
  m.options = [];
});

describe("Needs you: clients asking to move", () => {
  it("lists a client's ask with the way to answer it", () => {
    m.rows = [ask()];
    mount(<NeedsBody needs={[]} />);
    expect(screen.getByText("Sam asked to move")).toBeTruthy();
    const answer = screen.getByRole("link", {
      name: "Answer: Sam asked to move",
    });
    expect(answer.getAttribute("href")).toBe("/chat/9");
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
  });

  it("says nothing needs the artist when only their own proposals wait", () => {
    m.rows = [ask({ initiator: "artist" })];
    mount(<NeedsBody needs={[]} />);
    expect(screen.getByText(/Nothing needs you/)).toBeTruthy();
  });

  it("uses the moves it is given and reads nothing itself", () => {
    mount(
      <NeedsBody
        needs={[]}
        moves={[
          {
            id: "move-5",
            requestId: 5,
            conversationId: 12,
            tone: "waiting",
            title: "Noor asked to move",
            detail: "To Fri 15 Jan, 10:00 am",
            short: "Noor asked to move",
          },
        ]}
      />
    );
    expect(screen.getByText("Noor asked to move")).toBeTruthy();
    expect(m.options).toHaveLength(0);
  });

  it("reads no live requests in practice", () => {
    m.rows = [ask()];
    mount(
      <PracticeContext.Provider value={{ exit: () => {}, simulate: () => {} }}>
        <NeedsBody needs={[]} />
      </PracticeContext.Provider>
    );
    expect(m.options[0]).toMatchObject({ enabled: false });
    expect(screen.queryByText("Sam asked to move")).toBeNull();
  });

  it("gives Home the waiting asks to count, so the closed group is not All clear", () => {
    m.rows = [ask(), ask({ id: 33, initiator: "artist" })];
    let seen: ReturnType<typeof useMoveNeeds> = [];
    function Home() {
      // as LockHome: read once, count with the other needs, pass to Needs you
      const moves = useMoveNeeds(ZONE);
      seen = moves;
      const tally = needsTally([], moves);
      return (
        <>
          <span data-testid="summary">{tally.summary}</span>
          <span data-testid="count">{tally.count}</span>
          <NeedsBody needs={[]} moves={moves} />
        </>
      );
    }
    mount(<Home />);
    expect(seen.map(n => n.requestId)).toEqual([32]);
    expect(screen.getByTestId("summary").textContent).toBe("Sam asked to move");
    expect(screen.getByTestId("count").textContent).toBe("1");
    // one read of the list: Needs you uses the moves it is given
    expect(m.options).toHaveLength(1);
    expect(m.options[0]).toMatchObject({
      enabled: true,
      refetchInterval: 60000,
    });
    expect(
      screen.getByText("Sam asked to move", { selector: ".tf-home-need-title" })
    ).toBeTruthy();
  });

  it("reads nothing for Home in practice", () => {
    m.rows = [ask()];
    let seen: ReturnType<typeof useMoveNeeds> = [ask() as never];
    function Home() {
      seen = useMoveNeeds(ZONE);
      return null;
    }
    mount(
      <PracticeContext.Provider value={{ exit: () => {}, simulate: () => {} }}>
        <Home />
      </PracticeContext.Provider>
    );
    expect(m.options[0]).toMatchObject({ enabled: false });
    expect(seen).toEqual([]);
  });
});
