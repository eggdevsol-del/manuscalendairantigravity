import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rows: [] as any[] | undefined,
  isError: false,
  refetch: vi.fn(),
  upsert: vi.fn(),
  remove: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ policies: { invalidate: m.invalidate } }),
    policies: {
      list: {
        useQuery: () => ({
          data: m.rows,
          isError: m.isError,
          refetch: m.refetch,
        }),
      },
      upsert: {
        useMutation: () => ({ mutateAsync: m.upsert, isPending: false }),
      },
      delete: {
        useMutation: () => ({ mutateAsync: m.remove, isPending: false }),
      },
    },
  },
}));
import { PolicyCard } from "./PolicyCard";

const own = (content: string) => ({
  id: 7,
  policyType: "cancellation",
  content,
  enabled: 1,
});
const box = () => screen.getByRole("textbox", { name: /Your policy/ });
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const seen = () =>
  within(screen.getByRole("group", { name: "What your clients see" }));
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

beforeEach(() => {
  m.rows = [];
  m.isError = false;
  m.upsert.mockReset().mockResolvedValue({});
  m.remove.mockReset().mockResolvedValue(true);
  m.invalidate.mockReset().mockResolvedValue(undefined);
  m.refetch.mockReset();
});

describe("PolicyCard", () => {
  it("starts with the standard policy and the line that cannot be removed", () => {
    render(<PolicyCard />);
    expect(box()).toHaveValue("Deposits are non-refundable.");
    expect(
      seen().getByText("Your rights under consumer law still apply.")
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Save policy" })).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Use the standard policy" })
    ).toBeNull();
  });

  it("previews and saves the artist's own words as plain text", async () => {
    render(<PolicyCard />);
    type("  <b>A week's notice</b>, please. ");
    expect(seen().getByText("<b>A week's notice</b>, please.")).toBeVisible();
    expect(
      seen().getByText("Your rights under consumer law still apply.")
    ).toBeVisible();
    await press("Save policy");
    expect(m.upsert).toHaveBeenCalledWith({
      policyType: "cancellation",
      title: "Cancellation policy",
      content: "<b>A week's notice</b>, please.",
      enabled: true,
    });
    expect(m.invalidate).toHaveBeenCalled();
    expect(screen.getByText("Cancellation policy saved")).toBeInTheDocument();
  });

  it("asks before going back to the standard policy", async () => {
    m.rows = [own("A week's notice.")];
    render(<PolicyCard />);
    expect(box()).toHaveValue("A week's notice.");
    await press("Use the standard policy");
    expect(m.remove).not.toHaveBeenCalled();
    await press("Use standard");
    expect(m.remove).toHaveBeenCalledWith(7);
  });

  it("an emptied box saves as the standard policy", async () => {
    m.rows = [own("A week's notice.")];
    render(<PolicyCard />);
    type("");
    expect(seen().getByText("Deposits are non-refundable.")).toBeVisible();
    await press("Save policy");
    expect(m.remove).toHaveBeenCalledWith(7);
    expect(m.upsert).not.toHaveBeenCalled();
  });

  it("will not save more than the limit", () => {
    render(<PolicyCard />);
    type("a".repeat(1502));
    expect(screen.getByText("Take out 2 characters to save it.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Save policy" })).toBeDisabled();
  });

  it("keeps the words and says so when a save fails", async () => {
    m.upsert.mockRejectedValue(new Error("Your policy could not be saved."));
    render(<PolicyCard />);
    type("A week's notice.");
    await press("Save policy");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your policy could not be saved."
    );
    expect(box()).toHaveValue("A week's notice.");
  });

  it("never offers an empty box when the policy did not load", () => {
    m.rows = undefined;
    m.isError = true;
    render(<PolicyCard />);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(m.refetch).toHaveBeenCalled();
  });
});
