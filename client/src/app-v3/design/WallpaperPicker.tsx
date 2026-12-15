import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Wallpaper } from "../flow/Wallpaper";
import {
  WALLPAPERS,
  getWallpaper,
  onWallpaperChange,
  setWallpaper,
  type WallpaperId,
} from "./wallpaper";

/** Live display: each wallpaper is shown as a tiny screen in its own colours. Tapping one re-themes the app at once. */
export function WallpaperPicker() {
  const [current, setCurrent] = useState<WallpaperId>(getWallpaper);
  useEffect(() => onWallpaperChange(setCurrent), []);
  const active = WALLPAPERS.find(w => w.id === current) ?? WALLPAPERS[0];
  const items = useRef<Array<HTMLButtonElement | null>>([]);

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
    setWallpaper(WALLPAPERS[next].id);
    items.current[next]?.focus();
  };

  return (
    <div className="tf-root tf-wallpick">
      <p className="tf-wallpick-now">
        <span className="tf-over">Wallpaper</span>
        <b>{active.name}</b>
      </p>
      <div
        className="tf-wallpick-grid"
        role="radiogroup"
        aria-label="Wallpaper"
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
            tabIndex={current === w.id ? 0 : -1}
            className="tf-wallpick-item"
            onClick={() => setWallpaper(w.id)}
            onKeyDown={e => onKeyDown(e, i)}
          >
            <span className="tf-wallpick-frame" aria-hidden="true">
              <span className="tf-wallpick-phone" data-wall={w.id}>
                <Wallpaper mini />
                <span className="tf-wallpick-fig">9:41</span>
                <span className="tf-wallpick-card" />
                <span className="tf-wallpick-card" />
                <span className="tf-wallpick-pill" />
              </span>
            </span>
            <span>{w.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
