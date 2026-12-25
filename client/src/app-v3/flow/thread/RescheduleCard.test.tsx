import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  data: null as any,
  zone: null as string | null,
  resolved: [] as unknown[],
  error: null as { message: string } | null,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    artistSettings: {
      get: {
        useQuery: (_input: unknown, opts?: { enabled?: boolean }) => ({
          data:
            opts?.enabled === false || !m.zone
              ? undefined
              : { timeZone: m.zone },
          isLoading: false,
        }),
      },
    },
    reschedules: {
      get: {
        useQuery: () => ({
          data: m.data,
          isLoading: false,
          error: null,
          refetch: () => {},
        }),
      },
      resolve: {
        useMutation: () => ({
          isPending: false,
          error: m.error,
          mutate: (input: unknown) => m.resolved.push(input),
        }),
      },
    },
  },
}));
vi.mock("../../pages/Checkout", () => ({ BalanceCheckoutSheet: () => null }));

import { RescheduleCard } from "./Cards";

const ask = (over: Record<string, unknown> = {}) => ({
  id: 32,
  status: "pending",
  expiresAt: "2027-01-05T00:00:00.000Z",
  initiator: "client",
  isClient: false,
  canAnswer: true,
  canWithdraw: false,
  terms: {
    kind: "client_ask",
    oldStart: "2027-01-12 00:00:00",
    oldEnd: "2027-01-12 02:00:00",
    newStart: "2027-01-13T00:00:00.000Z",
    newEnd: "2027-01-13T02:00:00.000Z",
    timeZone: "Australia/Brisbane",
    sessionIndex: 2,
    oldEstimateCents: 80000,
    estimateCents: 80000,
    paidCents: 20000,
    remainingCents: 60000,
    removedDiscountCents: 0,
  },
  ...over,
});
const mount = () =>
  render(
    <div className="tf-root">
      <RescheduleCard id={32} onChange={() => {}} />
    </div>
  );

beforeEach(() => {
  m.resolved = [];
  m.error = null;
  m.zone = null;
});

describe("a client's ask to move", () => {
  it("lets the artist agree or decline, and names no money", () => {
    m.data = ask();
    mount();
    expect(screen.getByLabelText("Move request")).toBeTruthy();
    expect(screen.getByText("Waiting for your answer")).toBeTruthy();
    expect(screen.queryByText(/Revised sitting total/)).toBeNull();
    expect(screen.queryByText(/promotion/)).toBeNull();
    expect(
      screen.getByText(/price and payments stay as they are/)
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Withdraw/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Agree to move/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Decline the move/ }));
    expect(m.resolved).toEqual([
      { id: 32, action: "accept" },
      { id: 32, action: "decline" },
    ]);
  });

  it("is on the artist's saved clock for the artist, and the sitting's own for the client", () => {
    m.zone = "Australia/Sydney";
    m.data = ask();
    const view = mount();
    expect(screen.getByRole("button", { name: /^Agree/ })).toHaveAccessibleName(
      /13 Jan.*11:00/
    );
    view.unmount();
    m.data = ask({ isClient: true, canAnswer: false, canWithdraw: true });
    mount();
    expect(screen.getByLabelText("Your move request")).toHaveTextContent(
      /13 Jan.*10:00/
    );
    expect(screen.queryByText(/11:00/)).toBeNull();
  });

  it("gives the client only Withdraw on their own ask", () => {
    m.data = ask({ isClient: true, canAnswer: false, canWithdraw: true });
    mount();
    expect(screen.getByLabelText("Your move request")).toBeTruthy();
    expect(screen.getByText("Waiting for your artist’s answer")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Agree/ })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Withdraw my request" })
    );
    expect(m.resolved).toEqual([{ id: 32, action: "withdraw" }]);
  });

  it("shows a closed ask with no buttons", () => {
    m.data = ask({ status: "declined" });
    mount();
    expect(
      screen.getByText("Declined, the sitting stays as it is")
    ).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("shows the server's refusal", () => {
    m.data = ask();
    m.error = { message: "This time is no longer available." };
    mount();
    expect(screen.getByRole("alert").textContent).toBe(
      "This time is no longer available."
    );
  });
});

describe("an artist's proposal", () => {
  it("is unchanged: the revised terms, Agree and Decline for the client", () => {
    m.data = ask({
      initiator: "artist",
      isClient: true,
      canAnswer: true,
      canWithdraw: false,
      terms: {
        ...ask().terms,
        kind: "discount",
        offerName: "January flash",
        estimateCents: 100000,
        remainingCents: 80000,
        removedDiscountCents: 20000,
      },
    });
    mount();
    expect(screen.getByLabelText("Reschedule proposal")).toBeTruthy();
    expect(screen.getByText(/Revised sitting total/)).toBeTruthy();
    expect(
      screen.getByText(/discount on this sitting will be removed/)
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Agree to move/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Decline/ })).toBeTruthy();
  });
});
