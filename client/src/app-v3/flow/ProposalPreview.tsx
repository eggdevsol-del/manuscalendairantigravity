import type { ReactNode } from "react";
import { zoneNote } from "@/features/workspace/bookingPresentation";
import { getBusinessTimezone } from "@shared/utils/timezone";
import { Card, StatusLine, type Tone } from "./controls";
import { cx } from "./cx";
import { Money } from "./Figure";
import { formatAud, formatAudShort, type ProposalMoney } from "./money";
import { SplitBar } from "./SplitBar";

const DAY_MS = 86400000;
/** Three letters each, so every date is the same width: the browser's own short names are not. */
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export interface ProposalPreviewProps {
  /** The overline: "Quote" unless told otherwise. */
  title?: string;
  serviceName: string;
  /** How many sittings. Defaults to the number of dates, or one. */
  sittings?: number;
  /** The length of one sitting. */
  minutes: number;
  /** When each sitting starts, in order. */
  starts: readonly Date[];
  /** Which of the dates (by position) are no longer free. */
  stuck?: readonly number[];
  /** From proposalMoney(), or the saved plan's own figures. Never worked out here. */
  money: ProposalMoney;
  /** Who is reading: the client ("You pay today") or the artist ("Theo pays today"). */
  side: "client" | "artist";
  clientFirstName?: string;
  /** Where the quote stands, with a status dot: "Waiting for Theo". */
  status?: { tone: Tone; text: ReactNode };
  /** True while a control is being dragged, so the big figure follows without rolling. */
  live?: boolean;
  /** The artist's timezone. Dates and times are shown in it, and it is named for a reader elsewhere. */
  timeZone?: string | null;
  /** "Now", for deciding whether dates need their year. For tests and previews. */
  now?: Date;
  className?: string;
}

const many = (n: number, one: string, more: string) =>
  `${n} ${n === 1 ? one : more}`;

function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return [h ? `${h} h` : "", m || !h ? `${m} m` : ""].filter(Boolean).join(" ");
}

/**
 * The quote as the client sees it: the service, each sitting's date, the split between the deposit
 * and what is left for the day, and the one figure paid today. One drawing, used wherever a quote
 * is shown, so the artist's preview and the client's card can never disagree.
 */
export function ProposalPreview({
  title = "Quote",
  serviceName,
  sittings,
  minutes,
  starts,
  stuck = [],
  money,
  side,
  clientFirstName,
  status,
  live,
  timeZone,
  now = new Date(),
  className,
}: ProposalPreviewProps) {
  const zone = getBusinessTimezone(timeZone);
  const elsewhere = zoneNote(zone);
  const n = Math.max(1, sittings ?? starts.length);
  const part = (date: Date, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-AU", { timeZone: zone, ...options })
      .formatToParts(date)
      .reduce<Record<string, string>>((all, p) => {
        all[p.type] = p.value;
        return all;
      }, {});
  // years show only once a plan runs more than eleven months ahead
  const withYear = starts.some(s => s.getTime() > now.getTime() + 335 * DAY_MS);
  const thisYear = part(now, { year: "numeric" }).year;
  const day = (date: Date) => {
    const p = part(date, {
      weekday: "short",
      day: "numeric",
      month: "numeric",
      year: "numeric",
    });
    const year = withYear && p.year !== thisYear ? ` ${p.year}` : "";
    return `${p.weekday} ${p.day} ${MONTHS[Number(p.month) - 1]}${year}`;
  };
  const time = (date: Date) => {
    const p = part(date, { hour: "numeric", minute: "2-digit", hour12: true });
    return `${p.hour}:${p.minute} ${(p.dayPeriod ?? "").toLowerCase()}`;
  };
  const range = (start: Date) =>
    `${time(start)} to ${time(new Date(start.getTime() + minutes * 60000))}`;

  const shown = starts.length > 4 ? starts.slice(0, 3) : starts;
  const rest = starts.length - shown.length;
  const hiddenStuck = stuck.filter(i => i >= shown.length && i < starts.length);
  const who =
    side === "client" ? "You pay" : `${clientFirstName || "Client"} pays`;
  const onDay =
    money.onDayCents > 0
      ? `${n > 1 ? "On each sitting day" : "On the day"}: ${formatAud(money.onDayCents)} and a ${formatAud(money.onDayFeeCents)} booking fee`
      : "";
  return (
    <Card strong className={cx("tf-prop", className)}>
      <div className="tf-prop-head">
        <div className="tf-grow">
          <div className="tf-over">{title}</div>
          <div className="tf-prop-title" role="heading" aria-level={3}>
            {serviceName}
          </div>
          <div className="tf-cap">
            {many(n, "sitting", "sittings")}, {duration(minutes)}
            {n > 1 ? " each" : ""}
          </div>
        </div>
        <div className="tf-prop-total">
          <span className="tf-num">{formatAudShort(money.totalCents)}</span>
          {n > 1 ? <small>{formatAudShort(money.eachCents)} each</small> : null}
        </div>
      </div>
      <ol className="tf-prop-dates" aria-label="Sitting dates">
        {shown.map((start, i) => {
          const taken = stuck.includes(i);
          return (
            <li key={start.getTime()} className={cx(taken && "is-taken")}>
              <i aria-hidden="true" />
              <b>{day(start)}</b>
              <span>{taken ? "Taken" : range(start)}</span>
            </li>
          );
        })}
        {rest > 0 ? (
          <li
            className={cx("tf-prop-more", hiddenStuck.length > 0 && "is-taken")}
          >
            <i aria-hidden="true" />
            <span>
              and {rest} more, the last on {day(starts[starts.length - 1])}
              {hiddenStuck.length
                ? `. ${day(starts[hiddenStuck[0]])} is taken`
                : ""}
            </span>
          </li>
        ) : null}
        {!starts.length ? (
          <li className="tf-prop-more">
            <i aria-hidden="true" />
            <span>No date chosen yet</span>
          </li>
        ) : null}
      </ol>
      {elsewhere && starts.length ? (
        <p className="tf-cap">{elsewhere}.</p>
      ) : null}
      <SplitBar
        label="How the price is paid"
        parts={[
          {
            value: money.depositCents,
            tone: "accent",
            label: `Deposit ${money.pct}%`,
            amount: formatAud(money.depositCents),
          },
          {
            value: money.totalCents - money.depositCents,
            tone: "hatch",
            label: n > 1 ? "On the days" : "On the day",
            amount: formatAud(money.totalCents - money.depositCents),
          },
        ]}
      />
      <div className="tf-prop-pay">
        <div className="tf-prop-pay-cap">{who} today</div>
        <div
          className={cx(
            "tf-prop-fig",
            formatAud(money.payTodayCents).length > 9 && "is-long"
          )}
        >
          <Money cents={money.payTodayCents} roll={!live} format={formatAud} />
        </div>
        <div className="tf-cap">
          Includes the {formatAud(money.feeCents)} booking fee
          {onDay ? `. ${onDay}` : ""}
        </div>
      </div>
      {status ? (
        <div className="tf-prop-status">
          <StatusLine tone={status.tone}>{status.text}</StatusLine>
        </div>
      ) : null}
    </Card>
  );
}
