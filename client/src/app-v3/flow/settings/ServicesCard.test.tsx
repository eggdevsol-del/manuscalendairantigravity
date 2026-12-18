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
      screen.getByText(
        "Your saved services could not be read. Contact support before replacing them."
      )
    ).toBeVisible();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(sent()).toEqual([]);
  });
});

describe("ServicesCard: booking without a quote", () => {
  it("is off for every saved service, and saves only the switch when turned on", async () => {
    mount();
    const toggle = screen.getByRole("switch", {
      name: "Clients can book this without a quote",
    });
    expect(toggle).not.toBeChecked();
    expect(
      screen.getByText(
        "Off: clients send a request and you reply with a quote."
      )
    ).toBeVisible();
    await act(async () => {
      fireEvent.click(toggle);
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(sent()).toHaveLength(1);
    expect(sent()[0][0]).toEqual({ ...JSON.parse(stored())[0], bookNow: true });
    expect(sent()[0][1]).toEqual(JSON.parse(stored())[1]);
    // the words never promise what clients cannot do yet
    expect(
      screen.getByText(/Booking without a quote is not open to clients yet/)
    ).toBeVisible();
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
