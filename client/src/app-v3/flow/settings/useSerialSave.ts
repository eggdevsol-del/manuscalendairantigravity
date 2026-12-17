import { useCallback, useEffect, useRef, useState } from "react";

/** Keys and quick taps are sent once they pause for this long. */
export const SAVE_SOON_MS = 400;

export interface SerialSaveOptions<T> {
  /** Sends one whole value. */
  send: (value: T) => Promise<unknown>;
  /** The newest value has been kept by the server (nothing newer is waiting). */
  onSaved?: (value: T) => void;
  /** The newest value was refused (nothing newer is waiting to replace it). */
  onError?: (error: unknown, value: T) => void;
}

/**
 * Autosave for a field that is saved whole (the week of hours, the list of services). One save is
 * in flight at a time; a change made while one is out waits, and only the newest waiting value is
 * sent after it, so a slow earlier save can never land on top of a later one. Every value is the
 * whole field, so skipping the ones in between loses nothing.
 *
 * save(value, { soon: true }) waits for a pause first (arrow keys, quick taps). Anything waiting is
 * sent at once when the card goes away or the page is hidden.
 */
export function useSerialSave<T>(options: SerialSaveOptions<T>) {
  const latest = useRef(options);
  latest.current = options;
  const state = useRef<{
    flying: boolean;
    waiting: boolean;
    next: T | undefined;
    timer: ReturnType<typeof setTimeout> | null;
    // callers waiting to hear how the value they saved (or a newer one that replaced it) went
    waiters: Array<(error: unknown | null) => void>;
  }>({
    flying: false,
    waiting: false,
    next: undefined,
    timer: null,
    waiters: [],
  });
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const mark = () => {
    const s = state.current;
    if (mounted.current) setBusy(s.flying || s.waiting || s.timer !== null);
  };

  const run = useCallback(async () => {
    const s = state.current;
    if (s.timer) {
      clearTimeout(s.timer);
      s.timer = null;
    }
    if (s.flying) return;
    s.flying = true;
    mark();
    while (s.waiting) {
      const value = s.next as T;
      // a value that was waiting for a pause goes now, behind the one that just finished
      if (s.timer) {
        clearTimeout(s.timer);
        s.timer = null;
      }
      s.waiting = false;
      s.next = undefined;
      const told = s.waiters;
      s.waiters = [];
      let failed: unknown | null = null;
      try {
        await latest.current.send(value);
        if (!s.waiting && !s.timer) latest.current.onSaved?.(value);
      } catch (error) {
        failed = error ?? new Error("Not saved");
        if (!s.waiting && !s.timer) latest.current.onError?.(error, value);
      }
      for (const tell of told) tell(failed);
    }
    s.flying = false;
    mark();
  }, []);

  const save = useCallback(
    (value: T, how: { soon?: boolean } = {}) => {
      const s = state.current;
      s.next = value;
      s.waiting = true;
      if (s.timer) clearTimeout(s.timer);
      s.timer = null;
      if (how.soon) {
        s.timer = setTimeout(() => {
          s.timer = null;
          void run();
        }, SAVE_SOON_MS);
        mark();
      } else void run();
    },
    [run]
  );

  /** Save now and hear how it went: resolves once the server has answered this value, or rejects. */
  const saveAndWait = useCallback(
    (value: T) =>
      new Promise<void>((resolve, reject) => {
        state.current.waiters.push(error =>
          error === null ? resolve() : reject(error)
        );
        save(value);
      }),
    [save]
  );

  /** Send what is waiting now, without the pause. */
  const flush = useCallback(() => {
    const s = state.current;
    if (s.timer) void run();
  }, [run]);

  useEffect(() => {
    mounted.current = true;
    const hide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hide);
      flush();
      mounted.current = false;
    };
  }, [flush]);

  return { save, saveAndWait, flush, busy };
}
