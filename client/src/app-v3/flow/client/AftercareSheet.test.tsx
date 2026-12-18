import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  care: null as unknown,
  sends: [] as unknown[],
  /** aftercare.checkIns for the sitting, as the server returns them. */
  stored: [] as unknown[],
  checkInsRead: [] as unknown[],
  checkIns: [] as unknown[],
  /** What aftercare.checkIn answers: an error to fail with, or nothing to succeed. */
  checkInFails: null as Error | null,
  /** The day aftercare.checkIn keeps the answer against; null for the plan's own day. */
  serverDay: null as number | null,
  invalidated: 0,
  planInvalidated: [] as unknown[],
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    aftercare: {
      getForBooking: {
        useQuery: () => ({
          data: m.care,
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        }),
      },
      checkIns: {
        useQuery: (input: unknown, o?: { enabled?: boolean }) => {
          if (o?.enabled !== false) m.checkInsRead.push(input);
          return {
            data: o?.enabled === false ? undefined : m.stored,
            isLoading: false,
          };
        },
      },
      checkIn: {
        useMutation: () => {
          const [state, set] = useState<{
            error: Error | null;
            data?: { day: number; state: string };
          }>({
            error: null,
          });
          return {
            isPending: false,
            error: state.error,
            data: state.data,
            mutate: (
              input: { state: string },
              o?: {
                onSuccess?: (saved: { day: number; state: string }) => void;
                onError?: (e: Error) => void;
              }
            ) => {
              m.checkIns.push(input);
              if (m.checkInFails) {
                set({ error: m.checkInFails });
                o?.onError?.(m.checkInFails);
              } else {
                const saved = {
                  day:
                    m.serverDay ?? (m.care as { daysSince: number }).daysSince,
                  state: input.state,
                };
                set({ error: null, data: saved });
                o?.onSuccess?.(saved);
              }
            },
          };
        },
      },
    },
    messages: {
      send: {
        useMutation: () => ({
          isPending: false,
          error: null,
          mutate: (input: unknown, o?: { onSuccess?: () => void }) => {
            m.sends.push(input);
            o?.onSuccess?.();
          },
        }),
      },
    },
    useUtils: () => ({
      messages: { invalidate: vi.fn() },
      conversations: { invalidate: vi.fn() },
      aftercare: {
        checkIns: {
          invalidate: () => {
            m.invalidated++;
          },
        },
        getForBooking: {
          invalidate: (input: unknown) => {
            m.planInvalidated.push(input);
          },
        },
      },
    }),
  },
}));

import { AftercareSheet } from "./AftercareSheet";

const template = {
  name: "Lena's plan",
  phases: [
    {
      id: 1,
      fromDay: 1,
      toDay: 3,
      label: "Fresh",
      instruction: "Leave the film on overnight. Wash gently with cold water.",
    },
    {
      id: 2,
      fromDay: 4,
      toDay: 14,
      label: "Peeling",
      instruction: "Let it flake on its own. Moisturise twice a day.",
    },
  ],
};
const sheet = (conversationId: number | null = 103) =>
  render(
    <AftercareSheet
      open
      onClose={vi.fn()}
      appointmentId={503}
      conversationId={conversationId}
      artistName="Lena Ortiz"
    />
  );

beforeEach(() => {
  localStorage.clear();
  m.sends = [];
  m.stored = [];
  m.checkInsRead = [];
  m.checkIns = [];
  m.checkInFails = null;
  m.serverDay = null;
  m.invalidated = 0;
  m.planInvalidated = [];
  m.care = { template, totalDays: 14, daysSince: 10, isHealed: false };
});
afterEach(cleanup);

describe("the Aftercare sheet", () => {
  it("shows the artist's own plan for today, word for word", () => {
    sheet();
    expect(screen.getByText("Today, day 10")).toBeTruthy();
    expect(screen.getByText("Let it flake on its own.")).toBeTruthy();
    expect(screen.getByText("Moisturise twice a day.")).toBeTruthy();
    expect(document.body.textContent).toMatch(
      /From Lena\u2019s aftercare plan, Lena's plan\./
    );
  });
  it("says the artist can see the check-in but is not notified", () => {
    sheet();
    expect(document.body.textContent).not.toMatch(/this device/);
    expect(document.body.textContent).toMatch(
      /Saved with your booking, so Lena can see how it is healing\. Lena is not notified, so send a message if you need them\./
    );
  });
  it("saves a check-in with the booking, never naming the day", () => {
    sheet();
    expect(m.checkInsRead).toContainEqual({ appointmentId: 503 });
    fireEvent.click(screen.getByRole("button", { name: "A bit red" }));
    expect(m.checkIns).toEqual([{ appointmentId: 503, state: "red" }]);
    expect(m.invalidated).toBe(1);
    // the server kept it on the plan's own day, so the plan is not read again
    expect(m.planInvalidated).toEqual([]);
    expect(screen.getByText("Noted for day 10.")).toBeTruthy();
    // tapping the same answer again sends nothing more
    fireEvent.click(screen.getByRole("button", { name: "A bit red" }));
    expect(m.checkIns).toHaveLength(1);
  });
  it("follows the server's day when the sheet stayed open past midnight", () => {
    // the plan was read late on day 10; the tap lands after local midnight, on day 11
    m.serverDay = 11;
    const view = sheet();
    fireEvent.click(screen.getByRole("button", { name: "All good" }));
    expect(m.checkIns).toEqual([{ appointmentId: 503, state: "good" }]);
    expect(screen.getByText("Noted for day 11.")).toBeTruthy();
    expect(screen.queryByText("Noted for day 10.")).toBeNull();
    // the plan is read again, so the sheet moves to the server's day
    expect(m.planInvalidated).toEqual([{ appointmentId: 503 }]);
    m.care = { template, totalDays: 14, daysSince: 11, isHealed: false };
    m.stored = [{ day: 11, state: "good", note: null, createdAt: "" }];
    view.rerender(
      <AftercareSheet
        open
        onClose={vi.fn()}
        appointmentId={503}
        conversationId={103}
        artistName="Lena Ortiz"
      />
    );
    expect(screen.getByText("Today, day 11")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "All good" })
        .getAttribute("aria-pressed")
    ).toBe("true");
    expect(screen.getByText("Noted for day 11.")).toBeTruthy();
    // Worried now starts from the new day
    fireEvent.click(screen.getByRole("button", { name: "Worried" }));
    expect(
      (
        screen.getByRole("textbox", {
          name: "Message to Lena",
        }) as HTMLTextAreaElement
      ).value
    ).toMatch(/^Day 11 and I am a bit worried/);
  });
  it("shows today's stored check-in, and not another day's", () => {
    m.stored = [
      { day: 9, state: "worried", note: null, createdAt: "" },
      { day: 10, state: "good", note: null, createdAt: "" },
    ];
    sheet();
    const good = screen.getByRole("button", { name: "All good" });
    expect(good.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "Worried" })
        .getAttribute("aria-pressed")
    ).toBe("false");
    expect(screen.getByText("Noted for day 10.")).toBeTruthy();
  });
  it("goes back to the stored answer and says why when saving fails", () => {
    m.checkInFails = new Error(
      "Your 14-day aftercare plan is finished, so there is nothing to check in."
    );
    sheet();
    fireEvent.click(screen.getByRole("button", { name: "All good" }));
    expect(screen.getByRole("alert").textContent).toMatch(/plan is finished/);
    expect(
      screen
        .getByRole("button", { name: "All good" })
        .getAttribute("aria-pressed")
    ).toBe("false");
    expect(screen.queryByText("Noted for day 10.")).toBeNull();
  });
  it("sends Worried to the artist once, in their conversation", () => {
    sheet();
    fireEvent.click(screen.getByRole("button", { name: "Worried" }));
    const send = screen.getByRole("button", { name: "Send to Lena" });
    fireEvent.click(send);
    expect(m.sends).toEqual([
      {
        conversationId: 103,
        content:
          "Day 10 and I am a bit worried about how my tattoo is healing. Could you take a look?",
        messageType: "text",
      },
    ]);
    expect(screen.getByText("Sent to Lena.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send to Lena" })).toBeNull();
    expect(m.sends).toHaveLength(1);
  });
  it("shows the plan before the sitting, with no day and no check-in", () => {
    m.care = {
      template,
      totalDays: 14,
      daysSince: 0,
      isHealed: false,
      upcoming: true,
    };
    sheet();
    expect(
      screen.getByRole("img", {
        name: "A 14-day plan, starting on the day of the sitting",
      })
    ).toBeTruthy();
    expect(screen.getByText("Day 1 to 3")).toBeTruthy();
    expect(screen.getByText("Leave the film on overnight.")).toBeTruthy();
    expect(screen.queryByText(/Today, day/)).toBeNull();
    expect(screen.queryByRole("button", { name: "All good" })).toBeNull();
    expect(
      screen.getByText(/This plan starts on the day of your sitting/)
    ).toBeTruthy();
    // nothing is read for a sitting still to come
    expect(m.checkInsRead).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /^Peeling/ }));
    expect(screen.getByText("Day 4 to 14")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to today" })).toBeNull();
  });
  it("never offers to send without a conversation, and points to a doctor", () => {
    sheet(null);
    fireEvent.click(screen.getByRole("button", { name: "Worried" }));
    expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
    expect(screen.getByText(/see a doctor today/)).toBeTruthy();
  });
  it("waits for the artist's plan instead of making one up", () => {
    m.care = { template: null, totalDays: 0, daysSince: 0, isHealed: false };
    sheet();
    expect(
      screen.getByText(/Your aftercare plan appears here once Lena marks/)
    ).toBeTruthy();
  });
  it('never cuts a missing name to "Your"', () => {
    m.care = { template: null, totalDays: 0, daysSince: 0, isHealed: false };
    render(
      <AftercareSheet
        open
        onClose={vi.fn()}
        appointmentId={503}
        conversationId={103}
      />
    );
    expect(screen.getByText(/once your artist marks/)).toBeTruthy();
  });
});
