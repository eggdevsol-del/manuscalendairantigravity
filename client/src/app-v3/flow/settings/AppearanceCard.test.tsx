import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WALLPAPERS, getWallpaper } from "../../design/wallpaper";
import { AppearanceCard } from "./AppearanceCard";
import { SAVED_TICK_MS } from "./SavedTick";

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

  it("marks the wallpaper on screen, and keeps it when that one is tapped", () => {
    localStorage.setItem("tattoi-wallpaper", "ocean");
    document.documentElement.dataset.wall = "forest";
    render(<AppearanceCard />);
    expect(screen.getByRole("radio", { name: "Forest" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Forest" }));
    expect(getWallpaper()).toBe("forest");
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
