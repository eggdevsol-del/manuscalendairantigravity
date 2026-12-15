import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { WallpaperPicker } from "./WallpaperPicker";
import { WALLPAPERS, applyWallpaper, getWallpaper } from "./wallpaper";

describe("WallpaperPicker", () => {
  beforeEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.wall;
  });

  it("defaults to Midnight", () => {
    render(<WallpaperPicker />);
    expect(screen.getByRole("radio", { name: /Midnight/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  it("re-themes the app and remembers the choice", () => {
    render(<WallpaperPicker />);
    fireEvent.click(screen.getByRole("radio", { name: /Ocean/ }));
    expect(document.documentElement.dataset.wall).toBe("ocean");
    expect(getWallpaper()).toBe("ocean");
    expect(screen.getByRole("radio", { name: /Ocean/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  it("offers the six coloured wallpapers, then Dark and White", () => {
    render(<WallpaperPicker />);
    expect(screen.getAllByRole("radio").map(r => r.textContent)).toEqual([
      "9:41Midnight",
      "9:41Ocean",
      "9:41Sunset",
      "9:41Forest",
      "9:41Rose",
      "9:41Dawn",
      "9:41Dark",
      "9:41White",
    ]);
  });

  it("keeps the saved ids: Dark is graphite, and White is new", () => {
    expect(WALLPAPERS.map(w => w.id)).toEqual([
      "violet",
      "ocean",
      "sunset",
      "forest",
      "rose",
      "dawn",
      "graphite",
      "white",
    ]);
    localStorage.setItem("tattoi-wallpaper", "graphite");
    render(<WallpaperPicker />);
    expect(screen.getByRole("radio", { name: /Dark/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    fireEvent.click(screen.getByRole("radio", { name: /White/ }));
    expect(document.documentElement.dataset.wall).toBe("white");
  });

  it("falls back to Midnight when the saved value is not a wallpaper", () => {
    localStorage.setItem("tattoi-wallpaper", "neon");
    expect(getWallpaper()).toBe("violet");
    applyWallpaper();
    expect(document.documentElement.dataset.wall).toBe("violet");
  });

  it("shows each choice in its own colours", () => {
    const { container } = render(<WallpaperPicker />);
    const phones = Array.from(
      container.querySelectorAll<HTMLElement>(".tf-wallpick-phone")
    );
    expect(phones.map(p => p.dataset.wall)).toEqual(WALLPAPERS.map(w => w.id));
  });

  it("is one tab stop, and the arrow keys choose", () => {
    render(<WallpaperPicker />);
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
