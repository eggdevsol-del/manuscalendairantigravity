import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { cx } from "./cx";
import { Icon, type IconName } from "./icons";
import { prefersReducedMotion } from "./motion";

/** How long a plain toast stays. */
export const TOAST_MS = 2800;
/** How long the Undo pill stays: the Undo window. */
export const UNDO_MS = 8000;
/** After a finger lifts off the pill there is always at least this long left to press Undo. */
const UNDO_MIN_LEFT_MS = 600;
const OUT_MS = 300;

export type ToastTone = "paid" | "waiting" | "attention";
/** Why a toast left: its time ran out, another toast took its place, it was dismissed, or Undo was pressed. */
export type ToastEnd = "expired" | "replaced" | "dismissed" | "undone";

export interface ToastOptions {
  /** A status dot before the words. Colour is never the only signal: the words say it too. */
  tone?: ToastTone;
  icon?: IconName;
  ms?: number;
}

export interface UndoPillOptions {
  ms?: number;
  /** Shown after Undo: "Quote not sent". */
  undone?: string;
  tone?: ToastTone;
  /** Called once when the pill leaves for any reason. */
  onEnd?: (why: ToastEnd) => void;
}

/** What an undo function may return to say it could not undo. */
export type UndoResult = void | { ok: boolean; error?: string };

interface ToastItem {
  id: number;
  kind: "toast" | "undo";
  text: string;
  tone?: ToastTone;
  icon?: IconName;
  ms: number;
  undone?: string;
  onUndo?: () => UndoResult;
  onEnd?: (why: ToastEnd) => void;
}

/* One toast at a time. The store and its timer live outside React, so a toast can be raised from
   anywhere and the Undo window keeps running when the screen that raised it has gone. */
let seq = 0;
let current: ToastItem | null = null;
let held = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let left = 0;
let since = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(fn => fn());
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

function arm(ms: number) {
  if (timer) clearTimeout(timer);
  left = ms;
  since = Date.now();
  const id = current?.id;
  timer = setTimeout(() => {
    if (current?.id === id) end("expired");
  }, ms);
}

function end(why: ToastEnd) {
  const item = current;
  if (!item) return;
  if (timer) clearTimeout(timer);
  timer = null;
  current = null;
  held = false;
  emit();
  item.onEnd?.(why);
}

function show(item: ToastItem) {
  end("replaced");
  current = item;
  held = false;
  arm(item.ms);
  emit();
}

/** Shows a short message at the foot of the screen. It lets taps through to what is under it. */
export function toast(text: string, options: ToastOptions = {}): void {
  show({
    id: ++seq,
    kind: "toast",
    text,
    tone: options.tone,
    icon: options.icon,
    ms: options.ms ?? TOAST_MS,
  });
}

/**
 * Shows the Undo pill for 8 seconds. `onUndo` runs when Undo is pressed (or Ctrl/Cmd+Z outside a text
 * field). The countdown waits while a finger rests on the pill or the Undo button has keyboard focus.
 */
export function undoPill(
  text: string,
  onUndo: () => UndoResult,
  options: UndoPillOptions = {}
): { dismiss: () => void } {
  const id = ++seq;
  show({
    id,
    kind: "undo",
    text,
    tone: options.tone ?? "paid",
    ms: options.ms ?? UNDO_MS,
    undone: options.undone,
    onUndo,
    onEnd: options.onEnd,
  });
  return {
    dismiss: () => {
      if (current?.id === id) end("dismissed");
    },
  };
}

/** Takes the showing toast or pill away. A pill's Undo is no longer on offer after this. */
export function dismissToast(): void {
  end("dismissed");
}

function pressUndo() {
  const item = current;
  if (!item || item.kind !== "undo") return;
  end("undone");
  let result: UndoResult;
  try {
    result = item.onUndo?.();
  } catch (error) {
    console.error(error);
    result = { ok: false };
  }
  if (result && result.ok === false)
    toast(result.error || "That could not be undone", { tone: "attention" });
  else toast(item.undone || "Undone");
}

function pause() {
  if (!current || current.kind !== "undo" || held) return;
  held = true;
  left = Math.max(UNDO_MIN_LEFT_MS, left - (Date.now() - since));
  if (timer) clearTimeout(timer);
  timer = null;
  emit();
}

function resume() {
  if (!current || !held) return;
  held = false;
  arm(left);
  emit();
}

interface Snapshot {
  item: ToastItem | null;
  held: boolean;
}
let snapshot: Snapshot = { item: null, held: false };
const getSnapshot = () => {
  if (snapshot.item !== current || snapshot.held !== held)
    snapshot = { item: current, held };
  return snapshot;
};

let drawer: object | null = null;

const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/**
 * Draws the toast and the Undo pill. Mount it once, near the root of the app. It portals to the
 * end of the page so it sits above sheets, and the region is a polite live region so a screen
 * reader hears each message.
 */
export function ToastHost() {
  const { item: stored, held: isHeld } = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot
  );
  // if two hosts are ever mounted, only the first draws, so a message is never shown twice
  const [drawing, setDrawing] = useState(false);
  useEffect(() => {
    const me = {};
    if (!drawer) {
      drawer = me;
      setDrawing(true);
    }
    return () => {
      if (drawer === me) drawer = null;
    };
  }, []);
  const item = drawing ? stored : null;
  // the toast that has just left stays for its exit animation
  const [leaving, setLeaving] = useState<ToastItem | null>(null);
  const last = useRef<ToastItem | null>(null);
  useEffect(() => {
    const previous = last.current;
    last.current = item;
    if (!previous || previous === item || prefersReducedMotion()) {
      setLeaving(null);
      return;
    }
    setLeaving(previous);
    const t = setTimeout(() => setLeaving(null), OUT_MS);
    return () => clearTimeout(t);
  }, [item]);

  useEffect(() => {
    document.documentElement.classList.toggle("tf-has-toast", !!item);
    return () => document.documentElement.classList.remove("tf-has-toast");
  }, [item]);

  // over an open sheet the toast sits just above the sheet's foot, so it never covers the sheet's own
  // slide or button: an Undo pill there would take the tap meant for the sheet
  const [lift, setLift] = useState<number | null>(null);
  useEffect(() => {
    if (!item) {
      setLift(null);
      return;
    }
    const measure = () => {
      const feet = document.querySelectorAll<HTMLElement>(
        ".tf-sheet-layer.is-open .tf-sheet-foot"
      );
      const foot = feet[feet.length - 1];
      setLift(foot ? foot.offsetHeight : null);
    };
    measure();
    // the sheet layer is made with the first sheet, so watch the page until it exists
    const layer = document.getElementById("tf-sheets") ?? document.body;
    const watch =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(measure)
        : null;
    watch?.observe(layer, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class"],
    });
    window.addEventListener("resize", measure);
    return () => {
      watch?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [item]);

  const undoable = item?.kind === "undo";
  useEffect(() => {
    if (!undoable) return;
    const onKey = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        e.key.toLowerCase() === "z" &&
        !isTyping(e.target)
      ) {
        e.preventDefault();
        pressUndo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undoable]);

  if (typeof document === "undefined") return null;
  const draw = (t: ToastItem, out: boolean) => (
    <div
      key={t.id}
      className={cx(
        "tf-toast",
        t.kind === "undo" && "tf-toast--undo",
        out && "is-out",
        !out && isHeld && "is-held"
      )}
      aria-hidden={out || undefined}
      onPointerDown={!out && t.kind === "undo" ? pause : undefined}
      onPointerUp={!out && t.kind === "undo" ? resume : undefined}
      onPointerCancel={!out && t.kind === "undo" ? resume : undefined}
      onPointerLeave={!out && t.kind === "undo" ? resume : undefined}
    >
      {t.tone ? (
        <i className={`tf-dot tf-dot--${t.tone}`} aria-hidden="true" />
      ) : t.icon ? (
        <Icon name={t.icon} size={18} />
      ) : null}
      <span>{t.text}</span>
      {t.kind === "undo" ? (
        <button
          type="button"
          className="tf-toast-undo"
          style={{ "--undo-ms": `${t.ms}ms` } as CSSProperties}
          tabIndex={out ? -1 : undefined}
          onClick={out ? undefined : pressUndo}
          onFocus={e => {
            if (!out && e.currentTarget.matches(":focus-visible")) pause();
          }}
          onBlur={out ? undefined : resume}
        >
          <svg viewBox="0 0 18 18" width={18} height={18} aria-hidden="true">
            <circle cx={9} cy={9} r={7} />
          </svg>
          Undo
        </button>
      ) : null}
    </div>
  );
  return createPortal(
    <div
      className="tf-root tf-toasts"
      role="status"
      aria-live="polite"
      style={lift ? { bottom: `${lift + 8}px` } : undefined}
    >
      {leaving && leaving !== item ? draw(leaving, true) : null}
      {item ? draw(item, false) : null}
    </div>,
    document.body
  );
}

/** For tests: forget any toast without running its callbacks. */
export function resetToasts(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  current = null;
  held = false;
  emit();
}
