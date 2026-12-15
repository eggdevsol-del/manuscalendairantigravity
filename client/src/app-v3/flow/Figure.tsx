import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatCents } from "@shared/fees";
import { cx } from "./cx";
import { useReducedMotion } from "./motion";

const ROLL_MS = 480;

/**
 * Rolls a whole number from the value last shown to the new one (ease-out cubic, 480 ms).
 * The first value is shown as it is. With reduced motion, or roll off, the number just changes.
 */
export function useNumberRoll(value: number, roll = true): number {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    from.current = value;
    if (
      start === value ||
      !roll ||
      reduced ||
      typeof requestAnimationFrame !== "function"
    ) {
      setShown(value);
      return;
    }
    let frame = 0;
    let t0: number | null = null;
    const step = (t: number) => {
      if (t0 == null) t0 = t;
      const k = Math.min(1, (t - t0) / ROLL_MS);
      const eased = 1 - Math.pow(1 - k, 3);
      const next = k < 1 ? Math.round(start + (value - start) * eased) : value;
      // if the roll is interrupted, the next one starts from where this one was
      from.current = next;
      setShown(next);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value, roll, reduced]);
  return shown;
}

export interface MoneyProps {
  cents: number;
  /** Leave the cents off a whole-dollar amount: $800, not $800.00. An amount with cents keeps them. */
  short?: boolean;
  /** Roll from the last amount shown. On by default; never rolls with reduced motion. */
  roll?: boolean;
  /** Cents to text. Defaults to the formatter the server uses (shared/fees). */
  format?: (cents: number) => string;
  className?: string;
}

/**
 * A money amount. The words always come from the shared formatter, and a screen reader hears only the
 * final amount, never the numbers in between.
 */
export function Money({
  cents,
  short = false,
  roll = true,
  format = formatCents,
  className,
}: MoneyProps) {
  const shown = useNumberRoll(cents, roll);
  const text = (value: number) => {
    const full = format(value);
    return short ? full.replace(/\.00$/, "") : full;
  };
  // mid-roll a short amount moves in whole dollars, so cents never flicker in and out
  const rolling =
    shown === cents ? cents : short ? Math.round(shown / 100) * 100 : shown;
  return (
    <span className={cx("tf-num", className)}>
      <span aria-hidden="true">{text(rolling)}</span>
      <span className="tf-sr">{text(cents)}</span>
    </span>
  );
}

export interface FigureProps {
  /** The figure: a string, or a <Money />. */
  children: ReactNode;
  /** One line under the figure saying what it is. */
  caption?: ReactNode;
  small?: boolean;
  /** Step the size down for a long amount or name. Worked out from a string child when left unset. */
  long?: boolean;
  as?: "h1" | "h2" | "p";
  className?: string;
}

/** The one big thin figure of a screen, with its caption. */
export function Figure({
  children,
  caption,
  small,
  long,
  as: Tag = "h1",
  className,
}: FigureProps) {
  const isLong =
    long ??
    (typeof children === "string" && children.length > (small ? 14 : 9));
  return (
    <div className={cx("tf-figure-wrap", className)}>
      <Tag
        className={cx(
          "tf-figure",
          small && "tf-figure--sm",
          isLong && "is-long"
        )}
      >
        {children}
      </Tag>
      {caption != null ? <p className="tf-figure-cap">{caption}</p> : null}
    </div>
  );
}
