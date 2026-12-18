import { useEffect } from "react";
import {
  WALLPAPER_IDS,
  isWallpaperId,
  type WallpaperId,
} from "@shared/wallpapers";

/**
 * Wallpapers: the same design in eight colourways (six coloured, Dark and White). The choice is kept on
 * each device; an artist's choice is also kept with their settings, so it follows them to their other
 * devices (an artist who has not picked one since synced wallpapers keeps each device's own).
 * The colours the app paints with are the [data-wall] token blocks at the top of ios-modern.css; the
 * values here are a preview of each one for places that cannot read those tokens. The ids are the one
 * list in shared/wallpapers.ts, which the server checks a saved choice against.
 */
export { WALLPAPER_IDS, isWallpaperId, type WallpaperId };

export interface Wallpaper {
  id: WallpaperId;
  name: string;
  /** Preview gradient, matching the --w1 to --w4 stops in ios-modern.css. */
  background: string;
  accent: string;
  /** Text colour on this wallpaper. */
  ink: string;
  /** A card on this wallpaper, flattened to one colour. */
  card: string;
  /** Light wallpapers take dark ink and a light status bar. */
  scheme: "dark" | "light";
}

const gradient = (a: string, b: string, c: string, d: string) =>
  `linear-gradient(168deg,${a},${b} 34%,${c} 68%,${d})`;

export const WALLPAPERS: Wallpaper[] = [
  {
    id: "violet",
    name: "Midnight",
    background: gradient("#1b1840", "#2e2766", "#4b3592", "#7a4cad"),
    accent: "#ff6a5c",
    ink: "#ffffff",
    card: "#4a4078",
    scheme: "dark",
  },
  {
    id: "ocean",
    name: "Ocean",
    background: gradient("#10427c", "#0d4f88", "#0f6090", "#17799a"),
    accent: "#ff9ed2",
    ink: "#ffffff",
    card: "#2a5677",
    scheme: "dark",
  },
  {
    id: "sunset",
    name: "Sunset",
    background: gradient("#5c1a60", "#8a2458", "#ad3644", "#c2542b"),
    accent: "#8fe3ff",
    ink: "#ffffff",
    card: "#76404b",
    scheme: "dark",
  },
  {
    id: "forest",
    name: "Forest",
    background: gradient("#124c3c", "#17594a", "#1f6a52", "#2f7a55"),
    accent: "#d9c2ff",
    ink: "#ffffff",
    card: "#2f5c4b",
    scheme: "dark",
  },
  {
    id: "rose",
    name: "Rose",
    background: gradient("#6c1c56", "#8e2662", "#b0326e", "#c24a78"),
    accent: "#c8f1ff",
    ink: "#ffffff",
    card: "#7b3f5f",
    scheme: "dark",
  },
  {
    id: "dawn",
    name: "Dawn",
    background: gradient("#5a3c8c", "#8a4a8c", "#b85a80", "#d47a68"),
    accent: "#a9c8ff",
    ink: "#ffffff",
    card: "#77505f",
    scheme: "dark",
  },
  {
    id: "graphite",
    name: "Dark",
    background: gradient("#131417", "#16181c", "#1a1c21", "#1f2127"),
    accent: "#8ab4ff",
    ink: "#ffffff",
    card: "#292b31",
    scheme: "dark",
  },
  {
    id: "white",
    name: "White",
    background: gradient("#fbfbfc", "#f8f8fa", "#f5f5f8", "#f2f3f6"),
    accent: "#4a3aa7",
    ink: "#16181d",
    card: "#ffffff",
    scheme: "light",
  },
];

const KEY = "tattoi-wallpaper";
const EVENT = "tattoi-wallpaper";

export function getWallpaper(): WallpaperId {
  try {
    const v = localStorage.getItem(KEY);
    if (isWallpaperId(v)) return v;
  } catch {}
  return "violet";
}

function paint(id: WallpaperId) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.wall = id;
}

/** Wallpapers another person's screen asked for (an artist's shared one), newest last. */
const overrides: Array<{ id: WallpaperId }> = [];
/** Paints what should be on screen now: the newest override, else this device's choice. */
function repaint() {
  paint(overrides.at(-1)?.id ?? getWallpaper());
}

let booted = false;
/** Bumped by each choice made on this device, so a slower answer from the server never undoes one. */
let choices = 0;

/**
 * Paints a wallpaper. With no id (once, as the app starts) it paints this device's choice and, for a
 * signed-in artist, then takes the one saved with their settings, so a choice made on another device
 * shows here too.
 */
export function applyWallpaper(id?: WallpaperId) {
  if (id) return paint(id);
  repaint();
  if (!booted) {
    booted = true;
    void syncSignedInArtistWallpaper();
  }
}

/** Sends a choice to the server; set by the screen that saves it (see registerWallpaperSaver). */
type Saver = (id: WallpaperId) => unknown;
const savers: Saver[] = [];

/**
 * While the returned function has not been called, each choice made with setWallpaper is also given to
 * `save` (the artist's settings card sends it with their settings). The newest registration wins.
 */
export function registerWallpaperSaver(save: Saver): () => void {
  savers.push(save);
  return () => {
    const at = savers.lastIndexOf(save);
    if (at >= 0) savers.splice(at, 1);
  };
}

/** Stores and announces this device's choice; painted unless another person's wallpaper is showing. */
function keep(id: WallpaperId) {
  try {
    localStorage.setItem(KEY, id);
  } catch {}
  if (!overrides.length) paint(id);
  window.dispatchEvent(new CustomEvent(EVENT, { detail: id }));
}

/**
 * A choice handed to the server that the server has not yet said it kept (the save failed, or the app
 * closed before it went): this device's choice is the newest, so the saved one must not replace it on
 * the next start. Kept with the account it was made for, so another account on this device is not
 * given it.
 */
const UNSYNCED_KEY = "tattoi-wallpaper-unsynced";

function storedUser(): { id: string | null; role: string | null } | null {
  for (const storage of [localStorage, sessionStorage]) {
    try {
      const user = JSON.parse(storage.getItem("user") || "null");
      if (user && typeof user === "object")
        return {
          id: user.id == null ? null : String(user.id),
          role: typeof user.role === "string" ? user.role : null,
        };
    } catch {}
  }
  return null;
}

function markUnsynced(id: WallpaperId) {
  try {
    localStorage.setItem(
      UNSYNCED_KEY,
      JSON.stringify({ id, user: storedUser()?.id ?? null })
    );
  } catch {}
}

/** The choice still waiting to reach the server, when it is this device's choice for this account. */
function unsyncedChoice(): WallpaperId | null {
  try {
    const raw = localStorage.getItem(UNSYNCED_KEY);
    if (!raw) return null;
    const marker = JSON.parse(raw);
    if (
      isWallpaperId(marker?.id) &&
      marker.id === getWallpaper() &&
      (marker.user ?? null) === (storedUser()?.id ?? null)
    )
      return marker.id;
    // a newer choice made with no saver, or another account's: nothing of this account's is waiting
    localStorage.removeItem(UNSYNCED_KEY);
  } catch {}
  return null;
}

/** The server has kept `id`: the device's choice is no longer waiting, unless a newer one is. */
export function markWallpaperSynced(id: WallpaperId) {
  try {
    const marker = JSON.parse(localStorage.getItem(UNSYNCED_KEY) || "null");
    if (marker?.id === id) localStorage.removeItem(UNSYNCED_KEY);
  } catch {}
}

/** This device's choice: kept here, painted at once, and saved to the server for an artist. */
export function setWallpaper(id: WallpaperId) {
  choices += 1;
  keep(id);
  const save = savers.at(-1);
  if (save) {
    markUnsynced(id);
    save(id);
  }
}

/**
 * The wallpaper saved with the artist's settings, taken as this device's choice. Nothing changes when
 * none is saved (each device keeps its own), and nothing is sent back to the server.
 */
export function adoptSavedWallpaper(id: unknown) {
  if (!isWallpaperId(id)) return;
  markWallpaperSynced(id);
  if (id === getWallpaper()) return;
  keep(id);
}

/**
 * For a signed-in artist, reads the wallpaper saved with their settings and takes it. A choice made
 * on this device that never reached the server (a failed save, or the app closed before it went) is
 * newer than the saved one: it stays, and is sent again instead. Quiet on any failure: the device's
 * own choice stays.
 */
export async function syncSignedInArtistWallpaper() {
  try {
    const token =
      localStorage.getItem("authToken") || sessionStorage.getItem("authToken");
    const role = storedUser()?.role;
    if (!token || (role !== "artist" && role !== "admin")) return;
    const before = choices;
    const waiting = unsyncedChoice();
    const { trpcVanilla } = await import("@/lib/trpcVanilla");
    if (waiting) {
      if (choices !== before) return;
      await trpcVanilla.artistSettings.upsert.mutate({ wallpaper: waiting });
      markWallpaperSynced(waiting);
      return;
    }
    const settings = await trpcVanilla.artistSettings.get.query();
    if (choices !== before) return;
    adoptSavedWallpaper(settings?.wallpaper);
  } catch {}
}

/**
 * Shows another person's wallpaper (an artist's shared one) until the returned function is called,
 * which puts back whatever should show then. It never changes this device's choice or what is stored.
 */
export function applyArtistWallpaper(id: WallpaperId): () => void {
  const entry = { id };
  overrides.push(entry);
  paint(id);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const at = overrides.indexOf(entry);
    if (at >= 0) overrides.splice(at, 1);
    repaint();
  };
}

/**
 * Shows an artist's shared wallpaper while the calling screen is open (and `id` is one), and puts back
 * the viewer's own when it closes. Anything that is not a wallpaper id shows nothing new.
 */
export function useArtistWallpaper(id: unknown) {
  const wall = isWallpaperId(id) ? id : null;
  useEffect(() => (wall ? applyArtistWallpaper(wall) : undefined), [wall]);
}

export function onWallpaperChange(fn: (id: WallpaperId) => void) {
  const h = (e: Event) => fn((e as CustomEvent<WallpaperId>).detail);
  window.addEventListener(EVENT, h);
  return () => window.removeEventListener(EVENT, h);
}
