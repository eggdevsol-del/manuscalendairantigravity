import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The arrival question ("Client arrived?") shows from 15 minutes before a sitting starts. The server
// marks a no-show only once the sitting has started. The overlay never marks one itself: "No" opens the
// sitting's own no-show step, which says what was really paid, can be undone and can tell the client.
const m = vi.hoisted(() => ({
  start: "",
  sent: [] as unknown[],
  opened: [] as unknown[],
  toasts: [] as string[],
}));
vi.mock("./ArtistRoutes", () => ({ ArtistRoutes: () => null }));
vi.mock("@/features/onboarding/ArtistSetupGate", () => ({
  ArtistSetupGate: ({ children }: { children: unknown }) => children,
}));
vi.mock("@/components/AnimatedSwitch", () => ({
  AnimatedSwitch: () => null,
}));
vi.mock("wouter", () => ({
  Redirect: () => null,
  Route: () => null,
  Switch: () => null,
  useLocation: () => ["/calendar"],
  useSearch: () => "",
}));
vi.mock("@/app-v3/flow/Toast", () => ({
  toast: (text: string) => m.toasts.push(text),
}));
vi.mock("@/app-v3/flow/sitting/sittingStore", () => ({
  openSitting: (ref: unknown) => m.opened.push(ref),
}));
vi.mock("@/features/appointments/useAppointmentCheckIn", () => ({
  useAppointmentCheckIn: () => ({
    activeCheckIn: {
      phase: "arrival",
      appointment: {
        id: 7,
        conversationId: 31,
        clientName: "Ana",
        startTime: m.start,
      },
    },
    updateAppointment: {
      mutate: (input: unknown) => m.sent.push(input),
    },
  }),
}));

import ArtistShell, { NO_SHOW_TOO_EARLY } from "./ArtistShell";

const sayNo = () => fireEvent.click(screen.getByRole("button", { name: "No" }));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  m.sent = [];
  m.opened = [];
  m.toasts = [];
});
afterEach(() => vi.useRealTimers());

describe("the arrival question and no-shows", () => {
  it("before the start, sends nothing, says why and asks again in 10 minutes", () => {
    m.start = new Date(Date.now() + 10 * 60000).toISOString();
    render(<ArtistShell />);
    sayNo();
    expect(m.sent).toEqual([]);
    expect(m.opened).toEqual([]);
    expect(m.toasts).toEqual([NO_SHOW_TOO_EARLY]);
    expect(screen.queryByText("Client arrived?")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(10 * 60000);
    });
    expect(screen.getByText("Client arrived?")).toBeTruthy();
  });

  it("after the start, opens the sitting's no-show step and marks nothing itself", () => {
    m.start = new Date(Date.now() - 5 * 60000).toISOString();
    render(<ArtistShell />);
    // the question makes no claim about a deposit it has not checked
    expect(document.body.textContent).not.toMatch(/deposit|forfeit/);
    sayNo();
    expect(m.sent).toEqual([]);
    expect(m.opened).toEqual([
      expect.objectContaining({
        appointmentId: 7,
        conversationId: 31,
        startsAt: m.start,
        then: "noshow",
      }),
    ]);
    expect(screen.queryByText("Client arrived?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    // closed without an answer: asked again
    act(() => {
      vi.advanceTimersByTime(10 * 60000);
    });
    expect(screen.getByText("Client arrived?")).toBeTruthy();
  });
});
