import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ role: "client" }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { role: auth.role } }),
}));
vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => null,
}));
const idle = { isPending: false, isSuccess: false, error: null };
vi.mock("@/lib/trpc", () => ({
  trpc: {
    auth: {
      deleteAccount: { useMutation: () => ({ ...idle, mutate: vi.fn() }) },
      exportData: { useMutation: () => ({ ...idle, mutate: vi.fn() }) },
    },
  },
}));
import { AccountRemoval } from "./AccountControls";
import {
  DELETION_KEEPS,
  DELETION_REMOVES_BY_ROLE,
  DELETION_SETTLE_FIRST,
} from "./accountDeletionWords";

const words = () =>
  render(<AccountRemoval />).container.textContent!.replace(/\s+/g, " ");
beforeEach(() => {
  auth.role = "client";
});

describe("Your data and account", () => {
  it("lists what is kept and what to settle, as the policy does", () => {
    const text = words();
    for (const line of [...DELETION_KEEPS, ...DELETION_SETTLE_FIRST])
      expect(text).toContain(line);
    // no law has been found that requires every one of these to be kept
    expect(text).not.toMatch(/law requires/);
  });
  it.each([
    ["client", undefined],
    ["artist", 0],
    ["merchant", 1],
  ] as const)("tells a %s only what applies to them", (role, index) => {
    auth.role = role;
    const text = words();
    DELETION_REMOVES_BY_ROLE.forEach((line, i) =>
      expect(text.includes(line)).toBe(i === index)
    );
  });
  it("says what the download leaves out, and where to ask for it", () => {
    render(<AccountRemoval />);
    expect(
      screen.getByText(/aftercare check-ins\. Your password/)
    ).toHaveTextContent(/For forms, payments, requests, orders/);
    expect(
      screen.getAllByRole("link", { name: "privacy@tattoi.app" })[0]
    ).toHaveAttribute("href", "mailto:privacy@tattoi.app");
  });
});
