import { trpc } from "@/lib/trpc";
import { scheduleZone } from "../scheduling";

type Settings = {
  data?: { timeZone?: string | null } | null;
  isLoading?: boolean;
};
type Read = {
  useQuery?: (input?: undefined, options?: { enabled?: boolean }) => Settings;
};
/** Whether this build's API has the artist's settings (it always does; a stand-in API in a test may not). */
const settingsQuery = () =>
  (trpc as unknown as { artistSettings?: { get?: Read } }).artistSettings?.get;

const readSettings = (enabled: boolean): Settings =>
  settingsQuery()!.useQuery!(undefined, { enabled });
const noSettings = (): Settings => ({});
const useSettings: (enabled: boolean) => Settings =
  typeof settingsQuery()?.useQuery === "function" ? readSettings : noSettings;

/**
 * The signed-in artist's saved zone, for their own screens: days and times there are on this clock, and
 * never the device's. `ready` is false until the settings have answered, so a screen can wait rather
 * than show a day it may have to correct; without an answer the business default stands in. `known` is the
 * saved zone once it has loaded, else null, for a screen that has another clock to fall back to (a
 * sitting's own). A screen both sides open passes `enabled` for the artist's.
 */
export function useArtistZone({ enabled = true } = {}): {
  zone: string;
  ready: boolean;
  known: string | null;
} {
  const settings = useSettings(enabled);
  const saved = enabled ? settings.data?.timeZone : null;
  return {
    zone: scheduleZone(settings.data?.timeZone),
    ready: !settings.isLoading,
    known: saved ? scheduleZone(saved) : null,
  };
}
