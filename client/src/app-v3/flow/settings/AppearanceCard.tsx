import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import {
  WALLPAPERS,
  getWallpaper,
  isWallpaperId,
  markWallpaperSynced,
  onWallpaperChange,
  registerWallpaperSaver,
  setWallpaper,
  type WallpaperId,
} from "../../design/wallpaper";
import { Toggle } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icons";
import { Wallpaper } from "../Wallpaper";
import { SavedTick, useSavedTick } from "./SavedTick";
import { useSerialSave } from "./useSerialSave";
import "./settings.css";

/**
 * Settings: the wallpaper. Each choice is a small screen drawn with the kit's own tokens inside its
 * own [data-wall] scope, so it is Home in that wallpaper, not a picture of it: the thin figure, a
 * card and the slide bar. Tapping one re-themes the whole app at once; the choice is kept on this device
 * and, for an artist, saved with their settings so their other devices take it too. An artist can also
 * show it to their clients (off by default).
 */
export function AppearanceCard({ className }: { className?: string }) {
  const { user } = useAuth();
  const artist = user?.role === "artist" || user?.role === "admin";
  // this device's choice: never what is painted, which can still be an artist's shared wallpaper for
  // a moment after leaving their screen
  const [current, setCurrent] = useState<WallpaperId>(getWallpaper);
  useEffect(() => onWallpaperChange(setCurrent), []);
  const tick = useSavedTick();
  const titleId = useId();
  const items = useRef<Array<HTMLButtonElement | null>>([]);

  // an artist's choice is also sent with their settings, newest last (see useSerialSave)
  const utils = trpc.useUtils();
  const settings = trpc.artistSettings.get.useQuery(undefined, {
    enabled: artist,
  });
  const upsert = trpc.artistSettings.upsert.useMutation();
  const [syncError, setSyncError] = useState("");
  const sync = useSerialSave<WallpaperId>({
    send: id => upsert.mutateAsync({ wallpaper: id }),
    onSaved: id => {
      markWallpaperSynced(id);
      setSyncError("");
      utils.artistSettings.get.setData(undefined, (old: any) =>
        old ? { ...old, wallpaper: id } : old
      );
    },
    onError: () =>
      setSyncError(
        "Saved on this device, but it did not reach your other devices. Choose it again to retry."
      ),
  });
  const send = sync.save;
  useEffect(
    () =>
      artist
        ? registerWallpaperSaver(id => send(id, { soon: true }))
        : undefined,
    [artist, send]
  );

  const choose = (id: WallpaperId) => {
    if (id === getWallpaper()) return;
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
        {syncError ? (
          <p className="tf-set-warn" role="alert">
            {syncError}
          </p>
        ) : null}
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
        {artist ? (
          <ShareRow
            stored={settings.data?.shareWallpaper === 1}
            saved={
              isWallpaperId(settings.data?.wallpaper)
                ? settings.data.wallpaper
                : null
            }
            current={current}
            ready={!!settings.data}
          />
        ) : null}
      </section>
    </div>
  );
}

/**
 * "Show my wallpaper to my clients": off by default, so the wallpaper stays on the artist's own
 * devices. On, a client sees it on their booking, in the conversation's details and on the artist's
 * page, and their own comes back when they leave. It saves at once; the switch shows the saved value
 * and, while saving, the value asked for. A failure puts it back and says so. Turning it on before any
 * wallpaper is saved with the settings saves the one on screen, so there is something to show.
 */
function ShareRow({
  stored,
  saved,
  current,
  ready,
}: {
  stored: boolean;
  saved: WallpaperId | null;
  current: WallpaperId;
  ready: boolean;
}) {
  const utils = trpc.useUtils();
  const save = trpc.artistSettings.upsert.useMutation();
  const labelId = useId();
  const [asked, setAsked] = useState<boolean | undefined>(undefined);
  const [error, setError] = useState("");
  const on = asked ?? stored;
  const shown = WALLPAPERS.find(w => w.id === (saved ?? current));
  const change = async (next: boolean) => {
    setError("");
    setAsked(next);
    const wallpaper = next && !saved ? current : undefined;
    try {
      await save.mutateAsync({
        shareWallpaper: next,
        ...(wallpaper ? { wallpaper } : {}),
      });
      if (wallpaper) markWallpaperSynced(wallpaper);
      utils.artistSettings.get.setData(undefined, (old: any) =>
        old
          ? {
              ...old,
              shareWallpaper: next ? 1 : 0,
              ...(wallpaper ? { wallpaper } : {}),
            }
          : old
      );
      void utils.artistSettings.get.invalidate();
      void utils.feed.invalidate();
    } catch {
      setError("Showing your wallpaper did not save. Try again.");
    } finally {
      setAsked(undefined);
    }
  };
  return (
    <>
      <div className="tf-set-rem-row">
        <span className="tf-grow">
          <span className="tf-set-lab" id={labelId}>
            Show my wallpaper to my clients
          </span>
          <span className="tf-cap tf-set-block">
            {on
              ? `Your clients see ${shown?.name ?? "your wallpaper"} on their booking, in your conversation's details and on your page. Their own comes back when they leave.`
              : "Off: your wallpaper stays on your devices. Clients see their own."}
          </span>
        </span>
        <Toggle
          checked={on}
          labelledBy={labelId}
          disabled={!ready || save.isPending}
          onChange={next => void change(next)}
        />
      </div>
      {error ? (
        <p className="tf-set-warn" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}
