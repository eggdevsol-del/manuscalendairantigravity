import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { getAssetUrl } from "@/lib/assets";
import { trpc } from "@/lib/trpc";
import { cx } from "../cx";
import { formatAudShort } from "../money";
import { prefersReducedMotion } from "../motion";
import { BLOCK_PX_PER_HOUR, SittingBlock, blockHeight } from "../Photo";
import { Icon } from "../icons";
import { Ring, hueOf } from "../Ring";
import * as scheduling from "../scheduling";
import {
  CANCELLED_WORDS,
  afterComma,
  dayLong,
  dayShort,
  dayStart,
  readCancelled,
  durNoWrap,
  fmtDuration,
  fullRange,
  monthName,
  monthOf,
  offerWords,
  shortRange,
  thinSlots,
  type DayModel,
  type PickDay,
  type RiverBusy,
  type RiverSitting,
  type Segment,
} from "./riverDays";

const PX = BLOCK_PX_PER_HOUR / 60;

/* ---------------------------------------------------------------- today's cancellations */

/**
 * Today's sittings cancelled today, each as a quiet line under the day: "Cancelled, the time is open
 * again". Read with its own small query (today only, includeCancelledSince midnight), so the river's
 * own queries and what they draw stay as they are. The freed time is already drawn as free.
 */
export function TodayCancelled({
  dayKey,
  zone,
}: {
  dayKey: string;
  zone: string;
}) {
  const { user } = useAuth();
  const artistLike = user?.role === "artist" || user?.role === "admin";
  const since = dayStart(dayKey, zone);
  const until = dayStart(scheduling.addDays(dayKey, 1), zone);
  const [query] = trpc.useQueries(t => [
    t.appointments.getArtistCalendar(
      {
        artistId: user?.id ?? "",
        startDate: new Date(since),
        endDate: new Date(until),
        includeCancelledSince: new Date(since),
      },
      { enabled: artistLike && !!user?.id }
    ),
  ]);
  const cancelled = readCancelled(
    query?.data as Record<string, unknown>[] | undefined,
    dayKey,
    zone,
    since
  );
  if (!cancelled.length) return null;
  return (
    <div className="tf-cal-cancelled" role="group" aria-label="Cancelled today">
      {cancelled.map(c => (
        <p key={c.id} className="tf-cal-quiet">
          <b>{CANCELLED_WORDS}:</b>{" "}
          {`${c.first === "Client" ? c.name : c.first}, ${shortRange(c.start, c.end, zone)}`}
        </p>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- shared pieces */

function DayName({ dayKey, isToday }: { dayKey: string; isToday: boolean }) {
  const [dow, ...rest] = dayShort(dayKey).split(" ");
  return (
    <span className="tf-cal-day-name">
      <b>{isToday ? "Today" : dow}</b> {isToday ? `${dow} ` : ""}
      {rest.join(" ")}
    </span>
  );
}

function MonthMark({ dayKey }: { dayKey: string }) {
  return (
    <h2 className="tf-cal-month">
      {monthName(monthOf(dayKey))} <span>{dayKey.slice(0, 4)}</span>
    </h2>
  );
}

function DayRing({ booked, work }: { booked: number; work: number }) {
  if (!work) return <span className="tf-cal-ring-none" aria-hidden="true" />;
  return (
    <Ring
      value={booked / work}
      size={26}
      stroke={3.5}
      className="tf-cal-ring"
      ariaLabel={`${fmtDuration(booked)} booked of ${fmtDuration(work)}`}
    />
  );
}

function blockSub(s: RiverSitting, zone: string) {
  return `${s.total > 1 ? `${s.index} of ${s.total}, ` : ""}${shortRange(s.start, s.end, zone)}`;
}

/** A booking in the river: its photo, sized to its length, with the time and the money in words. */
function RiverBlock({
  sitting: s,
  zone,
  height,
  sub,
  onClick,
  className,
}: {
  sitting: RiverSitting;
  zone: string;
  height?: number;
  sub?: string;
  onClick?: () => void;
  className?: string;
}) {
  const px = height ?? blockHeight(s.minutes);
  const words = sub ?? blockSub(s, zone);
  return (
    <SittingBlock
      src={s.imageUrl ? getAssetUrl(s.imageUrl) : null}
      hue={hueOf(s.name)}
      name={s.first === "Client" ? s.name : s.first}
      sub={words}
      minutes={s.minutes}
      height={px}
      state={s.state}
      pay={s.pay}
      onClick={onClick}
      label={
        onClick
          ? `${s.name}, ${s.service}, ${dayLong(dayKeyIn(s.start, zone))}, ${fullRange(s.start, s.end, zone)}`
          : undefined
      }
      className={cx(
        "tf-cal-block",
        px < 90 && "tf-cal-block--short",
        px < 120 && "is-brief",
        className
      )}
    />
  );
}
const dayKeyIn = (t: number, zone: string) => scheduling.dayKeyOf(t, zone);

/* ---------------------------------------------------------------- the now-line */

/**
 * The now-line across today's body, at the height for the time: inside a sitting by how far through
 * it is, between pieces at the gap. Before the first piece the line has a lane of its own, so its
 * time never sits on a photo.
 */
function useNowLine(
  body: RefObject<HTMLDivElement | null>,
  now: number,
  zone: string,
  layoutKey: string
) {
  const line = useRef<HTMLDivElement>(null);
  const [early, setEarly] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    const ln = line.current;
    if (!el || !ln) return;
    const m = scheduling.minuteOfDay(now, zone);
    const kids = [...el.querySelectorAll<HTMLElement>("[data-s]")];
    const first = kids.length ? Number(kids[0].dataset.s) : null;
    const isEarly = first != null && m < first;
    if (isEarly !== early) {
      setEarly(isEarly);
      return;
    }
    let y: number | null = null;
    let last: HTMLElement | null = null;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      const s = Number(k.dataset.s);
      const e = Number(k.dataset.e);
      last = k;
      if (m < s) {
        y = i === 0 ? 11 : k.offsetTop - 3;
        break;
      }
      if (m <= e) {
        y = k.offsetTop + (e > s ? (m - s) / (e - s) : 0) * k.offsetHeight;
        break;
      }
    }
    if (y == null) y = last ? last.offsetTop + last.offsetHeight + 3 : 2;
    ln.style.transform = `translate3d(0, ${Math.round(y)}px, 0)`;
    ln.classList.toggle("is-low", y > el.offsetHeight - 14);
  });
  const node = (
    <div
      className="tf-cal-now"
      ref={line}
      aria-hidden="true"
      data-layout={layoutKey}
    >
      <i />
      <span>{scheduling.timeLabel(now, zone)}</span>
    </div>
  );
  return { node, early };
}

/* ---------------------------------------------------------------- held time */

/**
 * Time that takes room in the day without being a booked sitting: a quote waiting for its deposit
 * (with "held until …" when the quote holds its dates), a time held for a move request, or an event
 * from a connected calendar. Quiet, and not a button: the time is not free, and nothing here is booked.
 * A quote that holds nothing is one light line instead: the free time around it is drawn as free.
 */
function HeldBlock({
  busy,
  zone,
  at,
  height,
  className,
}: {
  busy: RiverBusy;
  zone: string;
  at?: Record<string, number>;
  height?: number;
  className?: string;
}) {
  const range = shortRange(busy.start, busy.end, zone);
  if (busy.unheld)
    return (
      <p className={cx("tf-cal-quoted", className)}>
        <i className="tf-dot tf-dot--ring" aria-hidden="true" />
        {`${busy.who ? `Quoted to ${busy.who}` : "A quoted time"}, ${range}, not held`}
      </p>
    );
  const sub = busy.bookNow
    ? `${busy.who ? `${busy.who}, ` : ""}${range}, held while they pay`
    : busy.kind === "pending"
      ? `${busy.who ? `${busy.who}’s quote` : "A quote"}, ${range}${
          busy.heldUntil
            ? `, held until ${scheduling.whenLabel(busy.heldUntil, zone, Date.now())}`
            : ""
        }`
      : busy.kind === "hold"
        ? `A move request, ${range}`
        : `From your connected calendar, ${range}`;
  return (
    <div
      {...at}
      className={cx(
        "tf-cal-busy",
        busy.kind === "pending" && "tf-cal-busy--pending",
        busy.kind === "hold" && "tf-cal-busy--hold",
        className
      )}
      style={height ? ({ "--h": `${height}px` } as CSSProperties) : undefined}
    >
      <b>
        {busy.kind === "pending" ? (
          <>
            <i className="tf-dot tf-dot--waiting" aria-hidden="true" />{" "}
          </>
        ) : null}
        {busy.title}
      </b>
      <span>{sub}</span>
    </div>
  );
}

/* ---------------------------------------------------------------- one day */

export interface DayViewProps {
  day: DayModel;
  zone: string;
  /** The present moment; only today's view uses it. */
  now: number;
  /** The day's bookings have not loaded yet. */
  loading?: boolean;
  /** Free time is not shown on this view (another artist's calendar). */
  own: boolean;
  onSitting: (s: RiverSitting) => void;
  onFill: (dayKey: string, start: number) => void;
  /** Marks the first way into filling time for the help tour. */
  tourTarget?: boolean;
}

function segmentNode(
  g: Segment,
  p: DayViewProps,
  tour: { used: boolean }
): ReactNode {
  const { day, zone } = p;
  const at = { "data-s": g.s, "data-e": g.e };
  const tourMark = () => {
    if (!p.tourTarget || tour.used) return {};
    tour.used = true;
    return { "data-calendar-booking-entry": "" };
  };
  switch (g.kind) {
    case "sit":
      return (
        <div key={`s${g.sitting.id}`} {...at} className="tf-cal-piece">
          <RiverBlock
            sitting={g.sitting}
            zone={zone}
            // today's no-show is drawn up to now, as its segment is: the rest of its time is free
            height={
              g.e - g.s < g.sitting.minutes ? blockHeight(g.e - g.s) : undefined
            }
            onClick={() => p.onSitting(g.sitting)}
          />
        </div>
      );
    case "busy":
      return (
        <HeldBlock
          key={`b${g.busy.key}`}
          busy={g.busy}
          zone={zone}
          at={at}
          height={Math.max(
            44,
            Math.round(((g.busy.end - g.busy.start) / 60000) * PX)
          )}
        />
      );
    case "offer": {
      const words = offerWords(g.offer, zone, p.now);
      return (
        <button
          key={g.offer.key}
          type="button"
          {...at}
          className="tf-free tf-cal-free tf-cal-offer"
          style={
            {
              "--h": `${Math.max(64, Math.round(g.offer.minutes * PX))}px`,
            } as CSSProperties
          }
          aria-label={`${words.title}, ${dayShort(day.key)}, ${fullRange(g.offer.start, g.offer.end, zone)}. ${words.sub}`}
          onClick={() => p.onFill(day.key, g.offer.start)}
        >
          <span className="tf-cal-free-text">
            <span className="tf-cal-free-main">
              <i className="tf-dot tf-dot--waiting" aria-hidden="true" />
              {g.offer.slot ? <Icon name="tag" size={14} /> : null}
              <b>{words.title}</b>
            </span>
            <span className="tf-cal-free-sub">
              {shortRange(g.offer.start, g.offer.end, zone)},{" "}
              {afterComma(words.sub)}
            </span>
          </span>
          <span className="tf-chip">View</span>
        </button>
      );
    }
    case "free": {
      const px = g.whole ? 68 : Math.round(g.minutes * PX);
      const range = fullRange(g.start, g.end, zone);
      const worth = g.worthCents > 0;
      return (
        <button
          key={`f${g.start}`}
          type="button"
          {...at}
          {...tourMark()}
          className={cx("tf-free tf-cal-free", g.whole && "tf-cal-free--whole")}
          style={{ "--h": `${px}px` } as CSSProperties}
          aria-label={`Fill ${dayShort(day.key)}, ${range}. ${worth ? `${formatAudShort(g.worthCents)} open, ` : ""}${fmtDuration(g.minutes)} free`}
          onClick={() => p.onFill(day.key, g.start)}
        >
          <span className="tf-cal-free-text">
            <span className="tf-cal-free-main">
              {worth ? (
                <span>
                  <b>{formatAudShort(g.worthCents)} open</b>,{" "}
                  {durNoWrap(g.minutes)} free
                </span>
              ) : (
                <b>{durNoWrap(g.minutes)} free</b>
              )}
            </span>
            {px >= 64 ? <span className="tf-cal-free-sub">{range}</span> : null}
          </span>
          <span className="tf-chip is-on" aria-hidden="true">
            Fill
          </span>
        </button>
      );
    }
    case "gap": {
      const style = { height: `${Math.max(26, Math.round(g.minutes * PX))}px` };
      if (!g.fill || day.past)
        return (
          <div key={`g${g.start}`} {...at} className="tf-cal-gap" style={style}>
            {durNoWrap(g.minutes)} free
          </div>
        );
      return (
        <button
          key={`g${g.start}`}
          type="button"
          {...at}
          {...tourMark()}
          className="tf-cal-gap tf-cal-gap--fill"
          style={style}
          aria-label={`Fill ${dayShort(day.key)}, ${fullRange(g.start, g.end, zone)}. ${fmtDuration(g.minutes)} free, ${formatAudShort(g.worthCents)}`}
          onClick={() => p.onFill(day.key, g.start)}
        >
          <span>
            {durNoWrap(g.minutes)} free,{" "}
            <b className="tf-num">{formatAudShort(g.worthCents)}</b>
          </span>
          <Icon name="forward" size={14} />
        </button>
      );
    }
    case "break":
      return (
        <div key={`br${g.s}`} {...at} className="tf-cal-break">
          <span>Break</span>
        </div>
      );
  }
}

function DayViewInner(p: DayViewProps) {
  const { day, zone } = p;
  const body = useRef<HTMLDivElement>(null);
  const layoutKey = day.segments.map(g => `${g.kind}${g.s}-${g.e}`).join();
  const nowLine = useNowLine(body, p.now, zone, layoutKey);
  const cls = cx(
    "tf-cal-day",
    day.isToday && "is-today",
    day.past && "is-past",
    day.isMonday && "is-monday"
  );
  const month = day.firstOfMonth ? <MonthMark dayKey={day.key} /> : null;
  if (p.loading && !day.isToday)
    return (
      <div
        role="group"
        className={cx(cls, "is-thin")}
        data-day={day.key}
        aria-label={dayLong(day.key)}
        aria-busy="true"
      >
        {month}
        <div className="tf-cal-thin">
          <DayName dayKey={day.key} isToday={false} />
          <span className="tf-cal-wait" aria-hidden="true" />
        </div>
      </div>
    );
  if (day.thin) {
    const open = day.thin.open;
    return (
      <div
        role="group"
        className={cx(cls, "is-thin")}
        data-day={day.key}
        aria-label={`${dayLong(day.key)}, ${open ? "open" : day.thin.why}`}
      >
        {month}
        {open ? (
          <button
            type="button"
            className="tf-cal-thin tf-cal-thin--open"
            aria-label={`${dayLong(day.key)}, open, ${fmtDuration(open.minutes)} free. Fill this day`}
            onClick={() => p.onFill(day.key, open.start)}
          >
            <DayName dayKey={day.key} isToday={false} />
            <span className="tf-cal-thin-why">
              {day.thin.why}
              <Icon name="forward" size={14} />
            </span>
          </button>
        ) : (
          <div className="tf-cal-thin">
            <DayName dayKey={day.key} isToday={false} />
            <span className="tf-cal-thin-why">{day.thin.why}</span>
          </div>
        )}
      </div>
    );
  }
  const tour = { used: false };
  return (
    <div
      role="group"
      className={cls}
      data-day={day.key}
      aria-label={dayLong(day.key)}
    >
      {month}
      <header className="tf-cal-day-head">
        <DayRing booked={day.bookedMinutes} work={day.workMinutes} />
        <h3 className="tf-cal-day-title">
          <DayName dayKey={day.key} isToday={day.isToday} />
        </h3>
        {day.cents ? (
          <span className="tf-cal-day-sum tf-num">
            {formatAudShort(day.cents)}
          </span>
        ) : null}
      </header>
      <div
        className="tf-cal-day-body"
        ref={body}
        style={day.isToday && nowLine.early ? { paddingTop: 24 } : undefined}
      >
        {day.segments.map(g => segmentNode(g, p, tour))}
        {!day.segments.length ? (
          <p className="tf-cal-quiet">
            {!p.own
              ? "Nothing booked"
              : !day.open
                ? "Not a working day"
                : "Nothing left to fill today"}
          </p>
        ) : null}
        {day.isToday ? nowLine.node : null}
      </div>
      {day.isToday && p.own ? (
        <TodayCancelled dayKey={day.key} zone={zone} />
      ) : null}
    </div>
  );
}

/** A day of the river. Drawn again only when what it shows changes (its signature), or each minute for today. */
export const DayView = memo(
  DayViewInner,
  (a, b) =>
    a.zone === b.zone &&
    a.loading === b.loading &&
    a.own === b.own &&
    a.tourTarget === b.tourTarget &&
    a.onSitting === b.onSitting &&
    a.onFill === b.onFill &&
    (!b.day.isToday || a.now === b.now) &&
    daySignature(a.day) === daySignature(b.day)
);

const signatures = new WeakMap<DayModel, string>();
/** Everything a day draws from, as one string. */
export function daySignature(day: DayModel): string {
  let sig = signatures.get(day);
  if (sig) return sig;
  sig = JSON.stringify([
    day.key,
    day.isToday,
    day.past,
    day.thin,
    day.cents,
    day.bookedMinutes,
    day.workMinutes,
    day.segments.map(g =>
      g.kind === "sit"
        ? [
            g.kind,
            g.s,
            g.e,
            g.sitting.id,
            g.sitting.state,
            g.sitting.pay,
            g.sitting.imageUrl,
            g.sitting.name,
            g.sitting.index,
            g.sitting.total,
          ]
        : g.kind === "offer"
          ? [
              g.kind,
              g.s,
              g.e,
              g.offer.people.map(x => [x.id, x.accepted]),
              g.offer.expiresAt,
              g.offer.slot?.count ?? null,
              g.offer.slot?.discountCents ?? null,
            ]
          : g.kind === "busy"
            ? [
                g.kind,
                g.s,
                g.e,
                g.busy.title,
                g.busy.who,
                g.busy.unheld,
                g.busy.heldUntil,
              ]
            : g.kind === "break"
              ? [g.kind, g.s, g.e]
              : [g.kind, g.s, g.e, g.minutes, g.worthCents]
    ),
  ]);
  signatures.set(day, sig);
  return sig;
}

/* ---------------------------------------------------------------- one day, picking a time */

export interface PickDayViewProps {
  day: PickDay;
  zone: string;
  minutes: number;
  loading?: boolean;
  picked: number | null;
  onPick: (start: number) => void;
}

function PickDayViewInner({
  day,
  zone,
  minutes,
  loading,
  picked,
  onPick,
}: PickDayViewProps) {
  const cls = cx(
    "tf-cal-day",
    day.isToday && "is-today",
    day.isMonday && "is-monday"
  );
  const month = day.firstOfMonth ? <MonthMark dayKey={day.key} /> : null;
  if (loading)
    return (
      <div
        role="group"
        className={cx(cls, "is-thin")}
        data-day={day.key}
        aria-label={dayLong(day.key)}
        aria-busy="true"
      >
        {month}
        <div className="tf-cal-thin">
          <DayName dayKey={day.key} isToday={day.isToday} />
          <span className="tf-cal-wait" aria-hidden="true" />
        </div>
      </div>
    );
  if (day.thin)
    return (
      <div
        role="group"
        className={cx(cls, "is-thin")}
        data-day={day.key}
        aria-label={`${dayLong(day.key)}, ${day.thin}`}
      >
        {month}
        <div className="tf-cal-thin">
          <DayName dayKey={day.key} isToday={false} />
          <span className="tf-cal-thin-why">{day.thin}</span>
        </div>
      </div>
    );
  return (
    <div
      role="group"
      className={cls}
      data-day={day.key}
      aria-label={dayLong(day.key)}
    >
      {month}
      <header className="tf-cal-day-head">
        <span className="tf-cal-ring-none" aria-hidden="true" />
        <h3 className="tf-cal-day-title">
          <DayName dayKey={day.key} isToday={day.isToday} />
        </h3>
        {day.count ? (
          <span className="tf-cal-day-sum">
            {day.count === 1 ? "1 time" : `${day.count} times`}
          </span>
        ) : null}
      </header>
      <div className="tf-cal-day-body">
        {day.items.map(it =>
          it.kind === "sit" ? (
            <RiverBlock
              key={`s${it.sitting.id}`}
              sitting={it.sitting}
              zone={zone}
              height={Math.max(54, Math.round(it.sitting.minutes * PX * 0.6))}
              sub={
                it.moving
                  ? `Moving this one, ${scheduling.timeLabel(it.sitting.start, zone)}`
                  : undefined
              }
              className={cx("tf-cal-landmark", it.moving && "is-moving")}
            />
          ) : it.kind === "busy" ? (
            <HeldBlock
              key={`b${it.busy.key}`}
              busy={it.busy}
              zone={zone}
              className="tf-cal-landmark"
            />
          ) : (
            <SlotGroup
              key={`t${it.t}`}
              dayKey={day.key}
              slots={it.slots}
              zone={zone}
              minutes={minutes}
              picked={picked}
              onPick={onPick}
            />
          )
        )}
        {day.note ? <p className="tf-cal-quiet">{day.note}</p> : null}
      </div>
    </div>
  );
}

/** One run of starts between sittings. A long run shows a glance of them and a chip for the rest. */
function SlotGroup({
  dayKey,
  slots,
  zone,
  minutes,
  picked,
  onPick,
}: {
  dayKey: string;
  slots: readonly number[];
  zone: string;
  minutes: number;
  picked: number | null;
  onPick: (start: number) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? slots : thinSlots(slots, zone);
  const hidden = slots.length - shown.length;
  const box = useRef<HTMLDivElement>(null);
  const focusOn = useRef<number | null>(null);
  useEffect(() => {
    if (focusOn.current == null) return;
    box.current
      ?.querySelector<HTMLButtonElement>(`[data-t="${focusOn.current}"]`)
      ?.focus();
    focusOn.current = null;
  }, [all]);
  return (
    <div
      ref={box}
      className="tf-cal-slots"
      role="group"
      aria-label={`Free times on ${dayShort(dayKey)}`}
    >
      {shown.map(t => (
        <button
          key={t}
          type="button"
          data-t={t}
          className={cx("tf-cal-slot", picked === t && "is-picked")}
          aria-label={`${dayShort(dayKey)}, ${fullRange(t, t + minutes * 60000, zone)}`}
          aria-pressed={picked === t}
          onClick={() => onPick(t)}
        >
          {scheduling.timeLabel(t, zone)}
        </button>
      ))}
      {hidden > 0 ? (
        <button
          type="button"
          className="tf-cal-slot tf-cal-slot--more"
          aria-expanded={false}
          aria-label={`Show ${hidden} more ${hidden === 1 ? "time" : "times"} on ${dayShort(dayKey)}`}
          onClick={() => {
            // keyboard focus moves to the first time that was hidden, not back to the top
            focusOn.current = slots.find(t => !shown.includes(t)) ?? null;
            setAll(true);
          }}
        >
          +{hidden} more
        </button>
      ) : null}
    </div>
  );
}

export const PickDayView = memo(PickDayViewInner);

/* ---------------------------------------------------------------- scrolling */

export interface RiverScrollOptions {
  /** The element that scrolls. */
  scroller: () => HTMLElement | null;
  list: RefObject<HTMLElement | null>;
  /** The height the sticky header takes now, and with its big month showing. */
  headHeight: () => number;
  fullHeight: () => number;
  /** The day to open on. */
  openOn: string;
  todayKey: string;
  onMonth: (month: string) => void;
  onCompact?: (compact: boolean) => void;
  onNearTop?: () => void;
  onNearBottom?: () => void;
}

/**
 * Keeps the river still while it changes, and reports where it is. The day at the top of the view is
 * the anchor: when days are added above it, or a day above it changes height as its bookings load,
 * the view moves by the same amount, so nothing on screen jumps. It opens with `openOn` just under the
 * big month.
 */
export function useRiverScroll(o: RiverScrollOptions) {
  const opts = useRef(o);
  opts.current = o;
  /** Placing: rest `key` under the big month on every render, until the person scrolls. Holding: keep
   *  `key` where it is in the list (`pos`, from the top of the list), whatever changes above it. */
  const anchor = useRef<
    { mode: "place"; key: string } | { mode: "hold"; key: string; pos: number }
  >({ mode: "place", key: o.openOn });
  const touched = useRef(false);
  /** Where this hook last put the scroll, so a scroll it did not cause is known to be the person's. */
  const placed = useRef<number | null>(null);
  const [todayAt, setTodayAt] = useState<-1 | 0 | 1>(0);
  const monthRef = useRef<string | null>(null);
  const compactRef = useRef<boolean | null>(null);
  const frame = useRef(0);

  const find = (key: string) =>
    opts.current.list.current?.querySelector<HTMLElement>(
      `[data-day="${key}"]`
    ) ?? null;
  const topOf = (el: HTMLElement, sc: HTMLElement) =>
    el.getBoundingClientRect().top - sc.getBoundingClientRect().top;
  const posOf = (el: HTMLElement) =>
    el.getBoundingClientRect().top -
    (opts.current.list.current?.getBoundingClientRect().top ?? 0);
  const restY = () => opts.current.fullHeight() + 6;

  // after every render: hold the anchor day where it was
  useLayoutEffect(() => {
    const sc = opts.current.scroller();
    const a = anchor.current;
    if (!sc) return;
    const el = find(a.key);
    if (!el) return;
    if (a.mode === "place") {
      const delta = topOf(el, sc) - restY();
      if (Math.abs(delta) > 0.5) sc.scrollTop += delta;
      placed.current = sc.scrollTop;
      return;
    }
    const pos = posOf(el);
    if (Math.abs(pos - a.pos) > 0.5) {
      sc.scrollTop += pos - a.pos;
      placed.current = sc.scrollTop;
    }
    a.pos = pos;
  });

  const sync = useCallback(() => {
    frame.current = 0;
    const sc = opts.current.scroller();
    const list = opts.current.list.current;
    if (!sc || !list) return;
    const days = list.querySelectorAll<HTMLElement>("[data-day]");
    if (!days.length) return;
    const line = compactRef.current
      ? opts.current.headHeight()
      : opts.current.fullHeight();
    // the first day that starts below the header
    let lo = 0;
    let hi = days.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (topOf(days[mid], sc) < line) lo = mid + 1;
      else hi = mid;
    }
    const first = days[lo];
    if (touched.current)
      anchor.current = {
        mode: "hold",
        key: first.dataset.day!,
        pos: posOf(first),
      };
    // the month of the day showing just under the bar
    const under =
      topOf(first, sc) <= opts.current.headHeight() + 40
        ? first
        : days[Math.max(0, lo - 1)];
    const month = monthOf(under.dataset.day!);
    if (month !== monthRef.current) {
      monthRef.current = month;
      opts.current.onMonth(month);
    }
    const today = find(opts.current.todayKey);
    const compact = today ? Math.abs(topOf(today, sc) - restY()) > 40 : true;
    if (compact !== compactRef.current) {
      compactRef.current = compact;
      opts.current.onCompact?.(compact);
    }
    let where: -1 | 0 | 1 = 1;
    if (today) {
      const y = topOf(today, sc);
      where =
        y + today.offsetHeight < opts.current.headHeight() + 20
          ? -1
          : y > sc.clientHeight - 60
            ? 1
            : 0;
    } else if (days[0].dataset.day! > opts.current.todayKey) where = -1;
    setTodayAt(where);
    if (sc.scrollHeight <= sc.clientHeight + 40) return;
    if (sc.scrollTop < 1000) opts.current.onNearTop?.();
    if (sc.scrollHeight - sc.scrollTop - sc.clientHeight < 1400)
      opts.current.onNearBottom?.();
  }, []);

  useEffect(() => {
    const sc = opts.current.scroller();
    if (!sc) return;
    const onScroll = () => {
      // a scroll this hook did not make (a drag, the keyboard, a scroll bar) hands the view to the person
      if (placed.current != null && Math.abs(sc.scrollTop - placed.current) > 2)
        touched.current = true;
      if (!frame.current) frame.current = requestAnimationFrame(sync);
    };
    const mark = () => {
      touched.current = true;
    };
    const kinds = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const k of kinds) sc.addEventListener(k, mark, { passive: true });
    sc.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      for (const k of kinds) sc.removeEventListener(k, mark);
      sc.removeEventListener("scroll", onScroll);
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [sync]);
  // a render can add days or change heights without a scroll: look again
  useEffect(() => {
    if (!frame.current && typeof requestAnimationFrame === "function")
      frame.current = requestAnimationFrame(sync);
  });

  /** Bring a day to rest under the big month. Returns false when it is not in the river yet. */
  const goTo = useCallback((key: string, smooth: boolean) => {
    const sc = opts.current.scroller();
    const el = find(key);
    if (!sc || !el) {
      touched.current = false;
      anchor.current = { mode: "place", key };
      return false;
    }
    const top = sc.scrollTop + topOf(el, sc) - restY();
    if (smooth && !prefersReducedMotion() && typeof sc.scrollTo === "function")
      sc.scrollTo({ top, behavior: "smooth" });
    else {
      touched.current = false;
      anchor.current = { mode: "place", key };
      sc.scrollTop = top;
      placed.current = sc.scrollTop;
    }
    return true;
  }, []);

  return { todayAt, goTo };
}

/** The floating Today button: shown once today has left the view, pointing the way back. */
export function TodayButton({
  where,
  onClick,
}: {
  where: -1 | 0 | 1;
  onClick: () => void;
}) {
  return (
    <div
      className={cx(
        "tf-cal-float",
        where !== 0 && "is-on",
        where > 0 && "is-below"
      )}
    >
      <button
        type="button"
        className="tf-cal-today"
        tabIndex={where ? 0 : -1}
        aria-hidden={where ? undefined : true}
        aria-label="Back to today"
        onClick={onClick}
      >
        <Icon name="arrow-up" size={18} />
        Today
      </button>
    </div>
  );
}
