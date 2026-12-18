import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settings: {} as any,
  upsert: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { name: "Kai Nakamura" } }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    artistSettings: {
      get: { useQuery: () => ({ data: mocks.settings }) },
      upsert: {
        useMutation: () => ({ mutateAsync: mocks.upsert, isPending: false }),
      },
    },
    useUtils: () => ({
      artistSettings: { get: { invalidate: mocks.invalidate } },
    }),
  },
}));
import { RemindersCard } from "./RemindersCard";

const hold = () =>
  screen.getByRole("switch", { name: /Hold quoted dates for/ });
const nudge = () =>
  screen.getByRole("switch", { name: "Nudge a quote half-way" });

beforeEach(() => {
  mocks.settings = {
    businessName: "Kai Ink",
    quoteHoldHours: null,
    remindQuote: 0,
  };
  mocks.upsert.mockReset().mockResolvedValue({});
  mocks.invalidate.mockReset().mockResolvedValue(undefined);
});

describe("quote settings", () => {
  it("are off by default: no hold, and the nudge waits for one", () => {
    render(<RemindersCard />);
    expect(hold()).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByRole("switch", { name: "Hold quoted dates for 48 hours" })
    ).toBeInTheDocument();
    expect(nudge()).toHaveAttribute("aria-checked", "false");
    expect(nudge()).toBeDisabled();
    expect(
      screen.getByText(
        /quotes you send do not hold their dates and never lapse/
      )
    ).toBeInTheDocument();
    // turning it off never pretends that quotes already sent let go of their dates
    expect(
      screen.getByText(
        /A quote sent while this was on keeps its hold until it ends/
      )
    ).toBeInTheDocument();
  });

  it("turns holding on at 48 hours and off again, saving each at once", async () => {
    render(<RemindersCard />);
    await act(async () => {
      fireEvent.click(hold());
    });
    expect(mocks.upsert).toHaveBeenLastCalledWith({ quoteHoldHours: 48 });
    expect(mocks.invalidate).toHaveBeenCalled();
    mocks.settings = { ...mocks.settings, quoteHoldHours: 48 };
  });

  it("shows a stored hold and lets the nudge be turned on with it", async () => {
    mocks.settings = { quoteHoldHours: 72, remindQuote: 0 };
    render(<RemindersCard />);
    expect(
      screen.getByRole("switch", { name: "Hold quoted dates for 72 hours" })
    ).toHaveAttribute("aria-checked", "true");
    expect(nudge()).toBeEnabled();
    await act(async () => {
      fireEvent.click(nudge());
    });
    expect(mocks.upsert).toHaveBeenLastCalledWith({ remindQuote: true });
    await act(async () => {
      fireEvent.click(hold());
    });
    expect(mocks.upsert).toHaveBeenLastCalledWith({ quoteHoldHours: null });
  });

  it("puts the switch back and says so when saving fails", async () => {
    mocks.upsert.mockRejectedValue(new Error("offline"));
    render(<RemindersCard />);
    await act(async () => {
      fireEvent.click(hold());
    });
    expect(hold()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Holding quoted dates did not save. Try again."
    );
  });
});
