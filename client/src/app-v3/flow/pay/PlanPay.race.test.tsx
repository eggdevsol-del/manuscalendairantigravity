import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  plan: null as any,
  accept: vi.fn(),
}));
vi.mock("@/lib/trpc", () => {
  const query = (read: () => unknown) => ({
    useQuery: () => ({
      data: read(),
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: async () => ({}),
    }),
  });
  return {
    trpc: {
      useUtils: () => ({}),
      sessionPlans: {
        getById: query(() => m.plan),
        offerOptions: query(() => null),
        accept: {
          useMutation: () => ({ isPending: false, mutateAsync: m.accept }),
        },
        decline: {
          useMutation: () => ({ isPending: false, mutateAsync: vi.fn() }),
        },
      },
    },
  };
});
vi.mock("./OfferPick", () => ({ PlanOffers: () => null }));

import { PlanPay } from "./PlanPay";
import { SOMEONE_PAYING_TEXT } from "./payWords";

const pending = () => ({
  id: 5,
  status: "pending",
  clientId: "client-sam",
  artistId: "artist-kai",
  projectName: "Koi sleeve",
  totalEstimateCents: 80000,
  depositTotalCents: 20000,
  platformFeeCents: 680,
  requiresDeposit: true,
  paymentState: null,
  depositRecorded: false,
  offerSummary: null,
  expiresAt: null,
  message: { metadata: "{}" },
  items: [
    {
      id: 1,
      sessionIndex: 1,
      appointmentId: null,
      startsAt: "2099-10-01 01:00:00",
      durationMinutes: 180,
      estimateCents: 80000,
      depositCents: 20000,
    },
  ],
  artist: { name: "Kai Nakamura" },
});

function show() {
  render(
    <Router hook={memoryLocation({ path: "/pay" }).hook}>
      <div className="tf-root">
        <PlanPay sessionPlanId={5} conversationId={102} onClose={() => {}} />
      </div>
    </Router>
  );
}

beforeEach(() => {
  m.plan = pending();
  m.accept.mockReset();
});

describe("paying for a time someone else is paying for", () => {
  it("says someone else is paying, that nothing was charged, and offers a message", async () => {
    m.accept.mockRejectedValue({
      message:
        "Someone else is paying for this time right now. Ask your artist for another time.",
      data: { code: "CONFLICT" },
    });
    show();
    const slide = screen.getByRole("button", {
      name: /Slide to pay A\$206\.80/,
    });
    await act(async () => {
      fireEvent.keyDown(slide, { key: "Enter" });
    });
    expect(m.accept).toHaveBeenCalledWith({ sessionPlanId: 5 });
    expect(await screen.findByText(SOMEONE_PAYING_TEXT)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Message Kai" })).toHaveAttribute(
      "href",
      "/chat/102"
    );
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
  });
});

describe("a quote closed by another client's deposit", () => {
  it("says the deposit is on its way back when the time was taken first", () => {
    m.plan = {
      ...pending(),
      status: "refunded",
      requiresDeposit: false,
      message: {
        metadata: JSON.stringify({
          status: "refunded",
          refundReason: "slot_taken",
        }),
      },
    };
    show();
    expect(
      screen.getByRole("heading", { name: "Your deposit is on its way back" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /This time was taken just before your payment, so nothing was booked/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText("This booking was refunded")).toBeNull();
    expect(screen.queryByRole("button", { name: /Slide to pay/ })).toBeNull();
  });

  it("says so when the quote closed while they paid", () => {
    m.plan = {
      ...pending(),
      status: "refunded",
      requiresDeposit: false,
      message: {
        metadata: JSON.stringify({
          status: "refunded",
          refundReason: "plan_closed",
        }),
      },
    };
    show();
    expect(
      screen.getByText(/This quote was closed just before your payment/)
    ).toBeInTheDocument();
  });

  it("says Booked by someone else, with nothing charged, for a quote another deposit closed", () => {
    m.plan = {
      ...pending(),
      status: "withdrawn",
      requiresDeposit: false,
      message: { metadata: JSON.stringify({ status: "taken" }) },
    };
    show();
    expect(
      screen.getByRole("heading", {
        name: "This time was booked by someone else",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText("Nothing was charged. Message Kai about another time.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/took this quote back/)).toBeNull();
  });

  it("keeps the artist's own withdrawal as it was", () => {
    m.plan = { ...pending(), status: "withdrawn", requiresDeposit: false };
    show();
    expect(
      screen.getByRole("heading", { name: "Kai took this quote back" })
    ).toBeInTheDocument();
  });
});
