import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { tierOf } from "../home/homeData";
import * as scheduling from "../scheduling";
import {
  readSitting,
  type SittingRef,
  type SittingView,
  type SummaryLike,
} from "./sittingData";

const HOUR = 3600000;
const DAY = 24 * HOUR;

/** The present, redrawn each minute, so phases change on their own. */
export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/** A start time as milliseconds, or null. */
const startOf = (value: SittingRef["startsAt"]) => {
  if (value == null) return null;
  const t =
    typeof value === "number"
      ? value
      : new Date(
          typeof value === "string" && !/[zZ]|[+-]\d\d:?\d\d$/.test(value)
            ? `${value.replace(" ", "T")}Z`
            : value
        ).getTime();
  return Number.isFinite(t) ? t : null;
};

export type SittingLoad = "loading" | "ready" | "missing" | "error";

/**
 * Everything the Sitting sheet reads: the artist's settings (hours, zone, plan), the project summary
 * when the sitting has a conversation, and the calendar row of its day (photo, arrival, payment method).
 */
export function useSitting(ref: SittingRef) {
  const { user } = useAuth();
  const now = useMinute();
  const settings = trpc.artistSettings.get.useQuery();
  const conversationId =
    ref.conversationId || Number(ref.row?.conversationId) || 0;
  const summary = trpc.projects.summary.useQuery(
    { conversationId },
    { enabled: conversationId > 0 }
  );
  const session = summary.data?.sessions.find(s => s.id === ref.appointmentId);
  const hinted =
    startOf(ref.startsAt) ??
    startOf(ref.row?.startTime) ??
    startOf(session?.startsAt ?? null);
  // a day either side of the start, kept steady so the query is not asked again each render
  const span = useMemo(() => {
    if (hinted == null) {
      const today = Math.floor(Date.now() / DAY) * DAY;
      return {
        start: new Date(today - 60 * DAY),
        end: new Date(today + 180 * DAY),
      };
    }
    const day = Math.floor(hinted / DAY) * DAY;
    return { start: new Date(day - DAY), end: new Date(day + 2 * DAY) };
  }, [hinted]);
  // with a conversation, the summary says when it is; without one, the wide window finds it
  const waitForSummary =
    hinted == null && conversationId > 0 && summary.isLoading;
  const calendar = trpc.appointments.getArtistCalendar.useQuery(
    {
      artistId: user?.id ?? "",
      startDate: span.start,
      endDate: span.end,
    },
    { enabled: !!user?.id && !waitForSummary }
  );
  const fetched = (calendar.data as Record<string, any>[] | undefined)?.find(
    r => r?.id === ref.appointmentId
  );
  const row = fetched ?? ref.row ?? null;
  const artistZone = (settings.data as { timeZone?: string | null } | undefined)
    ?.timeZone;
  const view: SittingView | null = useMemo(
    () =>
      readSitting({
        id: ref.appointmentId,
        row,
        summary: (summary.data as SummaryLike | undefined) ?? null,
        artistZone,
        now,
      }),
    [ref.appointmentId, row, summary.data, artistZone, now]
  );
  const utils = trpc.useUtils();
  // every appointments read: the calendar and the free times and busy ranges (freeSlots) that Move,
  // the calendar's pick mode and the river draw, so a moved sitting frees its old time everywhere
  const refresh = useCallback(
    () =>
      Promise.all([
        utils.appointments.invalidate(),
        utils.projects.summary.invalidate(),
      ]),
    [utils]
  );
  const retry = () => {
    if (calendar.error) void calendar.refetch();
    if (summary.error) void summary.refetch();
    if (settings.error) void settings.refetch();
  };
  const loading =
    (conversationId > 0 && summary.isLoading) ||
    (!!user?.id && calendar.isLoading && !row);
  const load: SittingLoad = view
    ? "ready"
    : loading || !user
      ? "loading"
      : calendar.error || summary.error
        ? "error"
        : "missing";
  return {
    view,
    load,
    now,
    summary: (summary.data as SummaryLike | undefined) ?? null,
    summaryLoading: conversationId > 0 && summary.isLoading,
    /** The calendar around the sitting's day, as loaded. */
    dayRows: (calendar.data as Record<string, any>[] | undefined) ?? null,
    settings: settings.data as
      | {
          workSchedule?: unknown;
          timeZone?: string | null;
          subscriptionTier?: string | null;
          services?: unknown;
        }
      | undefined,
    tier: tierOf(settings.data?.subscriptionTier),
    artistZone: scheduling.scheduleZone(artistZone),
    error: calendar.error ?? summary.error ?? null,
    /** The calendar of the sitting's day could not be read, so whether its time is free is unknown. */
    dayError: calendar.error ?? null,
    /** The artist's settings (hours, zone) could not be read, so no free time can be worked out. */
    settingsError: settings.error ?? null,
    refresh,
    retry,
  };
}

export type SittingData = ReturnType<typeof useSitting>;
