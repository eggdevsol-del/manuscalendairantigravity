import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  claim: vi.fn(),
  finish: vi.fn(),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    auth: {
      claimLeadByEmailLink: {
        useMutation: (options: { onSuccess?: (data: unknown) => void }) => {
          const [state, setState] = useState<{
            isPending: boolean;
            isSuccess: boolean;
            error: null | { message: string };
          }>({ isPending: false, isSuccess: false, error: null });
          return {
            ...state,
            mutate: (input: unknown) => {
              setState({ isPending: true, isSuccess: false, error: null });
              Promise.resolve(m.claim(input)).then(
                data => {
                  setState({ isPending: false, isSuccess: true, error: null });
                  options.onSuccess?.(data);
                },
                error => setState({ isPending: false, isSuccess: false, error })
              );
            },
          };
        },
      },
    },
  },
}));
vi.mock("@/lib/auth-session", () => ({ finishSignIn: m.finish }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));
vi.mock("@/lib/google-auth", () => ({ useGoogleAuthReady: () => false }));
vi.mock("@/components/auth/GoogleLoginButton", () => ({
  GoogleLoginButton: () => null,
}));

import { ClaimLink } from "./Identity";

const GONE =
  "This link has expired or was already used. Sign in, or ask for a new link.";
const open = (search: string) =>
  render(
    <Router hook={memoryLocation({ path: `/claim${search}` }).hook}>
      <ClaimLink />
    </Router>
  );

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
});

describe("/claim, the emailed link", () => {
  it("does nothing until tapped, so a mail scanner opening it cannot spend it", () => {
    open("?t=41.abc");
    expect(m.claim).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Open my request" })
    ).toBeTruthy();
    expect(screen.getByText(/No password needed/)).toBeTruthy();
  });

  it("signs in with the link and opens the request's thread", async () => {
    const data = {
      user: { id: "user_1", role: "client" },
      token: "session",
      isNewUser: true,
      conversationId: 107,
    };
    m.claim.mockResolvedValue(data);
    open("?t=41.abc");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open my request" }));
    });
    expect(m.claim).toHaveBeenCalledWith({ token: "41.abc" });
    expect(sessionStorage.getItem("tattoi-return-to")).toBe("/chat/107");
    expect(m.finish).toHaveBeenCalledWith(data);
    // no second tap while it opens
    const button = screen.getByRole("button", {
      name: "Opening your request…",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("shows the one message for a used or expired link, and a way to sign in", async () => {
    m.claim.mockRejectedValue({ message: GONE });
    open("?t=41.abc");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open my request" }));
    });
    expect(screen.getByRole("alert").textContent).toBe(GONE);
    expect(m.finish).not.toHaveBeenCalled();
    expect(
      screen.getByRole("link", { name: "Sign in instead" }).getAttribute("href")
    ).toBe("/login");
  });

  it("says a link with no token is incomplete and sends nothing", () => {
    open("");
    expect(screen.getByRole("alert").textContent).toMatch(/incomplete/);
    expect(
      screen.queryByRole("button", { name: "Open my request" })
    ).toBeNull();
    expect(m.claim).not.toHaveBeenCalled();
  });
});
