import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  resend: vi.fn(),
  claim: vi.fn(),
  resendError: null as null | { message: string },
}));
vi.mock("@/lib/trpc", () => {
  /** Enough of a React Query mutation for these screens: pending, success and error states. */
  const mutation = (fn: (input: unknown) => Promise<unknown>) => () => {
    const [state, setState] = useState<{
      isPending: boolean;
      isSuccess: boolean;
      error: unknown;
    }>({ isPending: false, isSuccess: false, error: null });
    const run = async (input: unknown) => {
      setState({ isPending: true, isSuccess: false, error: null });
      try {
        const result = await fn(input);
        setState({ isPending: false, isSuccess: true, error: null });
        return result;
      } catch (error) {
        setState({ isPending: false, isSuccess: false, error });
        throw error;
      }
    };
    return {
      ...state,
      mutateAsync: run,
      mutate: (input: unknown) => void run(input).catch(() => undefined),
    };
  };
  return {
    trpc: {
      auth: {
        claimLead: { useMutation: mutation(i => m.claim(i)) },
        resendClaimLink: { useMutation: mutation(i => m.resend(i)) },
      },
    },
  };
});
vi.mock("@/lib/google-auth", () => ({ useGoogleAuthReady: () => false }));
vi.mock("@/components/auth/GoogleLoginButton", () => ({
  GoogleLoginButton: () => null,
}));

import { RequestSent, type SentRequest } from "./RequestSent";

const signedOut: SentRequest = {
  idea: "A small fern on the forearm",
  size: "small",
  when: "Next few months",
  photo: null,
  sender: "Sam",
  leadToken: "lead-token",
  email: "sam@example.com",
};
const view = (sent: SentRequest) =>
  render(
    <Router hook={memoryLocation({ path: "/book/mia-rossi" }).hook}>
      <div className="tf-root">
        <RequestSent artistName="Mia Rossi" sent={sent} onDone={() => {}} />
      </div>
    </Router>
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.resend.mockResolvedValue({ sent: true });
});

describe("the Sent screen for a signed-out request", () => {
  it("says a link was emailed, no password needed, and never offers to make a password", () => {
    view(signedOut);
    expect(
      screen.getByText(/We’re emailing a link to/)
    ).toBeTruthy();
    expect(screen.getByText("sam@example.com")).toBeTruthy();
    expect(screen.getByText(/We’ll email you again when/)).toBeTruthy();
    expect(screen.queryByText(/create (a )?password/i)).toBeNull();
    expect(screen.queryByText(/make an account/i)).toBeNull();
    expect(screen.queryByLabelText(/password/i)).toBeNull();
  });

  it("never says a link was emailed when the server cannot send email", () => {
    const { container } = view({ ...signedOut, emailOff: true });
    expect(container.textContent).toContain("We can’t email you a link right now");
    expect(container.textContent).not.toMatch(/We’re emailing|We’ll email you/);
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "I already have an account" })
    ).toBeTruthy();
  });

  it("reads the same whatever an older caller says about an existing account", () => {
    const { container: fresh } = view({ ...signedOut, existingUser: false });
    const first = fresh.innerHTML;
    fresh.remove();
    const { container: existing } = view({ ...signedOut, existingUser: true });
    expect(existing.innerHTML).toBe(first);
  });

  it("asks for the link again with the request's token, and says it is on its way", async () => {
    view(signedOut);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send it again" }));
    });
    expect(m.resend).toHaveBeenCalledWith({ leadToken: "lead-token" });
    // announced: the line sits in a live status region
    expect(screen.getByText(/On its way/).getAttribute("role")).toBe("status");
  });

  it("shows the server's words when asking again is refused", async () => {
    m.resend.mockRejectedValue({ message: "Too many attempts. Try later." });
    view(signedOut);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send it again" }));
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Too many attempts. Try later."
    );
  });

  it("offers a password only behind 'I already have an account', and signs in with it", async () => {
    m.claim.mockRejectedValue({
      message:
        "Your request is saved. Open the link we emailed you, or sign in with your password.",
    });
    view(signedOut);
    fireEvent.click(
      screen.getByRole("button", { name: "I already have an account" })
    );
    const field = screen.getByLabelText("Your password") as HTMLInputElement;
    expect(field.autocomplete).toBe("current-password");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "my-password" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    });
    expect(m.claim).toHaveBeenCalledWith({
      leadToken: "lead-token",
      password: "my-password",
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Your request is saved. Open the link we emailed you, or sign in with your password."
    );
  });
});

describe("the Sent screen for a signed-in request", () => {
  it("opens the thread and offers no link or password", () => {
    view({ ...signedOut, leadToken: undefined, conversationId: 101 });
    expect(
      screen
        .getByRole("link", { name: "Open your messages" })
        .getAttribute("href")
    ).toBe("/chat/101");
    expect(screen.queryByText(/emailing a link/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
  });
});
