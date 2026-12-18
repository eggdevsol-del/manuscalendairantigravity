/**
 * The wallpapers an artist can pick, by id. The one list: the client's design/wallpaper.ts paints them,
 * and the server refuses any other value when the artist saves one.
 */
export const WALLPAPER_IDS = [
  "violet",
  "ocean",
  "sunset",
  "forest",
  "rose",
  "dawn",
  "graphite",
  "white",
] as const;

export type WallpaperId = (typeof WALLPAPER_IDS)[number];

export function isWallpaperId(value: unknown): value is WallpaperId {
  return (
    typeof value === "string" &&
    (WALLPAPER_IDS as readonly string[]).includes(value)
  );
}

/**
 * The wallpaper an artist shows to someone else: only when they turned sharing on, and only an id from
 * the list (a stored value from elsewhere is never passed on).
 */
export function sharedWallpaper(settings: {
  wallpaper?: string | null;
  shareWallpaper?: number | null;
}): WallpaperId | null {
  return settings.shareWallpaper === 1 && isWallpaperId(settings.wallpaper)
    ? settings.wallpaper
    : null;
}
