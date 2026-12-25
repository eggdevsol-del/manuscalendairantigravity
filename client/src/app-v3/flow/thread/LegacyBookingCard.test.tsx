import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  summary: undefined as Record<string, unknown> | undefined,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    projects: {
      summary: {
        useQuery: () => ({
          data: m.summary,
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        }),
      },
    },
  },
}));
import { LegacyBookingCard } from "./Cards";

/* Older quotes carry only dates. They were read on Brisbane's clock when the zone was not passed on. */
describe("an older quote's proposed dates", () => {
  // Thu 14 Jan 2027, 23:00 UTC
  const metadata = { dates: ["2027-01-14T23:00:00.000Z"], status: "pending" };
  it.each([
    ["Australia/Sydney", /Fri 15 Jan.*10:00 am/i],
    ["Pacific/Auckland", /Fri 15 Jan.*12:00 pm/i],
    ["Australia/Perth", /Fri 15 Jan.*7:00 am/i],
  ])("are on the artist's clock in %s, for both sides", (zone, words) => {
    m.summary = { sessions: [], artistTimeZone: zone };
    for (const side of ["artist", "client"] as const) {
      const { unmount } = render(
        <LegacyBookingCard
          conversationId={1}
          metadata={metadata}
          side={side}
          onReview={() => {}}
        />
      );
      expect(
        screen
          .getByRole("list", { name: "Sitting dates" })
          .textContent!.replace(/,/g, "")
      ).toMatch(words);
      unmount();
    }
  });
});
