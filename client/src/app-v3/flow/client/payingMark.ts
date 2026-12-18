/* A balance the client has just paid by card, kept on this device until the server shows it.
   The payment request stays pending until Stripe's webhook reaches the server, so for a short while
   the server's rows still say the sitting owes money. While this mark is set and the server's
   balance and request are unchanged, My booking says "Confirming" instead of offering Pay again.
   It is only a hint for this tab: it is cleared as soon as the balance or the request changes, and
   it lapses after MARK_MS so a payment that failed later never hides what is owed for long. The
   server still refuses a second payment while one is going through.
   A payment sent from another screen (the balance card in Messages, the /pay/ link) leaves the Pay
   sheet's own note instead (flow/pay/usePay.ts, payMarkKey); that note is honoured too, for its own
   ten minutes, unless a mark made here says the server's figures have moved on since. */

import { clearPayMark, payMarkKey, readPayMark } from "../pay/usePay";

const KEY = "tf-balance-paying";
/** How long the mark is trusted without the server changing. */
export const MARK_MS = 15 * 60 * 1000;

export interface PayingMark {
  appointmentId: number;
  /** The balance the server showed when the payment was made. */
  balanceDueCents: number;
  /** The payment request it paid, if there was one. */
  requestId: number | null;
  at: number;
}

function readAll(): PayingMark[] {
  try {
    const raw =
      typeof sessionStorage === "undefined"
        ? null
        : sessionStorage.getItem(KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function writeAll(list: PayingMark[], notify = true) {
  try {
    if (list.length) sessionStorage.setItem(KEY, JSON.stringify(list));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* private mode: the screen falls back to the server's rows alone */
  }
  if (notify && typeof window !== "undefined")
    window.dispatchEvent(new Event(PAYING_EVENT));
}

/** The event fired when a mark is set or cleared, so an open screen can look again. */
export const PAYING_EVENT = "tf-balance-paying";

/** Call once the card form reports the payment went through (not when the server confirms it). */
export function markBalancePaying(
  mark: Omit<PayingMark, "at">,
  now = Date.now()
) {
  writeAll([
    ...readAll().filter(m => m.appointmentId !== mark.appointmentId),
    { ...mark, at: now },
  ]);
}

export function clearBalancePaying(appointmentId: number) {
  const list = readAll();
  if (list.some(m => m.appointmentId === appointmentId))
    writeAll(list.filter(m => m.appointmentId !== appointmentId));
}

/**
 * Whether a sitting's balance is being confirmed: a mark for it exists, is younger than MARK_MS, and
 * the server still shows the same balance and request. A mark that no longer matches is cleared.
 */
export function isBalancePaying(
  sitting: {
    id: number;
    balanceDueCents: number;
    paymentRequest: { id: number; token?: string } | null;
  },
  now = Date.now()
): boolean {
  const mark = readAll().find(m => m.appointmentId === sitting.id);
  const sheetKeys = [
    payMarkKey.balance(sitting.id),
    ...(sitting.paymentRequest?.token
      ? [payMarkKey.request(sitting.paymentRequest.token)]
      : []),
  ];
  if (!mark) return sheetKeys.some(key => !!readPayMark(key, now));
  const same =
    mark.balanceDueCents === sitting.balanceDueCents &&
    mark.requestId === (sitting.paymentRequest?.id ?? null) &&
    now - mark.at < MARK_MS;
  if (!same) {
    writeAll(
      readAll().filter(m => m.appointmentId !== sitting.id),
      false
    );
    // the server's figures moved on since this payment: the sheet's note is stale as well
    sheetKeys.forEach(clearPayMark);
  }
  return same;
}
