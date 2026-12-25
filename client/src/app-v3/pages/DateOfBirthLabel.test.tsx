import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  user: { id: "u1", name: "Jo", role: "client", birthday: null },
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: m.user,
    loading: false,
    isAuthenticated: true,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/lib/google-auth", () => ({ useGoogleAuthReady: () => false }));
vi.mock("@/components/auth/GoogleLoginButton", () => ({
  GoogleLoginButton: () => null,
}));
vi.mock("@/lib/trpc", () => {
  const node = (): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        if (key === "useQuery")
          return () => ({ data: undefined, isLoading: false });
        if (key === "useMutation")
          return () => ({
            mutate: vi.fn(),
            mutateAsync: vi.fn(),
            isPending: false,
            error: null,
          });
        if (key === "useUtils") return () => node();
        if (key === "then") return undefined;
        return node();
      },
    });
  return { trpc: node() };
});

import { CompleteProfile } from "./Identity";
import { AccountEditor } from "./SettingsEditors";

beforeEach(() => {
  sessionStorage.clear();
  m.user = { id: "u1", name: "Jo", role: "client", birthday: null };
});

describe("the date of birth on a profile", () => {
  for (const [name, Form] of [
    ["sign-up details", CompleteProfile],
    ["account settings", AccountEditor],
  ] as const) {
    it(`tells a client why it is needed in ${name}`, () => {
      render(<Form />);
      expect(
        screen.getByLabelText("Date of birth (needed to request a tattoo)")
      ).toHaveAttribute("type", "date");
    });
    it(`stays optional for an artist in ${name}`, () => {
      m.user = { ...m.user, role: "artist" };
      render(<Form />);
      expect(
        screen.getByLabelText("Date of birth (optional)")
      ).toBeInTheDocument();
    });
  }
});
