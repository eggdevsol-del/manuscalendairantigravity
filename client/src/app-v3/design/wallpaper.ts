/**
 * Wallpapers: the same design in eight colourways (six coloured, Dark and White). The choice is per device.
 * The colours the app paints with are the [data-wall] token blocks at the top of ios-modern.css; the
 * values here are a preview of each one for places that cannot read those tokens.
 */
export type WallpaperId =
  | "violet"
  | "ocean"
  | "sunset"
  | "forest"
  | "rose"
  | "dawn"
  | "graphite"
  | "white";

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

export function isWallpaperId(value: unknown): value is WallpaperId {
  return WALLPAPERS.some(w => w.id === value);
}

export function getWallpaper(): WallpaperId {
  try {
    const v = localStorage.getItem(KEY);
    if (isWallpaperId(v)) return v;
  } catch {}
  return "violet";
}

export function applyWallpaper(id: WallpaperId = getWallpaper()) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.wall = id;
}

export function setWallpaper(id: WallpaperId) {
  try {
    localStorage.setItem(KEY, id);
  } catch {}
  applyWallpaper(id);
  window.dispatchEvent(new CustomEvent(EVENT, { detail: id }));
}

export function onWallpaperChange(fn: (id: WallpaperId) => void) {
  const h = (e: Event) => fn((e as CustomEvent<WallpaperId>).detail);
  window.addEventListener(EVENT, h);
  return () => window.removeEventListener(EVENT, h);
}
