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
import { RemindersCard, hourWords } from "./RemindersCard";

const toggle = (name: string) => screen.getByRole("switch", { name });
const lock = () => screen.getByRole("img", { name: /lock screen/ });
const hourChip = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  mocks.settings = { businessName: "Kai Ink" };
  mocks.upsert.mockReset().mockResolvedValue({});
  mocks.invalidate.mockReset().mockResolvedValue(undefined);
});

describe("reminder switches", () => {
  it("start as the server does: the balance link on, forms and aftercare off, 7 am", () => {
    render(<RemindersCard />);
    expect(toggle("Balance link")).toHaveAttribute("aria-checked", "true");
    expect(toggle("Forms the day before")).toHaveAttribute(
      "aria-checked",
      "false"
    );
    expect(toggle("Aftercare check-ins")).toHaveAttribute(
      "aria-checked",
      "false"
    );
    expect(toggle("Nudge a quote half-way")).toHaveAttribute(
      "aria-checked",
      "false"
    );
    expect(screen.getByText("7:00")).toBeInTheDocument();
    expect(hourChip("7:00 am")).toHaveAttribute("aria-pressed", "true");
    expect(lock()).toHaveAccessibleName(
      /at 7:00 am on the morning of a sitting, with the balance reminder/
    );
    // the old promise that it could not be turned off is gone
    expect(screen.queryByText("Always on")).toBeNull();
    expect(screen.queryByText(/cannot be turned off/)).toBeNull();
  });

  it("previews the reminder with the full card amount, as the server sends it", () => {
    render(<RemindersCard />);
    const words =
      "Your balance by card is A$620.40, including the A$20.40 booking fee. Tap to pay securely.";
    expect(screen.getByText(words)).toBeInTheDocument();
    expect(lock().getAttribute("aria-label")).toContain(words);
    expect(
      screen.getByText(/Cash and bank transfer carry no booking fee\./)
    ).toBeInTheDocument();
  });

  it("show what is stored", () => {
    mocks.settings = {
      sendAutomatedReminders: 0,
      remindForms: 1,
      remindAftercare: 1,
      remindQuote: 1,
      quoteHoldHours: 48,
      reminderHour: 9,
    };
    render(<RemindersCard />);
    expect(toggle("Balance link")).toHaveAttribute("aria-checked", "false");
    expect(toggle("Forms the day before")).toHaveAttribute(
      "aria-checked",
      "true"
    );
    expect(toggle("Aftercare check-ins")).toHaveAttribute(
      "aria-checked",
      "true"
    );
    expect(toggle("Nudge a quote half-way")).toHaveAttribute(
      "aria-checked",
      "true"
    );
    expect(screen.getByText("9:00")).toBeInTheDocument();
    // with the balance link off, the lock screen shows no reminder
    expect(lock()).toHaveAccessibleName(/The balance link is off/);
    expect(screen.queryByText(/balance by card/)).toBeNull();
    expect(
      screen.getByText(/clients are not sent a link to pay the balance/)
    ).toBeInTheDocument();
  });

  it("save each switch at once", async () => {
    render(<RemindersCard />);
    await act(async () => {
      fireEvent.click(toggle("Balance link"));
    });
    expect(mocks.upsert).toHaveBeenLastCalledWith({
      sendAutomatedReminders: false,
    });
    await act(async () => {
      fireEvent.click(toggle("Forms the day before"));
    });
    expect(mocks.upsert).toHaveBeenLastCalledWith({ remindForms: true });
    await act(async () => {
      fireEvent.click(toggle("Aftercare check-ins"));
    });
    expect(mocks.upsert).toHaveBeenLastCalledWith({ remindAftercare: true });
    expect(mocks.invalidate).toHaveBeenCalledTimes(3);
  });

  it("put a switch back and say so when saving fails", async () => {
    mocks.upsert.mockRejectedValue(new Error("offline"));
    render(<RemindersCard />);
    await act(async () => {
      fireEvent.click(toggle("Forms the day before"));
    });
    expect(toggle("Forms the day before")).toHaveAttribute(
      "aria-checked",
      "false"
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The forms reminder did not save. Try again."
    );
  });
});

describe("the morning hour", () => {
  it("saves the hour picked and moves the lock-screen clock", async () => {
    mocks.upsert.mockImplementation(async (input: any) => {
      mocks.settings = { ...mocks.settings, ...input };
    });
    render(<RemindersCard />);
    await act(async () => {
      fireEvent.click(hourChip("9:00 am"));
    });
    expect(mocks.upsert).toHaveBeenLastCalledWith({ reminderHour: 9 });
    expect(screen.getByText("9:00")).toBeInTheDocument();
    expect(
      screen.getByText("Morning reminders at 9:00 am")
    ).toBeInTheDocument();
  });

  it("goes back and says so when the hour does not save", async () => {
    mocks.upsert.mockRejectedValue(new Error("offline"));
    render(<RemindersCard />);
    await act(async () => {
      fireEvent.click(hourChip("6:00 am"));
    });
    expect(screen.getByText("7:00")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The reminder time did not save. Try again."
    );
  });

  it("keeps a stored hour outside the usual mornings choosable", () => {
    mocks.settings = { reminderHour: 15 };
    render(<RemindersCard />);
    expect(screen.getByText("3:00")).toBeInTheDocument();
    expect(hourChip("3:00 pm")).toHaveAttribute("aria-pressed", "true");
  });

  it("says early sittings still get the balance link when the hour is later than 7 am", () => {
    const { unmount } = render(<RemindersCard />);
    expect(
      screen.queryByText(/gets its balance link two hours ahead/)
    ).toBeNull();
    unmount();
    mocks.settings = { reminderHour: 10 };
    render(<RemindersCard />);
    expect(
      screen.getByText(
        /A sitting that starts before 10:00 am gets its balance link two hours ahead, not before 7:00 am\./
      )
    ).toBeInTheDocument();
  });

  it("words hours the way the clock reads", () => {
    expect(hourWords(0)).toBe("12:00 am");
    expect(hourWords(7)).toBe("7:00 am");
    expect(hourWords(12)).toBe("12:00 pm");
    expect(hourWords(21)).toBe("9:00 pm");
  });
});
