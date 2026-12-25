import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  fail: {} as Record<string, string>,
  /** The tRPC code a failing call carries (none: a plain error, as a lost answer has). */
  failCode: {} as Record<string, string>,
  /** What the refund preview reads once it is asked again. */
  refetched: null as Record<string, unknown> | null,
  failOn: null as number | null,
  projectCount: 3,
  refundStatus: "succeeded",
  preview: {
    amountCents: 20680,
    currency: "aud",
    sessionCount: 1,
  } as Record<string, unknown> | null,
  /** What the refund preview was last asked with. */
  previewInput: null as unknown,
  /** The refund preview's refusal (the server's CONFLICT), when it refuses. */
  previewError: null as { message: string } | null,
}));
vi.mock("@/lib/trpc", async () => {
  const { useReducer } = await import("react");
  const mutation = (path: string) => ({
    useMutation: () => ({
      isPending: false,
      reset: () => {},
      mutateAsync: async (input: any) => {
        m.calls.push({ path, input });
        if (
          m.fail[path] &&
          (m.failOn == null || input.appointmentId === m.failOn)
        )
          throw Object.assign(
            new Error(m.fail[path]),
            m.failCode[path] ? { data: { code: m.failCode[path] } } : {}
          );
        return path === "payouts.refundTransaction"
          ? {
              success: true,
              status: "succeeded",
              amountCents: input.expectedAmountCents,
              currency: "aud",
            }
          : path === "appointments.cancelProjectSessions"
            ? { success: true, cancelledCount: m.projectCount }
            : path === "appointments.cancelSession" && input.refund
              ? {
                  success: true,
                  refund: {
                    status: m.refundStatus,
                    amountCents: input.refund.expectedRefundCents,
                    currency: "aud",
                  },
                }
              : { success: true };
      },
    }),
  });
  return {
    trpc: {
      useUtils: () => ({
        payouts: { invalidate: () => {} },
        projects: { invalidate: () => {} },
        appointments: { invalidate: () => {} },
        // the project cancel is sent through the client, so a screen mounting the sheet needs no hook for it
        client: {
          appointments: {
            cancelProjectSessions: {
              mutate: mutation(
                "appointments.cancelProjectSessions"
              ).useMutation().mutateAsync,
            },
          },
        },
      }),
      payouts: {
        refundPreview: {
          useQuery: (input: unknown, options: { enabled: boolean }) => {
            if (options.enabled) m.previewInput = input;
            // asking again draws the sheet again, as a refetched query does
            const [, redraw] = useReducer((n: number) => n + 1, 0);
            return {
              data:
                options.enabled && !m.previewError ? m.preview : undefined,
              isLoading: false,
              isFetching: false,
              error: options.enabled ? m.previewError : null,
              refetch: () => {
                if (!m.refetched) return;
                m.preview = m.refetched;
                redraw();
              },
            };
          },
        },
        refundTransaction: mutation("payouts.refundTransaction"),
      },
      appointments: {
        cancelSession: mutation("appointments.cancelSession"),
        update: mutation("appointments.update"),
      },
    },
  };
});

import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import {
  MoreSheet,
  noShowCaption,
  resetRefundGuard,
  type MoreMode,
} from "./MoreSheet";
import { readSitting, type SummaryLike } from "./sittingData";
import type { SittingData } from "./useSitting";

const zone = "Australia/Brisbane";
const bne = (day: number, h: number, m = 0) =>
  Date.UTC(2027, 1, day, h - 10, m);
const iso = (t: number) => new Date(t).toISOString();
const session = (o: Record<string, unknown> = {}) => ({
  id: 1,
  timeZone: zone,
  projectName: "Half sleeve",
  startsAt: iso(bne(4, 10)),
  endsAt: iso(bne(4, 14)),
  status: "confirmed",
  sessionPlanId: 5,
  sessionIndex: 2,
  sessionTotal: 4,
  estimateCents: 80000,
  paidCents: 20000,
  remainingCents: 60000,
  pendingRequest: null,
  ...o,
});
const summary = (status = "confirmed", history = true): SummaryLike => ({
  conversationId: 11,
  client: { id: "hana", name: "Hana Sato" },
  sessions: [
    session({ id: 6, status: "completed", startsAt: iso(bne(1, 10)) }),
    session({ status }),
    session({ id: 7, startsAt: iso(bne(18, 10)) }),
    session({ id: 8, startsAt: iso(bne(25, 10)) }),
  ],
  forms: [],
  history: history
    ? [{ id: 41, type: "deposit", amountCents: 20000, sittingIds: [1] }]
    : [],
});
const refresh = vi.fn(async () => {});
/** The same sitting with the plan fee its payment records say was taken. */
const withPlanFee = (planFeeCents: number, over = {}): SummaryLike => {
  const s = summary();
  return {
    ...s,
    sessions: s.sessions!.map(x => (x.id === 1 ? { ...x, ...over, planFeeCents } : x)),
  };
};
function data(
  now: number,
  s: SummaryLike,
  row?: Record<string, unknown>
): SittingData {
  return {
    view: readSitting({ id: 1, summary: s, row, now })!,
    load: "ready",
    now,
    summary: s,
    summaryLoading: false,
    dayRows: [],
    settings: { workSchedule: "[]", timeZone: zone },
    tier: "free",
    artistZone: zone,
    error: null,
    refresh,
    retry: () => {},
  } as unknown as SittingData;
}
const onMove = vi.fn();
function mount(
  now: number,
  s = summary(),
  mode?: MoreMode,
  row?: Record<string, unknown>
) {
  vi.setSystemTime(now);
  const location = memoryLocation({ path: "/calendar" });
  return render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <div className="tf-root">
        <ToastHost />
        <MoreSheet
          open
          mode={mode}
          data={data(now, s, row)}
          onClose={() => {}}
          onMove={onMove}
        />
      </div>
    </Router>
  );
}
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
};
const slide = (name: RegExp) =>
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });
const send = async () => {
  await act(async () => {
    vi.advanceTimersByTime(UNDO_MS + 50);
  });
  await settle();
};
const choose = (name: RegExp) =>
  fireEvent.click(screen.getByRole("radio", { name }));
const sent = (path: string) =>
  m.calls.filter(c => c.path === path).map(c => c.input);
const result = () => document.querySelector(".tf-sit-result");

beforeEach(() => {
  vi.useFakeTimers();
  m.calls = [];
  m.fail = {};
  m.failCode = {};
  m.refetched = null;
  m.failOn = null;
  m.projectCount = 3;
  m.refundStatus = "succeeded";
  m.preview = { amountCents: 20680, currency: "aud", sessionCount: 1 };
  m.previewInput = null;
  m.previewError = null;
  refresh.mockClear();
  onMove.mockClear();
});
afterEach(() => {
  resetRefundGuard();
  resetHeld();
  resetToasts();
  vi.useRealTimers();
});

describe("More, before the sitting", () => {
  it("chooses nothing for the artist, and offers no no-show before the start", () => {
    mount(bne(2, 9));
    expect(
      screen.getAllByRole("radio").map(r => r.getAttribute("aria-checked"))
    ).toEqual(["false", "false", "false"]);
    expect(screen.queryByRole("radio", { name: /No-show/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: /Choose what happens to the deposit/ })
    ).toBeDisabled();
  });

  it("holds the cancel for Undo and sends it once", async () => {
    mount(bne(2, 9));
    expect(
      screen.getByRole("radio", { name: /Cancel, keep the A\$200 deposit/ })
    ).toHaveTextContent("You keep A$196.00 after fees.");
    choose(/Cancel, keep the A\$200 deposit/);
    slide(/Slide to cancel, keep A\$200/);
    expect(m.calls).toEqual([]);
    await send();
    expect(sent("appointments.cancelSession")).toEqual([{ appointmentId: 1 }]);
    expect(result()).toHaveTextContent("Sitting cancelled.");
    // the artist fee of the Free plan (2%) comes off what was paid, as payouts work it out
    expect(result()).toHaveTextContent(
      "You keep A$196.00 of the deposit after fees."
    );
    expect(
      screen.getByRole("link", { name: /Fill this time/ })
    ).toHaveAttribute("href", "/calendar?date=2027-02-04T12:00&fill=1");
  });

  it("sends nothing when the cancel is undone", async () => {
    mount(bne(2, 9));
    choose(/Cancel, keep/);
    slide(/Slide to cancel/);
    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    await send();
    expect(m.calls).toEqual([]);
    expect(result()).toBeNull();
  });

  it("cancels the rest of the project in one step from this sitting, and never the finished one", async () => {
    mount(bne(2, 9));
    choose(/Cancel, keep/);
    fireEvent.click(screen.getByRole("switch"));
    slide(/Slide to cancel 3 sittings/);
    await send();
    expect(sent("appointments.cancelSession")).toEqual([]);
    expect(sent("appointments.cancelProjectSessions")).toEqual([
      { sessionPlanId: 5, fromAppointmentId: 1 },
    ]);
    expect(result()).toHaveTextContent("3 sittings cancelled.");
  });

  it("reports the count the server cancelled", async () => {
    m.projectCount = 2;
    mount(bne(2, 9));
    choose(/Cancel, keep/);
    fireEvent.click(screen.getByRole("switch"));
    slide(/Slide to cancel 3 sittings/);
    await send();
    expect(result()).toHaveTextContent("2 sittings cancelled.");
  });

  it("says why when the project cancel is refused, and nothing is shown as cancelled", async () => {
    m.fail["appointments.cancelProjectSessions"] =
      "Nothing was cancelled. Thu 18 Feb: A card payment for this sitting is going through. Wait a minute and refresh before cancelling.";
    mount(bne(2, 9));
    choose(/Cancel, keep/);
    fireEvent.click(screen.getByRole("switch"));
    slide(/Slide to cancel 3 sittings/);
    await send();
    expect(sent("appointments.cancelProjectSessions")).toHaveLength(1);
    expect(document.querySelector(".tf-toasts")).toHaveTextContent(
      "Nothing was cancelled. Thu 18 Feb: A card payment for this sitting is going through."
    );
    expect(result()).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it("sends the reason the artist picked, and none when it is taken off", async () => {
    mount(bne(2, 9));
    expect(
      screen.queryByRole("group", { name: /Why it is cancelled/ })
    ).toBeNull();
    choose(/Cancel, keep/);
    const reasons = screen.getByRole("group", { name: /Why it is cancelled/ });
    expect(reasons).toBeInTheDocument();
    expect(
      screen.getByText("Why, for your records. Only you see it.")
    ).toBeInTheDocument();
    const unwell = screen.getByRole("button", { name: "I’m unwell" });
    fireEvent.click(unwell);
    expect(unwell).toHaveAttribute("aria-pressed", "true");
    slide(/Slide to cancel, keep/);
    await send();
    expect(sent("appointments.cancelSession")).toEqual([
      { appointmentId: 1, reason: "I’m unwell" },
    ]);
  });

  it("sends no reason when a chosen one is tapped again", () => {
    mount(bne(2, 9));
    choose(/Cancel, keep/);
    const asked = screen.getByRole("button", { name: "Client asked" });
    fireEvent.click(asked);
    fireEvent.click(asked);
    expect(asked).toHaveAttribute("aria-pressed", "false");
  });

  it("refunds once, with the amount the preview showed, and never holds it behind an Undo", async () => {
    mount(bne(2, 9));
    choose(/Refund the deposit/);
    expect(
      screen.getByRole("radio", { name: /Refund A\$206\.80/ })
    ).toHaveTextContent(
      "booking fee included. It does not cancel the sitting."
    );
    slide(/Slide to refund A\$206\.80/);
    await settle();
    expect(sent("payouts.refundTransaction")).toEqual([
      { ledgerId: 41, expectedAmountCents: 20680 },
    ]);
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
    expect(result()).toHaveTextContent(
      "Stripe accepted the refund of A$206.80."
    );
    expect(result()).toHaveTextContent("The sitting is still booked.");
    // cancelling is its own step, which the artist takes next
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel the sitting as well" })
    );
    expect(screen.getByRole("radio", { name: /Cancel, keep/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    expect(sent("appointments.cancelSession")).toEqual([]);
  });

  it("offers no refund when no deposit payment is linked to the sitting", () => {
    mount(bne(2, 9), summary("confirmed", false));
    expect(screen.queryByRole("radio", { name: /Refund/ })).toBeNull();
  });

  it("offers to move it instead", () => {
    mount(bne(2, 9));
    fireEvent.click(screen.getByRole("button", { name: /Move it instead/ }));
    expect(onMove).toHaveBeenCalled();
  });

  it("walks the choices with the arrow keys", () => {
    mount(bne(2, 9));
    const first = screen.getByRole("radio", { name: /Cancel, keep/ });
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(first).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(
      screen.getByRole("radio", { name: /^Cancel and refund/ })
    ).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(screen.getByRole("radio", { name: /^Refund/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    expect(screen.getByRole("radio", { name: /^Refund/ })).toHaveFocus();
  });
});

describe("More, cancel and refund in one step", () => {
  it("cancels and refunds with one call, the amount the preview showed, and no Undo hold", async () => {
    mount(bne(2, 9));
    choose(/Cancel and refund the deposit/);
    expect(
      screen.getByRole("radio", { name: /Cancel and refund A\$206\.80/ })
    ).toHaveTextContent(
      "If the refund does not go through, nothing is cancelled."
    );
    fireEvent.click(screen.getByRole("button", { name: "Client asked" }));
    slide(/Slide to cancel and refund A\$206\.80/);
    await settle();
    expect(sent("appointments.cancelSession")).toEqual([
      {
        appointmentId: 1,
        reason: "Client asked",
        refund: { expectedRefundCents: 20680 },
      },
    ]);
    // never a separate refund, and never held behind an Undo
    expect(sent("payouts.refundTransaction")).toEqual([]);
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
    expect(result()).toHaveTextContent(
      "Sitting cancelled and A$206.80 refunded."
    );
    expect(result()).toHaveTextContent("Hana sees a message in your thread.");
    expect(refresh).toHaveBeenCalled();
    expect(
      screen.getByRole("link", { name: /Fill this time/ })
    ).toHaveAttribute("href", "/calendar?date=2027-02-04T12:00&fill=1");
  });

  it("says a pending refund is on its way at Stripe", async () => {
    m.refundStatus = "pending";
    mount(bne(2, 9), summary(), "cancelrefund");
    slide(/Slide to cancel and refund A\$206\.80/);
    await settle();
    expect(result()).toHaveTextContent(
      "Sitting cancelled. The refund of A$206.80 is on its way at Stripe."
    );
  });

  it("never shows Stripe's own status name", async () => {
    m.refundStatus = "requires_action";
    mount(bne(2, 9), summary(), "cancelrefund");
    slide(/Slide to cancel and refund A\$206\.80/);
    await settle();
    expect(result()).toHaveTextContent(
      "Sitting cancelled. The refund of A$206.80 is on its way at Stripe."
    );
    expect(result()).not.toHaveTextContent("requires_action");
  });

  it("finishes the cancel when Stripe took the refund but the answer was lost, with the same amount", async () => {
    m.fail["appointments.cancelSession"] = "Internal server error";
    m.failCode["appointments.cancelSession"] = "INTERNAL_SERVER_ERROR";
    // Stripe counts the refund it took, so nothing is left to refund when the preview is asked again
    m.refetched = { amountCents: 0, currency: "aud", sessionCount: 1 };
    mount(bne(2, 9), summary(), "cancelrefund");
    slide(/Slide to cancel and refund A\$206\.80/);
    await settle();
    expect(result()).toBeNull();
    const finish = screen.getByRole("button", {
      name: /Slide to finish cancelling \(the refund was sent\)/,
    });
    expect(finish).not.toBeDisabled();
    expect(
      screen.getByRole("radio", { name: /^Cancel and refund/ })
    ).toHaveTextContent("No second refund is sent.");
    expect(document.body).toHaveTextContent("Nothing more is sent to Stripe.");
    delete m.fail["appointments.cancelSession"];
    slide(/Slide to finish cancelling/);
    await settle();
    expect(sent("appointments.cancelSession")).toEqual([
      { appointmentId: 1, refund: { expectedRefundCents: 20680 } },
      { appointmentId: 1, refund: { expectedRefundCents: 20680 } },
    ]);
    expect(sent("payouts.refundTransaction")).toEqual([]);
    expect(result()).toHaveTextContent(
      "Sitting cancelled and A$206.80 refunded."
    );
  });

  it("offers no finishing slide after a refusal, which sent nothing", async () => {
    m.fail["appointments.cancelSession"] =
      "This deposit has already been refunded. Cancel the sitting on its own.";
    m.failCode["appointments.cancelSession"] = "CONFLICT";
    m.refetched = { amountCents: 0, currency: "aud", sessionCount: 1 };
    mount(bne(2, 9), summary(), "cancelrefund");
    slide(/Slide to cancel and refund A\$206\.80/);
    await settle();
    expect(
      screen.queryByRole("button", { name: /Slide to finish cancelling/ })
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: /Nothing to refund/ })
    ).toBeDisabled();
    expect(
      screen.getByRole("radio", { name: /^Cancel and refund/ })
    ).toHaveTextContent("Cancel the sitting on its own.");
    expect(sent("appointments.cancelSession")).toHaveLength(1);
  });

  it("offers no finishing slide when nothing was tried", () => {
    m.preview = { amountCents: 0, currency: "aud", sessionCount: 1 };
    mount(bne(2, 9), summary(), "cancelrefund");
    expect(
      screen.getByRole("button", { name: /Nothing to refund/ })
    ).toBeDisabled();
  });

  it("shows the server's refusal, cancels nothing on screen, and lets the artist try again", async () => {
    m.fail["appointments.cancelSession"] =
      "Stripe could not send the refund, so nothing was cancelled. Try again in a minute.";
    mount(bne(2, 9), summary(), "cancelrefund");
    slide(/Slide to cancel and refund A\$206\.80/);
    await settle();
    expect(result()).toBeNull();
    expect(document.body).toHaveTextContent(
      "Stripe could not send the refund, so nothing was cancelled."
    );
    delete m.fail["appointments.cancelSession"];
    slide(/Slide to cancel and refund A\$206\.80/);
    await settle();
    expect(sent("appointments.cancelSession")).toHaveLength(2);
    expect(result()).toHaveTextContent(
      "Sitting cancelled and A$206.80 refunded."
    );
  });

  it("does not offer it for a deposit that paid for later sittings still booked", () => {
    m.preview = { amountCents: 20680, currency: "aud", sessionCount: 2 };
    const s = summary();
    s.history = [
      { id: 41, type: "deposit", amountCents: 20000, sittingIds: [1, 7] },
    ];
    mount(bne(2, 9), s, "cancelrefund");
    const choice = screen.getByRole("radio", { name: /Cancel and refund/ });
    expect(choice).toBeDisabled();
    expect(choice).toHaveTextContent(
      "This deposit covers 2 sittings. Cancel the rest too, or refund in Payments."
    );
  });

  it("offers it once the other sittings on the deposit are cancelled", async () => {
    m.preview = { amountCents: 20680, currency: "aud", sessionCount: 2 };
    const s = summary();
    s.sessions = s.sessions!.map(x =>
      x.id === 7 ? { ...x, status: "cancelled" } : x
    );
    s.history = [
      { id: 41, type: "deposit", amountCents: 20000, sittingIds: [1, 7] },
    ];
    mount(bne(2, 9), s, "cancelrefund");
    slide(/Slide to cancel and refund A\$206\.80/);
    await settle();
    expect(sent("appointments.cancelSession")).toHaveLength(1);
  });

  const bundledSummary = () => {
    const s = summary();
    s.history = [
      { id: 41, type: "deposit", amountCents: 20000, sittingIds: [1, 7] },
    ];
    return s;
  };
  const sharePreview = (share: Record<string, unknown> | null) => ({
    amountCents: 20680,
    currency: "aud",
    sessionCount: 2,
    shareCents: share ? share.shareCents : null,
    share,
  });

  it("refunds only this sitting's share of a deposit paid for sittings still booked", async () => {
    m.preview = sharePreview({
      shareCents: 10340,
      baseCents: 10000,
      payoutReductionCents: 9800,
      wholeCharge: false,
    });
    mount(bne(2, 9), bundledSummary(), "cancelrefund");
    expect(m.previewInput).toEqual({ ledgerId: 41, appointmentId: 1 });
    const choice = screen.getByRole("radio", {
      name: /Cancel and refund A\$103\.40 \(this sitting’s deposit\)/,
    });
    expect(choice).not.toBeDisabled();
    expect(choice).toHaveTextContent(
      "Hana gets A$103.40 back: this sitting’s deposit and its part of the booking fee."
    );
    expect(choice).toHaveTextContent("Your payout goes down by A$98.00.");
    expect(choice).toHaveTextContent(
      "The other sittings on the deposit stay paid."
    );
    slide(/Slide to cancel and refund A\$103\.40/);
    await settle();
    expect(sent("appointments.cancelSession")).toEqual([
      { appointmentId: 1, refund: { expectedRefundCents: 10340 } },
    ]);
    expect(result()).toHaveTextContent(
      "Sitting cancelled and A$103.40 refunded."
    );
  });

  it("words the whole deposit as before when it paid for this sitting alone", () => {
    m.preview = {
      ...sharePreview({
        shareCents: 20680,
        baseCents: 20000,
        payoutReductionCents: 19600,
        wholeCharge: true,
      }),
      sessionCount: 1,
    };
    mount(bne(2, 9), summary(), "cancelrefund");
    const choice = screen.getByRole("radio", {
      name: /Cancel and refund A\$206\.80/,
    });
    expect(choice).not.toHaveTextContent("this sitting’s deposit");
    expect(choice).toHaveTextContent("booking fee included");
  });

  it("offers nothing to send when this sitting's share was already given back", () => {
    m.preview = sharePreview({
      shareCents: 0,
      baseCents: 0,
      payoutReductionCents: 0,
      wholeCharge: false,
    });
    mount(bne(2, 9), bundledSummary(), "cancelrefund");
    expect(
      screen.getByRole("radio", { name: /^Cancel and refund/ })
    ).toHaveTextContent("This sitting’s deposit has already been refunded.");
    expect(
      screen.getByRole("button", { name: /Nothing to refund/ })
    ).toBeDisabled();
  });

  it("says a refund still being recorded, and sends nothing until it is", () => {
    m.previewError = {
      message:
        "A refund on this payment is still being recorded. Try again in a minute.",
    };
    mount(bne(2, 9), bundledSummary(), "cancelrefund");
    expect(
      screen.getByRole("radio", { name: /^Cancel and refund/ })
    ).toHaveTextContent(
      "A refund on this payment is still being recorded. Try again in a minute."
    );
    expect(
      screen.getByRole("button", { name: /Nothing to refund/ })
    ).toBeDisabled();
    expect(sent("appointments.cancelSession")).toEqual([]);
  });

  it("says when the payment did not pay for this sitting", () => {
    m.preview = sharePreview(null);
    mount(bne(2, 9), summary(), "cancelrefund");
    expect(
      screen.getByRole("radio", { name: /^Cancel and refund/ })
    ).toHaveTextContent("This payment did not pay for this sitting.");
    expect(
      screen.getByRole("button", { name: /Nothing to refund/ })
    ).toBeDisabled();
  });

  it("is not offered once the client has arrived, nor without a deposit payment", () => {
    mount(bne(2, 9), summary("confirmed", false));
    expect(
      screen.queryByRole("radio", { name: /Cancel and refund/ })
    ).toBeNull();
  });
});

describe("More, once the sitting has started", () => {
  it("records a no-show after the hold, and says nothing goes to the client", async () => {
    mount(bne(4, 10, 20), summary(), "noshow");
    expect(screen.getByRole("radio", { name: /No-show/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    expect(screen.getByRole("radio", { name: /No-show/ })).toHaveTextContent(
      "You keep A$196.00 of the A$200 paid. The rest of the time opens again. Hana is not sent a message unless you choose to."
    );
    // telling the client is off until the artist turns it on
    expect(screen.getByRole("switch", { name: /Tell Hana/ })).toHaveAttribute(
      "aria-checked",
      "false"
    );
    slide(/Slide to mark as a no-show/);
    expect(m.calls).toEqual([]);
    await send();
    expect(sent("appointments.update")).toEqual([{ id: 1, status: "no-show" }]);
    expect(result()).toHaveTextContent("Marked as a no-show.");
    expect(result()).toHaveTextContent("You keep A$196.00 after fees.");
    expect(result()).toHaveTextContent("The rest of the time is free to book.");
    expect(result()).toHaveTextContent("Nothing was sent to Hana.");
  });

  it("keeps its title once the no-show goes through, rather than renaming itself Refund", async () => {
    const now = bne(4, 10, 20);
    const sheet = (s: SummaryLike, open = true) => (
      <Router hook={memoryLocation({ path: "/calendar" }).hook}>
        <div className="tf-root">
          <MoreSheet
            open={open}
            mode="noshow"
            data={data(now, s)}
            onClose={() => {}}
            onMove={onMove}
          />
        </div>
      </Router>
    );
    vi.setSystemTime(now);
    const view = render(sheet(summary()));
    expect(
      screen.getByRole("dialog", { name: "Cancel or change" })
    ).toBeTruthy();
    // the sitting comes back marked: it is no longer live, but this sheet is still about the no-show
    view.rerender(sheet(summary("no-show")));
    expect(
      screen.getByRole("dialog", { name: "Cancel or change" })
    ).toBeTruthy();
    // opened again later on a finished sitting, it is the refund sheet
    view.rerender(sheet(summary("no-show"), false));
    view.rerender(sheet(summary("no-show")));
    expect(screen.getByRole("dialog", { name: "Refund" })).toBeTruthy();
  });

  it("tells the client only when the artist turns it on", async () => {
    mount(bne(4, 10, 20), summary(), "noshow");
    fireEvent.click(screen.getByRole("switch", { name: /Tell Hana/ }));
    expect(screen.getByRole("radio", { name: /No-show/ })).toHaveTextContent(
      "Hana is sent a message."
    );
    slide(/Slide to mark as a no-show/);
    await send();
    expect(sent("appointments.update")).toEqual([
      { id: 1, status: "no-show", tellClient: true },
    ]);
    expect(result()).toHaveTextContent("Hana sees a message in your thread.");
  });

  it("says in the Tell caption what the client will read: the deposit, or all that was paid", () => {
    const row = (depositAmount: number | null) => ({
      id: 1,
      conversationId: 11,
      clientName: "Hana Sato",
      startTime: "2027-02-04 00:00:00",
      endTime: "2027-02-04 04:00:00",
      status: "confirmed",
      depositAmount,
    });
    // A$200 paid on a A$200 deposit
    const { unmount } = mount(bne(4, 10, 20), summary(), "noshow", row(200));
    expect(
      screen.getByText(/in your thread, with a notification/)
    ).toHaveTextContent(
      "Sends “Marked as a no-show, deposit kept” in your thread, with a notification."
    );
    unmount();
    // the whole A$800 paid up front: nothing is refunded, so it does not say only the deposit
    const paidUp = summary();
    paidUp.sessions = paidUp.sessions!.map(x =>
      x.id === 1 ? { ...x, paidCents: 80000, remainingCents: 0 } : x
    );
    mount(bne(4, 10, 20), paidUp, "noshow", row(200));
    expect(
      screen.getByText(/in your thread, with a notification/)
    ).toHaveTextContent(
      "Sends “Marked as a no-show. The amount paid is kept” in your thread, with a notification."
    );
  });

  it("words the caption from the shared no-show words, and does not guess without a deposit figure", () => {
    expect(noShowCaption(0)).toBe(
      "Sends “Marked as a no-show” in your thread, with a notification."
    );
    expect(noShowCaption(20000, 20000)).toContain("deposit kept");
    expect(noShowCaption(60000, 20000)).toContain("The amount paid is kept");
    expect(noShowCaption(20000)).toBe(
      "Sends “Marked as a no-show” in your thread, saying what you keep, with a notification."
    );
  });

  it("shows the server's refusal before the start on the sheet, and lets it be tried again", async () => {
    m.fail["appointments.update"] =
      "You can mark a no-show once the sitting has started.";
    m.failCode["appointments.update"] = "BAD_REQUEST";
    mount(bne(4, 10, 20), summary(), "noshow");
    slide(/Slide to mark as a no-show/);
    await send();
    expect(result()).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You can mark a no-show once the sitting has started."
    );
    expect(
      screen.getByRole("button", { name: /Slide to mark as a no-show/ })
    ).toBeTruthy();
  });

  it("offers no No-show or Cancel once the client has arrived", () => {
    const arrived = {
      id: 1,
      conversationId: 11,
      clientName: "Hana Sato",
      startTime: "2027-02-04 00:00:00",
      endTime: "2027-02-04 04:00:00",
      status: "confirmed",
      clientArrived: 1,
      actualStartTime: "2027-02-04 00:17:00",
    };
    mount(bne(4, 10, 20), summary(), "noshow", arrived);
    expect(screen.queryByRole("radio", { name: /No-show/ })).toBeNull();
    expect(screen.queryByRole("radio", { name: /Cancel/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Slide to mark as a no-show/ })
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Move it instead/ })
    ).toBeNull();
  });
});

describe("More, after the sitting was cancelled", () => {
  it("offers only the refund", () => {
    mount(bne(2, 9), summary("cancelled"), "refund");
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    expect(
      screen.getByRole("radio", { name: /Refund A\$206\.80/ })
    ).not.toHaveTextContent("does not cancel");
    expect(
      screen.queryByRole("button", { name: /Move it instead/ })
    ).toBeNull();
  });

  it("does not send a refund again when the sheet is closed and opened before the history catches up", async () => {
    const first = mount(bne(2, 9), summary("cancelled"), "refund");
    slide(/Slide to refund A\$206\.80/);
    await settle();
    expect(sent("payouts.refundTransaction")).toHaveLength(1);
    first.unmount();
    mount(bne(2, 9), summary("cancelled"), "refund");
    slide(/Slide to refund A\$206\.80/);
    await settle();
    expect(sent("payouts.refundTransaction")).toHaveLength(1);
    expect(document.body).toHaveTextContent(
      "This refund has already been sent."
    );
  });

  it("says when the payment has already been refunded", () => {
    m.preview = { amountCents: 0, currency: "aud", sessionCount: 1 };
    mount(bne(2, 9), summary("cancelled"), "refund");
    expect(
      screen.getByRole("radio", { name: /Refund the deposit/ })
    ).toHaveTextContent("already been refunded");
    expect(
      screen.getByRole("button", { name: /Nothing to refund/ })
    ).toBeDisabled();
  });
});

describe("what the artist keeps", () => {
  it("is all of a cash deposit, with no fee named", () => {
    mount(bne(1, 9), withPlanFee(0), "cancel");
    expect(document.body).toHaveTextContent("You keep A$200.00.");
    expect(document.body).not.toHaveTextContent("after fees");
  });

  it("takes off the plan fee that was really taken, whatever the plan is now", () => {
    // A$100 by card on Free (A$2 fee) and A$100 in cash
    mount(bne(1, 9), withPlanFee(200), "cancel");
    expect(document.body).toHaveTextContent("You keep A$198.00 after fees.");
  });
});
