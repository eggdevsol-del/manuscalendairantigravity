import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/* Needs you: a balance still owed whose link is out says where the link stands and offers Send
   again, read from the sitting's calendar row. */

const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  invalidated: [] as string[],
  fail: null as string | null,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      projects: {
        summary: { invalidate: async () => m.invalidated.push("summary") },
      },
      appointments: {
        getArtistCalendar: {
          invalidate: async () => m.invalidated.push("calendar"),
        },
      },
    }),
    dashboard: {
      resendPaymentRequest: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async (input: unknown) => {
            m.calls.push({ path: "dashboard.resendPaymentRequest", input });
            if (m.fail)
              throw Object.assign(new Error(m.fail), {
                data: { code: "TOO_MANY_REQUESTS" },
              });
            return { ok: true };
          },
        }),
      },
    },
  },
}));
vi.mock("../quote", () => ({ openQuote: vi.fn() }));
vi.mock("../sitting/RemindForms", () => ({ RemindForms: () => null }));

import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import { NeedsBody } from "./HomeGroups";
import { needsYou, toSitting } from "./homeData";

const H = 3600000;
const ZONE = "Australia/Brisbane";
const NOW = Date.UTC(2026, 11, 17, 2);
const link = (o: Record<string, unknown> = {}) => ({
  id: 9,
  amountCents: 60000,
  createdAt: new Date(NOW - 26 * H).toISOString(),
  lastSentAt: new Date(NOW - 26 * H).toISOString(),
  sendCount: 1,
  seenAt: null,
  expiresAt: new Date(NOW + 22 * H).toISOString(),
  expired: false,
  ...o,
});
const owed = (pendingRequest: unknown) =>
  toSitting({
    id: 1,
    conversationId: 11,
    clientId: "hana",
    clientName: "Hana Sato",
    serviceName: "Half sleeve",
    startTime: new Date(NOW - 30 * H).toISOString(),
    endTime: new Date(NOW - 26 * H).toISOString(),
    actualEndTime: new Date(NOW - 26 * H).toISOString(),
    status: "completed",
    clientArrived: 1,
    totalExpectedAmountCents: 80000,
    totalPaidAmountCents: 20000,
    remainingBalanceCents: 60000,
    timeZone: "Australia/Brisbane",
    ...(pendingRequest === undefined ? {} : { pendingRequest }),
  });
const mount = (pendingRequest: unknown) =>
  render(
    <Router hook={memoryLocation({ path: "/home" }).hook}>
      <div className="tf-root">
        <ToastHost />
        <NeedsBody
          needs={needsYou([owed(pendingRequest)], new Map(), NOW, ZONE)}
          moves={[]}
        />
      </div>
    </Router>
  );

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  m.calls = [];
  m.invalidated = [];
  m.fail = null;
});
afterEach(() => {
  resetHeld();
  resetToasts();
  vi.useRealTimers();
});

describe("Needs you: a balance link that is out", () => {
  it("says when the link went and offers Send again", () => {
    mount(link());
    expect(screen.getByText("Hana still owes A$600.00")).toBeTruthy();
    expect(screen.getByText(/Link sent yesterday/)).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Send again: send Hana a fresh payment link",
      })
    ).toBeTruthy();
    expect(
      screen.getByText(/The one you sent before stops working/)
    ).toBeTruthy();
  });

  it("holds Send again for the Undo window, sends it once with the count seen, and reads the calendar again", async () => {
    mount(link({ sendCount: 2 }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Send again: send Hana a fresh payment link",
      })
    );
    expect(m.calls).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(m.calls).toEqual([
      {
        path: "dashboard.resendPaymentRequest",
        input: { requestId: 9, sendCount: 2 },
      },
    ]);
    expect(m.invalidated).toContain("calendar");
  });

  it("shows the server's refusal as given", async () => {
    m.fail =
      "This link was sent less than an hour ago. You can send it again from 1:30 pm.";
    mount(link());
    fireEvent.click(
      screen.getByRole("button", {
        name: "Send again: send Hana a fresh payment link",
      })
    );
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      screen.getAllByText(
        "This link was sent less than an hour ago. You can send it again from 1:30 pm."
      ).length
    ).toBeGreaterThan(0);
  });

  it("says when Hana opened it", () => {
    mount(link({ seenAt: new Date(NOW - 2 * H).toISOString() }));
    expect(screen.getByText(/Seen 2 h ago/)).toBeTruthy();
  });

  it("offers no Send again for a lapsed link, no link, or a row that does not say", () => {
    for (const request of [link({ expired: true }), null, undefined]) {
      const view = mount(request);
      expect(screen.queryByRole("button", { name: /Send again/ })).toBeNull();
      expect(
        screen.getByRole("link", { name: /Open: Hana still owes/ })
      ).toBeTruthy();
      view.unmount();
    }
  });
});
