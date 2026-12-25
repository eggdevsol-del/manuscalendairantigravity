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
  calls: [] as { path: string; input: any }[],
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
          return () => {
            const send = (input: unknown) => {
              m.calls.push({ path: name, input });
            };
            return { mutate: send, mutateAsync: async (i: unknown) => send(i) };
          };
        if (key === "useUtils")
          return () => ({
            messages: { list: { invalidate: vi.fn() } },
            appointments: {
              getByConversation: { invalidate: vi.fn() },
              getArtistCalendar: { invalidate: vi.fn() },
            },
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
  isArtist = false,
  appointment?: object
) => {
  render(
    <BookingWizardContent
      conversationId={1}
      artistServices={[]}
      isArtist={isArtist}
      artistId="mia"
      selectedProposal={quote(over)}
      selectedAppointmentRaw={appointment}
      onAcceptProposal={onAcceptProposal}
      onBookingSuccess={vi.fn()}
      onClose={vi.fn()}
    />
  );
  return onAcceptProposal;
};

beforeEach(() => {
  m.calls = [];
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

describe("the artist's money buttons on the older sheet", () => {
  const sitting = (over: object = {}) => ({
    id: 5,
    status: "confirmed",
    paymentStatus: "deposit_paid",
    remainingBalanceCents: 30000,
    startTime: "2027-01-05T00:00:00Z",
    endTime: "2027-01-05T02:00:00Z",
    timeZone: "Australia/Sydney",
    ...over,
  });

  it("asks for the open sitting's balance with the request Money uses", () => {
    show({ status: "confirmed" }, vi.fn(), true, sitting());
    fireEvent.click(
      screen.getByRole("button", { name: "Request Final Balance" })
    );
    expect(m.calls).toEqual([
      {
        path: "dashboard.requestPayment",
        input: { appointmentId: 5, amountCents: 30000 },
      },
    ]);
  });

  it.each([
    ["one sitting id", { appointmentId: 5 }],
    ["a list of sittings", { appointmentIds: [5] }],
  ])("asks for what an older quote with %s still owes", (_label, ids) => {
    m.summary = {
      artistTimeZone: "Australia/Sydney",
      sessions: [
        { id: 4, status: "confirmed", remainingCents: 9000 },
        { id: 5, status: "confirmed", remainingCents: 30000 },
      ],
    };
    show({ status: "confirmed", ...ids }, vi.fn(), true);
    fireEvent.click(
      screen.getByRole("button", { name: "Request Final Balance" })
    );
    expect(m.calls).toEqual([
      {
        path: "dashboard.requestPayment",
        input: { appointmentId: 5, amountCents: 30000 },
      },
    ]);
  });

  it.each(["no-show", "cancelled"])("asks nothing for a %s", status => {
    show({ status: "confirmed" }, vi.fn(), true, sitting({ status }));
    expect(
      screen.queryByRole("button", { name: /Request (Final|Additional)/ })
    ).toBeNull();
  });

  it("confirms a bank deposit through the action that records the money", async () => {
    show(
      {
        status: "remittance_uploaded",
        receiptUrl: "https://x.test/receipt.png",
        appointmentIds: [5, 6],
      },
      vi.fn(),
      true
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm Deposit" }));
    });
    expect(m.calls[0]).toEqual({
      path: "appointments.confirmDeposit",
      input: {
        conversationId: 1,
        messageId: 7,
        paymentProof: "https://x.test/receipt.png",
      },
    });
    expect(m.calls.map(c => c.path)).toEqual([
      "appointments.confirmDeposit",
      "messages.send",
    ]);
  });
});
