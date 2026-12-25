import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  native: true,
  initialize: vi.fn(() => ({})),
  refresh: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("@/lib/platform", () => ({ isNativeApp: () => mocks.native }));
vi.mock("@/const", async importOriginal => ({
  ...(await importOriginal<typeof import("@/const")>()),
  PUBLIC_WEB_ORIGIN: "https://www.tattoi.example",
}));
vi.mock("@/lib/trpcVanilla", () => ({ trpcVanilla: {} }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      artistSettings: {
        get: { invalidate: mocks.invalidate },
        getStripeConnectStatus: { invalidate: mocks.invalidate },
      },
    }),
    artistSettings: {
      refreshStripeConnectStatus: {
        useMutation: (o: { onSettled: () => void }) => ({
          mutate: () => {
            mocks.refresh();
            o.onSettled();
          },
        }),
      },
    },
  },
}));
vi.mock("@stripe/connect-js", () => ({
  loadConnectAndInitialize: mocks.initialize,
}));
vi.mock("@stripe/react-connect-js", () => ({
  ConnectComponentsProvider: ({ children }: any) => <>{children}</>,
  ConnectAccountOnboarding: () => <div>Embedded Stripe onboarding</div>,
}));
import { StripeExpressOnboarding } from "./StripeExpressOnboarding";

beforeEach(() => {
  vi.stubEnv("VITE_STRIPE_PUBLISHABLE_KEY", "pk_test_x");
  mocks.initialize.mockClear();
  mocks.refresh.mockClear();
  mocks.invalidate.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("opens the website in the phone's browser inside the apps, and refreshes on return", () => {
  mocks.native = true;
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  render(<StripeExpressOnboarding />);
  fireEvent.click(
    screen.getByRole("button", { name: "Set up payouts in your browser" })
  );
  expect(open).toHaveBeenCalledWith(
    "https://www.tattoi.example/bank-payouts",
    "_blank"
  );
  expect(mocks.initialize).not.toHaveBeenCalled();
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(mocks.refresh).toHaveBeenCalledTimes(1);
  expect(mocks.invalidate).toHaveBeenCalledTimes(2);
});

it("still loads Stripe's embedded setup in a browser", () => {
  mocks.native = false;
  render(<StripeExpressOnboarding />);
  expect(screen.getByText("Embedded Stripe onboarding")).toBeTruthy();
  expect(mocks.initialize).toHaveBeenCalledTimes(1);
});
