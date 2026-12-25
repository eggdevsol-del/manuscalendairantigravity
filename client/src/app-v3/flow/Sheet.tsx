import {
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useLocation, useRouter, useSearch } from "wouter";
import { useBrowserLocation } from "wouter/use-browser-location";
import { usePractice } from "@/features/practice/PracticeContext";
import { IconButton } from "./controls";
import { cx } from "./cx";
import { prefersReducedMotion } from "./motion";
import { NavContext } from "./navContext";
import {
  pushSheet,
  removeSheet,
  type OpenSheet,
  type SheetCloseReason,
} from "./sheetStack";
import { flushHeld } from "./useConfirmed";

const CLOSE_MS = 380;
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The one layer every sheet is drawn in, at the end of the page so nothing in the app can clip it. */
function sheetLayer(): HTMLElement {
  let layer = document.getElementById("tf-sheets");
  if (!layer) {
    layer = document.createElement("div");
    layer.id = "tf-sheets";
    layer.className = "tf-root tf-sheets";
    document.body.appendChild(layer);
  }
  return layer;
}

interface SheetHandle {
  /** Close the sheet from inside it (after a slide, say). This is not a dismissal: a held action stays held. */
  close: () => void;
  setTitle: (title: ReactNode) => void;
}
const SheetContext = createContext<SheetHandle | null>(null);
/** Inside a sheet: close it or change its title. Null outside a sheet. */
export const useSheet = () => useContext(SheetContext);

export interface FlowSheetProps {
  open: boolean;
  /** Asked to close: by the scrim, Escape, a drag down, the close button or Back; or with no reason from inside. */
  onClose: (reason?: SheetCloseReason) => void;
  title?: ReactNode;
  /** No title row: just the grabber and the close button. */
  bare?: boolean;
  /** Full height. */
  tall?: boolean;
  /** The name a screen reader hears when there is no title row. */
  label?: string;
  className?: string;
  /**
   * Add a history entry while open, so the browser or Android Back button closes the sheet.
   * Sheets opened through useSheets already have one and turn this off.
   */
  trapBack?: boolean;
  /** The id of the line that says what the sheet is for, read after its name. */
  describedBy?: string;
  /** Called as focus is about to go back where it came from. Prevent it to put focus somewhere else. */
  onReturnFocus?: (event: Event) => void;
  children: ReactNode;
}

let trapSeq = 0;
/** The history entries owned by a sheet that is open now. Any other sheet entry is left over. */
const liveTraps = new Set<number>();
let skipping = false;
/** Going back onto a left-over entry (sheets that closed together, a link followed from a sheet) goes on past it. */
function skipLeftOver() {
  if (skipping) return;
  skipping = true;
  window.addEventListener("popstate", () => {
    // a page returned to may open its sheet again first, and use the entry
    setTimeout(() => {
      // the page itself may be gone by now
      if (typeof window === "undefined") return;
      const now = window.history.state;
      if (now?.tfSheet && !liveTraps.has(now.tfSheetKey)) window.history.back();
    }, 0);
  });
}

/**
 * A sheet that springs up from the foot of the screen. It closes by dragging its head down, the
 * scrim, Escape, the close button or Back. Focus is kept inside and returned on close. Sheets stack.
 */
export function FlowSheet({
  open,
  onClose,
  title,
  bare,
  tall,
  label,
  className,
  trapBack = true,
  describedBy,
  onReturnFocus,
  children,
}: FlowSheetProps) {
  const practice = usePractice();
  const titleId = useId();
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  const [ownTitle, setOwnTitle] = useState<ReactNode>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const returnTo = useRef<Element | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const returning = useRef(onReturnFocus);
  returning.current = onReturnFocus;

  /** The person dismissed the sheet: anything held is sent now. */
  const dismiss = useCallback((reason: SheetCloseReason) => {
    flushHeld();
    close.current(reason);
  }, []);

  if (open && !mounted) setMounted(true);

  // rise once the sheet is in the page; fall, then leave the page
  useLayoutEffect(() => {
    if (!mounted) return;
    if (open) {
      void sheet.current?.offsetHeight;
      setShown(true);
      return;
    }
    setShown(false);
    const t = setTimeout(
      () => setMounted(false),
      prefersReducedMotion() ? 0 : CLOSE_MS
    );
    return () => clearTimeout(t);
  }, [open, mounted]);

  // while open: on the stack (Escape, focus guard, Back), focus moved in, and returned after
  useLayoutEffect(() => {
    if (!open || !mounted) return;
    returnTo.current = document.activeElement;
    const entry: OpenSheet = { el: sheet.current, close: dismiss };
    pushSheet(entry);
    const t = setTimeout(() => {
      const el = sheet.current;
      if (el && !el.contains(document.activeElement))
        el.focus({ preventScroll: true });
    }, 30);
    return () => {
      clearTimeout(t);
      removeSheet(entry);
    };
  }, [open, mounted, dismiss]);
  // focus goes back after the commit: React puts focus back where it was if it moves during one
  useEffect(() => {
    if (!open || !mounted) return;
    return () => {
      const event = new Event("returnfocus", { cancelable: true });
      returning.current?.(event);
      if (event.defaultPrevented) return;
      const back = returnTo.current;
      if (back instanceof HTMLElement && back.isConnected)
        back.focus({ preventScroll: true });
    };
  }, [open, mounted]);

  // Back closes the sheet: it owns one history entry while it is open
  useEffect(() => {
    if (!open || !trapBack || typeof window === "undefined") return;
    skipLeftOver();
    const key = ++trapSeq;
    const now = window.history.state;
    // one sheet took another's place, or a page was returned to: its entry is left over and is used again,
    // so Back never seems to do nothing
    const left = !!now?.tfSheet && !liveTraps.has(now.tfSheetKey);
    const depth = left ? now.tfSheet : (now?.tfSheet ?? 0) + 1;
    const entry = { ...now, tfSheet: depth, tfSheetKey: key };
    if (left) window.history.replaceState(entry, "");
    else window.history.pushState(entry, "");
    liveTraps.add(key);
    let again: ReturnType<typeof setTimeout> | undefined;
    const onPop = () => {
      if ((window.history.state?.tfSheet ?? 0) >= depth) return;
      dismiss("back");
      // a sheet that is busy may refuse to close: it takes its entry again, so the next Back asks again
      clearTimeout(again);
      again = setTimeout(() => {
        if ((window.history.state?.tfSheet ?? 0) < depth)
          window.history.pushState(
            { ...window.history.state, tfSheet: depth, tfSheetKey: key },
            ""
          );
      }, 0);
    };
    window.addEventListener("popstate", onPop);
    return () => {
      clearTimeout(again);
      liveTraps.delete(key);
      window.removeEventListener("popstate", onPop);
      // closed some other way: hand the entry back, unless the app has already moved on from it
      setTimeout(() => {
        if (window.history.state?.tfSheetKey === key) window.history.back();
      }, 0);
    };
  }, [open, trapBack, dismiss]);

  const handle = useMemo<SheetHandle>(
    () => ({ close: () => close.current(), setTitle: setOwnTitle }),
    []
  );

  /* drag the head down to close: past 110 px, or a flick */
  const drag = useRef<{ y: number; dy: number; t: number } | null>(null);
  const onHeadDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button || (e.target as Element).closest?.("button")) return;
    drag.current = { y: e.clientY, dy: 0, t: Date.now() };
    layer.current?.classList.add("is-dragging");
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // the pointer is already gone
    }
  };
  const onHeadMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    d.dy = Math.max(0, e.clientY - d.y);
    sheet.current?.style.setProperty("--drag", `${d.dy}px`);
    if (scrim.current)
      scrim.current.style.opacity = String(Math.max(0.2, 1 - d.dy / 500));
  };
  const onHeadEnd = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    layer.current?.classList.remove("is-dragging");
    if (scrim.current) scrim.current.style.opacity = "";
    const speed = d.dy / Math.max(1, Date.now() - d.t);
    sheet.current?.style.removeProperty("--drag");
    if (d.dy > 110 || (d.dy > 30 && speed > 0.55)) dismiss("drag");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab") return;
    const el = e.currentTarget;
    const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (!items.length) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === el)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  if (!mounted || typeof document === "undefined") return null;
  const heading = ownTitle ?? title;
  const titled = !bare && heading != null && heading !== "";
  const name =
    label ?? (typeof heading === "string" && heading ? heading : "Sheet");
  return createPortal(
    <div
      ref={layer}
      className={cx("tf-sheet-layer", shown ? "is-open" : "is-closing")}
    >
      <div ref={scrim} className="tf-scrim" onClick={() => dismiss("scrim")} />
      <div
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titled ? titleId : undefined}
        aria-label={titled ? undefined : name}
        aria-describedby={describedBy}
        tabIndex={-1}
        className={cx("tf-sheet", tall && "tf-sheet--tall", className)}
        data-tour-surface={name}
        data-practice-surface={practice ? name : undefined}
        onKeyDown={onKeyDown}
      >
        <div
          className={cx("tf-sheet-head", !titled && "tf-sheet-head--bare")}
          onPointerDown={onHeadDown}
          onPointerMove={onHeadMove}
          onPointerUp={onHeadEnd}
          onPointerCancel={onHeadEnd}
        >
          <span className="tf-grabber" aria-hidden="true" />
          {titled ? (
            <h2 className="tf-sheet-title" id={titleId}>
              {heading}
            </h2>
          ) : null}
          <IconButton
            icon="close"
            label="Close"
            className="tf-sheet-close"
            onClick={() => dismiss("button")}
          />
        </div>
        <div className="tf-sheet-body">
          <SheetContext.Provider value={handle}>
            {children}
          </SheetContext.Provider>
        </div>
      </div>
    </div>,
    sheetLayer()
  );
}

/** The sticky foot of a sheet, for its slide bar. Put it last in the sheet. */
export function SheetFoot({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cx("tf-sheet-foot", className)}>{children}</div>;
}

/* ---------------------------------------------------------------- sheets by address
   A sheet opened through useSheets is named in the address: /calendar?sheet=sitting&id=42. So a
   link or a notification can open it, Back closes it, and moving to another page drops it.
   Only ids go in the address: never names, notes or amounts. */

export type SheetParams = Record<string, string>;

export interface RoutedSheetProps {
  params: SheetParams;
  /** Close from inside, after the sheet has done its job. */
  close: () => void;
}

export interface SheetDefinition {
  component: ComponentType<RoutedSheetProps>;
  title?: ReactNode | ((params: SheetParams) => ReactNode);
  label?: string;
  bare?: boolean;
  tall?: boolean;
  className?: string;
}

const registry = new Map<string, SheetDefinition>();

/** Registers a sheet under the name used in the address. Returns how to take it away again. */
export function registerSheet(
  name: string,
  definition: SheetDefinition
): () => void {
  registry.set(name, definition);
  return () => {
    if (registry.get(name) === definition) registry.delete(name);
  };
}

interface SheetRoute {
  name: string;
  params: SheetParams;
}

function readRoute(search: string): SheetRoute | null {
  const query = new URLSearchParams(search);
  const name = query.get("sheet");
  if (!name) return null;
  const params: SheetParams = {};
  query.forEach((value, key) => {
    if (key !== "sheet") params[key] = value;
  });
  return { name, params };
}

export interface Sheets {
  /** Open a registered sheet. Params are ids only. */
  open: (
    name: string,
    params?: Record<string, string | number>,
    options?: { replace?: boolean }
  ) => void;
  /** Close the sheet named in the address. */
  close: () => void;
  current: SheetRoute | null;
  isOpen: (name: string) => boolean;
}

/** Open and close sheets by address. Works with the browser router and with a router kept in memory. */
export function useSheets(): Sheets {
  const [path, navigate] = useLocation();
  const search = useSearch();
  const nav = useContext(NavContext);
  const current = useMemo(() => readRoute(search), [search]);
  const open = useCallback<Sheets["open"]>(
    (name, params = {}, options) => {
      const query = new URLSearchParams(search);
      // a sheet opened from a sheet takes its place: the first one's ids go
      const previous = readRoute(search);
      if (previous)
        for (const key of Object.keys(previous.params)) query.delete(key);
      query.set("sheet", name);
      for (const [key, value] of Object.entries(params))
        query.set(key, String(value));
      navigate(`${path}?${query}`, { replace: options?.replace });
    },
    [navigate, path, search]
  );
  const close = useCallback(() => {
    if (!readRoute(search)) return;
    // opened from this page: step back to it. Arrived by a link: stay on the page without the sheet
    if (!nav?.cameFrom(path) || !nav.step()) navigate(path, { replace: true });
  }, [nav, navigate, path, search]);
  const isOpen = useCallback(
    (name: string) => current?.name === name,
    [current]
  );
  return { open, close, current, isOpen };
}

/**
 * Draws the sheet named in the address. Mount it once inside each router (FlowHost does).
 */
export function SheetHost() {
  const { current, close } = useSheets();
  // the browser's router gives a sheet by address its own history entry; one kept in memory does not
  const browser = useRouter().hook === useBrowserLocation;
  const known = current && registry.has(current.name) ? current : null;
  // the sheet that is closing stays drawn while it falls
  const [last, setLast] = useState<SheetRoute | null>(known);
  if (known && known !== last) setLast(known);
  const route = known ?? last;
  const definition = route ? registry.get(route.name) : undefined;
  if (!route || !definition) return null;
  const Body = definition.component;
  const title =
    typeof definition.title === "function"
      ? definition.title(route.params)
      : definition.title;
  return (
    <FlowSheet
      key={route.name}
      open={!!known}
      onClose={close}
      title={title}
      label={definition.label ?? route.name}
      bare={definition.bare}
      tall={definition.tall}
      className={definition.className}
      trapBack={!browser}
    >
      <Suspense fallback={null}>
        <Body params={route.params} close={close} />
      </Suspense>
    </FlowSheet>
  );
}
