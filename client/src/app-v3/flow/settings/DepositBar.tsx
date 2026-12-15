import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { cx } from "../cx";
import { FILL_COMMIT_MS } from "../FillBar";
import { Icon } from "../icons";
import { DEPOSIT_RANGE } from "./depositExample";

/** A drag has to travel this far sideways before the split follows it, as on the kit's fill bar. */
const DRAG_START_PX = 8;

const clamp = (v: number, min: number, max: number) =>
  Math.min(max, Math.max(min, v));
const snap = (v: number) =>
  clamp(
    Math.round(v / DEPOSIT_RANGE.step) * DEPOSIT_RANGE.step,
    DEPOSIT_RANGE.min,
    DEPOSIT_RANGE.max
  );

export interface DepositBarProps {
  /** The deposit percentage in force. Shown as it is, even outside the range the bar offers. */
  value: number;
  /** Every change while it is being made, and null when the change ends. */
  onInput?: (value: number | null) => void;
  /** The settled value: on release of a drag, or when the keys pause. */
  onChange?: (value: number) => void;
  /** Fixed by the plan: the bar shows the split and refuses to move. */
  locked?: boolean;
  /** Called when a locked bar is pressed, so the card can point at its explanation. */
  onRefused?: () => void;
  /** What a screen reader hears after the percentage: "client pays A$206.80 today". */
  valueWords?: (value: number) => string;
  /** The id of the note under the bar. */
  describedBy?: string;
  className?: string;
}

/**
 * The split of a sitting, drawn across the whole bar: the filled part is the deposit, the hatched
 * part is paid on the day. The bar itself is the slider. It follows a sideways drag by the distance
 * dragged and ignores a tap, so a stray touch while scrolling never changes what clients are charged.
 * Arrow keys move one step, Home and End jump to the ends of the range.
 */
export function DepositBar({
  value,
  onInput,
  onChange,
  locked = false,
  onRefused,
  valueWords,
  describedBy,
  className,
}: DepositBarProps) {
  const [draft, setDraft] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const shown = draft ?? value;

  const live = useRef({ shown, value, onInput, onChange });
  live.current = { shown, value, onInput, onChange };
  const drag = useRef<{
    from: number;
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
    now.onInput?.(null);
    if (now.shown !== now.value) now.onChange?.(now.shown);
  }, []);
  // a change still waiting when the bar goes away is committed, never dropped
  useEffect(
    () => () => {
      if (!timer.current) return;
      clearTimeout(timer.current);
      const now = live.current;
      if (now.shown !== now.value) now.onChange?.(now.shown);
    },
    []
  );

  const set = (next: number) => {
    const v = snap(next);
    if (v === live.current.shown) return false;
    live.current.shown = v;
    setDraft(v);
    onInput?.(v);
    return true;
  };
  // the class is put back by hand so the shake restarts on every press without moving focus
  const refuse = () => {
    const el = bar.current;
    if (el) {
      el.classList.remove("is-shake");
      void el.offsetWidth;
      el.classList.add("is-shake");
    }
    onRefused?.();
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    if (locked) {
      refuse();
      return;
    }
    drag.current = {
      from: live.current.shown,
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
    set(d.from + (dx / width) * 100);
  };
  const onPointerUp = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    if (d.moved) commit();
  };
  // the system took the touch (a scroll, a call): the change was not finished, so it is not kept
  const onPointerCancel = () => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    live.current.shown = live.current.value;
    setDraft(null);
    onInput?.(null);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const by: Record<string, number> = {
      ArrowRight: DEPOSIT_RANGE.step,
      ArrowUp: DEPOSIT_RANGE.step,
      ArrowLeft: -DEPOSIT_RANGE.step,
      ArrowDown: -DEPOSIT_RANGE.step,
    };
    let next: number;
    if (e.key in by) {
      // from a value off the grid, the first press lands on the next step in that direction
      const here = live.current.shown;
      next =
        by[e.key] > 0
          ? Math.floor(here / DEPOSIT_RANGE.step + 1) * DEPOSIT_RANGE.step
          : Math.ceil(here / DEPOSIT_RANGE.step - 1) * DEPOSIT_RANGE.step;
    } else if (e.key === "Home") next = DEPOSIT_RANGE.min;
    else if (e.key === "End") next = DEPOSIT_RANGE.max;
    else return;
    e.preventDefault();
    if (locked) {
      refuse();
      return;
    }
    if (!set(next)) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(commit, FILL_COMMIT_MS);
  };

  const words = `${shown}% deposit, ${100 - shown}% on the day`;
  const extra = valueWords?.(shown);
  return (
    <div className={cx("tf-set-dep-wrap", locked && "is-locked", className)}>
      <div className="tf-set-dep-leg" aria-hidden="true">
        <span>
          <i className="tf-set-key tf-set-key--on" />
          Deposit <b>{shown}%</b>
        </span>
        <span>
          On the day <b>{100 - shown}%</b>
          <i className="tf-set-key tf-set-key--rest" />
        </span>
      </div>
      <div
        ref={bar}
        role="slider"
        tabIndex={0}
        aria-label="Deposit"
        // a saved value outside the offered range is still the true value
        aria-valuemin={Math.min(DEPOSIT_RANGE.min, shown)}
        aria-valuemax={Math.max(DEPOSIT_RANGE.max, shown)}
        aria-valuenow={shown}
        aria-valuetext={
          locked
            ? `${words}, fixed on your plan`
            : extra
              ? `${words}, ${extra}`
              : words
        }
        aria-disabled={locked || undefined}
        aria-describedby={describedBy}
        aria-orientation="horizontal"
        className={cx(
          "tf-fill tf-fill--split tf-set-dep",
          dragging && "is-dragging",
          locked && "is-locked"
        )}
        style={{ "--p": `${clamp(shown, 0, 100)}%` } as CSSProperties}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onKeyDown={onKeyDown}
        onBlur={() => {
          if (timer.current) commit();
        }}
      >
        <div className="tf-fill-rest" />
        <div className="tf-fill-bar" />
        {locked ? (
          <span className="tf-set-dep-lock" aria-hidden="true">
            <Icon name="lock" size={16} />
          </span>
        ) : (
          <>
            <i
              className="tf-set-dep-tick"
              style={{ left: `${DEPOSIT_RANGE.min}%` }}
            />
            <i
              className="tf-set-dep-tick"
              style={{ left: `${DEPOSIT_RANGE.max}%` }}
            />
          </>
        )}
      </div>
      {locked ? null : (
        <div className="tf-set-dep-scale" aria-hidden="true">
          <span style={{ left: `${DEPOSIT_RANGE.min}%` }}>
            {DEPOSIT_RANGE.min}%
          </span>
          <span style={{ left: `${DEPOSIT_RANGE.max}%` }}>
            {DEPOSIT_RANGE.max}%
          </span>
        </div>
      )}
    </div>
  );
}
