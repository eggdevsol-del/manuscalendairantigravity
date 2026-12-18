import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  native: false,
  practice: null as null | { simulate: (action: string) => void },
  status: {} as any,
  refetch: vi.fn(),
  change: vi.fn(),
  checkout: vi.fn(),
  portal: vi.fn(),
}));
vi.mock("@/lib/platform", () => ({ isNativeApp: () => m.native }));
vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => m.practice,
}));
vi.mock("../../pages/SubscriptionCheckout", () => ({
  SubscriptionCheckoutSheet: () => null,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    billing: {
      subscriptionStatus: {
        useQuery: () => ({
          data: m.status,
          isLoading: false,
          error: null,
          refetch: m.refetch,
        }),
      },
      artistOffer: {
        useQuery: () => ({ data: { amountCents: 9900 }, isLoading: false }),
      },
      createArtistCheckoutSession: {
        useMutation: () => ({ mutate: m.checkout, isPending: false }),
      },
      createArtistPortalSession: {
        useMutation: () => ({ mutate: m.portal, isPending: false }),
      },
      changeArtistPlan: {
        useMutation: () => ({ mutateAsync: m.change, isPending: false }),
      },
    },
    payouts: {
      earningsBreakdown: {
        useQuery: () => ({ data: { grossCents: 300000 }, error: null }),
      },
    },
  },
}));

import { ToastHost, resetToasts } from "../Toast";
import { PlanCard } from "./PlanCard";

const PERIOD_END = "2027-01-01T00:00:00.000Z";
const pro = (o: object = {}) => ({
  tier: "pro",
  tierLabel: "Pro",
  renewalDate: PERIOD_END,
  cancelAtPeriodEnd: false,
  stripeSubscriptionId: "sub_1",
  ...o,
});
const mount = () =>
  render(
    <div className="tf-root">
      <ToastHost />
      <PlanCard />
    </div>
  );
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
};

beforeEach(() => {
  m.native = false;
  m.practice = null;
  m.status = pro();
  m.refetch.mockClear();
  m.change.mockReset();
  m.checkout.mockClear();
  m.portal.mockClear();
});
afterEach(() => resetToasts());

describe("Switching plan on the plan card", () => {
  it("switches Pro to Free at the end of the month, and Undo really keeps Pro", async () => {
    m.change.mockImplementation(async ({ to }: { to: string }) =>
      to === "free"
        ? { tier: "pro", endsAt: PERIOD_END, cancelAtPeriodEnd: true }
        : { tier: "pro", endsAt: PERIOD_END, cancelAtPeriodEnd: false }
    );
    mount();
    fireEvent.click(screen.getByRole("radio", { name: /^Free,/ }));
    expect(screen.getByText(/Nothing is refunded or charged/)).toBeTruthy();
    // the portal is no longer the way to switch
    expect(
      screen.queryByRole("button", { name: "Cancel renewal in billing" })
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Switch to Free" }));
    await settle();
    expect(m.change).toHaveBeenCalledTimes(1);
    expect(m.change).toHaveBeenCalledWith({ to: "free" });
    expect(m.refetch).toHaveBeenCalled();
    expect(screen.getByText(/Pro until .*1 Jan.*, then Free/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settle();
    expect(m.change).toHaveBeenLastCalledWith({ to: "pro" });
    expect(m.change).toHaveBeenCalledTimes(2);
    expect(m.checkout).not.toHaveBeenCalled();
  });

  it("offers Keep Pro while the renewal is cancelled", async () => {
    m.status = pro({ cancelAtPeriodEnd: true });
    m.change.mockResolvedValue({
      tier: "pro",
      endsAt: PERIOD_END,
      cancelAtPeriodEnd: false,
    });
    mount();
    expect(screen.getByText(/^Access ends/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep Pro" }));
    await settle();
    expect(m.change).toHaveBeenCalledWith({ to: "pro" });
    expect(screen.getByText("Pro renews as before")).toBeTruthy();
  });

  it("opens the paid checkout when Pro has no live subscription to resume", async () => {
    m.status = {
      tier: "free",
      tierLabel: "Free",
      renewalDate: null,
      cancelAtPeriodEnd: false,
      stripeSubscriptionId: "sub_old",
    };
    m.change.mockResolvedValue({ checkout: true });
    mount();
    fireEvent.click(screen.getByRole("radio", { name: /^Pro,/ }));
    fireEvent.click(screen.getByRole("button", { name: "Choose Pro" }));
    await settle();
    expect(m.change).toHaveBeenCalledWith({ to: "pro" });
    expect(m.checkout).toHaveBeenCalledWith({});
  });

  it("shows the server's words when it refuses", async () => {
    m.change.mockRejectedValue(
      new Error("Your studio plan includes Pro. Manage it from your studio.")
    );
    mount();
    fireEvent.click(screen.getByRole("radio", { name: /^Free,/ }));
    fireEvent.click(screen.getByRole("button", { name: "Switch to Free" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(
      /Manage it from your studio/
    );
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("only previews the switch in practice", async () => {
    const simulate = vi.fn();
    m.practice = { simulate };
    mount();
    fireEvent.click(screen.getByRole("radio", { name: /^Free,/ }));
    fireEvent.click(screen.getByRole("button", { name: "Switch to Free" }));
    await settle();
    expect(simulate).toHaveBeenCalledWith("Switch to Free preview");
    expect(m.change).not.toHaveBeenCalled();
  });

  it("offers no switch in the native app", () => {
    m.native = true;
    m.status = pro({ cancelAtPeriodEnd: true });
    mount();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(m.change).not.toHaveBeenCalled();
  });
});
