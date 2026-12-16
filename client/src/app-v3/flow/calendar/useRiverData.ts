import { useCallback, useMemo } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { resolveDepositPercentage, type PaymentTier } from "@shared/fees";
import { tierOf } from "../home/homeData";
import * as scheduling from "../scheduling";
import {
  chunkRange,
  readOffers,
  readRows,
  type WaitlistRow,
} from "./riverDays";

/** A saved service with its name, as artistSettings stores it: length in minutes, price in dollars. */
export interface NamedService extends scheduling.PricedService {
  name: string;
}

function readNamedServices(raw: unknown): NamedService[] {
  let list = raw;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const priced = scheduling.readServices(list);
  return list.map((item, i) => ({
    ...priced[i],
    name: String((item as { name?: unknown })?.name || "Sitting"),
  }));
}

/** The artist's hours, zone, services and deposit rule, as the server reads them. */
export function useArtistHours() {
  const { user } = useAuth();
  const settings = trpc.artistSettings.get.useQuery(undefined, {
    enabled: !!user,
  });
  const data = settings.data as
    | {
        workSchedule?: unknown;
        services?: unknown;
        timeZone?: string | null;
        subscriptionTier?: string | null;
        depositPercentage?: number | null;
      }
    | undefined;
  const zone = scheduling.scheduleZone(data?.timeZone);
  const services = useMemo(
    () => readNamedServices(data?.services),
    [data?.services]
  );
  const tier: PaymentTier = tierOf(data?.subscriptionTier);
  return {
    query: settings,
    /** Settings are in (or failed, in which case the defaults stand): days can be laid out. */
    ready: settings.data !== undefined || !!settings.error,
    zone,
    workSchedule: data?.workSchedule,
    services,
    tier,
    depositPct: resolveDepositPercentage(tier, data?.depositPercentage),
  };
}

/**
 * The bookings of the chunks asked for, fetched four weeks a query, so chunks already loaded stay
 * cached as the river grows. With a studio the studio's calendar is read too. `ready(i)` is true once
 * every query of chunk i has answered.
 */
export function useCalendarChunks(
  base: number,
  chunks: readonly number[],
  options: { studioId?: string | null; mineOnly?: boolean } = {}
) {
  const { user } = useAuth();
  const artistLike = user?.role === "artist" || user?.role === "admin";
  const studioId = options.mineOnly ? null : (options.studioId ?? null);
  const mine = trpc.useQueries(t =>
    chunks.map(i =>
      t.appointments.getArtistCalendar(
        { artistId: user?.id ?? "", ...chunkRange(base, i) },
        { enabled: artistLike && !!user?.id }
      )
    )
  );
  const shared = trpc.useQueries(t =>
    chunks.map(i =>
      t.appointments.getStudioCalendar(
        { studioId: studioId ?? "", ...chunkRange(base, i) },
        { enabled: !!studioId }
      )
    )
  );
  const stamp = [...mine, ...shared].map(q => q.dataUpdatedAt).join();
  const read = useMemo(
    () => {
      const rows: Record<string, any>[] = [];
      for (const q of [...mine, ...shared])
        for (const row of (q.data as Record<string, any>[] | undefined) ?? [])
          rows.push(row);
      return readRows(rows);
    },
    // the query objects are new each render; their data is what matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stamp]
  );
  const readyChunks = useMemo(() => {
    const set = new Set<number>();
    chunks.forEach((i, n) => {
      if (
        mine[n]?.data !== undefined &&
        (!studioId || shared[n]?.data !== undefined)
      )
        set.add(i);
    });
    return set;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, chunks, studioId]);
  const error = [...mine, ...shared].find(q => q.error)?.error ?? null;
  const loading = [...mine, ...shared].some(q => q.isLoading);
  const all = [...mine, ...shared];
  const refetch = useCallback(() => {
    all.forEach(q => void q.refetch());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, chunks.join()]);
  return { ...read, readyChunks, error, loading, refetch };
}

/** The artist's waitlist and the times it has been offered. */
export function useWaitlist(now: number) {
  const { user } = useAuth();
  const artistLike = user?.role === "artist" || user?.role === "admin";
  const list = trpc.waitlist.list.useQuery(undefined, {
    enabled: artistLike,
    refetchInterval: 60000,
  });
  const rows = list.data as WaitlistRow[] | undefined;
  // a minute is fine enough for lapsing offers, and keeps the list from being rebuilt every tick
  const minute = Math.floor(now / 60000);
  const offers = useMemo(
    () => readOffers(rows, minute * 60000),
    [rows, minute]
  );
  // a failed list is not an empty one: callers say so rather than calling offered times free
  return { query: list, rows: rows ?? [], offers, error: list.error ?? null };
}
