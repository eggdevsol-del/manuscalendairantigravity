import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  calls: [] as { path: string; input: any }[],
  fail: null as string | null,
  failWords: "This sitting is cancelled.",
  failCode: "CONFLICT",
  /** More of the error's data, as a refusal's detail comes. */
  failData: {} as Record<string, unknown>,
  invalidated: 0,
  result: { success: true, requestId: 7 } as Record<string, unknown>,
}));
vi.mock("@/lib/trpc", () => {
  const mutation = (path: string) => ({
    useMutation: () => ({
      isPending: false,
      mutate: (
        input: unknown,
        options?: {
          onSuccess?: () => void;
          onError?: (error: unknown) => void;
        }
      ) => {
        m.calls.push({ path, input });
        if (m.fail === path)
          options?.onError?.(
            Object.assign(new Error(m.failWords), {
              data: { code: m.failCode },
            })
          );
        else options?.onSuccess?.();
      },
      mutateAsync: async (input: unknown) => {
        m.calls.push({ path, input });
        if (m.fail === path)
          throw Object.assign(new Error(m.failWords), {
            data: { code: m.failCode, ...m.failData },
          });
        return m.result;
      },
    }),
  });
  return {
    trpc: {
      useUtils: () => ({
        projects: {
          summary: {
            invalidate: async () => {
              m.invalidated++;
            },
          },
        },
      }),
      appointments: { update: mutation("appointments.update") },
      dashboard: {
        requestPayment: mutation("dashboard.requestPayment"),
        recordManualPayment: mutation("dashboard.recordManualPayment"),
        resendPaymentRequest: mutation("dashboard.resendPaymentRequest"),
      },
    },
  };
});
vi.mock("../../pages/SessionActions", () => ({
  SessionActions: ({ initialMode }: { initialMode: string }) => (
    <p>Existing sitting actions: {initialMode}</p>
  ),
}));

import { FILL_COMMIT_MS } from "../FillBar";
import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { resetHeld } from "../useConfirmed";
import { toSitting } from "./homeData";
import {
  NowCard,
  PaidLine,
  isSittingDay,
  rowRequestExtras,
  type SittingExtras,
} from "./NowCard";

const at = (h: number, m = 0) => new Date(2026, 11, 15, h, m).getTime();
const iso = (h: number, m = 0) => new Date(at(h, m)).toISOString();
const hana = (o: Record<string, unknown> = {}) =>
  toSitting({
    id: 1,
    // the samples are written on the device's clock, so the sitting's zone is the device's
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    conversationId: 11,
    clientId: "hana",
    clientName: "Hana Sato",
    serviceName: "Half sleeve",
    sessionIndex: 2,
    sessionTotal: 4,
    startTime: iso(10),
    endTime: iso(14),
    status: "confirmed",
    clientArrived: 0,
    totalExpectedAmountCents: 80000,
    totalPaidAmountCents: 20000,
    remainingBalanceCents: 60000,
    ...o,
  });

const onChanged = vi.fn(async () => {});
const onPreviewTotal = vi.fn();
function mount(
  sitting: ReturnType<typeof hana>,
  now: number,
  extras?: SittingExtras
) {
  const location = memoryLocation({ path: "/dashboard" });
  return render(
    <Router hook={location.hook} searchHook={location.searchHook}>
      <div className="tf-root">
        <ToastHost />
        <NowCard
          sitting={sitting}
          now={now}
          tier="free"
          extras={extras}
          onChanged={onChanged}
          onPreviewTotal={onPreviewTotal}
        />
      </div>
    </Router>
  );
}
const pill = () =>
  document.querySelector(".tf-toast:not(.is-out) span")?.textContent;
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};
const slide = (name: RegExp) =>
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });
const sent = (path: string) => m.calls.filter(c => c.path === path);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(at(11, 30));
  m.calls = [];
  m.fail = null;
  m.failWords = "This sitting is cancelled.";
  m.failCode = "CONFLICT";
  m.failData = {};
  m.invalidated = 0;
  m.result = { success: true, requestId: 7 };
  onChanged.mockClear();
  onPreviewTotal.mockClear();
});
afterEach(() => {
  resetHeld();
  resetToasts();
  vi.useRealTimers();
});

describe("Now card, before the sitting", () => {
  it("says what the countdown cannot, and marks the arrival at once with a real Undo", () => {
    mount(hana(), at(9, 50), { forms: 1, unsignedForms: 0 });
    expect(
      screen.getByRole("region", { name: "Now: Hana, Next up, 10:00 am" })
    ).toBeTruthy();
    expect(screen.getByText(/Forms signed\. A\$600/)).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: /Open Hana’s sitting/ })
        .getAttribute("href")
    ).toBe("/projects/11?session=1");

    fireEvent.click(screen.getByRole("button", { name: "Arrived" }));
    expect(sent("appointments.update")[0].input).toMatchObject({
      id: 1,
      clientArrived: 1,
      status: "confirmed",
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(pill()).toBe("Hana is in the chair");

    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    expect(sent("appointments.update")[1].input).toEqual({
      id: 1,
      clientArrived: 0,
    });
  });

  it("opens Arrived 15 minutes before the start, as the sitting's own page does", () => {
    mount(hana(), at(8, 40), { forms: 1, unsignedForms: 0 });
    expect(screen.getByText(/Forms signed\. A\$600/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Arrived" })).toBeNull();
    expect(screen.getByText("Arrived opens at 9:45 am")).toBeTruthy();
  });

  it("says nothing about forms it has not been able to check", () => {
    mount(hana(), at(8, 40));
    expect(screen.getByText(/^A\$600.to collect$/)).toBeTruthy();
    expect(screen.queryByText(/Forms/)).toBeNull();
  });

  it("offers the existing no-show step once the client is late", () => {
    mount(hana(), at(10, 20));
    expect(screen.getByText("Hana was due at 10:00 am")).toBeTruthy();
    expect(screen.getByText("A$200 has been paid")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Mark Hana as a no-show" })
    );
    expect(screen.getByText("Existing sitting actions: no-show")).toBeTruthy();
  });
});

describe("Now card, in the chair", () => {
  const inChair = () => hana({ clientArrived: 1, actualStartTime: iso(10, 2) });

  it("holds the finish for the Undo window, then finishes and requests the balance in one call", async () => {
    mount(inChair(), at(11, 30));
    const bar = screen.getByRole("progressbar", { name: "Time in the chair" });
    expect(bar.getAttribute("aria-valuetext")).toBe(
      "1 h 28 m in the chair, Ends 2:00 pm"
    );
    slide(/Slide to finish, request A\$600/);
    expect(pill()).toBe("Finishing, and asking Hana for A$600");
    expect(
      screen.getAllByText("Requesting in a moment").length
    ).toBeGreaterThan(0);
    expect(m.calls).toEqual([]);

    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(m.calls).toEqual([
      {
        path: "dashboard.requestPayment",
        input: { appointmentId: 1, amountCents: 60000, completeSession: true },
      },
    ]);
    // what the client pays is the balance plus the booking fee, from the shared rules
    expect(pill()).toBe("A$620.40 requested from Hana");
    expect(onChanged).toHaveBeenCalled();
  });

  it("names the ways the client was really told", async () => {
    m.result = {
      success: true,
      requestId: 3,
      reached: { conversation: true, email: false, alert: false },
    };
    mount(inChair(), at(11, 30));
    slide(/Slide to finish/);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(pill()).toBe(
      "A$620.40 requested from Hana in your conversation"
    );
  });

  it("does not claim a request the server did not send", async () => {
    m.result = { success: true, requestId: null };
    mount(inChair(), at(11, 30));
    slide(/Slide to finish/);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(sent("dashboard.requestPayment")).toHaveLength(1);
    expect(pill()).toBe("Sitting finished. Nothing was left to pay");
  });

  it("offers no finish before the booked start, which the server would refuse", () => {
    mount(hana({ clientArrived: 1, actualStartTime: iso(9, 50) }), at(9, 55));
    expect(
      screen.queryByRole("button", { name: /Slide to finish/ })
    ).toBeNull();
    expect(screen.getByText("Finish opens at 10:00 am")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Adjust" })).toBeTruthy();
  });

  it("sends nothing when the finish is undone", async () => {
    mount(inChair(), at(11, 30));
    slide(/Slide to finish/);
    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    expect(pill()).toBe("Not finished. Nothing was sent");
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS * 2);
    });
    await settle();
    expect(m.calls).toEqual([]);
    expect(
      screen.getByRole("button", { name: /Slide to finish, request A\$600/ })
    ).toBeTruthy();
  });

  it("finishes without a request when nothing is owed", async () => {
    mount(hana({ clientArrived: 1, remainingBalanceCents: 0 }), at(11, 30));
    expect(screen.getByText("Paid in full")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Paid in cash/ })).toBeNull();
    slide(/Slide to finish\./);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(sent("appointments.update")[0].input).toMatchObject({
      id: 1,
      status: "completed",
    });
    expect(sent("dashboard.requestPayment")).toEqual([]);
  });

  it("records cash after the hold, with one slide on the card at a time", async () => {
    mount(inChair(), at(11, 30));
    fireEvent.click(screen.getByRole("button", { name: "Paid in cash" }));
    expect(
      screen.queryByRole("button", { name: /Slide to finish/ })
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Request by link instead" })
    ).toBeTruthy();
    slide(/Slide to record A\$600 in cash/);
    expect(pill()).toBe("Recording A$600 in cash");
    expect(m.calls).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(m.calls).toEqual([
      {
        path: "dashboard.recordManualPayment",
        input: { appointmentId: 1, amountCents: 60000, paymentMethod: "cash" },
      },
    ]);
  });

  it("closes an open panel with Escape", () => {
    mount(inChair(), at(11, 30));
    fireEvent.click(screen.getByRole("button", { name: "Adjust" }));
    expect(screen.getByRole("slider", { name: "Total" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("slider", { name: "Total" }), {
      key: "Escape",
    });
    expect(screen.queryByRole("slider", { name: "Total" })).toBeNull();
  });

  it("shows a new total at once, and sends it in dollars after the hold", async () => {
    mount(inChair(), at(11, 30));
    fireEvent.click(screen.getByRole("button", { name: "Adjust" }));
    expect(screen.getByText("Hana pays, with the booking fee")).toBeTruthy();
    expect(
      screen.getByText("Total now").closest(".tf-kv")?.textContent
    ).toContain("A$800.00");
    fireEvent.keyDown(screen.getByRole("slider", { name: "Total" }), {
      key: "ArrowRight",
    });
    await act(async () => {
      vi.advanceTimersByTime(FILL_COMMIT_MS + 20);
    });
    expect(onPreviewTotal).toHaveBeenCalledWith(1, 85000);
    expect(pill()).toBe("Changing the total to A$850");
    expect(m.calls).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(m.calls).toEqual([
      { path: "appointments.update", input: { id: 1, price: 850 } },
    ]);
    expect(onPreviewTotal).toHaveBeenLastCalledWith(1, null);
  });

  it("keeps a held total on screen while an earlier one is sent", async () => {
    const view = mount(inChair(), at(11, 30));
    fireEvent.click(screen.getByRole("button", { name: "Adjust" }));
    const nudge = async () => {
      fireEvent.keyDown(screen.getByRole("slider", { name: "Total" }), {
        key: "ArrowRight",
      });
      await act(async () => {
        vi.advanceTimersByTime(FILL_COMMIT_MS + 20);
      });
    };
    await nudge();
    expect(onPreviewTotal).toHaveBeenLastCalledWith(1, 85000);
    // the screen shows the first change, as Home does while it is held
    view.rerender(
      <Router hook={memoryLocation({ path: "/dashboard" }).hook}>
        <div className="tf-root">
          <ToastHost />
          <NowCard
            sitting={hana({
              clientArrived: 1,
              actualStartTime: iso(10, 2),
              totalExpectedAmountCents: 85000,
              remainingBalanceCents: 65000,
            })}
            now={at(11, 30)}
            tier="free"
            onChanged={onChanged}
            onPreviewTotal={onPreviewTotal}
          />
        </div>
      </Router>
    );
    await nudge();
    // the second change sends the first at once and is held itself
    await settle();
    expect(m.calls).toEqual([
      { path: "appointments.update", input: { id: 1, price: 850 } },
    ]);
    expect(onPreviewTotal).toHaveBeenLastCalledWith(1, 90000);
    expect(onPreviewTotal).not.toHaveBeenCalledWith(1, null);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(m.calls[1]).toEqual({
      path: "appointments.update",
      input: { id: 1, price: 900 },
    });
    expect(onPreviewTotal).toHaveBeenLastCalledWith(1, null);
  });

  it("puts the slide back and says why when the server refuses", async () => {
    m.fail = "dashboard.requestPayment";
    mount(inChair(), at(11, 30));
    slide(/Slide to finish/);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(pill()).toBe("This sitting is cancelled.");
    expect(
      screen.getByRole("button", { name: /Slide to finish, request A\$600/ })
    ).toBeTruthy();
  });
});

describe("Now card, after the sitting", () => {
  const done = () => hana({ status: "completed", clientArrived: 1 });

  it("tracks a sent request as Sent and Paid only, with the money from the shared rules", () => {
    mount(done(), at(14, 30), { pendingRequest: { amountCents: 60000 } });
    expect(
      screen.getByRole("region", { name: "Now: Hana, Balance requested" })
    ).toBeTruthy();
    const steps = screen.getByRole("list", {
      name: "Balance request: sent, not paid yet",
    });
    expect(steps.textContent).toContain("Sent");
    expect(steps.textContent).toContain("Paid");
    expect(steps.textContent).not.toContain("Seen");
    expect(
      screen.getByText(
        /Hana pays A\$620\.40 with the booking fee\. You receive A\$588\.00\./
      )
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Send again/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Slide to request/ })
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Paid in cash" })).toBeTruthy();
  });

  it("offers to request the balance only once it knows none is out", async () => {
    const view = mount(done(), at(14, 30));
    expect(
      screen.queryByRole("button", { name: /Slide to request/ })
    ).toBeNull();
    view.unmount();
    mount(done(), at(14, 30), { pendingRequest: null });
    slide(/Slide to request A\$600/);
    expect(pill()).toBe("Asking Hana for A$600");
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(sent("dashboard.requestPayment")[0].input).toEqual({
      appointmentId: 1,
      amountCents: 60000,
      completeSession: true,
    });
  });

  it("says so, and offers to try again, when the balance request could not be checked", () => {
    mount(done(), at(14, 30), { requestLoad: "error" });
    expect(
      screen.getByText("Could not check the balance request.")
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Slide to request/ })
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("offers cash only on a sitting with no conversation", () => {
    mount(
      hana({ status: "completed", clientArrived: 1, conversationId: null }),
      at(14, 30)
    );
    expect(
      screen.getByText(/has no conversation, so Home cannot check/)
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Slide to request/ })
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Paid in cash" })).toBeTruthy();
  });

  it("says when nothing was left to pay by the time the request went", async () => {
    m.result = { success: true, requestId: null };
    mount(done(), at(14, 30), { pendingRequest: null });
    slide(/Slide to request A\$600/);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(pill()).toBe("Nothing was left to pay");
  });

  it("shrinks a paid sitting to one line that opens it", () => {
    const location = memoryLocation({ path: "/dashboard" });
    render(
      <Router hook={location.hook}>
        <PaidLine
          sitting={hana({
            status: "completed",
            remainingBalanceCents: 0,
            paymentMethod: "cash",
          })}
        />
      </Router>
    );
    expect(
      screen
        .getByRole("link", {
          name: "Hana is paid in full, the balance in cash. Open Hana’s sitting",
        })
        .getAttribute("href")
    ).toBe("/projects/11?session=1");
  });
});

describe("Now card, a balance link the artist sent", () => {
  const done = () => hana({ status: "completed", clientArrived: 1 });
  const link = (o: Record<string, unknown> = {}) => ({
    id: 21,
    amountCents: 60000,
    expiresAt: "2026-12-17T03:30:00Z",
    createdAt: iso(12, 30),
    lastSentAt: iso(12, 30),
    sendCount: 1,
    seenAt: null,
    ...o,
  });

  it("says when the link went and offers Send again, saying the old link stops working", () => {
    mount(done(), at(14, 30), { pendingRequest: link() });
    expect(screen.getByText("Link sent 2 h ago")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Send again: send Hana a fresh payment link",
      })
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Sends a fresh link. The one you sent before stops working."
      )
    ).toBeTruthy();
  });

  it("says when Hana opened it", () => {
    mount(done(), at(14, 30), {
      pendingRequest: link({ seenAt: iso(14, 10) }),
    });
    expect(screen.getByText("Seen 20 min ago")).toBeTruthy();
  });

  it("holds Send again for the Undo window, then sends it once", async () => {
    mount(done(), at(14, 30), { pendingRequest: link() });
    fireEvent.click(
      screen.getByRole("button", { name: /Send again: send Hana/ })
    );
    expect(pill()).toBe("Sending Hana a fresh link");
    expect(sent("dashboard.resendPaymentRequest")).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(sent("dashboard.resendPaymentRequest")).toEqual([
      {
        path: "dashboard.resendPaymentRequest",
        input: { requestId: 21, sendCount: 1 },
      },
    ]);
    expect(m.invalidated).toBeGreaterThan(0);
    expect(onChanged).toHaveBeenCalled();
  });

  it("shows the server's refusal as given", async () => {
    m.fail = "dashboard.resendPaymentRequest";
    m.failCode = "TOO_MANY_REQUESTS";
    m.failWords =
      "This link was sent less than an hour ago. You can send it again from 1:30 pm.";
    mount(done(), at(14, 30), { pendingRequest: link() });
    fireEvent.click(
      screen.getByRole("button", { name: /Send again: send Hana/ })
    );
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
    expect(
      screen.getAllByText(
        "This link was sent less than an hour ago. You can send it again from 1:30 pm."
      ).length
    ).toBeGreaterThan(0);
  });

  it("offers no Send again once the link has gone five times", () => {
    mount(done(), at(14, 30), { pendingRequest: link({ sendCount: 5 }) });
    expect(screen.queryByRole("button", { name: /Send again/ })).toBeNull();
    expect(
      screen.getByText("This link has been sent 5 times. Message Hana instead.")
    ).toBeTruthy();
  });

  it("offers no Send again on a lapsed link, which is sent anew", () => {
    mount(done(), at(14, 30), {
      pendingRequest: null,
      // as the database stores it: UTC, no zone
      lapsedRequest: {
        amountCents: 60000,
        expiresAt: iso(9).slice(0, 19).replace("T", " "),
      },
    });
    expect(screen.queryByRole("button", { name: /Send again/ })).toBeNull();
    expect(screen.getByText("Link lapsed · Send a new one")).toBeTruthy();
  });
});

describe("Now card inside the Sitting sheet", () => {
  it("leaves the header to the sheet, and hands no-show and opening to it", () => {
    const onNoShow = vi.fn();
    const onOpen = vi.fn();
    const location = memoryLocation({ path: "/dashboard" });
    const { rerender } = render(
      <Router hook={location.hook}>
        <div className="tf-root">
          <NowCard
            sitting={hana()}
            now={at(10, 20)}
            tier="free"
            header={false}
            onNoShow={onNoShow}
            onChanged={onChanged}
            onPreviewTotal={onPreviewTotal}
          />
        </div>
      </Router>
    );
    expect(
      screen.queryByRole("link", { name: /Open Hana’s sitting/ })
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Mark Hana as a no-show" })
    );
    expect(onNoShow).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Existing sitting actions/)).toBeNull();

    rerender(
      <Router hook={location.hook}>
        <div className="tf-root">
          <NowCard
            sitting={hana()}
            now={at(10, 20)}
            tier="free"
            onOpen={onOpen}
            onChanged={onChanged}
            onPreviewTotal={onPreviewTotal}
          />
        </div>
      </Router>
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Open Hana’s sitting/ })
    );
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe("Now card, Arrived only on the sitting's day", () => {
  it("sends no arrival time of its own: the server sets it on its clock", () => {
    mount(hana(), at(9, 50));
    fireEvent.click(screen.getByRole("button", { name: "Arrived" }));
    expect(sent("appointments.update")[0].input).toEqual({
      id: 1,
      clientArrived: 1,
      status: "confirmed",
    });
  });

  it("offers no Arrived for a sitting missed on an earlier day", () => {
    mount(hana(), new Date(2026, 11, 16, 9, 0).getTime());
    expect(screen.getByText(/Hana was due on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /has arrived/ })).toBeNull();
    expect(
      screen.getByText("Arrived can only be marked on the day of the sitting.")
    ).toBeTruthy();
    // the no-show step stays
    expect(
      screen.getByRole("button", { name: "Mark Hana as a no-show" })
    ).toBeTruthy();
  });

  it("shows the server's refusal on the card, and reloads", () => {
    m.fail = "appointments.update";
    m.failCode = "BAD_REQUEST";
    m.failWords = "You can check in on the day of your sitting.";
    mount(hana(), at(9, 50));
    fireEvent.click(screen.getByRole("button", { name: "Arrived" }));
    expect(
      screen.getByText("You can check in on the day of your sitting.", {
        selector: ".tf-now p",
      })
    ).toBeTruthy();
    expect(pill()).not.toBe("Hana is in the chair");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("judges the day on the sitting's own clock", () => {
    // 11:30 pm on Tue 15 Dec in Perth is already Wed 16 Dec in Brisbane
    const start = Date.UTC(2026, 11, 15, 15, 30);
    const s = { start, timeZone: "Australia/Perth" };
    expect(isSittingDay(s, Date.UTC(2026, 11, 15, 2, 0))).toBe(true);
    expect(isSittingDay(s, Date.UTC(2026, 11, 15, 16, 30))).toBe(false);
    expect(
      isSittingDay({ start, timeZone: "Australia/Brisbane" }, start + 3600000)
    ).toBe(true);
  });
});

describe("Now card, the balance request from the calendar row", () => {
  const done = () => hana({ status: "completed", clientArrived: 1 });
  const link = (o: Record<string, unknown> = {}) => ({
    id: 9,
    amountCents: 60000,
    createdAt: new Date(at(14, 0)).toISOString(),
    lastSentAt: new Date(at(14, 0)).toISOString(),
    sendCount: 1,
    seenAt: null,
    expiresAt: new Date(at(14, 0) + 48 * 3600000).toISOString(),
    expired: false,
    ...o,
  });

  it("reads the row's link, its lapse, and says nothing for a row that does not carry one", () => {
    expect(rowRequestExtras({ pendingRequest: link() })).toMatchObject({
      pendingRequest: { id: 9, amountCents: 60000 },
      lapsedRequest: null,
    });
    expect(
      rowRequestExtras({ pendingRequest: link({ expired: true }) })
    ).toMatchObject({ pendingRequest: null, lapsedRequest: { id: 9 } });
    expect(rowRequestExtras({ pendingRequest: null })).toEqual({
      pendingRequest: null,
      lapsedRequest: null,
    });
    expect(rowRequestExtras({})).toBeUndefined();
    expect(rowRequestExtras(null)).toBeUndefined();
  });

  it("tracks the link as Sent, Seen and Paid from the row, with no project summary", () => {
    mount(done(), at(14, 30), {
      ...rowRequestExtras({
        pendingRequest: link({ seenAt: new Date(at(14, 20)).toISOString() }),
      }),
      requestLoad: "ready",
    });
    const steps = screen.getByRole("list", {
      name: "Balance request: sent and seen, not paid yet",
    });
    expect(steps.textContent).toContain("Sent");
    expect(steps.textContent).toContain("Seen");
    expect(steps.textContent).toContain("Paid");
    expect(screen.getByText(/Seen 10 min ago/)).toBeTruthy();
  });

  it("knows the request even for a sitting with no conversation", () => {
    mount(
      hana({ status: "completed", clientArrived: 1, conversationId: null }),
      at(14, 30),
      { ...rowRequestExtras({ pendingRequest: null }), requestLoad: "ready" }
    );
    expect(screen.queryByText(/has no conversation/)).toBeNull();
    expect(
      screen.getByRole("button", { name: /Slide to request A\$600/ })
    ).toBeTruthy();
  });

  it("offers a new request once the row says the link lapsed", () => {
    mount(done(), at(14, 30), {
      ...rowRequestExtras({
        pendingRequest: link({
          expired: true,
          expiresAt: new Date(at(14, 0)).toISOString(),
        }),
      }),
      requestLoad: "ready",
    });
    expect(screen.getByText(/Link lapsed/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Slide to send a new request/ })
    ).toBeTruthy();
  });
});

describe("Now card, Add an hour", () => {
  const inChair = (o: Record<string, unknown> = {}) =>
    hana({ clientArrived: 1, actualStartTime: iso(10, 2), ...o });
  const addHour = () =>
    fireEvent.click(
      screen.getByRole("button", {
        name: "Add an hour: Hana finishes at 3:00 pm",
      })
    );
  const send = async () => {
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS + 50);
    });
    await settle();
  };

  it("holds the new end for the Undo window, then sends only the end", async () => {
    mount(inChair(), at(11, 30));
    expect(
      // the line under the button says what it does: the end it moves to, not the end already shown
      screen.getByText("Finishes at 3:00 pm instead. The price stays the same")
    ).toBeTruthy();
    addHour();
    expect(pill()).toBe("Adding an hour, to 3:00 pm");
    expect(m.calls).toEqual([]);
    await send();
    expect(m.calls).toEqual([
      { path: "appointments.update", input: { id: 1, endTime: iso(15) } },
    ]);
    expect(pill()).toBe("Hana’s sitting now ends at 3:00 pm");
    expect(onChanged).toHaveBeenCalled();
  });

  it("sends nothing when it is undone", async () => {
    mount(inChair(), at(11, 30));
    addHour();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await send();
    expect(m.calls).toEqual([]);
  });

  it("shows the server's words when the next hour is already booked", async () => {
    m.fail = "appointments.update";
    m.failWords = "This time is already booked.";
    mount(inChair(), at(11, 30));
    addHour();
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This time is already booked."
    );
    expect(screen.queryByRole("button", { name: "Add it anyway" })).toBeNull();
  });

  it("past the working day, says so and sends the server's confirmation key when asked", async () => {
    m.fail = "appointments.update";
    m.failCode = "PRECONDITION_FAILED";
    const key = `${iso(10)}/${iso(15)}`;
    mount(inChair(), at(11, 30));
    addHour();
    // the refusal carries the issue the server judged, as a TRPCError's cause does
    const issue = {
      key,
      startsAt: iso(10),
      endsAt: iso(15),
      timeZone: "Australia/Brisbane",
      day: "Tuesday",
      reason: "hours",
      dayType: null,
      minutesBefore: 0,
      minutesAfter: 60,
      opensAt: 540,
      closesAt: 840,
      breakStart: null,
      breakEnd: null,
      pastMidnight: false,
    };
    m.failData = { outsideHours: [issue] };
    await send();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Until 3:00 pm is outside your hours. Ends 1 h after you close at 2:00 pm."
    );
    m.fail = null;
    fireEvent.click(screen.getByRole("button", { name: "Add it anyway" }));
    await send();
    expect(sent("appointments.update").at(-1)!.input).toEqual({
      id: 1,
      endTime: iso(15),
      confirmedOutsideHours: [key],
    });
  });

  it("reads the balance link from the calendar row, with no summary", () => {
    const link = {
      id: 9,
      amountCents: 60000,
      createdAt: iso(14),
      lastSentAt: iso(14),
      sendCount: 1,
      seenAt: null,
      expiresAt: new Date(at(14) + 48 * 3600000).toISOString(),
      expired: false,
    };
    mount(
      hana({ status: "completed", clientArrived: 1, pendingRequest: link }),
      at(14, 30)
    );
    expect(
      screen.getByRole("list", {
        name: "Balance request: sent, not seen yet",
      })
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Slide to request/ })
    ).toBeNull();
  });
});
