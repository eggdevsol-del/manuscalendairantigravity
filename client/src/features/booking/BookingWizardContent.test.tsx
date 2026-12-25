import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  policy: undefined as any,
  policyFailed: false,
  summary: undefined as any,
  link: vi.fn(),
  checkout: vi.fn(),
  refetch: vi.fn(),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return () => ({
            data:
              name === "policies.cancellation"
                ? m.policy
                : name === "projects.summary"
                  ? m.summary
                  : undefined,
            isError: name === "policies.cancellation" && m.policyFailed,
            isLoading: false,
            refetch: m.refetch,
          });
        if (key === "useMutation")
          return () => ({ mutate: vi.fn(), mutateAsync: vi.fn() });
        if (key === "useUtils")
          return () => ({
            client: {
              funnel: {
                getClientDepositLink: { mutate: m.link },
                createDepositCheckout: { mutate: m.checkout },
              },
            },
          });
        return node([...path, key]);
      },
    });
  return { trpc: node([]) };
});
vi.mock("@/components/modals/EditBookingModal", () => ({
  EditBookingModal: () => null,
}));
vi.mock("./components/InlineFormSigning", () => ({
  InlineFormSigning: () => null,
}));
vi.mock("@/components/ui/ssot/DotsCheckout", () => ({
  DotsCheckout: () => <div data-testid="stripe" />,
}));
import { BookingWizardContent } from "./BookingWizardContent";

const quote = (over: object = {}) => ({
  message: { id: 7, conversationId: 1 },
  metadata: {
    status: "pending",
    serviceName: "Sleeve",
    totalCost: 400,
    depositAmount: 100,
    sittings: 1,
    serviceDuration: 60,
    dates: [],
    ...over,
  },
});
const show = (
  over: object = {},
  onAcceptProposal = vi.fn(),
  isArtist = false
) => {
  render(
    <BookingWizardContent
      conversationId={1}
      artistServices={[]}
      isArtist={isArtist}
      artistId="mia"
      selectedProposal={quote(over)}
      onAcceptProposal={onAcceptProposal}
      onBookingSuccess={vi.fn()}
      onClose={vi.fn()}
    />
  );
  return onAcceptProposal;
};

beforeEach(() => {
  m.policy = { text: "A week's notice, please.", custom: true };
  m.policyFailed = false;
  m.summary = undefined;
  m.link.mockReset().mockResolvedValue({ url: "https://x.test/deposit/dep_x" });
  m.checkout.mockReset().mockResolvedValue({ clientSecret: "secret" });
});

describe("an old quote on the older sheet", () => {
  it("offers no voucher and never shows a reduced total", () => {
    const accept = show({
      discountApplied: true,
      finalAmount: 35000,
      promotionName: "Spring",
    });
    expect(screen.getByText("$400")).toBeInTheDocument();
    expect(screen.queryByText("$350")).toBeNull();
    expect(screen.queryByText(/Apply Voucher|applied/i)).toBeNull();
    expect(
      screen.getByText(/Ask your artist for a new quote to use it\./)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(accept).toHaveBeenCalledWith();
  });

  it("shows the artist's policy, never a 48-hour rule, and sends it with the deposit", async () => {
    show({ status: "accepted" });
    const box = screen.getByRole("region", { name: "Cancellation policy" });
    expect(box).toHaveTextContent("A week's notice, please.");
    expect(box).toHaveTextContent(
      "Your rights under consumer law still apply."
    );
    expect(document.body).not.toHaveTextContent(/48 hours/);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Secure with Card" }));
    });
    expect(m.checkout).toHaveBeenCalledWith(
      expect.objectContaining({
        token: "dep_x",
        policyShown: "A week's notice, please.",
      })
    );
  });

  it("shows its dates on the same clock as the chat's card, never the device's", () => {
    // booked in Perth; the artist has since corrected their zone to Auckland
    m.summary = {
      artistTimeZone: "Pacific/Auckland",
      sessions: [{ id: 501, timeZone: "Australia/Perth" }],
    };
    const dates = { dates: ["2027-01-11T17:00:00.000Z"] };
    show({ ...dates, appointmentIds: [501] });
    expect(screen.getByText("Tue 12 Jan")).toBeInTheDocument();
    expect(screen.getByText(/^1:00 am/)).toBeInTheDocument();
    cleanup();
    show({ ...dates, appointmentIds: [501] }, vi.fn(), true);
    expect(screen.getByText(/^6:00 am/)).toBeInTheDocument();
    expect(screen.getByText("Times are in Auckland time.")).toBeInTheDocument();
    cleanup();
    // nothing booked from it yet: the artist's zone for the client too, as the card does
    m.summary.sessions = [];
    show(dates);
    expect(screen.getByText(/^6:00 am/)).toBeInTheDocument();
  });

  it("cannot be paid until the policy has been read", () => {
    m.policy = undefined;
    m.policyFailed = true;
    show({ status: "accepted" });
    expect(
      screen.getByRole("button", { name: "Secure with Card" })
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(m.refetch).toHaveBeenCalled();
  });
});
