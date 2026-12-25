import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  status: {
    connected: false,
    statusAvailable: true,
    accountType: "standard",
  } as any,
  create: vi.fn(),
  initialize: vi.fn((options: any) => ({ logout: vi.fn().mockResolvedValue(undefined) })),
  session: vi.fn(),
  refetch: vi.fn(),
  refresh: vi.fn(),
  saved: vi.fn(),
  native: false,
  onboarding: null as any,
}));
vi.mock("@/lib/platform", () => ({ isNativeApp: () => mocks.native }));
vi.mock("@/const", async importOriginal => ({
  ...(await importOriginal<typeof import("@/const")>()),
  PUBLIC_WEB_ORIGIN: "https://www.tattoi.example",
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    artistSettings: {
      getPayoutSchedule: { useQuery: () => ({ data: null }) },
      updatePayoutSchedule: { useMutation: () => ({}) },
      disconnectStripe: { useMutation: () => ({}) },
      getStripeConnectStatus: {
        useQuery: () => ({
          data: mocks.status,
          refetch: mocks.refetch,
        }),
      },
      getStripeOnboardingConfig: {
        useQuery: () => ({ data: { publishableKey: "pk_test_runtime" } }),
      },
      connectStripe: { useMutation: () => ({ mutateAsync: mocks.create }) },
      getStripeAccountLink: { useMutation: () => ({ mutate: vi.fn() }) },
      refreshStripeConnectStatus: {
        useMutation: () => ({ mutateAsync: mocks.refresh, isPending: false }),
      },
    },
  },
}));
vi.mock("@/lib/trpcVanilla", () => ({
  trpcVanilla: {
    artistSettings: { createStripeAccountSession: { mutate: mocks.session } },
  },
}));
vi.mock("@stripe/connect-js/pure", () => ({
  loadConnectAndInitialize: mocks.initialize,
}));
vi.mock("@stripe/react-connect-js", () => ({
  ConnectComponentsProvider: ({ children }: any) => <>{children}</>,
  ConnectAccountOnboarding: (props: any) => {
    mocks.onboarding = props;
    return <div>Embedded Stripe onboarding</div>;
  },
}));
vi.mock("@/contexts/ThemeContext", () => ({
  useTheme: () => ({ theme: "light" }),
}));
vi.mock("@/components/ui/overlays/sheet-shell", () => ({
  SheetShell: ({ children }: any) => <div role="dialog">{children}</div>,
}));
vi.mock("../design/primitives", () => ({
  Screen: ({ children }: any) => <main>{children}</main>,
  Panel: ({ children }: any) => <div>{children}</div>,
  Action: ({ tone, ...props }: any) => <button {...props} />,
  ActionLink: ({ children }: any) => <span>{children}</span>,
  Feedback: () => null,
  Row: () => null,
  Section: ({ children }: any) => <div>{children}</div>,
  Status: ({ children }: any) => <span>{children}</span>,
}));
import Bank from "./Bank";
import { ArtistSetupContext } from "@/features/onboarding/ArtistSetupContext";
import { PracticeContext } from "@/features/practice/PracticeContext";
beforeEach(() => {
  mocks.create.mockReset();
  mocks.status = {
    connected: false,
    statusAvailable: true,
    accountType: "standard",
  };
  mocks.native = false;
  mocks.refetch.mockReset().mockResolvedValue({});
  mocks.refresh.mockReset().mockResolvedValue(undefined);
  mocks.saved.mockReset().mockResolvedValue(undefined);
  mocks.initialize.mockReset().mockImplementation(() => ({ logout: vi.fn().mockResolvedValue(undefined) }));
  mocks.session.mockResolvedValue({ clientSecret: "session_secret" });
});
describe("new artist payment setup", () => {
  it("opens in-app Stripe onboarding with runtime publishable configuration", async () => {
    mocks.create.mockResolvedValue({ accountType: "custom", url: null });
    render(<Bank />);
    expect(screen.getByText("Your identity")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set up payments" }));
    await screen.findByText("Embedded Stripe onboarding");
    expect(mocks.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ publishableKey: "pk_test_runtime" })
    );
    const options = mocks.initialize.mock.calls[0][0] as any;
    expect(await options.fetchClientSecret()).toBe("session_secret");
  });
  it("reports creation failure and allows another attempt", async () => {
    mocks.create.mockRejectedValue(new Error("Stripe is unavailable"));
    render(<Bank />);
    fireEvent.click(screen.getByRole("button", { name: "Set up payments" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "Stripe is unavailable"
      )
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it.each(["standard", "express", "custom"])(
    "opens existing %s accounts in-app without replacing their account",
    async accountType => {
      mocks.status = { connected: true, statusAvailable: true, accountType };
      render(<Bank />);
      fireEvent.click(
        screen.getByRole("button", { name: "Review account details" })
      );
      await screen.findByText("Embedded Stripe onboarding");
      expect(mocks.create).not.toHaveBeenCalled();
    }
  );
  it("opens a newly created Standard account without waiting for the status refresh", async () => {
    mocks.create.mockResolvedValue({ accountType: "standard", url: null });
    mocks.refetch.mockReturnValue(new Promise(() => {}));
    render(<Bank />);
    fireEvent.click(screen.getByRole("button", { name: "Set up payments" }));
    await screen.findByText("Embedded Stripe onboarding");
    expect(mocks.create).toHaveBeenCalledWith({ embedded: true });
  });
  it("shows SDK initialisation errors and lets the artist retry in-app", async () => {
    mocks.create.mockResolvedValue({ accountType: "custom", url: null });
    mocks.initialize.mockImplementationOnce(() => {
      throw new Error("Stripe setup failed to initialise");
    });
    render(<Bank />);
    fireEvent.click(screen.getByRole("button", { name: "Set up payments" }));
    await screen.findByText("Stripe setup failed to initialise");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Embedded Stripe onboarding");
  });
});

describe("payout setup in the iPhone and Android apps", () => {
  const appShows = (state: "visible" | "hidden") => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const open = vi.fn();
  beforeEach(() => {
    mocks.native = true;
    open.mockReset();
    vi.spyOn(window, "open").mockImplementation(open);
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [false, "Set up payouts in your browser"],
    [true, "Review details in your browser"],
  ])(
    "opens the website's payout page and never loads Stripe's embedded setup (connected: %s)",
    (connected, name) => {
      mocks.status = { ...mocks.status, connected };
      render(<Bank />);
      expect(screen.getByText(/Payout setup opens in your browser/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name }));
      expect(open).toHaveBeenCalledWith(
        "https://www.tattoi.example/bank-payouts",
        "_blank"
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.initialize).not.toHaveBeenCalled();
    }
  );
  it("checks the status again when the app comes back, and moves setup on", async () => {
    render(
      <ArtistSetupContext.Provider
        value={{ step: "bank", onSaved: mocks.saved }}
      >
        <Bank />
      </ArtistSetupContext.Provider>
    );
    act(() => appShows("hidden"));
    expect(mocks.refresh).not.toHaveBeenCalled();
    await act(async () => appShows("visible"));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(mocks.saved).toHaveBeenCalledTimes(1);
  });
  it("stops listening once the page is closed", async () => {
    render(<Bank />).unmount();
    await act(async () => appShows("visible"));
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it("keeps practice inside the app", async () => {
    mocks.create.mockResolvedValue({});
    render(
      <PracticeContext.Provider value={{ exit: vi.fn(), simulate: vi.fn() }}>
        <Bank />
      </PracticeContext.Provider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Set up payments" }));
    await screen.findByRole("button", { name: "Complete verification" });
    expect(open).not.toHaveBeenCalled();
  });
  it("leaves the website as it was", async () => {
    mocks.native = false;
    render(<Bank />);
    expect(screen.queryByText(/opens in your browser/)).toBeNull();
    await act(async () => appShows("visible"));
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("embedded verification loading", () => {
  it("shows recovery when the SDK never renders its loader", async () => {
    vi.useFakeTimers();
    try {
      mocks.status = {
        connected: true,
        statusAvailable: true,
        accountType: "custom",
      };
      render(<Bank />);
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Review account details" })
        );
      });
      expect(screen.getByRole("status").textContent).toContain(
        "Loading secure Stripe verification"
      );
      await act(async () => {
        vi.advanceTimersByTime(30000);
      });
      expect(screen.getByRole("alert").textContent).toContain(
        "taking too long"
      );
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps the form open after Stripe begins rendering", async () => {
    vi.useFakeTimers();
    try {
      mocks.status = {
        connected: true,
        statusAvailable: true,
        accountType: "express",
      };
      render(<Bank />);
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Review account details" })
        );
      });
      act(() =>
        mocks.onboarding.onLoaderStart({ elementTagName: "account-onboarding" })
      );
      await act(async () => {
        vi.advanceTimersByTime(30000);
      });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.getByText("Embedded Stripe onboarding")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
