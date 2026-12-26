import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "me", name: "Sam Rivers" } }),
}));
vi.mock("@/lib/trpc", () => {
  const q = (key: string) => ({
    useQuery: (input?: { tab?: string }) => ({
      data: m.data[input?.tab ? `${key}:${input.tab}` : key],
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    }),
  });
  return {
    trpc: {
      appointments: { getClientBookings: q("bookings") },
      sessionPlans: { getByClient: q("plans") },
      waitlist: {
        list: q("waitlist"),
        join: { useMutation: () => ({ mutate: vi.fn() }) },
        leave: { useMutation: () => ({ mutate: vi.fn() }) },
        accept: { useMutation: () => ({ mutate: vi.fn() }) },
      },
      clientProfile: { getConsentForms: q("consent") },
      artistSettings: { getPublicByArtistId: q("settings") },
      forms: { getPendingForms: q("pending") },
      conversations: { list: q("conversations") },
      offers: { list: q("offers") },
      aftercare: { getForBooking: q("aftercare") },
      feed: { getDiscoverFeed: q("feed") },
      merchantAuth: { getMerchantProfile: q("profile") },
      storefront: { getOrders: q("orders"), getProducts: q("products") },
    },
  };
});
// jsdom has no ResizeObserver; the groups only use it to measure themselves.
globalThis.ResizeObserver ||= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
// this device already gets notifications, so the home page has nothing to offer
vi.mock("@/hooks/useWebPush", () => ({
  useWebPush: () => ({ status: "granted", checked: true, subscription: {} }),
}));
import ClientHome from "./ClientHome";
import SupplierHome from "./SupplierHome";

const at = (d: number, h: number) => new Date(2026, 10, d, h).toISOString();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 4, 9));
});
afterEach(() => vi.useRealTimers());

describe("client landing", () => {
  it("puts one booking in focus, with its figure, rings and next step, and lists the others", () => {
    m.data = {
      "bookings:upcoming": {
        appointments: [
          {
            id: 5, sessionPlanId: 9, conversationId: 2, startsAt: at(7, 10), endsAt: at(7, 16), timeZone: "Australia/Brisbane",
            status: "confirmed", projectName: "Botanical sleeve", sessionIndex: 2, sessionTotal: 3, serviceName: null,
            studioName: "Vale Studio", artist: { id: "rory", name: "Rory Vale" }, pendingFormCount: 1,
            amountPaidCents: 30000, estimateCents: 150000, balanceDueCents: 120000, paymentRequest: null, completedAt: null,
          },
        ],
        pendingRequests: [{ id: 1, artistName: "Mia Chen", description: "A small moth", status: "new", conversationId: 8 }],
        pendingConsults: [],
      },
      "bookings:past": {
        appointments: [
          {
            id: 4, sessionPlanId: null, status: "completed", startsAt: at(1, 10), endsAt: at(1, 15), completedAt: at(1, 15),
            timeZone: "Australia/Brisbane", projectName: "Dagger", sessionIndex: 1, sessionTotal: 1, serviceName: null,
            studioName: null, artist: { id: "lee", name: "Lee Hart" }, conversationId: 3, pendingFormCount: 0,
            amountPaidCents: 40000, estimateCents: 40000, balanceDueCents: 0, paymentRequest: null,
          },
        ],
      },
      plans: [],
      waitlist: [],
      consent: [],
      conversations: [{ id: 2, otherUser: { name: "Rory Vale", publicSlug: "rory" }, unreadCount: 2, lastMessage: { content: "See you Saturday!", messageType: "text" } }],
    };
    render(<ClientHome />);
    // the soonest sitting is in focus: its figure, the booking steps and the forms it needs
    expect(screen.getByText("3 days")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Where your booking is up to" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Sign your forms" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Forms, 1 to sign" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Rory Vale, open their page" }).getAttribute("href")).toBe("/rory");
    expect(screen.getByRole("link", { name: "Messages, 2 new" }).getAttribute("href")).toBe("/conversations");
    // the other bookings wait in a quiet list
    const others = screen.getByRole("region", { name: "Your other bookings" });
    expect(within(others).getByText("Dagger")).toBeTruthy();
    expect(within(others).getByText("Mia Chen · Request sent")).toBeTruthy();
    // nothing is orphaned: every other client page is a tap away
    for (const href of ["/bookings", "/bookings#vouchers", "/purchases", "/waitlist", "/discover", "/settings"])
      expect(document.querySelector(`a[href="${href}"]`)).toBeTruthy();
  });
});

describe("supplier landing", () => {
  it("counts orders to pack, low stock and recent sales, and lays out the belt", () => {
    m.data = {
      profile: { businessName: "Black Lantern Supply", status: "draft", lowStockThreshold: 5, country: "AU" },
      orders: [
        { id: 11, status: "paid", totalAmountCents: 25000, currency: "AUD", buyerName: "Rory Vale", createdAt: at(3, 10), items: [{ quantity: 2 }, { quantity: 1 }] },
        { id: 10, status: "fulfilled", totalAmountCents: 9000, currency: "AUD", buyerName: "Mia Chen", createdAt: at(1, 10), items: [] },
      ],
      products: [
        { id: 1, title: "Round liners", inventoryCount: 2, variants: [] },
        { id: 2, title: "Gloves", inventoryCount: 80, variants: [] },
      ],
      conversations: [],
    };
    render(<SupplierHome />);
    expect(screen.getByText("Black Lantern Supply")).toBeTruthy();
    expect(screen.getByText("to pack").previousElementSibling?.textContent).toBe("1");
    expect(screen.getByText("$340")).toBeTruthy();
    expect(screen.getByText("Rory Vale · 3 items")).toBeTruthy();
    const belt = screen.getByLabelText("Orders by stage");
    expect(within(belt).getByText("To pack · 1")).toBeTruthy();
    expect(within(belt).getByText("On the way · 1")).toBeTruthy();
    expect(screen.getByText("Round liners")).toBeTruthy();
    expect(screen.getByText("Not published yet")).toBeTruthy();
    // Rings measure against the store's data: 1 of the month's 2 orders to pack, 1 of 2 products low,
    // and sales against nothing in the 30 days before.
    const ring = (caption: string) => {
      const fg = screen.getByText(caption).parentElement?.querySelector(".fg");
      const [part, whole] = (fg?.getAttribute("stroke-dasharray") || "0 1").split(" ").map(Number);
      return Math.round((part / whole) * 100) / 100;
    };
    expect(ring("to pack")).toBe(0.5);
    expect(ring("running low")).toBe(0.5);
    expect(ring("sold, 30 days")).toBe(1);
  });
});
