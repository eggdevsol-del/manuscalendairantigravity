import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { toast, undoPill, UNDO_MS, type ToastEnd } from "./Toast";

/**
 * Undo for real mutations, by holding the action instead of reversing it.
 *
 * confirm() changes the screen at once (the optimistic patch) and shows the Undo pill. Nothing is
 * sent yet. The action is sent when the Undo window (8 seconds) ends, and at once when the person
 * moves to another page, dismisses a sheet, starts another held action, when another message takes
 * the pill's place, or when the page is hidden or closed. Undo before that puts the screen back and
 * nothing ever reached the server: no notification, no payment, nothing to reverse.
 *
 * Because it is not sent yet, the words must not say it is done. Write `text` as what is about to
 * happen ("Sending the quote to Theo") and `doneText` as what happened ("Quote sent to Theo").
 */
export interface ConfirmedOptions<V = void, R = unknown> {
  /** The real mutation. Called once, when the hold ends. */
  run: (vars: V) => Promise<R> | R;
  /** Change what the screen shows at once, and return how to put it back. */
  optimistic?: (vars: V) => void | (() => void);
  /** The words on the Undo pill while the action is held. */
  text: string | ((vars: V) => string);
  /** A toast once the server has accepted it. Leave out for no toast. */
  doneText?: string | ((vars: V, result: R) => string);
  /** The words after Undo. */
  undoneText?: string | ((vars: V) => string);
  holdMs?: number;
  onUndo?: (vars: V) => void;
  onDone?: (result: R, vars: V) => void;
  /** After a failed send. The screen has already been put back and the message shown. */
  onError?: (error: unknown, vars: V) => void;
}

export type ConfirmedState = "idle" | "held" | "sending";

interface Held {
  vars: unknown;
  settled: boolean;
  state: ConfirmedState;
  pathname: string;
  send: () => void;
  cancel: (quiet?: boolean) => void;
  dismissPill: () => void;
  notify: () => void;
}

let pending: Held | null = null;

/** Sends the held action now, if there is one. Safe to call at any time and more than once. */
export function flushHeld(): void {
  pending?.send();
}

/** True while an action is held or on its way to the server. */
export function hasHeld(): boolean {
  return pending !== null;
}

const GENERIC_ERROR = "That did not go through. Try again";
/** What browsers say when there is no answer at all: their words, not ours. */
const NO_ANSWER =
  /^(failed to fetch|load failed|networkerror|network request failed|the (network|internet) connection|unable to transform response|unexpected (token|end of))/i;
/** A message fit to show: the server's own words when they are short and plain, else a general line. */
export function readableError(error: unknown): string {
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message)
      : typeof error === "string"
        ? error
        : "";
  const plain = message.trim();
  if (
    !plain ||
    plain.length > 140 ||
    NO_ANSWER.test(plain) ||
    /[{}<>]|\bat\s+\S+:\d+/.test(plain)
  )
    return GENERIC_ERROR;
  return plain;
}

let wired = false;
/** Leaving the page, hiding it, or moving to another path all end the hold: send now. */
function wire() {
  if (wired || typeof window === "undefined") return;
  wired = true;
  window.addEventListener("pagehide", flushHeld);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushHeld();
  });
  const moved = () => {
    if (pending && window.location.pathname !== pending.pathname) flushHeld();
  };
  // "pushState" and "replaceState" are dispatched by the router when it navigates
  for (const type of ["popstate", "pushState", "replaceState"])
    window.addEventListener(type, moved);
}

function hold<V, R>(
  options: ConfirmedOptions<V, R>,
  vars: V,
  notify: () => void
): Held {
  wire();
  // one held action at a time: a second one sends the first
  flushHeld();
  const words = <A extends unknown[]>(
    value: string | ((...args: A) => string) | undefined,
    ...args: A
  ) => (typeof value === "function" ? value(...args) : value);

  let rollback: void | (() => void);
  const restore = () => {
    try {
      rollback?.();
    } catch (error) {
      console.error(error);
    }
  };
  const release = () => {
    if (pending === held) pending = null;
    held.state = "idle";
    held.notify();
  };
  const held: Held = {
    vars,
    settled: false,
    state: "held",
    pathname: typeof window === "undefined" ? "" : window.location.pathname,
    notify,
    dismissPill: () => {},
    send: () => {
      if (held.settled) return;
      held.settled = true;
      held.state = "sending";
      held.notify();
      held.dismissPill();
      let sent: Promise<R>;
      try {
        sent = Promise.resolve(options.run(vars));
      } catch (error) {
        sent = Promise.reject(error);
      }
      sent.then(
        result => {
          release();
          const done = words(options.doneText, vars, result);
          // never talk over another action's Undo pill: that would end its window early
          if (done && pending?.state !== "held") toast(done, { tone: "paid" });
          options.onDone?.(result, vars);
        },
        error => {
          restore();
          release();
          toast(readableError(error), { tone: "attention", ms: 5000 });
          options.onError?.(error, vars);
        }
      );
    },
    cancel: (quiet?: boolean) => {
      if (held.settled) return;
      held.settled = true;
      restore();
      release();
      if (!quiet) options.onUndo?.(vars);
    },
  };
  pending = held;
  rollback = options.optimistic?.(vars);
  const pill = undoPill(
    words(options.text, vars) ?? "",
    () => {
      if (held.settled) return { ok: false, error: "It has already been sent" };
      held.cancel();
    },
    {
      ms: options.holdMs ?? UNDO_MS,
      undone: words(options.undoneText, vars),
      tone: "waiting",
      onEnd: (why: ToastEnd) => {
        if (why !== "undone") held.send();
      },
    }
  );
  held.dismissPill = pill.dismiss;
  return held;
}

export interface Confirmed<V> {
  /** Start the held action. Returns `{ ok: true }` at once, so it can be a slide bar's onConfirm. */
  confirm: (vars: V) => { ok: true };
  /** idle, held (the Undo window is open) or sending. */
  state: ConfirmedState;
  /** True while this action is held or on its way. */
  pending: boolean;
  /** Send now instead of waiting for the window. */
  flush: () => void;
  /** Take it back, as the Undo button does. Does nothing once it has been sent. */
  undo: () => void;
  /**
   * Take it back without a word, because a newer change is about to take its place. Nothing was
   * undone in the person's eyes, so there is no "undone" message. Does nothing once it has been sent.
   */
  discard: () => void;
}

/** The held-commit hook. See ConfirmedOptions for when the action is sent. */
export function useConfirmed<V = void, R = unknown>(
  options: ConfirmedOptions<V, R>
): Confirmed<V> {
  const latest = useRef(options);
  latest.current = options;
  const mine = useRef<Held | null>(null);
  const mounted = useRef(true);
  const [state, setState] = useState<ConfirmedState>("idle");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // moving to another page sends at once. A router that keeps its location in memory raises no
  // window event, so the hook watches its own router too
  const [path] = useLocation();
  const startedAt = useRef(path);
  useEffect(() => {
    if (mine.current && !mine.current.settled && startedAt.current !== path)
      mine.current.send();
  }, [path]);

  const confirm = useCallback(
    (vars: V) => {
      startedAt.current = path;
      // the callbacks are read when they are needed, so the newest ones run
      const held: Held = hold<V, R>(
        {
          run: v => latest.current.run(v),
          optimistic: v => latest.current.optimistic?.(v),
          text: latest.current.text,
          doneText: latest.current.doneText,
          undoneText: latest.current.undoneText,
          holdMs: latest.current.holdMs,
          onUndo: v => latest.current.onUndo?.(v),
          onDone: (r, v) => latest.current.onDone?.(r, v),
          onError: (e, v) => latest.current.onError?.(e, v),
        },
        vars,
        () => {
          if (mounted.current && mine.current === held) setState(held.state);
        }
      );
      mine.current = held;
      setState("held");
      return { ok: true as const };
    },
    [path]
  );
  const flush = useCallback(() => mine.current?.send(), []);
  const undo = useCallback(() => {
    const held = mine.current;
    if (!held || held.settled) return;
    held.cancel();
    held.dismissPill();
    const said = latest.current.undoneText;
    toast(
      (typeof said === "function" ? said(held.vars as V) : said) || "Undone"
    );
  }, []);
  const discard = useCallback(() => {
    const held = mine.current;
    if (!held || held.settled) return;
    held.cancel(true);
    held.dismissPill();
  }, []);
  return { confirm, state, pending: state !== "idle", flush, undo, discard };
}

/** For tests: forget a held action without sending it. */
export function resetHeld(): void {
  if (pending) pending.settled = true;
  pending = null;
}
