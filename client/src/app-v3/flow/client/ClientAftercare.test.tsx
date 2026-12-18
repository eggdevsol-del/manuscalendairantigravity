import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => ({
  trpc: {
    aftercare: {
      getForBooking: {
        useQuery: () => ({
          data: {
            template: {
              phases: [
                {
                  id: 1,
                  label: "Fresh",
                  fromDay: 1,
                  toDay: 3,
                  instruction: "Wash gently twice a day.",
                },
              ],
            },
            totalDays: 28,
            daysSince: 2,
            isHealed: false,
          },
          error: null,
          refetch: vi.fn(),
        }),
      },
    },
  },
}));
vi.mock("./AftercareSheet", () => ({
  AftercareSheet: ({ open, onClose }: any) =>
    open ? (
      <div role="dialog" aria-label="Aftercare sheet">
        <button onClick={onClose}>Close</button>
      </div>
    ) : null,
}));

import { ClientAftercare } from "./ClientAftercare";

afterEach(cleanup);

describe("ClientAftercare", () => {
  it("keeps the plan closed until it is asked for", () => {
    render(<ClientAftercare appointmentId={5} conversationId={11} />);
    expect(
      screen.queryByRole("dialog", { name: "Aftercare sheet" })
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Today's aftercare" }));
    expect(
      screen.getByRole("dialog", { name: "Aftercare sheet" })
    ).toBeTruthy();
  });

  it("opens the plan on arrival from a check-in's link, and closes when asked", () => {
    render(
      <ClientAftercare appointmentId={5} conversationId={11} openOnArrival />
    );
    expect(
      screen.getByRole("dialog", { name: "Aftercare sheet" })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(
      screen.queryByRole("dialog", { name: "Aftercare sheet" })
    ).toBeNull();
  });
});
