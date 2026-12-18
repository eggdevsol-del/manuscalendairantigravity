import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatInTimeZone } from "date-fns-tz";
import { Button, Chip, StatusLine } from "../controls";
import { cx } from "../cx";
import { FillBar } from "../FillBar";
import { prefersReducedMotion } from "../motion";
import {
  addDays,
  dayHours,
  dayKeyOf,
  dayLabel,
  durationLabel,
  instantAt,
  instantMs,
  minuteOfDay,
  scheduleZone,
  slotFits,
  timeLabel,
  type ScheduleContext,
} from "../scheduling";
import { useServerFreeTime } from "../calendar/useRiverData";
import {
  checkHandTime,
  many,
  serverAccept,
  stripDays,
  STRIP_DAYS,
  withServerBusy,
} from "./quotePlan";

/**
 * What the Quote sheet knows about the quote being written: the quote it replaces, if any, whose own
 * dates never block the new one. Provided by QuoteSheetHost.
 */
export const QuoteTimeContext = createContext<{
  excludePlanId?: number | null;
}>({});

/** The hand-set time bar runs from 6:00 am to 10:00 pm in half hours. */
const BAR_FROM = 360;
const BAR_TO = 1320;
const BAR_STEP = 30;

export interface DayPickProps {
  ctx: ScheduleContext;
  minutes: number;
  /** The first sitting's start now on the quote. */
  chosen: number | null;
  /** Narrows the free times, for an offer's eligible dates. */
  accept?: (start: number) => boolean;
  /** Put a start on the quote. `manual` is a time set by hand outside working hours. */
  onChoose: (start: number, manual: boolean) => void;
  id?: string;
}

/**
 * "Other day": a strip of the next eight weeks, each day marked free, full or closed on the artist's
 * own hours, the free times of the chosen day, and a bar to set any other time by hand. The bar only
 * chooses; the button under it puts the time on the quote, and always says which.
 */
export function DayPick({
  ctx: given,
  minutes,
  chosen,
  accept: offerAccept,
  onChoose,
  id,
}: DayPickProps) {
  const zone = scheduleZone(given.timeZone);
  const { excludePlanId } = useContext(QuoteTimeContext);
  // the strip's eight weeks as the server sees them: only its starts light up, and what it holds
  // (held move requests, offers, the connected calendar) counts as taken for a time set by hand
  const [today] = useState(() => dayKeyOf(instantMs(given.now), zone));
  const server = useServerFreeTime({
    from: instantAt(today, 0, zone),
    to: instantAt(addDays(today, STRIP_DAYS), 0, zone),
    minutes,
    excludePlanId,
  });
  const ctx = useMemo(
    () => withServerBusy(given, server.busy),
    [given, server.busy]
  );
  const accept = useMemo(
    () =>
      serverAccept(
        offerAccept,
        server.ready && !server.error ? server.allowed : null
      ),
    [offerAccept, server.ready, server.error, server.allowed]
  );
  const days = useMemo(
    () => stripDays(ctx, minutes, STRIP_DAYS, accept),
    [ctx, minutes, accept]
  );
  const [dayKey, setDayKey] = useState(() => {
    const key = chosen != null ? dayKeyOf(chosen, zone) : null;
    return key && days.some(d => d.dayKey === key)
      ? key
      : (days.find(d => d.state === "free")?.dayKey ?? days[0]?.dayKey);
  });
  const [handOpen, setHandOpen] = useState(false);
  const picked = days.find(d => d.dayKey === dayKey) ?? days[0];
  const hours = dayHours(ctx.workSchedule, zone, picked.dayKey);
  const [handMin, setHandMin] = useState<number | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const headId = useId();

  // keep the chosen day in view as the strip opens and as days are picked
  useEffect(() => {
    const row = strip.current;
    const on = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!row || !on) return;
    const left = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
    if (typeof row.scrollTo === "function")
      row.scrollTo({
        left,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
  }, [dayKey]);

  const handStart = (() => {
    if (handMin != null) return handMin;
    if (chosen != null && dayKeyOf(chosen, zone) === picked.dayKey)
      return minuteOfDay(chosen, zone);
    // a time near the end of the day is the usual reason for setting one by hand
    return hours.closesAt != null
      ? Math.min(
          BAR_TO,
          Math.max(BAR_FROM, hours.closesAt - minutes + BAR_STEP * 2)
        )
      : 600;
  })();
  const snapped =
    BAR_FROM + Math.round((handStart - BAR_FROM) / BAR_STEP) * BAR_STEP;
  const at = instantAt(picked.dayKey, snapped, zone);
  const check = checkHandTime(ctx, at, minutes);
  // a time set by hand answers to the offer's dates only; the server judges the rest when it is sent
  const offerOk = !offerAccept || offerAccept(at);
  const onQuote = chosen === at;
  const dayWords = (key: string) =>
    dayLabel(instantAt(key, 720, zone), zone, ctx.now);
  const headline = picked.slots.length
    ? `${many(picked.slots.length, "free time", "free times")} for ${durationLabel(minutes)}`
    : picked.state === "full"
      ? `Full. No gap of ${durationLabel(minutes)} left in your hours`
      : "Closed";

  let month = "";
  return (
    <div className="tf-card tf-card--tight tf-quote-other" id={id}>
      <div
        ref={strip}
        className="tf-quote-days"
        role="group"
        aria-label="Days with free time"
      >
        {days.map(day => {
          const at12 = instantAt(day.dayKey, 720, zone);
          const label = formatInTimeZone(at12, zone, "MMM");
          const showMonth = label !== month;
          month = label;
          return (
            <span key={day.dayKey} className="tf-quote-day-cell">
              {showMonth ? (
                <span className="tf-quote-month" aria-hidden="true">
                  {label}
                </span>
              ) : null}
              <button
                type="button"
                className={cx(
                  "tf-quote-day",
                  day.state === "full" && "is-full",
                  day.state === "closed" && "is-closed"
                )}
                aria-pressed={day.dayKey === picked.dayKey}
                aria-label={`${formatInTimeZone(at12, zone, "EEE d MMM")}, ${
                  day.slots.length
                    ? many(day.slots.length, "free time", "free times")
                    : day.state
                }`}
                onClick={() => {
                  setDayKey(day.dayKey);
                  setHandMin(null);
                  setHandOpen(false);
                }}
              >
                <small>{formatInTimeZone(at12, zone, "EEE")}</small>
                <b>{formatInTimeZone(at12, zone, "d")}</b>
                {day.state === "full" ? (
                  <em aria-hidden="true">Full</em>
                ) : (
                  <i aria-hidden="true" />
                )}
              </button>
            </span>
          );
        })}
      </div>
      <div className="tf-quote-other-head" id={headId}>
        <b>
          {formatInTimeZone(
            instantAt(picked.dayKey, 720, zone),
            zone,
            "EEEE d MMMM"
          )}
        </b>
        <span className="tf-cap">{headline}</span>
      </div>
      {picked.slots.length ? (
        <div
          className="tf-chips"
          role="group"
          aria-label={`Free times on ${dayWords(picked.dayKey)}`}
        >
          {picked.slots.map(start => (
            <Chip
              key={start}
              on={start === chosen}
              onClick={() => onChoose(start, false)}
            >
              {timeLabel(start, zone)}
            </Chip>
          ))}
        </div>
      ) : null}
      {!handOpen && picked.slots.length ? (
        <button
          type="button"
          className="tf-quote-link"
          aria-expanded={false}
          onClick={() => setHandOpen(true)}
        >
          Set another time
        </button>
      ) : (
        <>
          <FillBar
            label="Start"
            slim
            value={snapped}
            min={BAR_FROM}
            max={BAR_TO}
            step={BAR_STEP}
            format={v => timeLabel(instantAt(picked.dayKey, v, zone), zone)}
            onInput={setHandMin}
            onChange={setHandMin}
          />
          <div className="tf-quote-hand-line" role="status">
            {onQuote ? (
              <StatusLine tone="paid">This is the time on the quote</StatusLine>
            ) : !offerOk ? (
              <StatusLine tone="attention">
                Outside the offer’s dates. Pick another day
              </StatusLine>
            ) : (
              <StatusLine tone={check.tone}>{check.text}</StatusLine>
            )}
          </div>
          {check.ok && offerOk && !onQuote ? (
            <Button
              small
              kind="white"
              className="tf-quote-hand-use"
              // a time on hours that cannot be read is hand-picked too: only bookings bound it
              onClick={() => onChoose(at, !slotFits(ctx, at, minutes))}
            >
              {`Use ${timeLabel(at, zone)} on ${dayWords(picked.dayKey)}`}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
