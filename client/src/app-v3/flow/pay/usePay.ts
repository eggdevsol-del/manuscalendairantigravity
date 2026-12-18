import { useEffect, useMemo, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { prefersReducedMotion } from "../motion";

/** How long to keep checking before saying it is slow. Slow is not a failure. */
export const SLOW_MS = 60000;
/** How often to ask the server while a payment is confirming. */
export const POLL_MS = 2000;

/**
 * While a payment is confirming, refresh the views that only change once the server has it (the
 * webhook), so they move the moment it lands. Stripe's own "done" in the browser is never taken
 * as paid.
 */
export function usePayRefresh(confirming: boolean) {
  const utils = trpc.useUtils();
  useEffect(() => {
    if (!confirming) return;
    const refresh = () => {
      void utils.appointments?.invalidate();
      void utils.sessionPlans?.invalidate();
      void utils.projects?.invalidate();
      void utils.messages?.invalidate();
      void utils.dashboard?.invalidate();
      void utils.conversations?.invalidate();
      void utils.offers?.invalidate();
      // the client's "Payment requested" notices drop a request once the server has it paid
      void utils.clientProfile?.getMyPaymentRequests?.invalidate();
    };
    refresh();
    const timers = [600, 1500].map(delay => setTimeout(refresh, delay));
    return () => timers.forEach(clearTimeout);
  }, [confirming, utils]);
}

/** True once `active` has been true for SLOW_MS without a break. */
export function useSlow(active: boolean, ms = SLOW_MS): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!active) return;
    const t = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(t);
  }, [active, ms]);
  return slow;
}

/**
 * A sheet that the caller takes out of the page in onClose: close it here first, let it fall, then
 * tell the caller. Closing is refused while `busy` (a payment is being prepared).
 */
export function useLeaving(open: boolean, onClose: () => void, busy = false) {
  const [leaving, setLeaving] = useState(false);
  const latest = useRef(onClose);
  latest.current = onClose;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (open) setLeaving(false);
  }, [open]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );
  const close = () => {
    if (busy || leaving) return;
    setLeaving(true);
    timer.current = setTimeout(
      () => latest.current(),
      prefersReducedMotion() ? 0 : 380
    );
  };
  return { shown: open && !leaving, close };
}

/** The tRPC error code of a failed read, if it has one; refusals are worded in payWords. */
export { errorCode, serverSaid } from "./payWords";

/** How long a sent payment is remembered for: past this the sheet goes back to what the server says. */
export const MARK_MS = 10 * 60000;

export interface PayMark {
  /** When Stripe's form said the payment was sent. */
  at: number;
  /** What was sent, in cents. */
  total: number;
}

/**
 * A payment sent from this tab but not yet shown by the server, remembered for a short while so a
 * sheet or page opened again says Confirming instead of inviting a second payment. It never says
 * paid: only the server does that.
 */
export function readPayMark(key: string, now = Date.now()): PayMark | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const mark = JSON.parse(raw) as Partial<PayMark>;
    const at = Number(mark.at);
    if (!Number.isFinite(at) || now - at < 0 || now - at > MARK_MS) {
      window.sessionStorage.removeItem(key);
      return null;
    }
    return { at, total: Math.max(0, Number(mark.total) || 0) };
  } catch {
    return null;
  }
}

export function writePayMark(key: string, total: number) {
  try {
    window.sessionStorage.setItem(
      key,
      JSON.stringify({ at: Date.now(), total })
    );
  } catch {
    // Private mode without storage: the sheet still confirms while it stays open.
  }
}

export function clearPayMark(key: string) {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Nothing was stored.
  }
}

/**
 * The remembered payment for `key`, read once when the sheet opens, and how long is left before
 * the slow notice (it counts from when the payment was sent, not from when the sheet reopened).
 */
export function usePayMark(key: string) {
  const [mark] = useState(() => readPayMark(key));
  const [slowMs] = useState(() =>
    mark ? Math.max(0, SLOW_MS - (Date.now() - mark.at)) : SLOW_MS
  );
  return useMemo(
    () => ({
      mark,
      slowMs,
      save: (total: number) => writePayMark(key, total),
      clear: () => clearPayMark(key),
    }),
    [key, mark, slowMs]
  );
}

/** Pay mark keys, one per thing paid. */
export const payMarkKey = {
  balance: (appointmentId: number) => `tf-pay-balance-${appointmentId}`,
  request: (token: string) => `tf-pay-request-${token}`,
  link: (kind: "deposit" | "balance", ref: string | number) =>
    `tf-pay-${kind}-link-${ref}`,
};

/**
 * A fresh request id for one book-now pick (sessionPlans.createFromService requestId). Sliding again on
 * the same pick sends the same id, and the server answers it with the same plan and checkout. Only an
 * id, never a secret: Math.random stands in only where crypto.randomUUID is missing.
 */
export function newRequestId(): string {
  try {
    if (
      typeof crypto !== "undefined" &&
      typeof crypto.randomUUID === "function"
    )
      return crypto.randomUUID();
  } catch {
    // an insecure context without randomUUID: the form below is still a version 4 id
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** The request id of one pick: the same while the service and time stay, a new one for a new pick. */
export function usePickRequestId(key: string): string {
  const ref = useRef<{ key: string; id: string } | null>(null);
  if (!ref.current || ref.current.key !== key)
    ref.current = { key, id: newRequestId() };
  return ref.current.id;
}
