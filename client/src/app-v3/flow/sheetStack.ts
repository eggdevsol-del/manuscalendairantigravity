/** How a sheet was dismissed by the person using it. */
export type SheetCloseReason = "scrim" | "escape" | "drag" | "button" | "back";

export interface OpenSheet {
  el: HTMLElement | null;
  close: (reason: SheetCloseReason) => void;
}

/* The open sheets, oldest first. Kept outside React so Escape, the focus guard and Back all act on
   the top sheet whichever component opened it.

   The app also has older modals that are not Flow sheets (the Radix sheets and dialogs, vaul drawers),
   each with its own focus trap, Escape handler and scroll lock listening on the document. Flow sheets
   and those modals form one stack, in the order they opened:

   - A Flow sheet on top owns focus, Escape and scrolling. Focus events and scrolls inside it are not
     passed on to the document, so a lower modal's trap never sees focus leave it and never pulls it
     back (the two traps used to trade focus until the call stack overflowed). Escape is claimed
     before a lower modal's capture listener can take it, and closes only the top sheet.
   - A modal opened after the top Flow sheet (a dialog from inside it) is above it: the guard steps
     aside until it closes, and that modal's own trap and Escape work as they always have.
   - What is on top is also what is drawn on top. The older modals sit higher (z-index 100 and up)
     than the sheets' layer (80), so while a Flow sheet is open above them they, and their overlays,
     are moved just under the layer and put back when it closes. A modal opened later keeps its own
     z-index and so is still drawn above the sheet.

   Which modals are below a sheet is read when it opens: whatever is open then. One that re-mounts
   while the sheet is open (removed and added back in one update) keeps its place below. */
interface Entry {
  sheet: OpenSheet;
  /** The other modals that were open when this sheet opened. */
  below: Element[];
}
const stack: Entry[] = [];

/** Other layers that take focus while a sheet is open: toasts, and menus and guides drawn outside the app. */
const OUTSIDE =
  ".tf-toasts, [data-practice-guide], [data-radix-portal], [data-radix-popper-content-wrapper], [data-sonner-toaster]";
/** Modals and popups that are not Flow sheets: Radix dialogs, sheets, menus, lists and popovers, vaul. */
const FOREIGN =
  '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [vaul-drawer]';
/** Never a modal over a sheet: the sheets themselves, guides and toasts, and what says it is not modal. */
const NOT_MODAL =
  '.tf-sheet-layer, .tf-toasts, [data-practice-guide], [data-sonner-toaster], [aria-modal="false"]';

function openForeign(): Element[] {
  if (typeof document === "undefined") return [];
  return Array.from(document.querySelectorAll(FOREIGN)).filter(
    el => !el.closest(NOT_MODAL) && el.getAttribute("data-state") !== "closed"
  );
}

/** The top Flow sheet, unless a modal or popup that opened after it is above it. */
function owner(): Entry | null {
  const top = stack[stack.length - 1];
  if (!top?.sheet.el) return null;
  if (openForeign().some(el => !top.below.includes(el))) return null;
  return top;
}

/* Drawing order. Elements moved under the sheets' layer, with the z-index written on them before
   and the sheet they were moved for; they go back when it closes (or pass to a sheet opened after
   it that is still open). Only the band where modals live is touched: guides and toasts stay put. */
const MODAL_BAND = [80, 1000] as const;
const lowered = new Map<HTMLElement, { zIndex: string; by: Entry }>();

function layerZ(layer: HTMLElement | null): number {
  const z = layer ? parseInt(getComputedStyle(layer).zIndex, 10) : NaN;
  return Number.isFinite(z) ? z : MODAL_BAND[0];
}
function zOf(el: Element): number | null {
  const style = getComputedStyle(el);
  if (style.position === "static") return null;
  const z = parseInt(style.zIndex, 10);
  return Number.isFinite(z) ? z : null;
}
/** The outermost positioned ancestor (or the element) with a z-index: what decides where it is drawn. */
function stackingRoot(el: Element): HTMLElement | null {
  let root: HTMLElement | null = null;
  for (
    let node: Element | null = el;
    node && node !== document.body;
    node = node.parentElement
  )
    if (node instanceof HTMLElement && zOf(node) !== null) root = node;
  return root;
}
/**
 * Move the modals below this sheet, and what else was drawn over the sheets' layer when it opened
 * (their overlays), under it. `modals` and `page` narrow the search when a lower modal re-mounts.
 */
function lowerBelow(
  entry: Entry,
  modals: Element[] = entry.below,
  page: Element[] = Array.from(document.body.children)
) {
  if (!entry.below.length || !entry.sheet.el) return;
  const layer = entry.sheet.el.closest<HTMLElement>("#tf-sheets");
  const top = layerZ(layer);
  const found = new Set<HTMLElement>();
  for (const el of modals) {
    const root = stackingRoot(el);
    if (root) found.add(root);
  }
  for (const child of page)
    if (child instanceof HTMLElement && child.parentElement === document.body)
      found.add(child);
  const covers: { el: HTMLElement; z: number }[] = [];
  for (const el of Array.from(found)) {
    if (lowered.has(el) || el.contains(entry.sheet.el)) continue;
    if (el.closest(OUTSIDE) || el.getAttribute("data-state") === "closed")
      continue;
    const z = zOf(el);
    if (z === null || z < Math.max(top, MODAL_BAND[0]) || z >= MODAL_BAND[1])
      continue;
    covers.push({ el, z });
  }
  // keep their order among themselves: the highest goes just under the layer
  const levels = Array.from(new Set(covers.map(c => c.z))).sort(
    (a, b) => b - a
  );
  for (const { el, z } of covers) {
    lowered.set(el, { zIndex: el.style.zIndex, by: entry });
    el.style.zIndex = String(Math.max(1, top - 1 - levels.indexOf(z)));
  }
}
/** Put back what was moved for this sheet, unless a sheet opened after it is still open above. */
function raiseFor(entry: Entry, heir: Entry | undefined) {
  lowered.forEach((was, el) => {
    if (was.by !== entry) return;
    if (heir && el.isConnected) {
      was.by = heir;
      return;
    }
    el.style.zIndex = was.zIndex;
    lowered.delete(el);
  });
}

/** Whether a modal that opened before the top sheet is still open below it. */
function hasLower(top: Entry): boolean {
  return top.below.some(
    el => el.isConnected && el.getAttribute("data-state") !== "closed"
  );
}

/** Inside the top sheet, or a layer that may take focus over it. */
function allowed(top: Entry, node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false;
  return !!top.sheet.el?.contains(node) || !!node.closest(OUTSIDE);
}

/* Escape. Lower modals listen in the capture phase (Radix does), so the top sheet claims it first by
   marking it handled; nested controls that want Escape for themselves stop it from bubbling (the Now
   card's open panel does). With nothing below, Escape works as before: a control that prevents it
   keeps the sheet open. */
const claimed = new WeakSet<Event>();
function onKeyDownCapture(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  const top = stack[stack.length - 1];
  if (!top || !hasLower(top) || owner() !== top) return;
  e.preventDefault();
  claimed.add(e);
}
function onKeyDown(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  if (e.defaultPrevented && !claimed.has(e)) return;
  const top = owner();
  if (!top) return;
  e.preventDefault();
  top.sheet.close("escape");
}

/* Focus. Listened for on <html>, below every React root and above the document, where other modals'
   traps listen: what is stopped here still reaches the app's own handlers. */
let pulling = false;
function onFocusIn(e: FocusEvent) {
  const top = owner();
  if (!top?.sheet.el) return;
  if (allowed(top, e.target)) {
    // focus landed where it belongs: lower traps need not hear of it
    e.stopPropagation();
    return;
  }
  // focus wandered below the top sheet: bring it back, once. The move fires its own focus events;
  // those land in the sheet and are stopped above, so nothing here runs twice.
  if (pulling || !(e.target instanceof Element)) return;
  pulling = true;
  try {
    top.sheet.el.focus({ preventScroll: true });
  } finally {
    pulling = false;
  }
  if (top.sheet.el.contains(document.activeElement)) e.stopPropagation();
}
function onFocusOut(e: FocusEvent) {
  const top = owner();
  if (!top) return;
  // focus is moving into, or within, the top sheet: a lower trap must not pull it back
  if (allowed(top, e.relatedTarget)) e.stopPropagation();
}
/** Scrolling inside the top sheet is not a lower modal's to lock. */
function onScroll(e: Event) {
  const top = stack[stack.length - 1];
  if (!top || !hasLower(top) || !allowed(top, e.target)) return;
  if (owner() === top) e.stopPropagation();
}

/* A modal below hides the rest of the page from assistive technology (aria-hidden), the sheets'
   layer included when it was already in the page. The top sheet is shown again while it is open,
   and again whenever it is back on top: a modal opened above it hides the layer once more, and
   when that modal closes the one below still holds the layer hidden. */
let unhidden: HTMLElement | null = null;
function showLayer(el: HTMLElement | null) {
  const layer = el?.closest<HTMLElement>("#tf-sheets");
  if (!layer || layer.getAttribute("aria-hidden") !== "true") return;
  layer.removeAttribute("aria-hidden");
  unhidden = layer;
}
function restoreLayer() {
  // the modal below still hides the page: hand its attribute back
  if (unhidden?.hasAttribute("data-aria-hidden"))
    unhidden.setAttribute("aria-hidden", "true");
  unhidden = null;
}

/* A lower Radix layer closes itself when a tap or focus lands outside it. It announces that with an
   event on the element touched, which a tap inside the top sheet must not let through. */
const OUTSIDE_EVENTS = [
  "dismissableLayer.pointerDownOutside",
  "dismissableLayer.focusOutside",
] as const;
function onOutside(e: Event) {
  const top = owner();
  if (top && allowed(top, e.target)) e.preventDefault();
}

/* Watching the page while a sheet is open: a lower modal that re-mounts keeps its place below (and
   under the layer), and the top sheet is shown to assistive technology whenever it is back on top. */
let observer: MutationObserver | null = null;
function foreignIn(node: Node): Element[] {
  if (!(node instanceof Element)) return [];
  const found = node.matches(FOREIGN) ? [node] : [];
  found.push(...Array.from(node.querySelectorAll(FOREIGN)));
  return found.filter(
    el => !el.closest(NOT_MODAL) && el.getAttribute("data-state") !== "closed"
  );
}
function onMutations(records: MutationRecord[]) {
  const added: Element[] = [];
  const addedTop: Element[] = [];
  const removed: Node[] = [];
  for (const r of records) {
    if (r.type !== "childList") continue;
    r.addedNodes.forEach(n => {
      added.push(...foreignIn(n));
      if (n instanceof Element && n.parentElement === document.body)
        addedTop.push(n);
    });
    r.removedNodes.forEach(n => removed.push(n));
  }
  if (added.length && removed.length) {
    for (const entry of stack) {
      const gone = entry.below.filter(
        el => !el.isConnected && removed.some(n => n === el || n.contains(el))
      );
      if (!gone.length) continue;
      // removed and added back in one update: the same modal, re-mounted, still below this sheet
      const back = added.filter(
        el => el.isConnected && !stack.some(e => e.below.includes(el))
      );
      if (!back.length) continue;
      entry.below = entry.below.filter(el => !gone.includes(el)).concat(back);
      // its overlay came back with it
      lowerBelow(entry, back, addedTop);
    }
  }
  const top = stack[stack.length - 1];
  if (top && hasLower(top) && owner() === top) showLayer(top.sheet.el);
}
function watch(on: boolean) {
  if (typeof MutationObserver === "undefined") return;
  observer?.disconnect();
  observer = null;
  if (!on) return;
  observer = new MutationObserver(onMutations);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-hidden"],
  });
}

const SCROLLS = ["wheel", "touchstart", "touchmove"] as const;
function listen(on: boolean) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (on) {
    window.addEventListener("keydown", onKeyDownCapture, true);
    document.addEventListener("keydown", onKeyDown);
    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusout", onFocusOut);
    for (const type of SCROLLS)
      root.addEventListener(type, onScroll, { passive: true });
    for (const type of OUTSIDE_EVENTS)
      document.addEventListener(type, onOutside, true);
  } else {
    window.removeEventListener("keydown", onKeyDownCapture, true);
    document.removeEventListener("keydown", onKeyDown);
    root.removeEventListener("focusin", onFocusIn);
    root.removeEventListener("focusout", onFocusOut);
    for (const type of SCROLLS) root.removeEventListener(type, onScroll);
    for (const type of OUTSIDE_EVENTS)
      document.removeEventListener(type, onOutside, true);
  }
}

export function pushSheet(sheet: OpenSheet): void {
  if (!stack.length) {
    listen(true);
    watch(true);
  }
  const entry: Entry = { sheet, below: openForeign() };
  stack.push(entry);
  if (entry.below.length) {
    lowerBelow(entry);
    showLayer(sheet.el);
  }
}

export function removeSheet(sheet: OpenSheet): void {
  const i = stack.findIndex(entry => entry.sheet === sheet);
  if (i < 0) return;
  const [entry] = stack.splice(i, 1);
  raiseFor(entry, stack[i]);
  if (!stack.length) {
    listen(false);
    watch(false);
    restoreLayer();
  }
}

export function openSheetCount(): number {
  return stack.length;
}

/** Closes the top sheet, if one is open. Returns whether it did. */
export function closeTopSheet(reason: SheetCloseReason = "back"): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.sheet.close(reason);
  return true;
}
