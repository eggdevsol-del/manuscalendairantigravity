import { useCallback, useMemo, useRef, useState } from "react";
import { prefersReducedMotion } from "../motion";
import { FlowSheet } from "../Sheet";
import * as scheduling from "../scheduling";
import { PickDayView, TodayButton, useRiverScroll } from "./CalendarRiver";
import {
  chunkBase,
  chunkOf,
  chunksOfDay,
  dayStart,
  fmtDuration,
  monthName,
  monthOf,
  pickDay,
  readHolds,
  type PickDay,
} from "./riverDays";
import {
  useArtistHours,
  useCalendarChunks,
  useServerFreeTime,
  useWaitlist,
} from "./useRiverData";
import "./calendar.css";

const FIRST_DAYS = 12 * 7;
const MORE_DAYS = 8 * 7;
const LIMIT_DAYS = 2 * 365;

export interface CalendarPickProps {
  open: boolean;
  /** Closed without a time: the scrim, Escape, the close button, Back. */
  onClose: () => void;
  /** The length of the sitting to place. */
  minutes: number;
  /** The appointment being moved: it does not block its own new time, and its own time is not offered. */
  excludeAppointmentId?: number | null;
  /** The client's first name, for the caption: "3 h for Theo". */
  who?: string | null;
  /** The sheet's title. Defaults to "Move to" when moving, else "Pick a time". */
  title?: string;
  /** A time was tapped: the instant it starts, in epoch milliseconds. The sheet closes after. */
  onPick: (start: number) => void;
}

/**
 * The calendar in pick mode, as a sheet that stacks over Move or Quote. Only times the server says it
 * would take glow (appointments.freeSlots, read for the days in view): inside the artist's working
 * hours on their own clock, clear of breaks, of every booking, held move request and offered time, and
 * at least an hour ahead. Sittings and held times stay as quiet landmarks between them.
 */
export function CalendarPick(props: CalendarPickProps) {
  return (
    <FlowSheet
      open={props.open}
      onClose={props.onClose}
      title={
        props.title ?? (props.excludeAppointmentId ? "Move to" : "Pick a time")
      }
      tall
      className="tf-cal-pick-sheet"
    >
      {props.open ? <PickBody {...props} /> : null}
    </FlowSheet>
  );
}

function PickBody({
  minutes,
  excludeAppointmentId,
  who,
  onPick,
  onClose,
}: CalendarPickProps) {
  const hours = useArtistHours();
  const [now] = useState(() => Date.now());
  const zone = hours.zone;
  const todayKey = scheduling.dayKeyOf(now, zone);
  const [count, setCount] = useState(FIRST_DAYS);
  const base = useMemo(() => chunkBase(todayKey), [todayKey]);
  const keys = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => scheduling.addDays(todayKey, i)),
    [todayKey, count]
  );
  const chunks = useMemo(() => {
    const last = chunkOf(
      base,
      dayStart(scheduling.addDays(todayKey, count), zone)
    );
    return Array.from({ length: last + 1 }, (_, i) => i);
  }, [base, todayKey, count, zone]);
  // the artist's own calendar: another studio artist's sittings do not take this artist's time
  const data = useCalendarChunks(base, chunks, { mineOnly: true });
  const waitlist = useWaitlist(now);
  const server = useServerFreeTime({
    from: dayStart(todayKey, zone),
    to: dayStart(scheduling.addDays(todayKey, count), zone),
    minutes,
    excludeAppointmentId,
    enabled: hours.ready,
  });
  const held = useMemo(
    () => readHolds(server.held, zone, now),
    [server.held, zone, now]
  );

  const byDay = useMemo(() => {
    const map = new Map<string, typeof data.sittings>();
    for (const s of data.sittings) {
      const k = scheduling.dayKeyOf(s.start, zone);
      map.set(k, [...(map.get(k) ?? []), s]);
    }
    return map;
  }, [data.sittings, zone]);

  const days = useMemo(
    () =>
      keys.map((key): { day: PickDay; loading: boolean } => {
        const from = dayStart(key, zone);
        const to = dayStart(scheduling.addDays(key, 1), zone);
        const loading =
          !hours.ready ||
          (!waitlist.query.data && !waitlist.query.error) ||
          chunksOfDay(base, key, zone).some(i => !data.readyChunks.has(i)) ||
          (!server.error && !server.readyAt(from));
        return {
          loading,
          day: pickDay({
            key,
            zone,
            now,
            workSchedule: hours.workSchedule,
            minutes,
            sittings: loading ? [] : (byDay.get(key) ?? []),
            // busy time and offers anywhere are passed whole: the rules clip them to the day
            busy: [...data.busy, ...held].filter(
              b => b.start < to && b.end > from
            ),
            offers: waitlist.offers,
            excludeAppointmentId: excludeAppointmentId ?? null,
            // only what the server would take glows. With no hours nothing does; when the server
            // cannot answer, the rules here decide, as the time is checked again before it is sent
            allowed: server.noHours
              ? new Set<number>()
              : server.error
                ? null
                : server.allowed,
          }),
        };
      }),
    [
      keys,
      hours.ready,
      hours.workSchedule,
      waitlist.query.data,
      waitlist.query.error,
      waitlist.offers,
      base,
      zone,
      data.readyChunks,
      data.busy,
      held,
      server.error,
      server.noHours,
      server.allowed,
      server.readyAt,
      byDay,
      now,
      minutes,
      excludeAppointmentId,
    ]
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLElement>(null);
  const [month, setMonth] = useState(() => monthOf(todayKey));
  const [picked, setPicked] = useState<number | null>(null);
  const scroller = useCallback(
    () =>
      scrollRef.current?.closest<HTMLElement>(".tf-sheet-body") ??
      scrollRef.current,
    []
  );
  const headHeight = useCallback(() => headRef.current?.offsetHeight ?? 0, []);
  const river = useRiverScroll({
    scroller,
    list: listRef,
    headHeight,
    fullHeight: headHeight,
    openOn: todayKey,
    todayKey,
    onMonth: setMonth,
    onNearBottom: () =>
      setCount(c => (c < LIMIT_DAYS && c === keys.length ? c + MORE_DAYS : c)),
  });

  const pick = (start: number) => {
    if (picked != null) return;
    setPicked(start);
    // the chosen time lights up for a moment before the sheet goes
    window.setTimeout(
      () => {
        onPick(start);
        onClose();
      },
      prefersReducedMotion() ? 0 : 180
    );
  };

  const caption = `${fmtDuration(minutes)}${who ? ` for ${who}` : ""}. Tap a glowing time`;
  const nothing = !days.some(d => d.loading) && days.every(d => !d.day.count);
  return (
    <div className="tf-cal-pick" ref={scrollRef}>
      <header className="tf-cal-head tf-cal-head--sheet" ref={headRef}>
        <p
          className="tf-figure tf-figure--sm tf-cal-head-month"
          aria-live="polite"
        >
          {monthName(month)} {month.slice(0, 4)}
        </p>
        <p className="tf-figure-cap tf-cal-head-cap">{caption}</p>
        {/* in the header, so the river resting on today never scrolls it out of sight */}
        {hours.query.error ? (
          <p className="tf-cal-note" role="alert">
            Your working hours did not load, so no times can be offered.
          </p>
        ) : data.error ? (
          <p className="tf-cal-note" role="alert">
            Some of your bookings did not load. Close this and try again.
          </p>
        ) : waitlist.error ? (
          <p className="tf-cal-note" role="alert">
            Offers on your waitlist did not load. Close this and try again.
          </p>
        ) : server.noHours ? (
          <p className="tf-cal-note" role="alert">
            Set your working hours first, in Settings, to see free times.
          </p>
        ) : server.error ? (
          <p className="tf-cal-note" role="status">
            Held times could not be checked just now, so a time here may still
            be taken. It is checked again before anything is sent.
          </p>
        ) : nothing ? (
          <p className="tf-cal-note">
            Nothing free for {fmtDuration(minutes)} in the next{" "}
            {Math.round(count / 7)} weeks. Set more working hours in Settings,
            or pick a shorter length.
          </p>
        ) : null}
      </header>
      <div className="tf-cal-river is-pick" ref={listRef}>
        {days.map(({ day, loading }) => (
          <PickDayView
            key={day.key}
            day={day}
            zone={zone}
            minutes={minutes}
            loading={loading}
            picked={picked}
            onPick={pick}
          />
        ))}
      </div>
      <TodayButton
        where={river.todayAt}
        onClick={() => river.goTo(todayKey, true)}
      />
    </div>
  );
}
