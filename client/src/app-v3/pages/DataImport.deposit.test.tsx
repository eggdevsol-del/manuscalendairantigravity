import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  commit: vi.fn(),
  answer: undefined as unknown,
}));
vi.mock("@/lib/trpc", () => {
  const nothing = () => ({ invalidate: vi.fn() });
  return {
    trpc: {
      useUtils: () => ({
        artistSettings: nothing(),
        conversations: nothing(),
        appointments: nothing(),
      }),
      artistSettings: {
        get: {
          useQuery: () => ({
            data: {
              depositPercentage: 30,
              services: "[]",
              timeZone: "Australia/Brisbane",
            },
          }),
        },
        upsert: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      },
      dataImport: {
        preview: {
          useMutation: (o: any) => ({
            isPending: false,
            mutate: (input: any) =>
              o.onSuccess(
                input.rows.map((_: unknown, i: number) => ({
                  index: i,
                  sourceRow: i + 2,
                  status: "ready",
                }))
              ),
          }),
        },
        commit: {
          useMutation: (o: any) => ({
            isPending: false,
            mutate: (input: any) => {
              m.commit(input);
              o.onSuccess({ rows: [], defaultDeposit: m.answer });
            },
          }),
        },
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "mika", role: "artist" } }),
}));
vi.mock("@/components/tooltip-tour/TourHelp", () => ({ TourHelp: () => null }));
vi.mock("../components/ImportProgressSheet", () => ({
  ImportProgressSheet: () => null,
}));
import DataImport from "./DataImport";

beforeEach(() => vi.clearAllMocks());
const toggle = () =>
  screen.getByRole("switch", { name: /my standard deposit/ });

it("offers a standard deposit only from 10% to 50%", async () => {
  render(<DataImport />);
  await openAppointments();
  fireEvent.click(toggle());
  expect(toggle()).toBeChecked();
  fireEvent.change(screen.getByRole("slider"), { target: { value: "80" } });
  expect(toggle()).toBeDisabled();
  expect(toggle()).not.toBeChecked();
  expect(
    screen.getByText(/A standard deposit is from 10% to 50%/)
  ).toBeInTheDocument();
});

async function openAppointments() {
  fireEvent.change(document.querySelector("select")!, {
    target: { value: "appointments" },
  });
  const file = new File(
    ["Client Name,Date,Start,Price\nSam Lee,2027-03-01,10:00,400\n"],
    "a.csv",
    { type: "text/csv" }
  );
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files: [file] },
  });
  await waitFor(() => expect(screen.getByRole("slider")).toBeInTheDocument());
}
