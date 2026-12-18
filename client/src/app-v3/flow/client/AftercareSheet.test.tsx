import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  care: null as unknown,
  sends: [] as unknown[],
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
  it("says the check-in stays on this device", () => {
    sheet();
    expect(
      screen.getByText(/Kept on this device only, as a note for you\./)
    ).toBeTruthy();
    expect(document.body.textContent).toMatch(
      /Lena does not see it unless you send a message/
    );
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
