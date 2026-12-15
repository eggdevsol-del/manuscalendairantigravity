import { useCallback, useEffect, useRef, useState } from "react";
import { cx } from "../cx";
import { Icon } from "../icons";

/** How long the tick stays before it fades. */
export const SAVED_TICK_MS = 1700;

/** The quiet "Saved" tick of a settings card: call show() once the change has really been kept. */
export function useSavedTick() {
  const [on, setOn] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setOn(true);
    timer.current = setTimeout(() => setOn(false), SAVED_TICK_MS);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );
  return { on, show };
}

/** A small pill at the top right of a card. Screen readers hear `words` once, politely. */
export function SavedTick({
  on,
  words = "Saved",
  className,
}: {
  on: boolean;
  words?: string;
  className?: string;
}) {
  return (
    <span className={cx("tf-set-saved", on && "is-on", className)}>
      <span className="tf-set-saved-pill" aria-hidden="true">
        <Icon name="check" size={15} />
        Saved
      </span>
      <span className="tf-sr" role="status" aria-live="polite">
        {on ? words : ""}
      </span>
    </span>
  );
}
