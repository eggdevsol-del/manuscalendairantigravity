import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

const m = vi.hoisted(() => ({
  settings: {} as { data?: { timeZone: string }; isLoading: boolean },
  asked: [] as { input: unknown; enabled?: boolean }[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist", role: "artist" } }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    artistSettings: { get: { useQuery: () => m.settings } },
    payouts: {
      earningsBreakdown: {
        useQuery: (input: any, options?: { enabled?: boolean }) => {
          m.asked.push({ input, enabled: options?.enabled });
          return {
            data:
              options?.enabled === false
                ? undefined
                : { netCents: 58800, daily: [], timeZone: input.timeZone },
            // a query that is not enabled is not loading either
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          };
        },
      },
    },
  },
}));
vi.mock("../components/EarningsChart", () => ({
  EarningsChart: ({ timeZone }: { timeZone: string }) => (
    <p>Days in {timeZone}</p>
  ),
}));
vi.mock("../flow/money/MoneyScreen", () => ({ MoneyScreen: () => null }));
import { UIDebugProvider } from "@/_core/contexts/UIDebugContext";
import Business from "./Business";

const mount = () =>
  render(
    <UIDebugProvider>
      <Router hook={memoryLocation({ path: "/business" }).hook}>
        <Business />
      </Router>
    </UIDebugProvider>
  );
beforeEach(() => {
  m.asked = [];
});

it("reads the last 30 days on the artist's saved clock, not the device's", () => {
  m.settings = { data: { timeZone: "Pacific/Auckland" }, isLoading: false };
  mount();
  expect(m.asked.at(-1)).toEqual({
    input: { period: "30d", timeZone: "Pacific/Auckland" },
    enabled: true,
  });
  expect(screen.getByText("A$588.00")).toBeTruthy();
  expect(screen.getByText("Days in Pacific/Auckland")).toBeTruthy();
});

it("asks for no earnings until that clock is known", () => {
  m.settings = { data: undefined, isLoading: true };
  mount();
  expect(m.asked.every(a => a.enabled === false)).toBe(true);
  expect(screen.queryByText("Net earnings")).toBeNull();
  expect(screen.getByRole("status")).toBeTruthy();
});

it("opens offers and vouchers from a row of its own", () => {
  m.settings = { data: { timeZone: "Australia/Sydney" }, isLoading: false };
  mount();
  expect(
    screen
      .getByRole("link", { name: /^Offers and vouchers/ })
      .getAttribute("href")
  ).toBe("/offers");
});
