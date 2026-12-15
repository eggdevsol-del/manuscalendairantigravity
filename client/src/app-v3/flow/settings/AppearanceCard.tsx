import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  WALLPAPERS,
  getWallpaper,
  isWallpaperId,
  onWallpaperChange,
  setWallpaper,
  type WallpaperId,
} from "../../design/wallpaper";
import { cx } from "../cx";
import { Icon } from "../icons";
import { Wallpaper } from "../Wallpaper";
import { SavedTick, useSavedTick } from "./SavedTick";
import "./settings.css";

/**
 * Settings: the wallpaper. Each choice is a small screen drawn with the kit's own tokens inside its
 * own [data-wall] scope, so it is Home in that wallpaper, not a picture of it: the thin figure, a
 * card and the slide bar. Tapping one re-themes the whole app at once; the choice is kept on this device.
 */
export function AppearanceCard({ className }: { className?: string }) {
  // the wallpaper on screen, which is the saved one unless something applied another for this visit
  const [current, setCurrent] = useState<WallpaperId>(() => {
    const shown = document.documentElement.dataset.wall;
    return isWallpaperId(shown) ? shown : getWallpaper();
  });
  useEffect(() => onWallpaperChange(setCurrent), []);
  const tick = useSavedTick();
  const titleId = useId();
  const items = useRef<Array<HTMLButtonElement | null>>([]);

  const choose = (id: WallpaperId) => {
    if (id === current && id === getWallpaper()) return;
    setWallpaper(id);
    tick.show();
  };
  // a radio group is one tab stop: the arrow keys move through it and choose as they go
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = WALLPAPERS.length - 1;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? index === last
          ? 0
          : index + 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? index === 0
            ? last
            : index - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : -1;
    if (next < 0) return;
    e.preventDefault();
    choose(WALLPAPERS[next].id);
    items.current[next]?.focus();
  };

  return (
    <div className={cx("tf-root", className)}>
      <section className="tf-card tf-set-card" aria-labelledby={titleId}>
        <header className="tf-set-head">
          <div>
            <h2 className="tf-h" id={titleId}>
              Wallpaper
            </h2>
            <p className="tf-sub">Tap one. The whole app changes at once.</p>
          </div>
          <SavedTick on={tick.on} words="Wallpaper saved on this device" />
        </header>
        <div
          className="tf-set-walls"
          role="radiogroup"
          aria-labelledby={titleId}
        >
          {WALLPAPERS.map((w, i) => (
            <button
              key={w.id}
              ref={el => {
                items.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={current === w.id}
              aria-label={w.name}
              tabIndex={current === w.id ? 0 : -1}
              className="tf-set-wall"
              onClick={() => choose(w.id)}
              onKeyDown={e => onKeyDown(e, i)}
            >
              <span className="tf-set-wall-frame" aria-hidden="true">
                <span className="tf-set-wall-screen" data-wall={w.id}>
                  <Wallpaper mini />
                  <span className="tf-set-wall-time">9:41</span>
                  <span className="tf-set-wall-glass">
                    <i />
                    <b />
                  </span>
                  <span className="tf-set-wall-slide">
                    <i />
                  </span>
                </span>
                <span className="tf-set-wall-tick">
                  <Icon name="check" size={13} />
                </span>
              </span>
              <span className="tf-set-wall-name" aria-hidden="true">
                {w.name}
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
