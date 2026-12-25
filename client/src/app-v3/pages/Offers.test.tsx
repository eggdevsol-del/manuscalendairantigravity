import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  save: vi.fn(async (_: any) => ({ id: 4 })),
  enabled: true,
  settings: undefined as any,
}));
vi.mock("@/lib/trpc", () => {
  const mutation = { useMutation: () => ({ mutate: vi.fn() }) };
  return {
    trpc: {
      useUtils: () => ({ offers: { list: { invalidate: vi.fn() } } }),
      artistSettings: {
        get: {
          useQuery: () => ({
            data: m.settings,
            isLoading: !m.settings,
            refetch: vi.fn(),
          }),
        },
      },
      offers: {
        list: {
          useQuery: () => ({
            data: {
              enabled: m.enabled,
              campaigns: [],
              offers: [],
              incoming: [],
            },
            refetch: vi.fn(),
          }),
        },
        archive: mutation,
        save: { useMutation: () => ({ mutateAsync: m.save, mutate: vi.fn() }) },
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist", name: "Kai" } }),
}));
vi.mock("../components/Offers", async importOriginal => ({
  ...(await importOriginal<typeof import("../components/Offers")>()),
  PromotionsManager: () => null,
  OfferAudience: () => <p>Choose who gets it</p>,
}));
import Offers from "./Offers";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 2 pm on 3 January in Sydney
  vi.setSystemTime("2027-01-03T03:00:00.000Z");
  m.save.mockClear();
  m.enabled = true;
  m.settings = { userId: "artist", timeZone: "Australia/Sydney" };
});
afterEach(() => vi.useRealTimers());

it("shows the client's own card and saves the end of the last day it names", async () => {
  render(<Offers />);
  const card = within(screen.getByRole("figure"));
  // thirty days on, to the end of that day on the artist's calendar
  expect(card.getByText(/booked by 2 Feb/)).toBeInTheDocument();
  expect(card.getByText(/Confirm by Tue 2 Feb, 11:59 pm/)).toBeInTheDocument();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Create/ }));
  });
  expect(m.save.mock.calls[0][0].rules.expiresAt).toBe(
    "2027-02-02T12:59:59.000Z"
  );
});

it("creates nothing until the artist's zone is known", () => {
  m.settings = undefined;
  render(<Offers />);
  expect(screen.getByRole("button", { name: /^Create/ })).toBeDisabled();
});

it("says plainly that offers are not available, with nothing about servers", () => {
  m.enabled = false;
  const { container } = render(<Offers />);
  expect(
    screen.getByText("Offers are not available right now.")
  ).toBeInTheDocument();
  expect(container.textContent).not.toMatch(/server|switched/i);
});
