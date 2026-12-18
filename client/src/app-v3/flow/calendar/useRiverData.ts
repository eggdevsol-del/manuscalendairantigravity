import { useCallback, useMemo } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import {
  resolveDepositPercentage,
  resolvePaymentTier,
  type PaymentTier,
} from "@shared/fees";
import { tierOf } from "../home/homeData";
import * as scheduling from "../scheduling";
import {
  chunkRange,
  readBoard,
  readHolds,
  readOffers,
  readRows,
  type BoardRow,
  type RiverBusy,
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
  // the plan the server charges by: a lapsed subscription is Free even while subscriptionTier still
  // says Pro, and an offer's deposit is judged on it. Only if it cannot be read does the saved tier stand.
  const plan = trpc.billing.subscriptionStatus.useQuery(undefined, {
    enabled: !!user,
  });
  const planTier = (plan.data as { tier?: string | null } | undefined)?.tier;
  const tier: PaymentTier = planTier
    ? resolvePaymentTier(planTier)
    : tierOf(data?.subscriptionTier);
  return {
    query: settings,
    /**
     * Settings and the plan are in (or failed, in which case the defaults stand): days can be laid
     * out, and a deposit worked out from them is one the server takes.
     */
    ready:
      (settings.data !== undefined || !!settings.error) &&
      (plan.data !== undefined || !!plan.error),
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
  options: {
    studioId?: string | null;
    mineOnly?: boolean;
    /**
     * Also read the artist's quotes waiting for a deposit and the times held for move requests, and
     * draw them as busy time. Default: on, except for the artist's own picker (mineOnly).
     */
    held?: boolean;
  } = {}
) {
  const { user } = useAuth();
  const artistLike = user?.role === "artist" || user?.role === "admin";
  const studioId = options.mineOnly ? null : (options.studioId ?? null);
  const held = (options.held ?? !options.mineOnly) && artistLike;
  const mine = trpc.useQueries(t =>
    chunks.map(i =>
      t.appointments.getArtistCalendar(
        // legacy 'pending' rows hold time on the server too, so they are drawn, as waiting for a
        // deposit (readRows): never as a sitting, never in the money
        {
          artistId: user?.id ?? "",
          ...chunkRange(base, i),
          includePending: true,
        },
        { enabled: artistLike && !!user?.id }
      )
    )
  );
  const board = trpc.useQueries(t =>
    chunks.map(i => {
      const range = chunkRange(base, i);
      return t.sessionPlans.artistBoard(
        { from: range.startDate, to: range.endDate },
        { enabled: held }
      );
    })
  );
  // the server's busy time for the chunk; only its held move requests are new to the river
  const holds = trpc.useQueries(t =>
    chunks.map(i => {
      const range = chunkRange(base, i);
      return t.appointments.freeSlots(
        {
          from: range.startDate,
          to: range.endDate,
          minutes: 60,
          // the calendar rows already carry the connected calendar's events
          includeExternal: false,
        },
        // no working hours is an answer, not a fault: nothing is held then either
        { enabled: held, retry: false }
      );
    })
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
  const heldStamp = [...board, ...holds].map(q => q.dataUpdatedAt).join();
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
  const heldBusy = useMemo(
    () => {
      if (!held) return [] as RiverBusy[];
      const rows: BoardRow[] = [];
      for (const q of board)
        for (const row of (q.data as { items?: BoardRow[] } | undefined)
          ?.items ?? [])
          rows.push(row);
      const ranges: scheduling.ServerBusy[] = [];
      let zone = "";
      for (const q of holds) {
        const data = q.data as
          | { timeZone?: string; busy?: scheduling.ServerBusy[] }
          | undefined;
        if (data?.timeZone) zone = data.timeZone;
        for (const range of data?.busy ?? []) ranges.push(range);
      }
      return [
        ...readBoard(rows),
        ...readHolds(ranges, scheduling.scheduleZone(zone), Date.now()),
      ];
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [heldStamp, held]
  );
  const busy = useMemo(
    () =>
      heldBusy.length
        ? [...read.busy, ...heldBusy].sort((a, b) => a.start - b.start)
        : read.busy,
    [read.busy, heldBusy]
  );
  const readyChunks = useMemo(() => {
    const set = new Set<number>();
    chunks.forEach((i, n) => {
      if (
        mine[n]?.data !== undefined &&
        (!studioId || shared[n]?.data !== undefined) &&
        // a quote's dates are known before the day is drawn, so free time never shows under one
        (!held || board[n]?.data !== undefined || !!board[n]?.error)
      )
        set.add(i);
    });
    return set;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, heldStamp, chunks, studioId, held]);
  const error = [...mine, ...shared].find(q => q.error)?.error ?? null;
  const loading = [...mine, ...shared].some(q => q.isLoading);
  const all = [...mine, ...shared, ...board, ...holds];
  const refetch = useCallback(() => {
    all.forEach(q => void q.refetch());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, chunks.join()]);
  return {
    ...read,
    busy,
    readyChunks,
    error,
    /** The quotes or held times could not be read: the river is drawn without them. */
    heldError:
      [...board, ...holds].find(
        q =>
          q.error &&
          (q.error as { data?: { code?: string } }).data?.code !==
            "PRECONDITION_FAILED"
      )?.error ?? null,
    loading,
    refetch,
  };
}

/** appointments.freeSlots reads at most 56 days a query. */
export const FREE_SLOT_WINDOW_DAYS = 56;
const WINDOW_MS = FREE_SLOT_WINDOW_DAYS * 24 * 3600000;

export interface ServerFreeTimeOptions {
  /** The first moment to look at, epoch milliseconds. */
  from: number;
  /** The end of the look, epoch milliseconds. Read in windows of 56 days. */
  to: number;
  /** Length of the sitting, 15 minutes to a day. */
  minutes: number;
  /** The sitting being moved: its own time and its own move request do not block it. */
  excludeAppointmentId?: number | null;
  /** The quote being replaced. */
  excludePlanId?: number | null;
  enabled?: boolean;
}

/**
 * The starts the server would take for a sitting of `minutes`, and the busy time behind them, from
 * appointments.freeSlots: the same busy time every write is checked against. Read in 56-day windows
 * from `from`. `readyAt(t)` says whether the window holding t has answered; `allowed` is every start
 * the server returned; `busy` is the server's ranges for the engine, `held` the same in the server's
 * words. `noHours` is the server's "Set your working hours first".
 */
export function useServerFreeTime(o: ServerFreeTimeOptions) {
  const { user } = useAuth();
  const artistLike = user?.role === "artist" || user?.role === "admin";
  const minutes = Math.round(o.minutes);
  const enabled =
    (o.enabled ?? true) &&
    artistLike &&
    Number.isFinite(o.from) &&
    o.to > o.from &&
    minutes >= 15 &&
    minutes <= 1440;
  const windows = useMemo(() => {
    if (!enabled) return [] as { from: number; to: number }[];
    const out: { from: number; to: number }[] = [];
    for (let at = o.from; at < o.to && out.length < 20; at += WINDOW_MS)
      out.push({ from: at, to: Math.min(o.to, at + WINDOW_MS) });
    return out;
  }, [enabled, o.from, o.to]);
  const queries = trpc.useQueries(t =>
    windows.map(w =>
      t.appointments.freeSlots(
        {
          from: new Date(w.from),
          to: new Date(w.to),
          minutes,
          ...(o.excludeAppointmentId
            ? { excludeAppointmentId: o.excludeAppointmentId }
            : {}),
          ...(o.excludePlanId ? { excludePlanId: o.excludePlanId } : {}),
        },
        { enabled, retry: false }
      )
    )
  );
  const stamp = queries.map(q => q.dataUpdatedAt).join();
  const merged = useMemo(
    () => {
      const allowed = new Set<number>();
      const held: scheduling.ServerBusy[] = [];
      let timeZone: string | null = null;
      for (const q of queries) {
        const data = q.data as
          | {
              timeZone: string;
              slots: { start: string; end: string }[];
              busy: scheduling.ServerBusy[];
            }
          | undefined;
        if (!data) continue;
        timeZone = data.timeZone;
        for (const slot of data.slots) allowed.add(Date.parse(slot.start));
        held.push(...data.busy);
      }
      return {
        allowed,
        held,
        busy: scheduling.busyFromServer(held),
        timeZone,
      };
    },
    // the query objects are new each render; their data is what matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stamp]
  );
  const error = queries.find(q => q.error)?.error ?? null;
  const noHours =
    !!error &&
    (error as { data?: { code?: string } }).data?.code ===
      "PRECONDITION_FAILED";
  const readyAt = useCallback(
    (t: number) =>
      windows.some(
        (w, n) => t >= w.from && t < w.to && queries[n]?.data !== undefined
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [windows, stamp]
  );
  const refetch = useCallback(
    () => Promise.all(queries.map(q => q.refetch())),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stamp, windows]
  );
  return {
    ...merged,
    /** Every window has answered. */
    ready: enabled && queries.every(q => q.data !== undefined),
    readyAt,
    error,
    noHours,
    loading: queries.some(q => q.isLoading),
    refetch,
  };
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
