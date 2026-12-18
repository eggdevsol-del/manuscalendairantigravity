import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queries: {} as Record<string, { data?: unknown }>,
  mutate: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: "qa-artist", role: "artist", name: "Mika", bio: "", city: "" },
  }),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return () => ({
            data: undefined,
            isLoading: false,
            isFetched: true,
            isError: false,
            isFetching: false,
            refetch: vi.fn(),
            ...mocks.queries[name],
          });
        if (key === "useMutation")
          return () => ({
            mutate: vi.fn(),
            mutateAsync: (input: unknown) => mocks.mutate(name, input),
            reset: vi.fn(),
            isPending: false,
          });
        if (key === "useUtils") return () => node([]);
        if (key === "invalidate")
          return () => {
            mocks.invalidate(name);
            return Promise.resolve();
          };
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});
import { BookingCard } from "./BookingCard";

const settings = (publicOpenings?: number) => ({
  data: {
    displayName: "Mika Ink",
    ...(publicOpenings === undefined ? {} : { publicOpenings }),
  },
});
const openingsSwitch = () =>
  screen.getByRole("switch", { name: "Show my next openings" });
const saves = () =>
  mocks.mutate.mock.calls.filter(([name]) => name === "artistSettings.upsert");

beforeEach(() => {
  mocks.mutate.mockReset();
  mocks.mutate.mockResolvedValue({});
  mocks.invalidate.mockReset();
  mocks.queries = {
    "funnel.getFunnelSettings": {
      data: { publicSlug: "mika-ink", funnelEnabled: 1 },
    },
    "artistSettings.get": settings(),
  };
});

describe("BookingCard: Show my next openings", () => {
  it("is off by default and says the page shows no dates", () => {
    render(<BookingCard />);
    expect(openingsSwitch()).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText(/Off: your page shows no dates or times/)
    ).toBeInTheDocument();
    expect(saves()).toEqual([]);
  });

  it("saves the choice at once and says what clients will see", async () => {
    render(<BookingCard />);
    await act(async () => {
      fireEvent.click(openingsSwitch());
    });
    expect(saves()).toEqual([
      ["artistSettings.upsert", { publicOpenings: true }],
    ]);
    expect(mocks.invalidate).toHaveBeenCalledWith("booking.publicOpenings");
  });

  it("shows the saved choice, and turns it off the same way", async () => {
    mocks.queries["artistSettings.get"] = settings(1);
    render(<BookingCard />);
    expect(openingsSwitch()).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByText(/never what is booked\. A picked time holds nothing/)
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(openingsSwitch());
    });
    expect(saves()).toEqual([
      ["artistSettings.upsert", { publicOpenings: false }],
    ]);
  });

  it("says it waits for bookings to be on while the page is closed", () => {
    mocks.queries["artistSettings.get"] = settings(1);
    mocks.queries["funnel.getFunnelSettings"] = {
      data: { publicSlug: "mika-ink", funnelEnabled: 0 },
    };
    render(<BookingCard />);
    expect(
      screen.getByText("On, and shown again once you are taking bookings.")
    ).toBeInTheDocument();
  });

  it("puts the switch back and says so when saving fails", async () => {
    mocks.mutate.mockRejectedValue(new Error("offline"));
    render(<BookingCard />);
    await act(async () => {
      fireEvent.click(openingsSwitch());
    });
    expect(openingsSwitch()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Showing your openings did not save. Try again."
    );
  });
});
