import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { prefersReducedMotion } from "./motion";
import { toast as showToast } from "./Toast";
import { readableError } from "./useConfirmed";

const THUMB = 56;
/** How far along the track the thumb must be let go to confirm. */
const CONFIRM_AT = 0.75;
/** A flick: faster than this many px a millisecond, from at least this far along. */
const FLICK_SPEED = 0.6;
const FLICK_FROM = 0.3;
const SHORT_LABEL = "Slide all the way across";
const AFTER_MS = 520;

/** What onConfirm may answer. `ok: false` puts the bar back; `error` is shown unless `quiet`. */
export interface SlideResult {
  ok: boolean;
  error?: string;
  quiet?: boolean;
}

export interface SlideBarProps {
  /** "Slide to send to Theo". The words "Slide to" are drawn quieter. */
  label: string;
  /** The words beside the tick once it has gone through. Do not say "Sent" for an action that is only held. */
  doneLabel?: string;
  /** The words while a promise from onConfirm is still out. */
  busyLabel?: string;
  /**
   * The action has been confirmed but is being held for Undo (useConfirmed's `state === "held"`):
   * the finished bar shows a clock in place of the tick, since nothing has been sent yet.
   */
  held?: boolean;
  /**
   * The action. Return nothing or `{ ok: true }` when it went through, `{ ok: false, error }` to put
   * the bar back. A promise keeps the bar busy until it settles; a rejection puts the bar back and
   * shows the error.
   */
  onConfirm: () => void | SlideResult | Promise<void | SlideResult>;
  /** A toast once it has gone through. */
  toast?: string;
  /** Runs about half a second after it has gone through: close the sheet here. */
  after?: () => void;
  /** For an action that takes something away: the attention colour. */
  danger?: boolean;
  disabled?: boolean;
  /** One quiet line under the bar. */
  hint?: ReactNode;
  className?: string;
}

export interface SlideBarHandle {
  /** Put a finished bar back to the start, after an Undo. */
  reset: () => void;
}

type Phase = "idle" | "busy" | "done";

/**
 * Slide to confirm, for the one committing action of a sheet. Drag the thumb three quarters of the
 * way or flick it; or focus it and press Enter or Space. A tap only nudges it, and a short slide
 * says "Slide all the way across". It can never fire twice.
 */
export const SlideBar = forwardRef<SlideBarHandle, SlideBarProps>(
  function SlideBar(
    {
      label,
      doneLabel = "Done",
      busyLabel,
      held,
      onConfirm,
      toast,
      after,
      danger,
      disabled,
      hint,
      className,
    },
    ref
  ) {
    const [phase, setPhase] = useState<Phase>("idle");
    const [dragging, setDragging] = useState(false);
    const [nudge, setNudge] = useState(0);
    const [shake, setShake] = useState(false);
    const [short, setShort] = useState(false);
    const [x, setX] = useState(0);
    const bar = useRef<HTMLDivElement>(null);
    const latest = useRef({ onConfirm, after, toast });
    latest.current = { onConfirm, after, toast };
    /** The one guard: set the moment a confirm starts, by pointer or by key, and cleared only by a failure or reset. */
    const settled = useRef(false);
    const drag = useRef<{
      offset: number;
      max: number;
      x: number;
      moved: boolean;
      lastX: number;
      lastT: number;
      speed: number;
    } | null>(null);
    const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
    const alive = useRef(true);
    const later = useCallback((fn: () => void, ms: number) => {
      const t = setTimeout(() => {
        timers.current.delete(t);
        fn();
      }, ms);
      timers.current.add(t);
    }, []);
    useEffect(() => {
      alive.current = true;
      const pending = timers.current;
      return () => {
        alive.current = false;
        pending.forEach(clearTimeout);
        pending.clear();
      };
    }, []);

    const track = () => Math.max(0, (bar.current?.clientWidth ?? 0) - THUMB);

    const fail = useCallback(
      (message?: string, quiet?: boolean) => {
        settled.current = false;
        if (!alive.current) return;
        setPhase("idle");
        setX(0);
        setShake(true);
        later(() => setShake(false), 400);
        if (message && !quiet) showToast(message, { tone: "attention" });
      },
      [later]
    );
    const succeed = useCallback(() => {
      const now = latest.current;
      if (now.toast) showToast(now.toast, { tone: "paid" });
      if (alive.current) setPhase("done");
      if (now.after) {
        const run = () => latest.current.after?.();
        // the tick is seen before the sheet goes; it runs even if the bar has gone by then
        setTimeout(run, prefersReducedMotion() ? 0 : AFTER_MS);
      }
    }, []);

    const confirm = useCallback(() => {
      if (settled.current || disabled) return;
      settled.current = true;
      setX(track());
      let result: ReturnType<SlideBarProps["onConfirm"]>;
      try {
        result = latest.current.onConfirm();
      } catch (error) {
        console.error(error);
        fail(readableError(error));
        return;
      }
      const finish = (value: void | SlideResult) => {
        if (value && value.ok === false) fail(value.error, value.quiet);
        else succeed();
      };
      if (result && typeof (result as Promise<unknown>).then === "function") {
        setPhase("busy");
        (result as Promise<void | SlideResult>).then(finish, error =>
          fail(readableError(error))
        );
      } else finish(result as void | SlideResult);
    }, [disabled, fail, succeed]);

    useImperativeHandle(
      ref,
      () => ({
        reset: () => {
          settled.current = false;
          setPhase("idle");
          setX(0);
        },
      }),
      []
    );

    const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button || settled.current || disabled) return;
      drag.current = {
        offset: e.clientX - x,
        max: track(),
        x,
        moved: false,
        lastX: e.clientX,
        lastT: Date.now(),
        speed: 0,
      };
      setDragging(true);
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // the pointer is already gone
      }
    };
    const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
      const d = drag.current;
      if (!d) return;
      const next = Math.min(d.max, Math.max(0, e.clientX - d.offset));
      if (Math.abs(next - d.x) > 2) d.moved = true;
      d.x = next;
      setX(next);
      const now = Date.now();
      if (now > d.lastT) {
        d.speed = (e.clientX - d.lastX) / (now - d.lastT);
        d.lastX = e.clientX;
        d.lastT = now;
      }
    };
    const onPointerEnd = () => {
      const d = drag.current;
      if (!d) return;
      drag.current = null;
      setDragging(false);
      const flick =
        Date.now() - d.lastT < 120 &&
        d.speed > FLICK_SPEED &&
        d.x >= d.max * FLICK_FROM;
      if (d.max > 0 && (d.x >= d.max * CONFIRM_AT || flick)) {
        confirm();
        return;
      }
      // not far enough: back to the start with a nudge that shows the way
      setX(0);
      setNudge(n => n + 1);
      if (d.moved && d.x > 12) {
        setShort(true);
        later(() => setShort(false), 1500);
      }
    };
    const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      if (!e.repeat) confirm();
    };

    const max = track();
    const quiet = /^(Slide to )(.+)$/.exec(label);
    const busy = phase === "busy";
    const done = phase === "done";
    const slide = (
      <div
        ref={bar}
        className={cx(
          "tf-slide",
          danger && "tf-slide--danger",
          dragging && "is-dragging",
          busy && "is-busy",
          done && "is-done",
          shake && "is-shake",
          short && "is-short",
          // two names for one animation: changing the class replays it
          nudge > 0 &&
            !dragging &&
            phase === "idle" &&
            (nudge % 2 ? "is-nudge" : "is-nudge-again"),
          !hint && className
        )}
        aria-disabled={disabled || undefined}
        aria-busy={busy || undefined}
        style={
          {
            "--x": `${x}px`,
            "--k": max ? x / max : 0,
          } as CSSProperties
        }
      >
        <div className="tf-slide-fill" />
        <div className="tf-slide-label" aria-hidden="true">
          {short ? (
            <span>{SHORT_LABEL}</span>
          ) : quiet ? (
            <span>
              <em>{quiet[1]}</em>
              {quiet[2]}
            </span>
          ) : (
            <span>{label}</span>
          )}
        </div>
        {busy ? (
          <div className="tf-slide-busy" aria-hidden="true">
            {busyLabel}
          </div>
        ) : null}
        <button
          type="button"
          className="tf-slide-thumb"
          aria-label={`${label}. Press Enter to confirm`}
          disabled={disabled || done}
          aria-disabled={busy || undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onClick={e => e.preventDefault()}
          onKeyDown={onKeyDown}
        >
          {busy ? (
            <span className="tf-spin" />
          ) : (
            <Icon name="arrow-right" size={22} />
          )}
        </button>
        <div className="tf-slide-done" aria-hidden="true">
          {held ? (
            <Icon name="clock" size={22} />
          ) : (
            <svg
              viewBox="0 0 24 24"
              width={24}
              height={24}
              fill="none"
              stroke="currentColor"
              strokeWidth={2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          )}
          {doneLabel}
        </div>
        <span className="tf-sr" role="status">
          {busy
            ? busyLabel || "Working"
            : done
              ? doneLabel
              : short
                ? SHORT_LABEL
                : ""}
        </span>
      </div>
    );
    if (!hint) return slide;
    return (
      <div className={cx("tf-slide-wrap", className)}>
        {slide}
        <p className="tf-slide-hint">{hint}</p>
      </div>
    );
  }
);
