import type { WallpaperId } from "../design/wallpaper";
import { cx } from "./cx";

export interface WallpaperProps {
  /** Show this wallpaper instead of the app's current one (previews). */
  wall?: WallpaperId;
  /** A small still preview inside a positioned box, instead of the fixed layer behind the app. */
  mini?: boolean;
  className?: string;
}

/**
 * The wallpaper: the gradient, two slow drifting lights and the veil that keeps text readable.
 * Mounted once behind the app; with `mini` it fills its nearest positioned parent.
 * The colours come from html[data-wall] (or from `wall` here), so it never needs to re-render.
 */
export function Wallpaper({ wall, mini = false, className }: WallpaperProps) {
  return (
    <div
      className={cx(
        "tf-wall",
        mini ? "tf-wall--mini" : "tf-wall--app",
        className
      )}
      data-wall={wall}
      aria-hidden="true"
    >
      <span className="tf-glow tf-glow--1" />
      <span className="tf-glow tf-glow--2" />
      <span className="tf-wall-scrim" />
    </div>
  );
}
