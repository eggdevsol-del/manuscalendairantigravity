import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { OfferRules } from "@shared/offerRules";
const m = vi.hoisted(() => ({
  save: vi.fn(),
  settings: undefined as any,
  campaigns: [] as any[],
  offers: [] as any[],
}));
vi.mock("@/lib/trpc", () => {
  const mutation = { useMutation: () => ({ mutate: vi.fn() }) };
  return {
    trpc: {
      artistSettings: { get: { useQuery: () => ({ data: m.settings }) } },
      offers: {
        list: {
          useQuery: () => ({
            data: {
              enabled: true,
              campaigns: m.campaigns,
              offers: m.offers,
              incoming: [],
            },
            refetch: vi.fn(),
          }),
        },
        archive: mutation,
        use: mutation,
        transfer: mutation,
        resolveTransfer: mutation,
        purchase: mutation,
        save: { useMutation: () => ({ mutate: m.save }) },
      },
    },
  };
});
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "artist", name: "Kai" } }),
}));
vi.mock("@/components/ui/ssot/DotsCheckout", () => ({
  DotsCheckout: () => null,
}));
vi.mock("@/components/ui/overlays/sheet-shell", () => ({
  SheetShell: ({ isOpen, title, children }: any) =>
    isOpen && title === "Buy gift voucher" ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
}));
vi.mock("./OfferAppearance", () => ({ OfferAppearance: () => null }));
import {
  ClientOffers,
  OfferCard,
  PromotionsManager,
  offerDeadline,
} from "./Offers";

const rules: OfferRules = {
  name: "Summer offer",
  description: "",
  kind: "discount",
  valueType: "percentage",
  value: 10,
  currency: "AUD",
  eligibility: "new",
  // the last second of 17 February in Sydney
  expiresAt: "2027-02-17T12:59:59.000Z",
  sittingMonths: [],
  sittingFrom: null,
  sittingUntil: null,
  backgroundImageUrl: "",
};
beforeEach(() => {
  m.save.mockReset();
  m.settings = { userId: "artist", timeZone: "Australia/Sydney" };
  m.campaigns = [{ id: 3, rules }];
  m.offers = [];
});

it("says a deadline on the clock it is given", () => {
  expect(offerDeadline(rules.expiresAt!, "Australia/Sydney")).toBe(
    "Wed 17 Feb, 11:59 pm"
  );
  render(<OfferCard rules={rules} timeZone="Australia/Perth" />);
  expect(
    screen.getByText(/Confirm by Wed 17 Feb, 8:59 pm/)
  ).toBeInTheDocument();
  expect(screen.getByText("Times are in Perth time.")).toBeInTheDocument();
});
it("reads and saves an offer's last day on the artist's calendar", () => {
  render(<PromotionsManager />);
  expect(
    screen.getByText(/Confirm by Wed 17 Feb, 11:59 pm/)
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const field = screen.getByLabelText("Book by (optional)");
  expect(field).toHaveValue("2027-02-17");
  fireEvent.change(field, { target: { value: "2027-02-20" } });
  fireEvent.click(screen.getByRole("button", { name: "Save promotion" }));
  expect(m.save).toHaveBeenCalledWith({
    id: 3,
    rules: { ...rules, expiresAt: "2027-02-20T12:59:59.000Z" },
  });
});
it("takes no date until the artist's zone is known", () => {
  m.settings = undefined;
  render(<PromotionsManager />);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByLabelText("Book by (optional)")).toBeDisabled();
});
/** One offer as offers.list sends it to the client. */
const offered = (o: Record<string, unknown> = {}) => ({
  id: 9,
  artistId: "artist",
  clientId: "client",
  artistName: "Kai",
  artistTimeZone: "Australia/Perth",
  remainingValue: 10,
  purchaseRequired: 0,
  transferTo: null,
  rules: { ...rules, expiresAt: "2099-02-17T12:59:59.000Z" },
  ...o,
});
it("tells the client an offer's deadline on the artist's clock, and names it", () => {
  m.settings = undefined;
  m.offers = [
    offered(),
    offered({ id: 10, artistTimeZone: "Pacific/Auckland" }),
  ];
  render(<ClientOffers />);
  expect(
    screen.getByText(/Confirm by Tue 17 Feb, 8:59 pm/)
  ).toBeInTheDocument();
  expect(
    screen.getByText(/Confirm by Wed 18 Feb, 1:59 am/)
  ).toBeInTheDocument();
  expect(screen.getByText("Times are in Perth time.")).toBeInTheDocument();
});
it("keeps the artist's clock while a gift voucher is bought, and once it is ready", () => {
  m.offers = [offered({ purchaseRequired: 1 })];
  const { rerender } = render(<ClientOffers />);
  fireEvent.click(screen.getByRole("button", { name: "Buy gift voucher" }));
  const sheet = () =>
    within(screen.getByRole("dialog", { name: "Buy gift voucher" }));
  expect(
    sheet().getByText(/Confirm by Tue 17 Feb, 8:59 pm/)
  ).toBeInTheDocument();
  m.offers = [offered()];
  rerender(<ClientOffers />);
  expect(sheet().getByText("Your gift is ready")).toBeInTheDocument();
  expect(
    sheet().getByText(/Confirm by Tue 17 Feb, 8:59 pm/)
  ).toBeInTheDocument();
});
it("saves an older offer that ends partway through a day to the end of that day, never earlier", () => {
  // 2 pm on 17 February in Sydney
  m.campaigns = [
    { id: 3, rules: { ...rules, expiresAt: "2027-02-17T03:00:00.000Z" } },
  ];
  render(<PromotionsManager />);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: "Save promotion" }));
  expect(m.save).toHaveBeenCalledWith({ id: 3, rules });
});
it("previews the very card the client is sent, image, words and deadline", () => {
  m.campaigns = [
    {
      id: 3,
      rules: {
        ...rules,
        description: "For new clients this summer.",
        backgroundImageUrl: "https://example.com/koi.jpg",
      },
    },
  ];
  render(<PromotionsManager />);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const preview = within(screen.getByRole("figure"));
  const editor = preview.getByText("Summer offer").closest("article")!;
  expect(preview.getByText("For new clients this summer.")).toBeInTheDocument();
  expect(
    preview.getByText(/Confirm by Wed 17 Feb, 11:59 pm/)
  ).toBeInTheDocument();
  expect(editor.outerHTML).toContain("koi.jpg");
});
