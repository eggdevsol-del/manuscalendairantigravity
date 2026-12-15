/** How a sheet was dismissed by the person using it. */
export type SheetCloseReason = "scrim" | "escape" | "drag" | "button" | "back";

export interface OpenSheet {
  el: HTMLElement | null;
  close: (reason: SheetCloseReason) => void;
}

/* The open sheets, oldest first. Kept outside React so Escape, the focus guard and Back all act on
   the top sheet whichever component opened it. */
const stack: OpenSheet[] = [];

/** Other layers that take focus while a sheet is open: toasts, and menus and guides drawn outside the app. */
const OUTSIDE =
  ".tf-toasts, [data-practice-guide], [data-radix-portal], [data-radix-popper-content-wrapper], [data-sonner-toaster]";

function onKeyDown(e: KeyboardEvent) {
  const top = stack[stack.length - 1];
  if (e.key !== "Escape" || !top || e.defaultPrevented) return;
  e.preventDefault();
  top.close("escape");
}

/** Keyboard focus stays inside the top sheet. */
function onFocusIn(e: FocusEvent) {
  const top = stack[stack.length - 1];
  const target = e.target;
  if (!top?.el || !(target instanceof Element)) return;
  if (top.el.contains(target) || target.closest(OUTSIDE)) return;
  top.el.focus({ preventScroll: true });
}

export function pushSheet(sheet: OpenSheet): void {
  if (!stack.length && typeof document !== "undefined") {
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocusIn);
  }
  stack.push(sheet);
}

export function removeSheet(sheet: OpenSheet): void {
  const i = stack.indexOf(sheet);
  if (i < 0) return;
  stack.splice(i, 1);
  if (!stack.length && typeof document !== "undefined") {
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("focusin", onFocusIn);
  }
}

export function openSheetCount(): number {
  return stack.length;
}

/** Closes the top sheet, if one is open. Returns whether it did. */
export function closeTopSheet(reason: SheetCloseReason = "back"): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.close(reason);
  return true;
}
