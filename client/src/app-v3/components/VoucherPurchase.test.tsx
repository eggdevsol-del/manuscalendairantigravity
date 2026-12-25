import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ error: null as null | Error }));
vi.mock("@/lib/trpc", () => {
  const mutation = {
    useMutation: () => ({ mutate: vi.fn(), error: null, isPending: false }),
  };
  return {
    trpc: {
      artistSettings: { get: { useQuery: () => ({ data: undefined }) } },
      offers: {
        list: {
          useQuery: () => ({
            data: {
              enabled: true,
              campaigns: [],
              incoming: [],
              offers: [
                {
                  id: 4,
                  status: "available",
                  purchaseRequired: true,
                  remainingValue: 10000,
                  artistName: "Kai",
                  artistTimeZone: "Australia/Brisbane",
                  rules: {
                    name: "Gift",
                    description: "",
                    kind: "voucher",
                    valueType: "fixed",
                    value: 10000,
                    currency: "AUD",
                    eligibility: "unpaid",
                    expiresAt: null,
                    sittingFrom: null,
                    sittingUntil: null,
                    backgroundImageUrl: "",
                  },
                },
              ],
            },
            error: null,
            refetch: vi.fn(),
          }),
        },
        use: mutation,
        transfer: mutation,
        resolveTransfer: mutation,
        purchase: {
          useMutation: () => ({
            mutate: vi.fn(),
            error: m.error,
            isPending: false,
          }),
        },
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "sam", role: "client" } }),
}));
vi.mock("@/components/ui/ssot/DotsCheckout", () => ({
  DotsCheckout: () => null,
}));
vi.mock("@/components/ui/overlays/sheet-shell", () => ({
  SheetShell: ({ isOpen, title, children }: any) =>
    isOpen ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
}));
import { ClientOffers } from "./Offers";

const open = () => {
  render(<ClientOffers />);
  fireEvent.click(screen.getAllByRole("button", { name: /buy/i })[0]);
};
beforeEach(() => {
  m.error = null;
});

it("shows the server's reason, not the general message", () => {
  m.error = new Error("Your purchase is confirming. Do not pay again.");
  open();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your purchase is confirming. Do not pay again."
  );
  expect(screen.queryByText(/something went wrong/i)).toBeNull();
});

it("never shows the browser's own words for a lost connection", () => {
  m.error = new Error("Failed to fetch");
  open();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "That did not go through. Try again"
  );
});
