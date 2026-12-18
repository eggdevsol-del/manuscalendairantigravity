import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WALLPAPERS,
  applyArtistWallpaper,
  getWallpaper,
} from "../../design/wallpaper";
import { AppearanceCard } from "./AppearanceCard";
import { SAVED_TICK_MS } from "./SavedTick";
import { SAVE_SOON_MS } from "./useSerialSave";

const mocks = vi.hoisted(() => ({
  role: "client" as string | null,
  settings: undefined as Record<string, unknown> | undefined,
  mutate: vi.fn(),
  setData: vi.fn(),
  invalidate: vi.fn(),
  asked: [] as { name: string; enabled: unknown }[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: mocks.role ? { id: "me", role: mocks.role, name: "Mika" } : null,
  }),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path: string[]): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const name = path.join(".");
        if (key === "useQuery")
          return (_input: unknown, options: { enabled?: boolean } = {}) => {
            mocks.asked.push({ name, enabled: options.enabled });
            return {
              data: options.enabled === false ? undefined : mocks.settings,
              isFetched: true,
            };
          };
        if (key === "useMutation")
          return () => ({
            mutateAsync: (input: unknown) => mocks.mutate(name, input),
            isPending: false,
          });
        if (key === "useUtils") return () => node([]);
        if (key === "setData")
          return (input: unknown, update: (old: unknown) => unknown) =>
            mocks.setData(name, update({ id: 1 }));
        if (key === "invalidate")
          return () => {
            mocks.invalidate(name);
            return Promise.resolve();
          };
        if (key === "then") return undefined;
        return node([...path, key]);
      },
    });
  return { trpc: node([]) };
});

const saves = () =>
  mocks.mutate.mock.calls.filter(([name]) => name === "artistSettings.upsert");

beforeEach(() => {
  mocks.role = "client";
  mocks.settings = undefined;
  mocks.asked = [];
  mocks.mutate.mockReset();
  mocks.mutate.mockResolvedValue({});
  mocks.setData.mockReset();
  mocks.invalidate.mockReset();
});

describe("AppearanceCard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    delete document.documentElement.dataset.wall;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("offers the six wallpapers, then Dark and White, as one radio group", () => {
    render(<AppearanceCard />);
    expect(screen.getByRole("radiogroup", { name: "Wallpaper" })).toBeVisible();
    expect(
      screen.getAllByRole("radio").map(r => r.getAttribute("aria-label"))
    ).toEqual([
      "Midnight",
      "Ocean",
      "Sunset",
      "Forest",
      "Rose",
      "Dawn",
      "Dark",
      "White",
    ]);
    expect(screen.getByRole("radio", { name: "Midnight" })).toBeChecked();
  });

  it("draws each choice inside its own wallpaper's tokens", () => {
    const { container } = render(<AppearanceCard />);
    const screens = Array.from(
      container.querySelectorAll<HTMLElement>(".tf-set-wall-screen")
    );
    expect(screens.map(s => s.dataset.wall)).toEqual(WALLPAPERS.map(w => w.id));
    for (const s of screens) {
      expect(s.querySelector(".tf-wall--mini")).not.toBeNull();
      expect(s.querySelector(".tf-set-wall-glass")).not.toBeNull();
      expect(s.querySelector(".tf-set-wall-slide")).not.toBeNull();
    }
  });

  it("re-themes the app at once, remembers it on this device and shows the Saved tick", () => {
    const { container } = render(<AppearanceCard />);
    const tick = container.querySelector(".tf-set-saved")!;
    expect(tick).not.toHaveClass("is-on");
    fireEvent.click(screen.getByRole("radio", { name: "White" }));
    expect(document.documentElement.dataset.wall).toBe("white");
    expect(getWallpaper()).toBe("white");
    expect(localStorage.getItem("tattoi-wallpaper")).toBe("white");
    expect(screen.getByRole("radio", { name: "White" })).toBeChecked();
    expect(tick).toHaveClass("is-on");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Wallpaper saved on this device"
    );
    act(() => {
      vi.advanceTimersByTime(SAVED_TICK_MS);
    });
    expect(tick).not.toHaveClass("is-on");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("does not claim a save when the current wallpaper is tapped again", () => {
    const { container } = render(<AppearanceCard />);
    fireEvent.click(screen.getByRole("radio", { name: "Midnight" }));
    expect(container.querySelector(".tf-set-saved")).not.toHaveClass("is-on");
  });

  it("opens on the saved choice, Dark keeping the id graphite", () => {
    localStorage.setItem("tattoi-wallpaper", "graphite");
    render(<AppearanceCard />);
    expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
  });

  it("marks this device's choice, not an artist's wallpaper still on screen", () => {
    localStorage.setItem("tattoi-wallpaper", "violet");
    // leaving an artist's booking puts the client's own back only after the next screen has drawn
    const restore = applyArtistWallpaper("ocean");
    try {
      render(<AppearanceCard />);
      expect(document.documentElement.dataset.wall).toBe("ocean");
      expect(screen.getByRole("radio", { name: "Midnight" })).toBeChecked();
      expect(screen.getByRole("radio", { name: "Ocean" })).not.toBeChecked();
      expect(
        screen.getAllByRole("radio").filter(r => r.tabIndex === 0)
      ).toEqual([screen.getByRole("radio", { name: "Midnight" })]);
    } finally {
      restore();
    }
    expect(document.documentElement.dataset.wall).toBe("violet");
    expect(screen.getByRole("radio", { name: "Midnight" })).toBeChecked();
  });

  it("is one tab stop, and the arrow keys choose", () => {
    render(<AppearanceCard />);
    const radios = screen.getAllByRole("radio");
    expect(radios.filter(r => r.tabIndex === 0)).toHaveLength(1);
    fireEvent.keyDown(radios[0], { key: "ArrowRight" });
    expect(getWallpaper()).toBe("ocean");
    expect(document.activeElement).toBe(radios[1]);
    fireEvent.keyDown(radios[1], { key: "End" });
    expect(getWallpaper()).toBe("white");
    fireEvent.keyDown(radios[7], { key: "ArrowRight" });
    expect(getWallpaper()).toBe("violet");
  });
});

describe("AppearanceCard for a client", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    delete document.documentElement.dataset.wall;
  });
  afterEach(() => vi.useRealTimers());

  it("keeps the choice on this device only and offers no sharing", async () => {
    render(<AppearanceCard />);
    expect(
      screen.queryByRole("switch", { name: "Show my wallpaper to my clients" })
    ).toBeNull();
    expect(
      mocks.asked.find(a => a.name === "artistSettings.get")?.enabled
    ).toBe(false);
    fireEvent.click(screen.getByRole("radio", { name: "Ocean" }));
    await act(async () => {
      vi.advanceTimersByTime(SAVE_SOON_MS);
    });
    expect(getWallpaper()).toBe("ocean");
    expect(saves()).toEqual([]);
  });
});

describe("AppearanceCard for an artist", () => {
  const share = () =>
    screen.getByRole("switch", { name: "Show my wallpaper to my clients" });
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    delete document.documentElement.dataset.wall;
    mocks.role = "artist";
    mocks.settings = { wallpaper: null, shareWallpaper: 0 };
  });
  afterEach(() => vi.useRealTimers());

  it("saves the choice with the settings after a pause, only the newest", async () => {
    render(<AppearanceCard />);
    fireEvent.click(screen.getByRole("radio", { name: "Ocean" }));
    fireEvent.click(screen.getByRole("radio", { name: "Forest" }));
    expect(getWallpaper()).toBe("forest");
    expect(saves()).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(SAVE_SOON_MS);
    });
    expect(saves()).toEqual([
      ["artistSettings.upsert", { wallpaper: "forest" }],
    ]);
    expect(mocks.setData).toHaveBeenCalledWith(
      "artistSettings.get",
      expect.objectContaining({ wallpaper: "forest" })
    );
    // kept by the server, so the next start may take the saved one again
    expect(localStorage.getItem("tattoi-wallpaper-unsynced")).toBeNull();
  });

  it("sends what is waiting when the card goes away", async () => {
    const { unmount } = render(<AppearanceCard />);
    fireEvent.click(screen.getByRole("radio", { name: "Rose" }));
    unmount();
    await act(async () => {});
    expect(saves()).toEqual([["artistSettings.upsert", { wallpaper: "rose" }]]);
  });

  it("stops saving once the card goes away", async () => {
    const { unmount } = render(<AppearanceCard />);
    unmount();
    const { setWallpaper } = await import("../../design/wallpaper");
    setWallpaper("dawn");
    await act(async () => {
      vi.advanceTimersByTime(SAVE_SOON_MS);
    });
    expect(saves()).toEqual([]);
  });

  it("says when the choice did not reach the other devices, and keeps it here", async () => {
    mocks.mutate.mockRejectedValue(new Error("offline"));
    render(<AppearanceCard />);
    fireEvent.click(screen.getByRole("radio", { name: "White" }));
    await act(async () => {
      vi.advanceTimersByTime(SAVE_SOON_MS);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Saved on this device, but it did not reach your other devices."
    );
    expect(getWallpaper()).toBe("white");
    // still waiting to reach the server, so the next start keeps it and sends it again
    expect(
      JSON.parse(localStorage.getItem("tattoi-wallpaper-unsynced")!)
    ).toMatchObject({ id: "white" });
    mocks.mutate.mockResolvedValue({});
    fireEvent.click(screen.getByRole("radio", { name: "Ocean" }));
    await act(async () => {
      vi.advanceTimersByTime(SAVE_SOON_MS);
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is off by default and says the wallpaper stays on the artist's devices", () => {
    render(<AppearanceCard />);
    expect(share()).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText(
        "Off: your wallpaper stays on your devices. Clients see their own."
      )
    ).toBeInTheDocument();
    expect(saves()).toEqual([]);
  });

  it("waits for the settings before it can be turned on", () => {
    mocks.settings = undefined;
    render(<AppearanceCard />);
    expect(share()).toBeDisabled();
  });

  it("turns on with the wallpaper on screen when none is saved yet", async () => {
    localStorage.setItem("tattoi-wallpaper", "sunset");
    // an earlier save of it that never reached the server
    localStorage.setItem(
      "tattoi-wallpaper-unsynced",
      JSON.stringify({ id: "sunset", user: null })
    );
    render(<AppearanceCard />);
    await act(async () => {
      fireEvent.click(share());
    });
    expect(saves()).toEqual([
      ["artistSettings.upsert", { shareWallpaper: true, wallpaper: "sunset" }],
    ]);
    expect(localStorage.getItem("tattoi-wallpaper-unsynced")).toBeNull();
    expect(mocks.setData).toHaveBeenCalledWith(
      "artistSettings.get",
      expect.objectContaining({ shareWallpaper: 1, wallpaper: "sunset" })
    );
    expect(mocks.invalidate).toHaveBeenCalledWith("feed");
  });

  it("turns on with only the switch when a wallpaper is saved", async () => {
    mocks.settings = { wallpaper: "ocean", shareWallpaper: 0 };
    render(<AppearanceCard />);
    await act(async () => {
      fireEvent.click(share());
    });
    expect(saves()).toEqual([
      ["artistSettings.upsert", { shareWallpaper: true }],
    ]);
  });

  it("shows the saved choice and what clients see, and turns off", async () => {
    mocks.settings = { wallpaper: "ocean", shareWallpaper: 1 };
    render(<AppearanceCard />);
    expect(share()).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByText(/^Your clients see Ocean on their booking/)
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(share());
    });
    expect(saves()).toEqual([
      ["artistSettings.upsert", { shareWallpaper: false }],
    ]);
  });

  it("puts the switch back and says so when saving fails", async () => {
    mocks.mutate.mockRejectedValue(new Error("offline"));
    render(<AppearanceCard />);
    await act(async () => {
      fireEvent.click(share());
    });
    expect(share()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Showing your wallpaper did not save. Try again."
    );
  });
});
