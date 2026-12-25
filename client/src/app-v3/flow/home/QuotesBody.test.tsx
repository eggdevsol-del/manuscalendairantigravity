import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("../quote", () => ({ openQuote: m.open }));
vi.mock("@/lib/trpc", () => ({ trpc: { useUtils: () => ({}) } }));
vi.mock("../sitting/RemindForms", () => ({ RemindForms: () => null }));
import { NeedsBody, QuotesBody } from "./HomeGroups";
import { quoteCards } from "./homeData";

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const NOW = Date.now();
const H = 3600000;
const iso = (t: number) => new Date(t).toISOString();
const row = (planId: number, over: Record<string, unknown> = {}) => ({
  planId,
  conversationId: 40 + planId,
  clientId: `c${planId}`,
  clientName: "Mia Rowe",
  sessionIndex: 1,
  startsAt: iso(NOW + 10 * 24 * H),
  durationMinutes: 180,
  createdAt: iso(NOW - 10 * H),
  expiresAt: null,
  nudgedAt: null,
  status: "pending",
  requoted: false,
  ...over,
});

const mount = (ui: React.ReactNode) =>
  render(
    <Router hook={memoryLocation({ path: "/home" }).hook}>
      <div className="tf-root">{ui}</div>
    </Router>
  );

beforeEach(() => m.open.mockReset());

describe("quote postcards", () => {
  it("offers Send again for a lapsed quote, opening the Quote sheet on that conversation", () => {
    mount(
      <QuotesBody
        quotes={quoteCards([row(5, { status: "lapsed" })], NOW, ZONE)}
      />
    );
    expect(screen.getByText("Mia’s quote lapsed")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Send Mia a new quote" })
    );
    expect(m.open).toHaveBeenCalledWith({ conversationId: 45, clientId: "c5" });
  });

  it("opens the thread of a quote that is still waiting", () => {
    mount(
      <QuotesBody
        quotes={quoteCards(
          [row(2, { expiresAt: iso(NOW + 38 * H) })],
          NOW,
          ZONE
        )}
      />
    );
    expect(screen.getByText("Mia’s dates are held")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open: Mia’s dates are held" })
    ).toHaveAttribute("href", "/chat/42");
  });

  it("says so calmly when nothing is waiting", () => {
    mount(<QuotesBody quotes={[]} />);
    expect(
      screen.getByText("No quotes are waiting for a deposit.")
    ).toBeInTheDocument();
  });

  it("lists only the pressing quotes in Needs you, and only when given them", () => {
    const quotes = quoteCards(
      [
        row(1),
        row(3, { createdAt: iso(NOW - 30 * H), expiresAt: iso(NOW + 18 * H) }),
        row(5, { status: "lapsed" }),
      ],
      NOW,
      ZONE
    );
    const { unmount } = mount(<NeedsBody needs={[]} quotes={quotes} />);
    expect(screen.getByText("Mia’s quote lapsed")).toBeInTheDocument();
    expect(screen.getByText(/^Mia’s hold ends /)).toBeInTheDocument();
    expect(screen.queryByText("Mia has not paid the deposit yet")).toBeNull();
    expect(screen.queryByText(/Nothing needs you/)).toBeNull();
    unmount();
    mount(<NeedsBody needs={[]} />);
    expect(screen.getByText(/Nothing needs you/)).toBeInTheDocument();
  });
});
