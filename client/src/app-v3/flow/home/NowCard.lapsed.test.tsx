import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  fail: null as Error | null,
  result: { success: true, requestId: 8 } as Record<string, unknown>,
}));
vi.mock("@/lib/trpc", () => {
  const mutation = (path: string) => ({
    useMutation: () => ({
      isPending: false,
      mutate: (input: unknown) => m.calls.push({ path, input }),
      mutateAsync: async (input: unknown) => {
        m.calls.push({ path, input });
        if (m.fail) throw m.fail;
        return m.result;
      },
    }),
  });
  return {
    trpc: {
      appointments: { update: mutation("appointments.update") },
      dashboard: {
        requestPayment: mutation("dashboard.requestPayment"),
        recordManualPayment: mutation("dashboard.recordManualPayment"),
      },
    },
  };
});
vi.mock("../../pages/SessionActions", () => ({ SessionActions: () => null }));

import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import { toSitting } from "./homeData";
import { NowCard, type SittingExtras } from "./NowCard";

const at = (h: number, min = 0) => new Date(2026, 11, 15, h, min).getTime();
const iso = (h: number) => new Date(at(h)).toISOString();
/** A time as payment_requests.expiresAt stores it. */
const stored = (ms: number) =>
  new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const done = () =>
  toSitting({
    id: 1,
    conversationId: 11,
    clientId: "hana",
    clientName: "Hana Sato",
    serviceName: "Half sleeve",
    sessionIndex: 2,
    sessionTotal: 4,
    startTime: iso(10),
    endTime: iso(14),
    status: "completed",
    clientArrived: 1,
    totalExpectedAmountCents: 80000,
    totalPaidAmountCents: 20000,
    remainingBalanceCents: 60000,
  });
function mount(extras: SittingExtras, now = at(14, 30)) {
  const location = memoryLocation({ path: "/dashboard" });
  return render(
    <Router hook={location.hook}>
      <div className="tf-root">
        <ToastHost />
        <NowCard
          sitting={done()}
          now={now}
          tier="free"
          extras={extras}
          onChanged={async () => {}}
          onPreviewTotal={() => {}}
        />
      </div>
    </Router>
  );
}
const send = async () => {
  fireEvent.keyDown(
    screen.getByRole("button", { name: /Slide to send a new request/ }),
    { key: "Enter" }
  );
  await act(async () => {
    vi.advanceTimersByTime(UNDO_MS + 50);
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(at(14, 30));
  m.calls = [];
  m.fail = null;
  m.result = { success: true, requestId: 8 };
});
afterEach(() => {
  resetHeld();
  resetToasts();
  vi.useRealTimers();
});

describe("Now card, a balance request past its 48 hours", () => {
  it("says the link lapsed and offers a new one", async () => {
    mount({
      pendingRequest: { amountCents: 60000, expiresAt: stored(at(14)) },
    });
    expect(screen.getByText("Link lapsed · Send a new one")).toBeTruthy();
    expect(
      screen.getByRole("region", { name: "Now: Hana, Balance to collect" })
    ).toBeTruthy();
    expect(
      screen.queryByRole("list", { name: /Balance request: sent/ })
    ).toBeNull();
    await send();
    expect(
      m.calls.filter(c => c.path === "dashboard.requestPayment")[0].input
    ).toEqual({ appointmentId: 1, amountCents: 60000, completeSession: true });
  });

  it("keeps a live request as sent", () => {
    mount({
      pendingRequest: { amountCents: 60000, expiresAt: stored(at(20)) },
    });
    expect(screen.queryByText(/Link lapsed/)).toBeNull();
    expect(
      screen.getByRole("list", { name: "Balance request: sent, not paid yet" })
    ).toBeTruthy();
  });

  it("shows the server's words when a payment on the lapsed link is going through", async () => {
    const words =
      "A card payment on the last link for this sitting is going through. Wait a minute and refresh before sending a new one.";
    m.fail = Object.assign(new Error(words), { data: { code: "CONFLICT" } });
    mount({
      pendingRequest: { amountCents: 60000, expiresAt: stored(at(14)) },
    });
    await send();
    // in the card, beside the slide, as well as in the toast
    const card = screen.getByRole("region", { name: /Now: Hana/ });
    expect(
      [...card.querySelectorAll('[role="status"]')].map(n => n.textContent)
    ).toContain(words);
  });

  it("shows a lapsed request the summary gives apart from the pending one", () => {
    // projects.summary leaves a lapsed request out of pendingRequest and gives it as lapsedRequest
    mount({
      pendingRequest: null,
      lapsedRequest: { amountCents: 60000, expiresAt: stored(at(14)) },
    });
    expect(screen.getByText("Link lapsed · Send a new one")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Slide to send a new request/ })
    ).toBeTruthy();
  });

  it("does not offer a request before the summary has loaded", () => {
    mount({ lapsedRequest: undefined, requestLoad: "loading" });
    expect(screen.queryByRole("button", { name: /Slide to/ })).toBeNull();
  });

  it("says no new link was sent when the server could not close the lapsed one", async () => {
    const words =
      "A card payment on the last link for this sitting is going through. Wait a minute and refresh before sending a new one.";
    m.result = {
      success: true,
      requestId: null,
      token: null,
      paymentUrl: null,
      linkRefusal: words,
    };
    mount({
      pendingRequest: { amountCents: 60000, expiresAt: stored(at(14)) },
    });
    await send();
    const card = screen.getByRole("region", { name: /Now: Hana/ });
    expect(
      [...card.querySelectorAll('[role="status"]')].map(n => n.textContent)
    ).toContain(words);
    expect(screen.queryByText(/Nothing was left to pay/)).toBeNull();
    expect(screen.queryByText(/requested from Hana/)).toBeNull();
  });
});

describe("Now card, finishing while the last link could not be closed", () => {
  it("says the sitting finished and that no new link was sent, with the server's words", async () => {
    const words =
      "A card payment on the last link for this sitting is going through. Wait a minute and refresh before sending a new one.";
    m.result = {
      success: true,
      requestId: null,
      token: null,
      paymentUrl: null,
      linkRefusal: words,
    };
    vi.setSystemTime(at(11, 30));
    const location = memoryLocation({ path: "/dashboard" });
    render(
      <Router hook={location.hook}>
        <div className="tf-root">
          <ToastHost />
          <NowCard
            sitting={toSitting({
              id: 1,
              conversationId: 11,
              clientId: "hana",
              clientName: "Hana Sato",
              serviceName: "Half sleeve",
              startTime: iso(10),
              endTime: iso(14),
              status: "confirmed",
              clientArrived: 1,
              actualStartTime: iso(10),
              totalExpectedAmountCents: 80000,
              totalPaidAmountCents: 20000,
              remainingBalanceCents: 60000,
            })}
            now={at(11, 30)}
            tier="free"
            onChanged={async () => {}}
            onPreviewTotal={() => {}}
          />
        </div>
      </Router>
    );
    fireEvent.keyDown(
      screen.getByRole("button", { name: /Slide to finish, request/ }),
      { key: "Enter" }
    );
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      m.calls.filter(c => c.path === "dashboard.requestPayment")[0].input
    ).toEqual({ appointmentId: 1, amountCents: 60000, completeSession: true });
    const toastText = document.querySelector(
      ".tf-toast:not(.is-out) span"
    )?.textContent;
    expect(toastText).toBe(`Sitting finished. No new link was sent. ${words}`);
    expect(screen.queryByText(/Nothing was left to pay/)).toBeNull();
  });
});
