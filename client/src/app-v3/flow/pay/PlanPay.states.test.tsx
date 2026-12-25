import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  plan: null as any,
  accept: vi.fn(),
  refetch: vi.fn(async () => ({})),
}));
vi.mock("@/lib/trpc", () => {
  const query = (read: () => unknown, refetch?: () => Promise<unknown>) => ({
    useQuery: () => ({
      data: read(),
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: refetch ?? (async () => ({})),
    }),
  });
  return {
    trpc: {
      useUtils: () => ({}),
      sessionPlans: {
        getById: query(
          () => m.plan,
          () => m.refetch()
        ),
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
// The Forms sheet stands in for the real one: it shows which sitting it opened on and can sign.
vi.mock("../client/FormsSheet", () => ({
  FormsSheet: (props: {
    open: boolean;
    appointmentId: number | null;
    onSigned?: () => void;
    onClose: () => void;
  }) =>
    props.open ? (
      <div role="dialog" aria-label="Forms">
        <span>Forms for sitting {props.appointmentId}</span>
        <button type="button" onClick={() => props.onSigned?.()}>
          Sign
        </button>
      </div>
    ) : null,
}));

import { PlanPay } from "./PlanPay";

const LAPSED_SERVER_MESSAGE =
  "This quote has lapsed. Ask your artist to send it again.";
const CARD_CHECK_SERVER_MESSAGE =
  "Your bank is still checking this payment. Finish the card check if it is open, then check Bookings for confirmation; do not pay again.";
const inHours = (h: number) => new Date(Date.now() + h * 3600000).toISOString();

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
  expiresAt: null as string | null,
  lapsed: false,
  unsignedFormCount: 0,
  unsignedFormAppointmentId: null as number | null,
  message: { metadata: "{}" },
  items: [
    {
      id: 1,
      sessionIndex: 1,
      appointmentId: null as number | null,
      startsAt: "2099-10-01 01:00:00",
      durationMinutes: 180,
      estimateCents: 40000,
      depositCents: 10000,
    },
    {
      id: 2,
      sessionIndex: 2,
      appointmentId: null as number | null,
      startsAt: "2099-11-01 01:00:00",
      durationMinutes: 180,
      estimateCents: 40000,
      depositCents: 10000,
    },
  ],
  artist: { name: "Kai Nakamura" },
});

const paid = (over: Record<string, unknown> = {}) => {
  const plan = pending();
  return {
    ...plan,
    status: "accepted",
    requiresDeposit: false,
    depositRecorded: true,
    items: [
      { ...plan.items[0], appointmentId: 101 },
      { ...plan.items[1], appointmentId: 102 },
    ],
    ...over,
  };
};

function show() {
  render(
    <Router hook={memoryLocation({ path: "/pay" }).hook}>
      <div className="tf-root">
        <PlanPay sessionPlanId={5} conversationId={102} onClose={() => {}} />
      </div>
    </Router>
  );
}

/** The Next cards' titles, in the order they are drawn. */
const nextTitles = () =>
  Array.from(document.querySelectorAll(".tf-pay-next-title")).map(
    node => node.textContent
  );

async function slideToPay() {
  const slide = screen.getByRole("button", { name: /Slide to pay/ });
  await act(async () => {
    fireEvent.keyDown(slide, { key: "Enter" });
  });
}

beforeEach(() => {
  m.plan = pending();
  m.accept.mockReset();
  m.refetch.mockClear();
});

describe("a paid quote with forms still to sign", () => {
  it("leads with Sign your forms, opens the Forms sheet on that sitting, and reads the quote again once signed", async () => {
    m.plan = paid({ unsignedFormCount: 2, unsignedFormAppointmentId: 102 });
    show();
    expect(nextTitles()).toEqual(["Sign your forms", "Your booking"]);
    const sign = screen.getByRole("button", {
      name: "Next: Sign your forms. 2 forms for Kai, before your sitting",
    });
    expect(screen.queryByRole("dialog", { name: "Forms" })).toBeNull();
    fireEvent.click(sign);
    const sheet = screen.getByRole("dialog", { name: "Forms" });
    expect(
      within(sheet).getByText("Forms for sitting 102")
    ).toBeInTheDocument();
    const before = m.refetch.mock.calls.length;
    fireEvent.click(within(sheet).getByRole("button", { name: "Sign" }));
    expect(m.refetch.mock.calls.length).toBe(before + 1);
  });

  it("says One form when one is left", () => {
    m.plan = paid({ unsignedFormCount: 1, unsignedFormAppointmentId: 101 });
    show();
    expect(
      screen.getByRole("button", {
        name: "Next: Sign your forms. One form for Kai, before your sitting",
      })
    ).toBeInTheDocument();
  });

  it("shows only Your booking when every form is signed", () => {
    m.plan = paid({ unsignedFormCount: 0, unsignedFormAppointmentId: null });
    show();
    expect(nextTitles()).toEqual(["Your booking"]);
    expect(screen.queryByText("Sign your forms")).toBeNull();
  });
});

describe("a quote whose hold ran out", () => {
  it("closes as lapsed when the server says so, though this device's clock still has time", () => {
    m.plan = { ...pending(), expiresAt: inHours(5), lapsed: true };
    show();
    expect(
      screen.getByRole("heading", { name: "This quote has lapsed" })
    ).toBeInTheDocument();
    expect(screen.getByText(/Ask Kai for new dates\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Slide to pay/ })).toBeNull();
  });

  it("closes as lapsed when accept is refused as lapsed", async () => {
    m.plan = { ...pending(), expiresAt: inHours(5) };
    m.accept.mockRejectedValue({
      message: LAPSED_SERVER_MESSAGE,
      data: { code: "CONFLICT" },
    });
    show();
    await slideToPay();
    expect(m.accept).toHaveBeenCalledWith({ sessionPlanId: 5 });
    expect(
      await screen.findByRole("heading", { name: "This quote has lapsed" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Nothing was charged\. Ask Kai for new dates\./)
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Slide to pay/ })).toBeNull();
  });

  it("tells a client still in their card check not to pay again, never that it lapsed", async () => {
    m.plan = { ...pending(), expiresAt: inHours(5) };
    m.accept.mockRejectedValue({
      message: CARD_CHECK_SERVER_MESSAGE,
      data: { code: "CONFLICT" },
    });
    show();
    await slideToPay();
    expect(
      await screen.findByText(CARD_CHECK_SERVER_MESSAGE)
    ).toBeInTheDocument();
    expect(screen.queryByText("This quote has lapsed")).toBeNull();
    expect(screen.queryByText(/Nothing was charged/)).toBeNull();
  });
});

describe("the cancellation policy on a quote's deposit", () => {
  const box = () => screen.getByRole("region", { name: "Cancellation policy" });

  it("shows the standard policy, the consumer law line and the Terms before paying", () => {
    show();
    expect(box()).toHaveTextContent("Deposits are non-refundable.");
    expect(box()).toHaveTextContent(
      "Your rights under consumer law still apply."
    );
    expect(
      within(box()).getByRole("link", { name: "Read the Terms" })
    ).toHaveAttribute("href", "/terms");
    expect(document.body).not.toHaveTextContent(/booking terms/i);
  });

  it("shows the artist's own words as plain text and sends them back with the payment", async () => {
    const text = "<b>A week's notice</b>, please.";
    m.plan = { ...pending(), cancellationPolicy: { text, custom: true } };
    m.accept.mockResolvedValue({ clientSecret: null, totalCents: 0 });
    show();
    expect(within(box()).getByText(text)).toBeInTheDocument();
    expect(box()).toHaveTextContent(
      "Your rights under consumer law still apply."
    );
    expect(box()).not.toHaveTextContent("non-refundable");
    await slideToPay();
    expect(m.accept).toHaveBeenCalledWith({
      sessionPlanId: 5,
      policyShown: text,
    });
  });

  it("asks the client to read it again when it changed, and opens no card form", async () => {
    m.accept.mockRejectedValue({
      message:
        "The cancellation policy has just changed. Read it again before you pay. Nothing was charged.",
      data: { code: "CONFLICT" },
    });
    show();
    await slideToPay();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The cancellation policy has just changed."
    );
    expect(m.refetch).toHaveBeenCalled();
  });
});
