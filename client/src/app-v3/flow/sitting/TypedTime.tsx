import { useId, useState } from "react";
import { Button } from "../controls";
import * as scheduling from "../scheduling";
import { clashes } from "./sittingData";

export interface TypedTimeProps {
  ctx: scheduling.ScheduleContext;
  minutes: number;
  /** When the sitting starts now: never taken again. */
  current: number;
  /** The day the date field starts on. */
  initialDay?: string;
  onPick: (start: number) => void;
}

/**
 * A date and start time typed by hand, read on the artist's clock: for a time the calendar does not
 * offer because it is outside the working hours. Such a time is then confirmed on the slide, as the
 * server asks. A time another booking holds, a past time, or the time it is booked for now are refused.
 */
export function TypedTime({
  ctx,
  minutes,
  current,
  initialDay,
  onPick,
}: TypedTimeProps) {
  const zone = scheduling.scheduleZone(ctx.timeZone);
  const today = scheduling.dayKeyOf(ctx.now, zone);
  const id = useId();
  const [date, setDate] = useState(initialDay ?? today);
  const [time, setTime] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const pick = () => {
    if (!date || !time) {
      setProblem("Choose a date and a start time");
      return;
    }
    const start = scheduling.instantFromLocalInput(`${date}T${time}`, zone);
    if (start === current) {
      setProblem("That is when it is booked now. Choose a different time");
      return;
    }
    if (Number.isFinite(start) && clashes(ctx, start, minutes)) {
      setProblem("This time is already booked");
      return;
    }
    const check = scheduling.checkSlot(ctx, start, minutes);
    // outside hours goes ahead once confirmed on the slide; taken, past or unreadable times do not
    if (
      !check.ok &&
      (check.reason === "taken" ||
        check.reason === "past" ||
        check.reason === "invalid")
    ) {
      setProblem(check.message);
      return;
    }
    setProblem(null);
    onPick(start);
  };

  return (
    <div className="tf-sit-typed" role="group" aria-labelledby={`${id}-typed`}>
      <p className="tf-cap" id={`${id}-typed`}>
        Times outside your hours are asked about before anything is sent.
      </p>
      <div className="tf-sit-typed-row">
        <label className="tf-sit-field">
          <span>Date</span>
          <input
            type="date"
            value={date}
            min={today}
            onChange={e => {
              setDate(e.target.value);
              setProblem(null);
            }}
          />
        </label>
        <label className="tf-sit-field">
          <span>Start time</span>
          <input
            type="time"
            value={time}
            step={300}
            onChange={e => {
              setTime(e.target.value);
              setProblem(null);
            }}
          />
        </label>
        <Button small onClick={pick}>
          Use this time
        </Button>
      </div>
      {problem ? (
        <p className="tf-sit-problem" role="alert">
          {problem}.
        </p>
      ) : null}
    </div>
  );
}
