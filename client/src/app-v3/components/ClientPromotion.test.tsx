import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ settings: undefined as any, save: vi.fn() }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    artistSettings: { get: { useQuery: () => ({ data: m.settings }) } },
    offers: {
      save: { useMutation: () => ({ mutateAsync: m.save }) },
      issue: { useMutation: () => ({ mutateAsync: async () => ({}) }) },
    },
  },
}));
vi.mock("./OfferAppearance", () => ({ OfferAppearance: () => null }));
vi.mock("@/components/ui/ssot/DotsCheckout", () => ({
  DotsCheckout: () => null,
}));
import { ClientPromotion } from "./ClientPromotion";

const open = () => {
  render(<ClientPromotion clientId="sam" clientName="Sam" onDone={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /Offer a discount/ }));
  return screen.getByLabelText("Book by (optional)");
};
beforeEach(() => {
  m.settings = { userId: "artist", timeZone: "Pacific/Auckland" };
  m.save.mockReset().mockResolvedValue({ id: 4 });
});

it("sets, shows and sends the last day on the artist's calendar", async () => {
  const field = open();
  fireEvent.change(field, { target: { value: "2027-03-10" } });
  expect(field).toHaveValue("2027-03-10");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  expect(
    screen.getByText(/Confirm by Wed 10 Mar, 11:59 pm/)
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Send to client" }));
  expect(await screen.findByText("Sent to Sam.")).toBeInTheDocument();
  // the last second of 10 March in Auckland
  expect(m.save.mock.calls[0][0].rules.expiresAt).toBe(
    "2027-03-10T10:59:59.000Z"
  );
});
it("keeps the day it has when a year cannot be read", () => {
  const field = open();
  fireEvent.change(field, { target: { value: "2027-03-10" } });
  fireEvent.change(field, { target: { value: "12027-03-10" } });
  expect(field).toHaveValue("2027-03-10");
});
it("takes no date until the artist's zone is known", () => {
  m.settings = undefined;
  expect(open()).toBeDisabled();
});
