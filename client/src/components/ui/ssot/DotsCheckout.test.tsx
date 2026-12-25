import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { useEffect } from "react";
const confirm = vi.fn();
const confirmIntent = vi.fn();
const state = {
  type: "success",
  checkout: {
    email: "test@example.invalid",
    phoneNumber: null,
    shippingOptions: [] as unknown[],
    recurring: null as unknown,
    currency: "aud",
    total: { total: { minorUnitsAmount: 12345 } },
    confirm,
  },
};
const native = vi.hoisted(() => ({ on: false }));
const stripe = vi.hoisted(() => ({ appearance: undefined as any }));
vi.mock("@/lib/platform", () => ({ isNativeApp: () => native.on }));
vi.mock("@/const", async importOriginal => ({
  ...(await importOriginal<typeof import("@/const")>()),
  PUBLIC_WEB_ORIGIN: "https://www.tattoi.example",
}));
vi.mock("@/lib/stripe", () => ({ getStripePromise: () => Promise.resolve({}) }));
vi.mock("@stripe/react-stripe-js/checkout", () => ({
  CheckoutElementsProvider: ({ children, options }: any) => {
    stripe.appearance = options.elementsOptions.appearance;
    return children;
  },
  useCheckoutElements: () => state,
  PaymentElement: ({ onReady }: any) => {
    useEffect(() => {
      onReady();
    }, []);
    return <div>Secure session card fields</div>;
  },
  ShippingAddressElement: () => <div>Secure delivery address</div>,
}));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: any) => <div>PaymentIntent Elements{children}</div>,
  PaymentElement: ({ onReady }: any) => { useEffect(() => { onReady(); }, []); return <div>Secure intent card fields</div>; },
  useStripe: () => ({ confirmPayment: confirmIntent }),
  useElements: () => ({}),
}));
import { CONNECTION_LOST, DotsCheckout } from "./DotsCheckout";
afterEach(cleanup);
beforeEach(() => {
  confirm.mockReset();
  confirmIntent.mockReset();
  native.on = false;
  state.checkout.recurring = null;
  state.checkout.shippingOptions = [];
});
describe("Custom Stripe checkout", () => {
  it("renders the branded form and provider total for a Session, even when the caller has no total", () => {
    render(
      <DotsCheckout
        clientSecret="cs_test_secret"
        amountCents={0}
        onComplete={() => {}}
      />
    );
    expect(screen.getByRole("button", { name: "Pay A$123.45" })).toBeTruthy();
    expect(screen.getByText("Secure session card fields")).toBeTruthy();
    expect(screen.getByText("Secure session card fields").closest("[data-tour-title]")).toHaveAttribute("data-tour-title", "Secure payment details");
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByText("PaymentIntent Elements")).toBeNull();
    expect(screen.queryByLabelText("Phone")).toBeNull();
  });
  it("keeps deposit PaymentIntents on their existing integration", () => {
    render(
      <DotsCheckout
        clientSecret="pi_test_secret"
        amountCents={10000}
        onComplete={() => {}}
      />
    );
    expect(screen.getByText("PaymentIntent Elements")).toBeTruthy();
  });
  it("shows a decline without reporting payment completion and allows retry", async () => {
    confirm
      .mockResolvedValueOnce({
        type: "error",
        error: { message: "Your card was declined." },
      })
      .mockResolvedValueOnce({ type: "success" });
    const complete = vi.fn();
    render(
      <DotsCheckout
        clientSecret="cs_test_secret"
        amountCents={0}
        onComplete={complete}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Pay A$123.45" }));
    await screen.findByRole("alert");
    expect(complete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Pay A$123.45" }));
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith({ redirect: "if_required" });
  });
  it("discloses recurring charges and collects shipping only when configured", () => {
    state.checkout.recurring = {};
    state.checkout.shippingOptions = [{}];
    render(
      <DotsCheckout
        clientSecret="cs_test_secret"
        amountCents={0}
        onComplete={() => {}}
      />
    );
    expect(
      screen.getByRole("button", { name: "Subscribe for A$123.45/month" })
    ).toBeTruthy();
    expect(screen.getByText(/charged monthly until canceled/)).toBeTruthy();
    expect(screen.getByText("Secure delivery address")).toBeTruthy();
  });
  it("does not submit twice while a payment is processing", async () => {
    let finish!: (value: unknown) => void;
    confirm.mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      })
    );
    const complete = vi.fn();
    render(
      <DotsCheckout
        clientSecret="cs_test_secret"
        amountCents={12345}
        onComplete={complete}
      />
    );
    const button = screen.getByRole("button", { name: "Pay A$123.45" });
    fireEvent.submit(button.closest("form")!);
    fireEvent.submit(button.closest("form")!);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
    finish({ type: "success" });
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
  });
  it("shows the full deposit including the fee and prevents duplicate PaymentIntent submissions", async () => {
    let finish!: (value: unknown) => void;
    confirmIntent.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const complete = vi.fn();
    render(<DotsCheckout clientSecret="pi_test_secret" amountCents={15510} onComplete={complete} />);
    const button = screen.getByRole("button", { name: "Pay A$155.10" });
    fireEvent.submit(button.closest("form")!);
    fireEvent.submit(button.closest("form")!);
    expect(confirmIntent).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
    finish({ error: { type: "card_error", message: "Card declined" } });
    await screen.findByText("Card declined");
    expect(complete).not.toHaveBeenCalled();
  });
  it.each([
    [false, () => window.location.href],
    [true, () => "https://www.tattoi.example/bookings?tab=upcoming"],
  ])("sends a bank's redirect back to a real page (native app: %s)", async (on, url) => {
    native.on = on;
    window.history.pushState({}, "", "/bookings?tab=upcoming");
    confirmIntent.mockResolvedValue({});
    const complete = vi.fn();
    render(<DotsCheckout clientSecret="pi_test_secret" amountCents={15510} onComplete={complete} />);
    fireEvent.click(screen.getByRole("button", { name: "Pay A$155.10" }));
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    expect(confirmIntent.mock.calls[0][0].confirmParams.return_url).toBe(url());
  });
  it("never shows Stripe.js's own network words when the payment call throws, and never reports completion", async () => {
    confirmIntent.mockRejectedValueOnce(new Error("Failed to fetch"));
    confirm.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const complete = vi.fn();
    const error = vi.fn();
    render(<DotsCheckout clientSecret="pi_test_secret" amountCents={15510} onComplete={complete} onError={error} />);
    fireEvent.click(screen.getByRole("button", { name: "Pay A$155.10" }));
    expect(await screen.findByText(CONNECTION_LOST)).toBeTruthy();
    cleanup();
    render(<DotsCheckout clientSecret="cs_test_secret" amountCents={0} onComplete={complete} onError={error} />);
    fireEvent.click(screen.getByRole("button", { name: "Pay A$123.45" }));
    expect(await screen.findByText(CONNECTION_LOST)).toBeTruthy();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    expect(complete).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(CONNECTION_LOST);
    expect(error).toHaveBeenCalledTimes(2);
  });

  it("paints card errors in the wallpaper's own warning colour, and follows a change of wallpaper", async () => {
    const root = document.documentElement;
    const style = document.createElement("style");
    style.textContent = `:root { --attention: #ff9186; --destructive: #d43d36; }
      :root[data-wall="white"] { --attention: #b42a22; }`;
    document.head.append(style);
    try {
      render(
        <DotsCheckout
          clientSecret="cs_test_secret"
          amountCents={0}
          onComplete={() => {}}
        />
      );
      const says = (colour: string) => {
        expect(stripe.appearance.variables.colorDanger).toBe(colour);
        expect(stripe.appearance.rules[".Error"].color).toBe(colour);
      };
      says("#ff9186");
      root.setAttribute("data-wall", "white");
      await waitFor(() => says("#b42a22"));
    } finally {
      root.removeAttribute("data-wall");
      style.remove();
    }
  });
});
