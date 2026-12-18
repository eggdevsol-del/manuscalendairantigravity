import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// An artist's last-minute slot offers come back from waitlist.list as one row per group ("12 people").
// They are a posted time, shown on the calendar, so the artist's waitlist lists only people who joined.
const m = vi.hoisted(() => ({
  role: "artist",
  rows: [] as unknown[],
  mutation: () => ({ mutate: () => {}, isPending: false, error: null }),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "u", role: m.role } }),
}));
vi.mock("wouter", async original => ({
  ...(await original<typeof import("wouter")>()),
  useSearch: () => "",
  useLocation: () => ["/waitlist", () => {}],
}));
vi.mock("./Checkout", () => ({ SessionPlanCheckoutSheet: () => null }));
vi.mock("../components/OutsideHoursConfirm", () => ({
  OutsideHoursConfirm: () => null,
  useOutsideHours: () => ({ refuse: () => false }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ waitlist: { list: { invalidate: vi.fn() } } }),
    useContext: () => ({ waitlist: { list: { invalidate: vi.fn() } } }),
    artistSettings: { get: { useQuery: () => ({ data: undefined }) } },
    waitlist: {
      list: {
        useQuery: () => ({
          data: m.rows,
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        }),
      },
      offer: { useMutation: m.mutation },
      accept: { useMutation: m.mutation },
      leave: { useMutation: m.mutation },
    },
  },
}));

import Waitlist from "./Waitlist";

const row = (over: Record<string, unknown>) => ({
  id: 1,
  conversationId: 11,
  note: "",
  status: "waiting",
  startsAt: null,
  durationMinutes: null,
  estimateCents: null,
  depositCents: null,
  expiresAt: null,
  sessionPlanId: null,
  planStatus: null,
  createdAt: "2099-01-01T00:00:00.000Z",
  serviceName: null,
  durationHint: null,
  source: "waitlist",
  listEstimateCents: null,
  movedAppointmentId: null,
  name: "Ana Lee",
  avatar: null,
  expired: false,
  ...over,
});

beforeEach(() => {
  m.role = "artist";
  m.rows = [
    row({ id: 1, name: "Ana Lee" }),
    row({
      id: 2,
      name: "12 people",
      status: "offered",
      source: "slot_offer",
      startsAt: "2099-01-02 00:00:00",
      expiresAt: "2099-01-01 12:00:00",
    }),
  ];
});

describe("the artist's waitlist and last-minute slot offers", () => {
  it("lists the people who joined, never a slot offer group", () => {
    render(<Waitlist />);
    expect(screen.getByRole("heading", { name: "Ana Lee" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "12 people" })).toBeNull();
    expect(
      screen.getByRole("img", { name: "1 ready to come in sooner" })
    ).toBeTruthy();
  });

  it("says no one has joined when the only rows are slot offers", () => {
    m.rows = (m.rows as { source: string }[]).filter(
      r => r.source === "slot_offer"
    );
    render(<Waitlist />);
    expect(screen.getByText(/No clients have joined yet/)).toBeTruthy();
  });
});
