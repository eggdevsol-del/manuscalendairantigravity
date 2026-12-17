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
  onChanged.mockClear();
});
afterEach(() => {
  resetHeld();
  resetToasts();
  resetLinkOnFile();
  vi.useRealTimers();
});

describe("Still to collect", () => {
  it("does not offer cash or a second link while a payment link is open, and says why", () => {
    m.pending[1] = {
      id: 9,
      amountCents: 45000,
      expiresAt: "2026-12-18 12:00:00",
    };
    mount([owed(1, "Liam Walsh")]);
    expect(
      screen.queryByRole("button", { name: /as paid in cash/ })
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /payment link for/ })
    ).toBeNull();
    expect(
      screen.getByText(/could still pay it and be charged twice/)
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Message Liam" })).toBeTruthy();
  });

  it("holds cash for Undo, then records the server's remaining balance once", async () => {
    mount([owed(1, "Ava Rossi")]);
    fireEvent.click(
      screen.getByRole("button", { name: /Mark A\$450\.00 from Ava/ })
    );
    fireEvent.keyDown(
      screen.getByRole("button", { name: /Slide to mark A\$450 as cash/ }),
      { key: "Enter" }
    );
    // held: nothing sent yet, the row leaves and the heading follows
    expect(sent("dashboard.recordManualPayment")).toEqual([]);
    expect(screen.getByText(/Nothing to collect/)).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(sent("dashboard.recordManualPayment")).toEqual([
      { appointmentId: 1, amountCents: 45000, paymentMethod: "cash" },
    ]);
  });

  it("puts the row back and sends nothing on Undo", async () => {
    mount([owed(1, "Ava Rossi")]);
    fireEvent.click(
      screen.getByRole("button", { name: /Mark A\$450\.00 from Ava/ })
    );
    fireEvent.keyDown(
      screen.getByRole("button", { name: /Slide to mark A\$450 as cash/ }),
      { key: "Enter" }
    );
    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(sent("dashboard.recordManualPayment")).toEqual([]);
    expect(screen.getByText("Ava Rossi")).toBeTruthy();
  });

  it("asks for the balance by link without finishing the sitting", async () => {
    mount([owed(1, "Ava Rossi")]);
    fireEvent.click(
      screen.getByRole("button", { name: /Send Ava a payment link for A\$450/ })
    );
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(sent("dashboard.requestPayment")).toEqual([
      { appointmentId: 1, amountCents: 45000, completeSession: false },
    ]);
  });

  it("stops offering cash when the server still holds an earlier link", async () => {
    m.fail["dashboard.requestPayment"] = Object.assign(
      new Error("A payment request is already pending for this session"),
      { data: { code: "CONFLICT" } }
    );
    mount([owed(1, "Ava Rossi")]);
    fireEvent.click(
      screen.getByRole("button", { name: /Send Ava a payment link for A\$450/ })
    );
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(
      screen.getByText("An earlier payment link is still on file")
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /as paid in cash/ })
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /payment link for/ })
    ).toBeNull();
    expect(
      screen.getByText(/Message Ava to ask how they will pay/)
    ).toBeTruthy();
    // the refusal is remembered: a reload does not offer cash again
    cleanup();
    mount([owed(1, "Ava Rossi")]);
    expect(
      screen.getByText("An earlier payment link is still on file")
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /as paid in cash/ })
    ).toBeNull();
  });

  it("says no link is open, not that none was sent, and warns that cash does not close one", () => {
    mount([owed(1, "Ava Rossi")]);
    expect(screen.getByText("No open payment link")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: /Mark A\$450\.00 from Ava/ })
    );
    expect(
      screen.getByText(/Recording cash does not close a payment link/)
    ).toBeTruthy();
    expect(screen.getByText(/in the last 48 hours/)).toBeTruthy();
  });

  it("does not say everything is paid while the sittings are loading or could not load", () => {
    mount([], { loading: true });
    expect(
      screen.getByText("Checking what is still owed").getAttribute("role")
    ).toBe("status");
    expect(screen.queryByText(/Every finished sitting is paid/)).toBeNull();
    cleanup();
    const retry = vi.fn();
    mount([], { error: true, onRetry: retry });
    expect(screen.queryByText(/Every finished sitting is paid/)).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "Could not check what is still owed"
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalled();
  });

  it("opens the conversation from Message", () => {
    const location = mount([owed(1, "Ava Rossi")]);
    fireEvent.click(screen.getByRole("button", { name: "Message Ava" }));
    expect(location.history?.at(-1)).toBe("/chat/101");
  });
});
