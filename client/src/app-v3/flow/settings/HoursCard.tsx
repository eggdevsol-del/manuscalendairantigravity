import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { useArtistSetup } from "@/features/onboarding/ArtistSetupContext";
import { trpc } from "@/lib/trpc";
import { readSchedule, type WorkDay } from "../../data/schedule";
import { Button, TextField, Toggle } from "../controls";
import { cx } from "../cx";
import * as scheduling from "../scheduling";
import { toast } from "../Toast";
import { readableError, useConfirmed } from "../useConfirmed";
import {
  DAY_TYPE_WORDS,
  HOURS_STEP,
  MIN_DAY_MINUTES,
  addBreak,
  changedDays,
  clearBreaks,
  clockWords,
  closeMinutes,
  copyHours,
  dayProblem,
  weekProblem,
  dayType,
  fieldClock,
  hoursWords,
  mergeSchedule,
  nextType,
  readStoredWeek,
  tattooMinutes,
  toMinutes,
  trackRange,
  withHours,
  withType,
} from "./scheduleEdit";
import { readStoredServices, serviceView } from "./servicesEdit";
import { SavedTick, useSavedTick } from "./SavedTick";
import { useSerialSave } from "./useSerialSave";
import "./settings.css";

/** The height of a day's track, in pixels. */
const TRACK_PX = 192;
const DAY_MS = 86400000;
/** How far ahead the next opening is looked for. */
const AHEAD_DAYS = 70;
const SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const LONG = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
const TYPE_WORDS = {
  work: "tattooing",
  design: "design day",
  personal: "personal day",
  off: "off",
} as const;

/** A day's hours in a narrow cell: "8 h", "7½ h", "7¾ h", else "7:40". The cell's label has the words. */
export function shortHours(minutes: number): string {
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  if (!m) return `${h} h`;
  const part = ({ 15: "¼", 30: "½", 45: "¾" } as Record<number, string>)[m];
  if (part) return `${h || ""}${part} h`;
  return `${h}:${String(m).padStart(2, "0")}`;
}

type Break = NonNullable<WorkDay["breaks"]>[number];
type Drag = {
  i: number;
  mode: "start" | "end" | "move";
  y: number;
  base: { start: number; end: number };
  moved: boolean;
};
type Held = { prev: WorkDay[]; next: WorkDay[]; text: string; undone: string };

/**
 * Settings: the working week. Seven bars, one a day, on a 6:00 am to 10:00 pm track: drag the top or
 * the bottom of a bar, or the bar itself. The day's name says what it is for; a tap changes it. The
 * picked day's exact times can be typed below, to any minute and up to midnight; the bars then widen.
 *
 * Outside setup every change is saved on release (keys and taps once they pause), one save at a time,
 * the newest last, on top of the week as stored: personal days, extra breaks and older fields all go
 * back as they came. Copying a day to the others is held for Undo first.
 *
 * In setup (`setup` from the artist-setup step) nothing is saved until Save and continue, which keeps
 * the rule that at least one day must be a working day.
 */
export function HoursCard({
  className,
  id,
}: {
  className?: string;
  id?: string;
}) {
  const setup = useArtistSetup();
  const inSetup = setup?.step === "hours";
  const { user } = useAuth();
  const settings = trpc.artistSettings.get.useQuery();
  const utils = trpc.useUtils();
  const upsert = trpc.artistSettings.upsert.useMutation();
  const [range] = useState(() => ({
    now: Date.now(),
    startDate: new Date(Date.now() - DAY_MS),
    endDate: new Date(Date.now() + (AHEAD_DAYS + 7) * DAY_MS),
  }));
  const calendar = trpc.appointments.getArtistCalendar.useQuery(
    {
      artistId: user?.id ?? "",
      startDate: range.startDate,
      endDate: range.endDate,
    },
    { enabled: !!user?.id }
  );
  const tick = useSavedTick();
  const titleId = useId();

  const row = settings.data as
    | {
        workSchedule?: string | null;
        services?: string | null;
        timeZone?: string | null;
      }
    | undefined;
  const storedRaw = row?.workSchedule ?? null;
  const rawRef = useRef(storedRaw);
  rawRef.current = storedRaw;

  const [days, setDays] = useState<WorkDay[] | null>(null);
  const daysRef = useRef<WorkDay[] | null>(null);
  daysRef.current = days;
  const [unreadable, setUnreadable] = useState(false);
  const [sel, setSel] = useState(() => (new Date().getDay() + 6) % 7);
  const [draft, setDraft] = useState<{
    i: number;
    start: number;
    end: number;
  } | null>(null);
  const [lost, setLost] = useState<Record<number, Break[]>>({});
  // the picked day's times as typed, until they are left and make a day that can be saved
  const [typed, setTyped] = useState<{
    i: number;
    start?: string;
    end?: string;
  } | null>(null);
  const [error, setError] = useState("");
  const [continuing, setContinuing] = useState(false);
  const shownRaw = useRef<string | null | undefined>(undefined);
  const drag = useRef<Drag | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const picked = useRef(false);

  const restore = () => {
    const read = readStoredWeek(rawRef.current);
    if (read) setDays(read);
    shownRaw.current = rawRef.current;
  };
  const saver = useSerialSave<string>({
    send: value => upsert.mutateAsync({ workSchedule: value }),
    onSaved: value => {
      shownRaw.current = value;
      utils.artistSettings.get.setData(undefined, (old: any) =>
        old ? { ...old, workSchedule: value } : old
      );
      tick.show();
      void utils.artistSettings.invalidate();
      void utils.feed.invalidate();
      void setup?.onSaved();
    },
    onError: e => {
      toast(readableError(e), { tone: "attention" });
      // a refusal of the hours themselves stays in view beside them
      if (
        (e as { data?: { code?: string } } | null)?.data?.code === "BAD_REQUEST"
      )
        setError(readableError(e));
      restore();
      void utils.artistSettings.invalidate();
    },
  });
  const held = useConfirmed<Held>({
    // the whole week as it is now, so a change made after the copy is never undone by it
    run: () => {
      const now = daysRef.current;
      if (now) saver.save(mergeSchedule(rawRef.current, now));
    },
    optimistic: ({ prev, next }) => {
      setDays(next);
      return () => setDays(prev);
    },
    text: ({ text }) => text,
    undoneText: ({ undone }) => undone,
  });
  const heldRef = useRef(held);
  heldRef.current = held;
  useEffect(() => () => heldRef.current.flush(), []);

  // follow the stored week, unless a change of this card's own is still on its way
  useEffect(() => {
    if (!row) return;
    if (inSetup && shownRaw.current !== undefined) return;
    if (storedRaw === shownRaw.current) return;
    if (saver.busy || held.pending || drag.current) return;
    const read = readStoredWeek(storedRaw);
    setUnreadable(!read);
    setDays(read ?? readSchedule(storedRaw));
    shownRaw.current = storedRaw;
    if (!picked.current && read) {
      picked.current = true;
      const today = (new Date().getDay() + 6) % 7;
      if (dayType(read[today]) === "off") {
        const first = read.findIndex(d => dayType(d) === "work");
        if (first >= 0) setSel(first);
      }
    }
  }, [row, storedRaw, saver.busy, held.pending, inSetup]);

  // another day picked: times typed on the last one are saved, or let go when they make no day
  useEffect(() => {
    if (!typed || typed.i === sel || commitTyped(true)) return;
    setTyped(null);
    setError("");
  }, [sel, typed]);

  /** Put a changed week on screen and, outside setup, send it. False when it cannot be saved. */
  const apply = (next: WorkDay[], soon = false) => {
    const now = daysRef.current;
    if (!now || unreadable) return false;
    const problem =
      changedDays(now, next)
        .map(i => dayProblem(next[i]))
        .find(Boolean) ||
      weekProblem(rawRef.current, mergeSchedule(rawRef.current, next));
    if (problem) {
      setError(problem);
      return false;
    }
    setError("");
    if (held.state === "held") held.flush();
    setDays(next);
    daysRef.current = next;
    if (!inSetup) saver.save(mergeSchedule(rawRef.current, next), { soon });
    return true;
  };

  const zone = scheduling.scheduleZone(row?.timeZone);
  const shown = useMemo(() => {
    if (!days || !draft) return days;
    return days.map((d, i) =>
      i === draft.i ? withHours(d, draft.start, draft.end, lost[i]).day : d
    );
  }, [days, draft, lost]);
  const preview = useMemo(() => {
    if (!shown) return null;
    const workSchedule = mergeSchedule(storedRaw, shown);
    const rows = (calendar.data ?? []) as unknown as Parameters<
      typeof scheduling.busyFromSittings
    >[0];
    const ctx: scheduling.ScheduleContext = {
      workSchedule,
      timeZone: zone,
      now: range.now,
      busy: scheduling.busyFromSittings(rows),
    };
    const first = (readStoredServices(row?.services) ?? [])
      .map(serviceView)
      .find(s => s.minutes > 0);
    const minutes = first?.minutes ?? 120;
    const slot = scheduling.freeSlots(ctx, {
      minutes,
      limit: 1,
      days: AHEAD_DAYS,
    })[0];
    const today = scheduling.dayKeyOf(range.now, zone);
    const dow = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
    const monday = scheduling.addDays(today, 7 - dow);
    const week = Array.from({ length: 7 }, (_, k) => {
      const key = scheduling.addDays(monday, k);
      const hours = scheduling.dayHours(workSchedule, zone, key);
      return {
        key,
        date: Number(key.slice(8)),
        kind: hours.kind,
        work: hours.workMinutes,
        booked: hours.open ? scheduling.bookedMinutes(ctx, key) : 0,
      };
    });
    return {
      slot,
      what: first?.name
        ? `for ${first.name.trim()}, ${hoursWords(minutes)}`
        : `for a ${hoursWords(minutes)} sitting`,
      week,
    };
  }, [shown, storedRaw, calendar.data, zone, range.now, row?.services]);

  const shell = (body: ReactNode) => (
    <div className={cx("tf-root", className)}>
      <section
        id={id}
        className="tf-card tf-set-card tf-set-card--jump"
        aria-labelledby={titleId}
      >
        <header className="tf-set-head">
          <div>
            <h2 className="tf-h" id={titleId}>
              Hours
            </h2>
            <p className="tf-sub">
              Drag the top or bottom of a bar. Tap a day to change what it is
              for.
            </p>
          </div>
          <SavedTick on={tick.on} words="Hours saved" />
        </header>
        {body}
      </section>
    </div>
  );

  if (!shown || !days) {
    return shell(
      settings.isError ? (
        <div className="tf-set-note" role="alert">
          <span className="tf-sub">Your hours could not be loaded.</span>
          <Button small onClick={() => void settings.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <p className="tf-sub" role="status">
          Loading your hours
        </p>
      )
    );
  }

  const { from, to } = trackRange(days);
  const y = (m: number) => ((m - from) / (to - from)) * TRACK_PX;
  const pxToMinutes = (px: number) =>
    Math.round(((px / TRACK_PX) * (to - from)) / HOURS_STEP) * HOURS_STEP;
  const clamp = (v: number, a: number, b: number) =>
    Math.min(b, Math.max(a, v));

  const range2 = (
    base: { start: number; end: number },
    mode: Drag["mode"],
    dm: number
  ) => {
    const shortest = Math.min(MIN_DAY_MINUTES, base.end - base.start);
    if (mode === "start")
      return {
        start: clamp(base.start + dm, from, base.end - shortest),
        end: base.end,
      };
    if (mode === "end")
      return {
        start: base.start,
        end: clamp(base.end + dm, base.start + shortest, to),
      };
    const d = clamp(dm, from - base.start, to - base.end);
    return { start: base.start + d, end: base.end + d };
  };

  const commitHours = (i: number, start: number, end: number) => {
    const now = daysRef.current;
    if (!now) return false;
    const { day, lost: away } = withHours(now[i], start, end, lost[i]);
    if (!apply(now.map((d, n) => (n === i ? day : d)))) return false;
    setLost(l => ({ ...l, [i]: away }));
    return true;
  };
  /**
   * Save the typed times once they make a day. Times that do not are kept as typed, and `quiet` leaves
   * them unremarked while the other one is still being set. False only when they cannot be saved.
   */
  const commitTyped = (quiet = false): boolean => {
    const now = daysRef.current;
    if (!typed || !now) return true;
    const was = {
      start: toMinutes(now[typed.i].start),
      end: toMinutes(now[typed.i].end),
    };
    // a field left empty goes back to what is saved
    const start = (typed.start ? toMinutes(typed.start) : null) ?? was.start;
    const end = (typed.end ? closeMinutes(typed.end) : null) ?? was.end;
    if (start === null || end === null) {
      if (!quiet) setError(`Choose both times for ${LONG[typed.i]}.`);
      return false;
    }
    if (start === was.start && end === was.end) {
      setTyped(null);
      setError("");
      return true;
    }
    if (quiet && end <= start) return false;
    if (!commitHours(typed.i, start, end)) return false;
    setTyped(null);
    return true;
  };

  const onDown = (
    e: PointerEvent<HTMLElement>,
    i: number,
    mode: Drag["mode"]
  ) => {
    if (e.button || unreadable) return;
    const day = days[i];
    setSel(i);
    if (dayType(day) === "off") return;
    const start = toMinutes(day.start),
      end = toMinutes(day.end);
    if (start === null || end === null || end <= start) return;
    e.stopPropagation();
    e.preventDefault();
    if (mode !== "move")
      (e.currentTarget as HTMLElement).focus({ preventScroll: true });
    drag.current = {
      i,
      mode,
      y: e.clientY,
      base: { start, end },
      moved: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // an older engine without pointer capture still gets the moves over the bar
    }
  };
  const onMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const next = range2(d.base, d.mode, pxToMinutes(e.clientY - d.y));
    if (next.start === d.base.start && next.end === d.base.end && !d.moved)
      return;
    d.moved = true;
    const old = draftRef.current;
    if (
      old &&
      old.i === d.i &&
      old.start === next.start &&
      old.end === next.end
    )
      return;
    draftRef.current = { i: d.i, ...next };
    setDraft(draftRef.current);
  };
  const onUp = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const current = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (
      current &&
      (current.start !== d.base.start || current.end !== d.base.end)
    )
      commitHours(current.i, current.start, current.end);
  };
  const onKey = (
    e: KeyboardEvent<HTMLElement>,
    i: number,
    which: "start" | "end"
  ) => {
    const step = (
      {
        ArrowUp: -15,
        ArrowLeft: -15,
        ArrowDown: 15,
        ArrowRight: 15,
        PageUp: -60,
        PageDown: 60,
      } as Record<string, number>
    )[e.key];
    if (!step || unreadable) return;
    e.preventDefault();
    const day = days[i];
    const start = toMinutes(day.start),
      end = toMinutes(day.end);
    if (start === null || end === null || end <= start) return;
    const next = range2({ start, end }, which, step);
    if (next.start === start && next.end === end) return;
    const { day: changed, lost: away } = withHours(
      day,
      next.start,
      next.end,
      lost[i]
    );
    setLost(l => ({ ...l, [i]: away }));
    apply(
      days.map((d, n) => (n === i ? changed : d)),
      true
    );
  };
  const cycle = (i: number) => {
    setSel(i);
    if (unreadable) return;
    const from = dayType(days[i]);
    const to = nextType(from);
    const next = days.map((d, n) => (n === i ? withType(d, to) : d));
    // closing a bookable day to clients is held for Undo, so a mis-tap on the name costs nothing
    if (from === "work" && !inSetup) {
      if (held.state === "held") held.flush();
      setError("");
      held.confirm({
        prev: days,
        next,
        text:
          to === "off"
            ? `Taking ${LONG[i]} off. No bookings`
            : `Making ${LONG[i]} a ${TYPE_WORDS[to]}. No bookings`,
        undone: `${LONG[i]} stays a Tattoo day`,
      });
      return;
    }
    apply(next, true);
  };

  const day = shown[sel];
  const type = dayType(day);
  const opens = toMinutes(day.start),
    closes = toMinutes(day.end);
  const breaks = (day.breaks ?? []).filter(
    b => toMinutes(b.start) !== null && toMinutes(b.end) !== null
  );
  const away = type === "work" && !breaks.length ? lost[sel]?.[0] : undefined;
  const hoursText =
    opens !== null && closes !== null
      ? `${clockWords(opens)} to ${clockWords(closes)}`
      : "Hours not set";
  const read =
    type === "off"
      ? "Off. No bookings."
      : type === "work"
        ? `${hoursText}, ${hoursWords(tattooMinutes(day))} tattooing`
        : `${type === "design" ? "Design day" : "Personal day"}, no bookings. ${hoursText}`;
  const breakWords = breaks.length
    ? `Break, ${clockWords(toMinutes(breaks[0].start)!)} to ${clockWords(toMinutes(breaks[0].end)!)}${breaks.length > 1 ? `, and ${breaks.length - 1} more` : ""}`
    : "Break";

  const toggleBreak = (on: boolean) => {
    setLost(l => ({ ...l, [sel]: [] }));
    if (on) {
      const next = addBreak(days[sel]);
      if (!next) {
        toast("There is no room for a break in these hours");
        return;
      }
      apply(days.map((d, n) => (n === sel ? next : d)));
    } else if ((days[sel].breaks ?? []).length > 1 && !inSetup) {
      const next = days.map((d, n) => (n === sel ? clearBreaks(d) : d));
      held.confirm({
        prev: days,
        next,
        text: `Taking ${LONG[sel]}’s breaks off`,
        undone: `${LONG[sel]}’s breaks kept`,
      });
    } else apply(days.map((d, n) => (n === sel ? clearBreaks(d) : d)));
  };
  const copy = () => {
    const next = copyHours(days, sel);
    if (!changedDays(days, next).length) {
      toast(`Your working days already have ${LONG[sel]}’s hours`);
      return;
    }
    const problem =
      changedDays(days, next)
        .map(i => dayProblem(next[i]))
        .find(Boolean) ||
      weekProblem(rawRef.current, mergeSchedule(rawRef.current, next));
    if (problem) {
      setError(problem);
      return;
    }
    if (inSetup) {
      setDays(next);
      return;
    }
    held.confirm({
      prev: days,
      next,
      text: `Copying ${LONG[sel]}’s hours to your working days`,
      undone: "Hours put back",
    });
  };

  const finish = async () => {
    // times typed that cannot be saved are never passed over in silence
    if (!commitTyped()) return;
    const days = daysRef.current;
    if (!days) return;
    if (!days.some(d => d.enabled)) {
      setError("Choose at least one working day to continue.");
      return;
    }
    const problem =
      days.map(dayProblem).find(Boolean) ||
      weekProblem(rawRef.current, mergeSchedule(rawRef.current, days));
    if (problem) {
      setError(problem);
      return;
    }
    setError("");
    setContinuing(true);
    try {
      await upsert.mutateAsync({
        workSchedule: mergeSchedule(rawRef.current, days),
      });
      void utils.artistSettings.invalidate();
      void utils.feed.invalidate();
      await setup?.onSaved();
    } catch (e) {
      setError(readableError(e));
    } finally {
      setContinuing(false);
    }
  };

  const slot = preview?.slot;
  return shell(
    <>
      {unreadable ? (
        <p className="tf-set-warn" role="alert">
          Your saved schedule could not be read. It has not been changed.
        </p>
      ) : null}
      <div className="tf-set-next">
        <div className="tf-over">Next opening</div>
        <div className="tf-set-next-when" aria-live="polite">
          {slot
            ? scheduling.whenLabel(slot.start, zone, range.now)
            : "Nothing open"}
        </div>
        <div className="tf-cap">
          {slot
            ? preview?.what
            : type === "off" && !days.some(d => dayType(d) === "work")
              ? "Make a day a Tattoo day to take bookings"
              : `In the next ${AHEAD_DAYS / 7} weeks`}
        </div>
      </div>
      {preview ? (
        <div className="tf-set-wk-box">
          <div className="tf-over" aria-hidden="true">
            Next week, hours open and booked
          </div>
          <div
            className="tf-set-wk"
            role="img"
            aria-label={`Next week, hours open and booked: ${preview.week
              .map(
                (w, k) =>
                  `${LONG[k]} ${w.work ? `${hoursWords(w.work)} open, ${hoursWords(w.booked)} booked` : w.kind === "off" ? "off" : TYPE_WORDS[w.kind]}`
              )
              .join("; ")}`}
          >
            {preview.week.map((w, k) => (
              <span
                key={w.key}
                className={cx(
                  "tf-set-wk-day",
                  !w.work && "is-off",
                  k === sel && "is-sel"
                )}
              >
                <span className="tf-set-wk-dow">{SHORT[k]}</span>
                <b>{w.date}</b>
                <span className="tf-set-wk-bar">
                  <i
                    style={{
                      width: w.work
                        ? `${Math.min(100, (w.booked / w.work) * 100)}%`
                        : "0%",
                    }}
                  />
                </span>
                <span className="tf-set-wk-lab">
                  {w.work ? shortHours(w.work) : DAY_TYPE_WORDS[w.kind]}
                </span>
              </span>
            ))}
          </div>
        </div>
      ) : null}
      <div className="tf-set-hours">
        <div className="tf-set-axis" aria-hidden="true">
          {Array.from(
            { length: Math.floor((to - from) / 240) + 1 },
            (_, k) => from + k * 240
          ).map(m => (
            <span key={m} style={{ top: y(m) }}>
              {clockWords(m % 1440).replace(":00", "")}
            </span>
          ))}
        </div>
        <div className="tf-set-days">
          {shown.map((d, i) => {
            const t = dayType(d);
            const a = toMinutes(d.start),
              z = toMinutes(d.end);
            const ok = a !== null && z !== null && z > a;
            const top = ok ? y(clamp(a!, from, to)) : 0;
            const height = ok ? Math.max(6, y(clamp(z!, from, to)) - top) : 0;
            const inner = Math.max(6, Math.min(14, height / 2 - 5));
            const out = 44 - inner;
            const live = t !== "off" && ok && !unreadable;
            return (
              <div
                key={d.day}
                className={cx(
                  "tf-set-day",
                  i === sel && "is-sel",
                  draft?.i === i && "is-dragging"
                )}
                data-type={t}
              >
                <div
                  className="tf-set-track"
                  onPointerDown={() => setSel(i)}
                  style={{ height: TRACK_PX }}
                >
                  {ok ? (
                    <div
                      className="tf-set-bar"
                      style={{ top, height }}
                      onPointerDown={e => onDown(e, i, "move")}
                      onPointerMove={onMove}
                      onPointerUp={onUp}
                      onPointerCancel={onUp}
                    >
                      {(d.breaks ?? []).map((b, n) => {
                        const ba = toMinutes(b.start),
                          bz = toMinutes(b.end);
                        if (
                          ba === null ||
                          bz === null ||
                          bz <= ba ||
                          ba < a! ||
                          bz > z!
                        )
                          return null;
                        return (
                          <i
                            key={n}
                            className="tf-set-brk"
                            style={{
                              top: y(ba) - top,
                              height: Math.max(3, y(bz) - y(ba)),
                            }}
                          />
                        );
                      })}
                      {(["start", "end"] as const).map(which => (
                        <div
                          key={which}
                          role="slider"
                          tabIndex={live ? 0 : -1}
                          aria-hidden={live ? undefined : true}
                          aria-orientation="vertical"
                          aria-label={`${LONG[i]} ${which === "start" ? "opens at" : "closes at"}`}
                          aria-valuemin={from}
                          aria-valuemax={to}
                          aria-valuenow={which === "start" ? a! : z!}
                          aria-valuetext={clockWords(
                            which === "start" ? a! : z!
                          )}
                          className={cx(
                            "tf-set-h",
                            which === "start"
                              ? "tf-set-h--top"
                              : "tf-set-h--bot"
                          )}
                          style={
                            which === "start"
                              ? {
                                  top: -out,
                                  height: 44,
                                  ["--out" as string]: `${out}px`,
                                }
                              : {
                                  bottom: -out,
                                  height: 44,
                                  ["--out" as string]: `${out}px`,
                                }
                          }
                          onPointerDown={e => onDown(e, i, which)}
                          onPointerMove={onMove}
                          onPointerUp={onUp}
                          onPointerCancel={onUp}
                          onKeyDown={e => onKey(e, i, which)}
                          onFocus={() => setSel(i)}
                        >
                          <i />
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="tf-set-dayname"
                  aria-label={`${LONG[i]}, ${TYPE_WORDS[t]}. Change what it is for`}
                  disabled={unreadable}
                  onClick={() => cycle(i)}
                >
                  <b>{SHORT[i]}</b>
                  <small>{DAY_TYPE_WORDS[t]}</small>
                </button>
              </div>
            );
          })}
        </div>
      </div>
      <div className="tf-set-read">
        <p className="tf-set-read-line">
          <b>{LONG[sel]}</b> <span>{read}</span>
        </p>
        {type !== "off" && !unreadable ? (
          <div
            className="tf-set-exact"
            role="group"
            aria-label={`${LONG[sel]}, exact times`}
            onBlur={e =>
              void commitTyped(
                e.currentTarget.contains(e.relatedTarget as Node | null)
              )
            }
          >
            <TextField
              label="Opens"
              type="time"
              value={typed?.start ?? fieldClock(opens)}
              onChange={start => setTyped(t => ({ ...t, i: sel, start }))}
              onEnter={() => void commitTyped()}
            />
            <TextField
              label="Closes"
              type="time"
              value={typed?.end ?? fieldClock(closes)}
              onChange={end => setTyped(t => ({ ...t, i: sel, end }))}
              onEnter={() => void commitTyped()}
            />
          </div>
        ) : null}
        {type === "work" && !unreadable ? (
          <div className="tf-line tf-line--between tf-set-ctl">
            <span className="tf-set-lab" id={`${titleId}-brk`}>
              {breakWords}
            </span>
            <Toggle
              checked={breaks.length > 0}
              labelledBy={`${titleId}-brk`}
              onChange={toggleBreak}
            />
          </div>
        ) : null}
        {away ? (
          <p className="tf-cap" role="status">
            Your {clockWords(toMinutes(away.start) ?? 0)} break no longer fits
            these hours. It comes back when they do.
          </p>
        ) : null}
        <Button
          small
          icon="copy"
          disabled={type !== "work" || unreadable}
          onClick={copy}
        >
          Copy {SHORT[sel]} to all working days
        </Button>
        {error ? (
          <p className="tf-set-warn" role="alert">
            {error}
          </p>
        ) : null}
        {inSetup ? (
          <Button
            kind="primary"
            big
            disabled={continuing || unreadable}
            onClick={() => void finish()}
          >
            {continuing ? "Saving" : "Save and continue"}
          </Button>
        ) : null}
      </div>
    </>
  );
}
