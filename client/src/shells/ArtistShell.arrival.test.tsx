import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The arrival question ("Client arrived?") shows from 15 minutes before a sitting starts. The server
// marks a no-show only once the sitting has started, so the overlay must never send it early, and a
// refusal must reach the artist instead of the question vanishing for good.
const m = vi.hoisted(() => ({
  start: "",
  sent: [] as unknown[],
  fail: null as null | string,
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
vi.mock("@/features/appointments/useAppointmentCheckIn", () => ({
  useAppointmentCheckIn: () => ({
    activeCheckIn: {
      phase: "arrival",
      appointment: { id: 7, clientName: "Ana", startTime: m.start },
    },
    updateAppointment: {
      mutate: (
        input: unknown,
        opts?: {
          onSuccess?: () => void;
          onError?: (e: { message: string }) => void;
        }
      ) => {
        m.sent.push(input);
        if (m.fail) opts?.onError?.({ message: m.fail });
        else opts?.onSuccess?.();
      },
    },
  }),
}));

import ArtistShell, { NO_SHOW_TOO_EARLY } from "./ArtistShell";

const markNoShow = () => {
  fireEvent.click(screen.getByRole("button", { name: "No" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  m.sent = [];
  m.fail = null;
  m.toasts = [];
});
afterEach(() => vi.useRealTimers());

describe("the arrival question and no-shows", () => {
  it("before the start, sends nothing, says why and asks again in 10 minutes", () => {
    m.start = new Date(Date.now() + 10 * 60000).toISOString();
    render(<ArtistShell />);
    markNoShow();
    expect(m.sent).toEqual([]);
    expect(m.toasts).toEqual([NO_SHOW_TOO_EARLY]);
    expect(screen.queryByText("Client arrived?")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(10 * 60000);
    });
    expect(screen.getByText("Client arrived?")).toBeTruthy();
  });

  it("after the start, marks the no-show and closes the question", () => {
    m.start = new Date(Date.now() - 5 * 60000).toISOString();
    render(<ArtistShell />);
    markNoShow();
    expect(m.sent).toEqual([{ id: 7, status: "no-show" }]);
    expect(screen.queryByText("Client arrived?")).toBeNull();
  });

  it("shows the server's refusal and keeps the question up", () => {
    m.start = new Date(Date.now() - 5 * 60000).toISOString();
    m.fail =
      "A card payment for this sitting is going through, so it was not marked. Wait a minute and try again.";
    render(<ArtistShell />);
    markNoShow();
    expect(m.toasts).toEqual([m.fail]);
    expect(screen.getByText("Client arrived?")).toBeTruthy();
  });
});
