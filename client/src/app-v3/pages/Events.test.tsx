import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist-1", role: "artist" } }),
}));
vi.mock("@/components/ui/overlays/sheet-shell", () => ({
  SheetShell: ({ isOpen, children }: any) =>
    isOpen ? <div role="dialog">{children}</div> : null,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    artistSettings: {
      get: { useQuery: () => ({ data: { timeZone: "Australia/Sydney" } }) },
    },
    storefront: {
      getSeminars: {
        useQuery: () => ({ data: [], isLoading: false, error: null }),
      },
      createSeminar: {
        useMutation: () => ({
          mutate: m.create,
          reset: () => {},
          isPending: false,
          error: null,
        }),
      },
    },
  },
}));

import Events from "./Events";

beforeEach(() => m.create.mockReset());

it("says a five-digit year can't be read, and publishes once it is put right", () => {
  render(<Events />);
  fireEvent.click(screen.getByRole("button", { name: "Create event" }));
  const when = document.querySelector<HTMLInputElement>(
    'input[type="datetime-local"]'
  )!;
  expect(when.max).toBe("9999-12-31T23:59");
  fireEvent.change(when, { target: { value: "12027-01-09T10:00" } });
  expect(when.value).toBe("12027-01-09T10:00");
  const form = document.querySelector("form")!;
  fireEvent.submit(form);
  expect(m.create).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "use four digits for the year"
  );
  fireEvent.change(when, { target: { value: "2027-01-09T10:00" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.submit(form);
  expect(m.create).toHaveBeenCalledWith(
    expect.objectContaining({ date: "2027-01-08T23:00:00.000Z" })
  );
});
