import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { cx } from "./cx";
import { Icon } from "./icons";

/** Keyboard and plus/minus changes are committed once they pause for this long. */
export const FILL_COMMIT_MS = 350;
/** A drag has to travel this far sideways before the value follows it. */
const DRAG_START_PX = 8;

const clamp = (v: number, min: number, max: number) =>
  Math.min(max, Math.max(min, v));

/** Snaps a value to the step grid that starts at min, inside min and max. */
export function snapToStep(v: number, min: number, max: number, step: number) {
  const snapped = Math.round((v - min) / step) * step + min;
  return Math.round(clamp(snapped, min, max) * 1000) / 1000;
}

export interface FillBarProps {
  /** The name of the value: the words on the left and what a screen reader hears. */
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  /** The value as words, on the right: "A$400", "2 h 30 m". */
  format?: (value: number) => string;
  /** Every change while it is being made, for a live preview. */
  onInput?: (value: number) => void;
  /** The settled value: on release of a drag, or when keys and the plus/minus buttons pause. */
  onChange?: (value: number) => void;
  /** Locked: a grey fill and a lock beside the value. */
  disabled?: boolean;
  /** Shown in place of the value when locked: "25%, fixed on Free". */
  disabledText?: string;
  slim?: boolean;
  /** Hatch the part that is not filled, for a split between two amounts. */
  split?: boolean;
  /** Add 44 px minus and plus buttons at the ends, one step a tap. */
  steps?: boolean;
  ticks?: ReadonlyArray<{ value: number; label?: string }>;
  /** Keep the label for screen readers only. */
  hideLabel?: boolean;
  className?: string;
}

/**
 * The slider that is the bar. The value follows a sideways drag by the distance dragged; a tap does
 * nothing, so a stray touch while scrolling never changes a price. Arrow keys step, Page Up and
 * Page Down step by five, Home and End jump to the ends.
 */
export function FillBar({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  format = String,
  onInput,
  onChange,
  disabled = false,
  disabledText,
  slim,
  split,
  steps,
  ticks,
  hideLabel,
  className,
}: FillBarProps) {
  const committed = snapToStep(value, min, max, step);
  // while a change is under way the bar shows its own value, so a parent re-render cannot fight the finger
  const [draft, setDraft] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const shown = draft ?? committed;

  const live = useRef({ shown, committed, onInput, onChange });
  live.current = { shown, committed, onInput, onChange };
  const drag = useRef<{
    startValue: number;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const commit = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const now = live.current;
    setDraft(null);
    if (now.shown !== now.committed) now.onChange?.(now.shown);
  }, []);
  // a change still waiting when the bar goes away is committed, never dropped
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        const now = live.current;
        if (now.shown !== now.committed) now.onChange?.(now.shown);
      }
    },
    []
  );

  const set = (next: number) => {
    const v = snapToStep(next, min, max, step);
    if (v === live.current.shown) return false;
    live.current.shown = v;
    setDraft(v);
    onInput?.(v);
    return true;
  };
  const setSoon = (next: number) => {
    if (!set(next)) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(commit, FILL_COMMIT_MS);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button) return;
    drag.current = {
      startValue: live.current.shown,
      x: e.clientX,
      y: e.clientY,
      moved: false,
    };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // the pointer is already gone
    }
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!d.moved) {
      if (Math.abs(dx) <= DRAG_START_PX) return;
      // a mostly vertical move is the page scrolling
      if (Math.abs(e.clientY - d.y) > Math.abs(dx)) return;
      d.moved = true;
      setDragging(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    }
    const width = e.currentTarget.getBoundingClientRect().width || 1;
    set(d.startValue + (dx / width) * (max - min));
  };
  const onPointerEnd = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    if (d.moved) commit();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const by: Record<string, number> = {
      ArrowRight: step,
      ArrowUp: step,
      ArrowLeft: -step,
      ArrowDown: -step,
      PageUp: step * 5,
      PageDown: -step * 5,
    };
    let next: number;
    if (e.key in by) next = live.current.shown + by[e.key];
    else if (e.key === "Home") next = min;
    else if (e.key === "End") next = max;
    else return;
    e.preventDefault();
    setSoon(next);
  };

  const pct = ((shown - min) / (max - min || 1)) * 100;
  const text = format(shown);
  const right = disabled && disabledText ? disabledText : text;
  const words = (on: boolean) => (
    <div
      className={cx("tf-fill-text", on && "tf-fill-text--on")}
      aria-hidden="true"
    >
      <span>{hideLabel ? "" : label}</span>
      <span className="tf-fill-val">
        {disabled ? <Icon name="lock" size={16} /> : null}
        {right}
      </span>
      {ticks?.map(t =>
        t.label ? (
          <span
            key={t.value}
            className="tf-fill-ticklabel"
            style={{ left: `${((t.value - min) / (max - min || 1)) * 100}%` }}
          >
            {t.label}
          </span>
        ) : null
      )}
    </div>
  );
  const bar = (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={shown}
      aria-valuetext={disabled && disabledText ? disabledText : text}
      aria-disabled={disabled || undefined}
      aria-orientation="horizontal"
      className={cx(
        "tf-fill",
        slim && "tf-fill--slim",
        split && "tf-fill--split",
        dragging && "is-dragging",
        !steps && className
      )}
      style={{ "--p": `${pct}%` } as CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onKeyDown={onKeyDown}
      onBlur={() => {
        if (timer.current) commit();
      }}
    >
      {split ? <div className="tf-fill-rest" /> : null}
      <div className="tf-fill-bar" />
      {ticks?.map(t => (
        <i
          key={t.value}
          className="tf-fill-tick"
          style={{ left: `${((t.value - min) / (max - min || 1)) * 100}%` }}
        />
      ))}
      {words(false)}
      {words(true)}
    </div>
  );
  if (!steps || disabled) return bar;
  return (
    <div className={cx("tf-fill-wrap", className)}>
      <button
        type="button"
        className="tf-fill-step"
        aria-label={`Less ${label}`}
        disabled={shown <= min}
        onClick={() => setSoon(live.current.shown - step)}
      >
        <Icon name="minus" size={18} />
      </button>
      {bar}
      <button
        type="button"
        className="tf-fill-step"
        aria-label={`More ${label}`}
        disabled={shown >= max}
        onClick={() => setSoon(live.current.shown + step)}
      >
        <Icon name="plus" size={18} />
      </button>
    </div>
  );
}
