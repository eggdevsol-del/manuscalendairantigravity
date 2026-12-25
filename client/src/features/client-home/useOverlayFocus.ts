import { useEffect, type RefObject } from "react";

/**
 * Moves focus to a layer laid over Discover as it opens, and back to the button that opened it as it
 * closes (or to `fallback`, when that button has gone).
 */
export function useOverlayFocus(
  layer: RefObject<HTMLElement | null>,
  fallback: string
) {
  useEffect(() => {
    const opener = document.activeElement;
    layer.current?.focus({ preventScroll: true });
    return () => {
      requestAnimationFrame(() => {
        const back =
          opener instanceof HTMLElement &&
          opener.isConnected &&
          !opener.closest("[inert]")
            ? opener
            : document.querySelector<HTMLElement>(fallback);
        back?.focus({ preventScroll: true });
      });
    };
  }, [layer, fallback]);
}
