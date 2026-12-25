import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";

type History = inferRouterOutputs<AppRouter>["payouts"]["payoutHistory"];
type Entry = History["entries"][number];

const m = vi.hoisted(() => ({
  settings: {} as { data?: { timeZone: string }; isLoading: boolean },
  history: null as unknown,
}));
vi.mock("../flow/sitting", () => ({ openSitting: vi.fn() }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist-1", role: "artist" } }),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return () =>
            name === "artistSettings.get"
              ? m.settings
              : name === "payouts.payoutHistory"
                ? { data: m.history, isLoading: false, error: null }
                : { data: undefined, isLoading: false, error: null };
        if (key === "useMutation")
          return () => ({ mutateAsync: vi.fn(), isPending: false });
        if (key === "useUtils") return () => node([]);
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});

import PayoutHistory from "./PayoutHistory";

/** A row as payouts.ledgerEntryView sends it. */
const entry = (over: Partial<Entry>): Entry => ({
  id: 1,
  type: "deposit",
  amountCents: 15000,
  platformFeeCents: 510,
  artistFeeCents: 0,
  netCents: 15000,
  payoutStatus: "paid",
  paymentMethod: "card",
  createdAt: "2026-12-10 02:00:00",
  stripePaymentId: "pi_1",
  clientName: "Mara Lind",
  isSupplyPurchase: false,
  bookingId: 41,
  bookingIds: [41],
  sittingRefunds: [],
  clientId: "c1",
  tier: "pro",
  metadata: null,
  originalLedgerId: null,
  dispute: null,
  stripePayoutId: "po_1",
  payoutArrivalDate: "2026-12-28T00:00:00.000Z",
  payoutPaidAt: null,
  ...over,
});
const unlinked = { stripePayoutId: null, payoutArrivalDate: null };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 20));
  m.settings = { data: { timeZone: "America/Los_Angeles" }, isLoading: false };
  m.history = {
    connected: true,
    payouts: [
      {
        id: "po_1",
        amountCents: 15000,
        currency: "aud",
        status: "in_transit",
        arrivalDate: "2026-12-28T00:00:00.000Z",
        createdAt: "2026-12-20T00:00:00.000Z",
        method: "bank_account",
        description: "STRIPE PAYOUT",
        bankLast4: "1234",
      },
    ],
    entries: [
      entry({
        id: 3,
        type: "dispute",
        amountCents: -15000,
        netCents: 0,
        platformFeeCents: 0,
        createdAt: "2026-12-18 02:00:00",
        originalLedgerId: 1,
        dispute: { state: "held", cents: 15000, disputedCents: 15510 },
        ...unlinked,
      }),
      entry({
        id: 2,
        type: "refund",
        amountCents: -5000,
        netCents: -5000,
        platformFeeCents: 0,
        createdAt: "2026-12-15 02:00:00",
        originalLedgerId: 1,
        ...unlinked,
      }),
      entry({}),
    ],
    hasMore: false,
    entriesNextCursor: null,
  };
});
afterEach(() => vi.useRealTimers());

describe("Payment history", () => {
  it("gives a transfer Stripe's bank day, and a payment its day, on the artist's clock", () => {
    render(<PayoutHistory />);
    // read as an instant this would be Sun 27 Dec in Los Angeles
    expect(screen.getByText("Mon 28 Dec")).toBeInTheDocument();
    expect(screen.queryByText("Sun 27 Dec")).toBeNull();
    // 2 am UTC on the 10th is still the 9th there
    expect(screen.getByText("Wed 9 Dec")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Lands Mon 28 Dec/ })
    ).toBeInTheDocument();
  });

  it.each([
    ["dispute", 0],
    ["refund", 1],
  ])("opens the payment a %s is about", (_kind, index) => {
    render(<PayoutHistory />);
    fireEvent.click(
      screen.getAllByRole("button", { name: /^Mara Lind/ })[index]
    );
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).queryByLabelText("Payout to your bank")).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: /payment/i }));
    // the first payment, with the payout it went out in
    expect(
      within(screen.getByRole("dialog")).getByLabelText("Payout to your bank")
    ).toHaveTextContent("Lands Mon 28 Dec");
  });

  it("waits for the saved zone before saying any day", () => {
    m.settings = { isLoading: true };
    render(<PayoutHistory />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading your payments"
    );
    expect(screen.queryByText("Mon 28 Dec")).toBeNull();
  });
});
