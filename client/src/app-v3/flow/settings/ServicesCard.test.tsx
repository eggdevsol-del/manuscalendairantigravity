import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queries: {} as Record<string, { data?: unknown }>,
  upsert: vi.fn(),
}));
// every query answers from mocks.queries by its path; every mutation is the upsert spy
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return () => ({
            data: undefined,
            isLoading: false,
            isFetched: true,
            isError: false,
            refetch: vi.fn(),
            ...mocks.queries[name],
          });
        if (key === "useMutation")
          return () => ({
            mutate: vi.fn(),
            mutateAsync: (input: unknown) => mocks.upsert(name, input),
            reset: vi.fn(),
            isPending: false,
          });
        if (key === "useUtils") return () => node([]);
        // the cache keeps what was saved, as the real setData does
        if (key === "setData" && name === "artistSettings.get")
          return (_input: unknown, update: (old: any) => any) => {
            const q = mocks.queries["artistSettings.get"];
            q.data = update(q.data);
          };
        if (key === "then") return undefined;
        return node([...path, key]);
      },
      apply: () => undefined,
    });
  return { trpc: node([]) };
});
import { FILL_COMMIT_MS } from "../FillBar";
import { ToastHost, UNDO_MS, resetToasts } from "../Toast";
import { flushHeld } from "../useConfirmed";
import { ServicesCard } from "./ServicesCard";

const stored = () =>
  JSON.stringify([
    {
      name: "Small piece",
      duration: 120,
      price: 400,
      description: "Up to palm size",
      sittings: 1,
      showInFunnel: true,
      colour: "teal",
    },
    {
      name: "Sleeve",
      duration: 360,
      price: 1500,
      description: "",
      sittings: 4,
      showInFunnel: false,
      legacyId: 7,
    },
  ]);

function mount() {
  return render(
    <>
      <ServicesCard />
      <ToastHost />
    </>
  );
}
const sent = () =>
  mocks.upsert.mock.calls
    .filter(([name]) => name === "artistSettings.upsert")
    .map(([, input]) => JSON.parse((input as { services: string }).services));

beforeEach(() => {
  vi.useFakeTimers();
  mocks.upsert.mockReset();
  mocks.upsert.mockResolvedValue({});
  mocks.queries = {
    "artistSettings.get": {
      data: {
        subscriptionTier: "pro",
        depositPercentage: 30,
        services: stored(),
      },
    },
    "billing.subscriptionStatus": { data: { tier: "pro" } },
  };
});
afterEach(() => {
  flushHeld();
  act(() => resetToasts());
  vi.useRealTimers();
});

describe("ServicesCard: saving the whole list", () => {
  it("sends a new length with every other field of every service as it came", async () => {
    mount();
    const length = screen.getByRole("slider", {
      name: "Length of each sitting",
    });
    fireEvent.keyDown(length, { key: "ArrowRight" });
    await act(async () => {
      vi.advanceTimersByTime(FILL_COMMIT_MS + 10);
    });
    expect(sent()).toHaveLength(1);
    const [small, sleeve] = sent()[0];
    expect(small).toEqual({
      name: "Small piece",
      duration: 135,
      price: 400,
      description: "Up to palm size",
      sittings: 1,
      showInFunnel: true,
      colour: "teal",
    });
    expect(sleeve).toEqual(JSON.parse(stored())[1]);
  });

  it("stores a price from the bar in whole cents", async () => {
    mount();
    const price = screen.getByRole("slider", { name: "Price" });
    for (let k = 0; k < 3; k++) fireEvent.keyDown(price, { key: "ArrowRight" });
    await act(async () => {
      vi.advanceTimersByTime(FILL_COMMIT_MS + 10);
    });
    const value = sent()[0][0].price as number;
    expect(value).toBeGreaterThan(400);
    expect(Math.round(value * 100) / 100).toBe(value);
  });

  it("sends two quick edits once, and a later one after a slow save, newest last", async () => {
    let finish: () => void = () => undefined;
    mocks.upsert.mockImplementationOnce(
      () => new Promise<void>(done => (finish = done))
    );
    mount();
    const name = screen.getByLabelText("Name");
    fireEvent.change(name, { target: { value: "Small" } });
    fireEvent.change(name, { target: { value: "Small one" } });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(sent()).toHaveLength(1);
    expect(sent()[0][0].name).toBe("Small one");

    // while that save is out, two more changes wait; only the newest goes after it
    fireEvent.change(name, { target: { value: "Small two" } });
    fireEvent.change(name, { target: { value: "Small three" } });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(sent()).toHaveLength(1);
    await act(async () => {
      finish();
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(sent()).toHaveLength(2);
    expect(sent()[1][0]).toMatchObject({ name: "Small three", colour: "teal" });
    expect(sent()[1][1]).toEqual(JSON.parse(stored())[1]);
  });

  it("shows only the name and description as what clients see, and labels the quote's figures", () => {
    const { container } = mount();
    const client = container.querySelector(".tf-set-svc-client")!;
    expect(client).toHaveTextContent("Small piece");
    expect(client).toHaveTextContent("Up to palm size");
    expect(client).not.toHaveTextContent("A$");
    const maths = container.querySelector(".tf-set-svc-maths")!;
    expect(maths).toHaveTextContent("One sitting, 2 h");
    expect(maths).toHaveTextContent("Left to pay on each sitting day");
    expect(maths).toHaveTextContent("with that day’s booking fee");
  });
});

describe("ServicesCard: removing and adding", () => {
  it("holds a removal for Undo, and Undo sends nothing", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Remove Small piece" }));
    expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
    expect(sent()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS * 2);
    });
    expect(sent()).toEqual([]);
    expect(
      screen.getByRole("button", { name: "Remove Small piece" })
    ).toBeVisible();
  });

  it("sends a held removal at once when the card goes away", async () => {
    const view = mount();
    fireEvent.click(screen.getByRole("button", { name: "Remove Small piece" }));
    expect(sent()).toEqual([]);
    await act(async () => {
      view.unmount();
    });
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toEqual([JSON.parse(stored())[1]]);
  });

  it("keeps the Add sheet open with the server's words when adding fails", async () => {
    mocks.upsert.mockRejectedValueOnce(new Error("Plan limit reached"));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Add a service" }));
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    const sheet = screen.getByRole("dialog", { name: "Add a service" });
    fireEvent.change(within(sheet).getByLabelText("Name"), {
      target: { value: "Flash" },
    });
    await act(async () => {
      fireEvent.click(
        within(sheet).getByRole("button", { name: "Add service" })
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(within(sheet).getByRole("alert")).toHaveTextContent(
      "Plan limit reached"
    );
    expect(screen.getByRole("dialog", { name: "Add a service" })).toBeVisible();
    expect(sent()[0]).toHaveLength(3);
    expect(sent()[0][1]).toEqual(JSON.parse(stored())[1]);
  });

  it("shows a services value it cannot read and sends nothing", () => {
    mocks.queries["artistSettings.get"] = {
      data: { services: JSON.stringify({ name: "not a list" }) },
    };
    mount();
    expect(
      screen.getByText(/Your saved services could not be read/)
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "privacy@tattoi.app" })
    ).toHaveAttribute("href", "mailto:privacy@tattoi.app");
    expect(screen.queryByRole("slider")).toBeNull();
    expect(sent()).toEqual([]);
  });
});

describe("ServicesCard: showing the price on the page", () => {
  const priceSwitch = () =>
    screen.getByRole("switch", { name: "Show the price on my page" });

  it("is off for every saved service, and the preview says By quote", () => {
    const { container } = mount();
    expect(priceSwitch()).not.toBeChecked();
    expect(screen.getByText(/^Off: your page says By quote/)).toBeVisible();
    const client = container.querySelector(".tf-set-svc-client")!;
    expect(client).toHaveTextContent("By quote");
    expect(client).not.toHaveTextContent("A$");
  });

  it("saves only the switch for the chosen service when turned on", async () => {
    const { container } = mount();
    await act(async () => {
      fireEvent.click(priceSwitch());
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(sent()).toHaveLength(1);
    expect(sent()[0][0]).toEqual({
      ...JSON.parse(stored())[0],
      showPrice: true,
    });
    expect(sent()[0][1]).toEqual(JSON.parse(stored())[1]);
    expect(priceSwitch()).toBeChecked();
    expect(container.querySelector(".tf-set-svc-client")).toHaveTextContent(
      "From A$400 · 2 h · 1 sitting"
    );
    expect(screen.getByText(/^On: your page shows the price/)).toBeVisible();
  });

  it("reads a saved choice strictly, and turns it off the same way", async () => {
    const list = JSON.parse(stored());
    list[0].showPrice = true;
    list[1].showPrice = "yes";
    mocks.queries["artistSettings.get"] = {
      data: { subscriptionTier: "pro", services: JSON.stringify(list) },
    };
    mount();
    expect(priceSwitch()).toBeChecked();
    await act(async () => {
      fireEvent.click(priceSwitch());
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(sent()[0][0]).toEqual({ ...list[0], showPrice: false });
    fireEvent.click(screen.getByRole("button", { name: "Sleeve" }));
    expect(priceSwitch()).not.toBeChecked();
  });

  it("previews a multi-sitting price as a sitting's, with the whole the quote comes to", () => {
    const list = JSON.parse(stored());
    list[1].showInFunnel = true;
    list[1].showPrice = true;
    mocks.queries["artistSettings.get"] = {
      data: { subscriptionTier: "pro", services: JSON.stringify(list) },
    };
    const { container } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Sleeve" }));
    expect(container.querySelector(".tf-set-svc-client")).toHaveTextContent(
      "From A$1,500 a sitting · 6 h each · 4 sittings · from A$6,000 in all"
    );
    expect(
      screen.getByText(
        "On: your page shows the price a sitting starts from, the length, the sittings and your deposit. The quote you send is still the price."
      )
    ).toBeVisible();
  });

  it("previews only what the page will show for an older service with no length or sittings", () => {
    mocks.queries["artistSettings.get"] = {
      data: {
        subscriptionTier: "pro",
        services: JSON.stringify([
          { name: "Flash", price: 150, showPrice: true },
          { name: "Quick", price: 90, duration: 10, showPrice: true },
        ]),
      },
    };
    const { container } = mount();
    const client = () => container.querySelector(".tf-set-svc-client")!;
    // no length is sent for it, and a missing sittings count is one, as the server reads it
    expect(client()).toHaveTextContent("From A$150 · 1 sitting");
    expect(client()).not.toHaveTextContent("min");
    expect(
      screen.getByText(
        "On: your page shows the price it starts from, the sittings and your deposit. The length shows once it is from 15 minutes to 24 hours. The quote you send is still the price."
      )
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Quick" }));
    expect(client()).toHaveTextContent("From A$90 · 1 sitting");
    expect(client()).not.toHaveTextContent("10 min");
  });

  it("says a hidden service's price waits until it is listed", () => {
    const list = JSON.parse(stored());
    list[1].showPrice = true;
    mocks.queries["artistSettings.get"] = {
      data: { subscriptionTier: "pro", services: JSON.stringify(list) },
    };
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Sleeve" }));
    expect(
      screen.getByText(
        "On, and shown once this service is listed on your booking page."
      )
    ).toBeVisible();
  });
});

describe("ServicesCard: booking without a quote", () => {
  /** The stored list with the first service's price shown, and openings on or off. */
  const ready = (openings: boolean, first: Record<string, unknown> = {}) => {
    const list = JSON.parse(stored());
    list[0] = { ...list[0], showPrice: true, ...first };
    mocks.queries["artistSettings.get"] = {
      data: {
        subscriptionTier: "pro",
        depositPercentage: 30,
        publicOpenings: openings ? 1 : 0,
        services: JSON.stringify(list),
        stripeConnectAccountId: "acct_1",
        stripeConnectOnboardingComplete: 1,
      },
    };
    return list;
  };
  /** A new artist who skipped bank setup, as artistSettings.get sends them. */
  const noBank = (first: Record<string, unknown> = {}) => {
    ready(true, first);
    Object.assign(mocks.queries["artistSettings.get"].data as object, {
      stripeConnectAccountId: null,
      stripeConnectOnboardingComplete: 0,
    });
  };
  const toggle = () =>
    screen.getByRole("switch", { name: "Clients can book this now" });

  it("asks for Bank and payouts first when the artist cannot take card payments", () => {
    noBank();
    const { unmount } = mount();
    expect(toggle()).toBeDisabled();
    expect(
      screen.getByText(
        "Set up Bank and payouts first, so clients can pay by card."
      )
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Bank and payouts" })
    ).toHaveAttribute("href", "/bank-payouts");
    unmount();
    // already on: it says clients do not see it, never that it works, and it can be turned off
    noBank({ bookNowLive: true });
    mount();
    expect(toggle()).toBeChecked();
    expect(toggle()).toBeEnabled();
    expect(
      screen.getByText(
        "Hidden from clients until you can take card payments. Set up Bank and payouts first."
      )
    ).toBeVisible();
    expect(screen.queryByText(/^On: signed-in clients/)).toBeNull();
  });

  it("is off for every saved service, and cannot be turned on until the price is shown", () => {
    ready(true, { showPrice: false });
    mount();
    expect(toggle()).not.toBeChecked();
    expect(toggle()).toBeDisabled();
    expect(
      screen.getByText("Show the price on your page first.")
    ).toBeVisible();
  });

  it("asks for openings to be on, then saves only the switch when turned on", async () => {
    ready(false);
    const { unmount } = mount();
    expect(toggle()).toBeDisabled();
    expect(
      screen.getByText(
        "Turn on Show my next openings, under Booking page, first."
      )
    ).toBeVisible();
    unmount();
    const list = ready(true);
    mount();
    expect(toggle()).toBeEnabled();
    expect(
      screen.getByText(
        "Off: clients send a request and you reply with a quote."
      )
    ).toBeVisible();
    await act(async () => {
      fireEvent.click(toggle());
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(sent()).toHaveLength(1);
    expect(sent()[0][0]).toEqual({ ...list[0], bookNowLive: true });
    expect(sent()[0][1]).toEqual(list[1]);
    expect(
      screen.getByText(
        /signed-in clients pick one of your openings and pay the deposit/
      )
    ).toBeVisible();
  });

  it("shows the older switch, saved while clients still got a quote, as off and leaves it as it came", async () => {
    const list = ready(true, { bookNow: true });
    mount();
    expect(toggle()).not.toBeChecked();
    expect(
      screen.getByText(
        "Off: clients send a request and you reply with a quote."
      )
    ).toBeVisible();
    await act(async () => {
      fireEvent.click(toggle());
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(sent()[0][0]).toEqual({ ...list[0], bookNowLive: true });
  });

  it("is only for a single sitting", () => {
    ready(true, { sittings: 2 });
    mount();
    expect(toggle()).toBeDisabled();
    expect(
      screen.getByText("Only a single sitting can be booked without a quote.")
    ).toBeVisible();
  });

  it("can always be turned off, and says when it is on but not working for clients", async () => {
    ready(false, { bookNowLive: true });
    mount();
    expect(toggle()).toBeChecked();
    expect(toggle()).toBeEnabled();
    expect(
      screen.getByText(
        "Off for clients until Show my next openings is on, under Booking page."
      )
    ).toBeVisible();
    await act(async () => {
      fireEvent.click(toggle());
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(sent()[0][0].bookNowLive).toBe(false);
  });

  it("refuses an edit the server would refuse, and sends nothing", async () => {
    mount();
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "x".repeat(2001) },
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(sent()).toEqual([]);
  });
});
