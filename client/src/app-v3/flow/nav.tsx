import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { useLocation, useRouter, useSearch } from "wouter";
import { useBrowserLocation } from "wouter/use-browser-location";
import { NavContext, type Nav, type NavDirection } from "./navContext";
import { closeTopSheet } from "./sheetStack";
import { flushHeld } from "./useConfirmed";

/** A router kept in memory cannot say that a move replaced the page: one this soon after the last is a redirect. */
const REDIRECT_MS = 60;

type MoveKind = "push" | "replace" | "pop";

const pathnameOf = (location: string) => location.split("?")[0];

/**
 * Remembers the pages visited inside the app, so Back knows whether there is anywhere to go back to,
 * screens know which way to slide in, and a page returned to opens where it was left.
 * Mount one inside each router (FlowHost does). It works with the browser router and with a
 * router kept in memory, which has no browser history behind it.
 */
export function NavProvider({
  home = "/",
  children,
}: {
  /** Where Back goes when there is nothing to step back to: the role's landing. */
  home?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const browser = router.hook === useBrowserLocation;
  const [path, navigate] = useLocation();
  const search = useSearch();
  const location = search ? `${path}?${search}` : path;

  const state = useRef({
    entries: [location],
    index: 0,
    direction: "none" as NavDirection,
    at: Date.now(),
  });
  const scroll = useRef(new Map<string, number>());
  /** What the next move is, when this provider caused it. */
  const intent = useRef<MoveKind | null>(null);
  /** What the browser last did, and the address it led to. */
  const seen = useRef<{ kind: MoveKind; href: string } | null>(null);

  useEffect(() => {
    if (!browser) return;
    const note = (kind: MoveKind) => () => {
      seen.current = {
        kind,
        href: window.location.pathname + window.location.search,
      };
    };
    const handlers: Array<[string, () => void]> = [
      ["popstate", note("pop")],
      ["pushState", note("push")],
      ["replaceState", note("replace")],
    ];
    for (const [type, fn] of handlers) window.addEventListener(type, fn);
    return () => {
      for (const [type, fn] of handlers) window.removeEventListener(type, fn);
    };
  }, [browser]);

  // The record is brought up to date while rendering, so a screen mounting in this same pass already
  // knows the direction. It only ever moves forward to the location being rendered, so rendering
  // twice changes nothing.
  const s = state.current;
  if (s.entries[s.index] !== location) {
    const from = pathnameOf(s.entries[s.index]);
    const now = Date.now();
    let kind: MoveKind = "push";
    if (intent.current) kind = intent.current;
    else if (browser) {
      // an event for some other address is stale (a sheet's own history entry, say)
      const last = seen.current;
      if (last && pathnameOf(last.href) === path) kind = last.kind;
    } else if (now - s.at < REDIRECT_MS) kind = "replace";
    intent.current = null;
    seen.current = null;

    let direction: NavDirection = "forward";
    if (kind === "replace") {
      s.entries[s.index] = location;
    } else if (kind === "pop") {
      if (s.index > 0 && s.entries[s.index - 1] === location) {
        s.index -= 1;
        direction = "back";
      } else if (s.entries[s.index + 1] === location) {
        s.index += 1;
      } else {
        // somewhere from before this visit began: nothing is known to be behind it
        s.entries = [location];
        s.index = 0;
        direction = "back";
      }
    } else {
      s.entries = [...s.entries.slice(0, s.index + 1), location];
      s.index += 1;
    }
    s.at = now;
    if (pathnameOf(location) !== from) s.direction = direction;
  }

  // moving to another page sends anything that was being held for Undo
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else flushHeld();
  }, [path]);

  const step = useCallback(() => {
    const now = state.current;
    if (now.index < 1) return false;
    if (browser) window.history.back();
    else {
      intent.current = "pop";
      navigate(now.entries[now.index - 1], { replace: true });
    }
    return true;
  }, [browser, navigate]);
  const back = useCallback(
    (fallback?: string) => {
      if (closeTopSheet("back") || step()) return;
      const now = state.current;
      const to = fallback ?? home;
      // the whole address is compared: /settings?section=travel opened from a link still goes back to /settings
      if (now.entries[now.index] === to) return;
      // nothing behind: the landing takes this page's place, and it reads as going back
      state.current = { ...now, entries: [to, ...now.entries], index: 1 };
      intent.current = "pop";
      navigate(to, { replace: true });
    },
    [home, navigate, step]
  );

  const value = useMemo<Nav>(
    () => ({
      direction: () => state.current.direction,
      depth: () => state.current.index,
      cameFrom: pathname =>
        state.current.index > 0 &&
        pathnameOf(state.current.entries[state.current.index - 1]) === pathname,
      step,
      back,
      home,
      savedScroll: pathname => scroll.current.get(pathname),
      saveScroll: (pathname, top) => {
        scroll.current.set(pathname, top);
      },
    }),
    [back, home, step]
  );
  return <NavContext.Provider value={value}>{children}</NavContext.Provider>;
}

/** The navigation record, or null outside a NavProvider. */
export const useNav = () => useContext(NavContext);

/**
 * What a Back button does: close the top sheet; else step back inside the app; else go to the
 * fallback (by default the role's landing page), replacing this page.
 */
export function useBack(fallback?: string): () => void {
  const nav = useContext(NavContext);
  const [, navigate] = useLocation();
  return useCallback(() => {
    if (nav) nav.back(fallback);
    else if (!closeTopSheet("back"))
      navigate(fallback ?? "/", { replace: true });
  }, [nav, navigate, fallback]);
}
