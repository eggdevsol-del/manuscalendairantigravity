import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

type Pending = { id: number; amountCents: number; expiresAt: string | null };
const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  fail: {} as Record<string, Error>,
  pending: {} as Record<number, Pending | null>,
  /** What projects.summary returns as `lapsedRequest`, by sitting. */
  lapsed: {} as Record<number, Pending | null>,
}));
vi.mock("@/lib/trpc", () => {
  const mutation = (path: string) => ({
    useMutation: () => ({
      isPending: false,
      mutateAsync: async (input: any) => {
        m.calls.push({ path, input });
        if (m.fail[path]) throw m.fail[path];
        return { success: true };
      },
    }),
  });
  return {
    trpc: {
      useUtils: () => ({
        projects: { summary: { invalidate: async () => {} } },
      }),
      useQueries: (build: (t: any) => { conversationId: number }[]) =>
        build({
          projects: {
            summary: (input: { conversationId: number }) => input,
          },
        }).map(({ conversationId }) => ({
          data: {
            sessions: [
              {
                id: conversationId - 100,
                remainingCents: 45000,
                pendingRequest: m.pending[conversationId - 100] ?? null,
                lapsedRequest: m.lapsed[conversationId - 100] ?? null,
              },
            ],
          },
          error: null,
          refetch: () => {},
        })),
      dashboard: {
        recordManualPayment: mutation("dashboard.recordManualPayment"),
        requestPayment: mutation("dashboard.requestPayment"),
      },
    },
  };
});
vi.mock("../sitting", () => ({ openSitting: vi.fn() }));

import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import type { HomeSitting } from "../home/homeData";
import { StillToCollect, resetLinkOnFile } from "./StillToCollect";

const NOW = Date.UTC(2026, 11, 17, 0);
const owed = (id: number, name: string): HomeSitting => ({
  id,
  conversationId: 100 + id,
  clientId: `c${id}`,
  name,
  first: name.split(" ")[0],
  service: "Forearm piece",
  index: 1,
  total: 1,
  start: NOW - 2 * 86400000,
  end: NOW - 2 * 86400000 + 3 * 3600000,
  minutes: 180,
  status: "completed",
  arrived: true,
  arrivedAt: null,
  finishedAt: null,
  estimateCents: 60000,
  paidCents: 15000,
  remainingCents: 45000,
  cash: false,
  imageUrl: null,
  sessionPlanId: null,
  timeZone: null,
});
const onChanged = vi.fn();
function Screen({
  rows,
  ...rest
}: {
  rows: HomeSitting[];
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
}) {
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  return (
    <StillToCollect
      owed={rows}
      now={NOW}
      onChanged={onChanged}
      hidden={hidden}
      setHidden={setHidden}
      {...rest}
    />
  );
}
function mount(
  rows: HomeSitting[],
  rest: { loading?: boolean; error?: boolean; onRetry?: () => void } = {}
) {
  const location = memoryLocation({ path: "/money", record: true });
  render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <div className="tf-root">
        <ToastHost />
        <Screen rows={rows} {...rest} />
      </div>
    </Router>
  );
  return location;
}
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
};
const sent = (path: string) =>
  m.calls.filter(c => c.path === path).map(c => c.input);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  m.calls = [];
  m.fail = {};
  m.pending = {};
  m.lapsed = {};
  onChanged.mockClear();
});
afterEach(() => {
  resetHeld();
  resetToasts();
  resetLinkOnFile();
  vi.useRealTimers();
});

/** A time as payment_requests.expiresAt stores it. */
const stored = (ms: number) =>
  new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const sendLink = async () => {
  fireEvent.click(
    screen.getByRole("button", { name: /Send Ava a payment link for A\$450/ })
  );
  await act(async () => {
    vi.advanceTimersByTime(UNDO_MS + 50);
  });
  await settle();
};

describe("Still to collect, a link past its 48 hours", () => {
  it("says the link lapsed and offers a new one or cash", async () => {
    m.pending[1] = { id: 9, amountCents: 45000, expiresAt: stored(NOW - 1000) };
    mount([owed(1, "Ava Rossi")]);
    expect(screen.getByText("Link lapsed · Send a new one")).toBeTruthy();
    expect(screen.queryByText(/Mark cash is off/)).toBeNull();
    expect(
      screen.getByRole("button", { name: /as paid in cash/ })
    ).toBeTruthy();
    await sendLink();
    expect(sent("dashboard.requestPayment")).toEqual([
      { appointmentId: 1, amountCents: 45000, completeSession: false },
    ]);
  });

  it("shows a lapsed link the summary gives apart from the pending one", async () => {
    // projects.summary leaves a lapsed request out of pendingRequest, so a client is never sent
    // to it, and gives it as lapsedRequest
    m.lapsed[1] = { id: 9, amountCents: 45000, expiresAt: stored(NOW - 1000) };
    mount([owed(1, "Ava Rossi")]);
    expect(screen.getByText("Link lapsed · Send a new one")).toBeTruthy();
    expect(screen.queryByText("No open payment link")).toBeNull();
    expect(screen.queryByText(/Mark cash is off/)).toBeNull();
    await sendLink();
    expect(sent("dashboard.requestPayment")).toEqual([
      { appointmentId: 1, amountCents: 45000, completeSession: false },
    ]);
  });

  it("prefers the live link when the summary gives both", () => {
    m.pending[1] = {
      id: 10,
      amountCents: 45000,
      expiresAt: stored(NOW + 3600000),
    };
    m.lapsed[1] = { id: 9, amountCents: 45000, expiresAt: stored(NOW - 1000) };
    mount([owed(1, "Ava Rossi")]);
    expect(screen.queryByText(/Link lapsed/)).toBeNull();
    expect(screen.getByText(/Mark cash is off/)).toBeTruthy();
  });

  it("keeps a live link open, with cash off", () => {
    m.pending[1] = {
      id: 9,
      amountCents: 45000,
      expiresAt: stored(NOW + 3600000),
    };
    mount([owed(1, "Ava Rossi")]);
    expect(screen.queryByText(/Link lapsed/)).toBeNull();
    expect(screen.getByText(/Mark cash is off/)).toBeTruthy();
  });

  it("shows the server's words when a payment on the lapsed link is going through", async () => {
    const words =
      "A card payment on the last link for this sitting is going through. Wait a minute and refresh before sending a new one.";
    m.fail["dashboard.requestPayment"] = Object.assign(new Error(words), {
      data: { code: "CONFLICT" },
    });
    m.pending[1] = { id: 9, amountCents: 45000, expiresAt: stored(NOW - 1000) };
    mount([owed(1, "Ava Rossi")]);
    await sendLink();
    const notes = [...document.querySelectorAll(".tf-money-owed-why")].map(
      n => n.textContent
    );
    expect(notes).toContain(words);
    // not taken for a link still on file: a new one can be sent once it lands or fails
    expect(
      screen.queryByText("An earlier payment link is still on file")
    ).toBeNull();
  });
});
