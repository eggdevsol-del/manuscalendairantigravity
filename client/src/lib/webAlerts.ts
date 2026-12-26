/**
 * Alerts in a browser: who turned them on here, and keeping them on.
 *
 * A browser holds one subscription, however many people sign in on it, so each person's own choice is
 * kept beside it. Nobody gets alerts here because someone else turned them on, and someone who turned
 * them off is never signed up again behind their back.
 *
 * The iPhone and Android apps do not use this: see onesignal.ts.
 */
const CHOICE_KEY = "tattoi-alerts-on";
const ASKED_KEY = "tattoi-alerts-asked";
/** Fired on window whenever alerts on this device may have changed. */
export const ALERTS_CHANGED = "tattoi-alerts-changed";

function readIds(key: string): string[] | null {
  try {
    const ids = JSON.parse(localStorage.getItem(key) || "null");
    return Array.isArray(ids) ? ids.filter(id => typeof id === "string") : null;
  } catch {
    return null;
  }
}
function writeIds(key: string, ids: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    // no storage here: the choice lasts as long as the subscription does
  }
}

/** unknown: nobody has chosen on this device since choices were first kept. */
export function alertsChoice(userId: string): "on" | "off" | "unknown" {
  const ids = readIds(CHOICE_KEY);
  return !ids ? "unknown" : ids.includes(userId) ? "on" : "off";
}
export function rememberAlerts(userId: string, on: boolean) {
  const others = (readIds(CHOICE_KEY) ?? []).filter(id => id !== userId);
  writeIds(CHOICE_KEY, on ? [...others, userId] : others);
}

/** Whether this person has already been asked, on this device, to turn alerts on. */
export const alertsAsked = (userId: string) =>
  !!readIds(ASKED_KEY)?.includes(userId);
export function rememberAsked(userId: string) {
  if (!alertsAsked(userId))
    writeIds(ASKED_KEY, [...(readIds(ASKED_KEY) ?? []), userId]);
}

let needsTap = false;
/** True when alerts were on here, were lost, and the browser wants a tap before they come back. */
export const alertsNeedTap = () => needsTap;
function changed(tap: boolean) {
  needsTap = tap;
  window.dispatchEvent(new Event(ALERTS_CHANGED));
}

export const browserHasAlerts = () =>
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

/** On an iPhone or iPad, web alerts only work once Tattoi is opened from the Home Screen. */
export function needsHomeScreen(): boolean {
  const apple =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    // an iPad says it is a Mac, but no Mac has a touch screen
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  if (!apple) return false;
  return !(
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

function keyBytes(base64: string): Uint8Array<ArrayBuffer> {
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
/** False only when the subscription is known to use another key: the server cannot reach those. */
function usesKey(sub: PushSubscription, publicKey: string): boolean {
  const used = sub.options?.applicationServerKey;
  if (!used) return true;
  const have = new Uint8Array(used);
  const want = keyBytes(publicKey);
  return have.length === want.length && have.every((b, i) => b === want[i]);
}

export interface AlertsInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent: string;
}
function toInput(sub: PushSubscription): AlertsInput {
  const { p256dh, auth } = sub.toJSON().keys ?? {};
  if (!p256dh || !auth) throw new Error("The browser gave no alert keys");
  return {
    endpoint: sub.endpoint,
    keys: { p256dh, auth },
    userAgent: navigator.userAgent.slice(0, 255),
  };
}

// One change at a time: turning alerts on moves the focus, which starts the app's own check.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => {});
  return next;
}

async function signUp(
  registration: ServiceWorkerRegistration,
  publicKey: string
): Promise<PushSubscription> {
  const current = await registration.pushManager.getSubscription();
  if (current && usesKey(current, publicKey)) return current;
  if (current) await current.unsubscribe();
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(publicKey),
  });
}

/** Turn alerts on for this person here. The browser's permission must already be given. */
export function turnAlertsOn(options: {
  userId: string;
  publicKey: string;
  save: (input: AlertsInput) => Promise<unknown>;
}): Promise<PushSubscription> {
  return inTurn(async () => {
    const registration = await navigator.serviceWorker.ready;
    const sub = await signUp(registration, options.publicKey);
    await options.save(toInput(sub));
    rememberAlerts(options.userId, true);
    changed(false);
    return sub;
  });
}

/** Turn alerts off for this person here. Done once either the browser or the server has let go. */
export function turnAlertsOff(options: {
  userId: string;
  remove: (endpoint: string) => Promise<unknown>;
}): Promise<void> {
  return inTurn(async () => {
    const registration = await navigator.serviceWorker.ready;
    const sub = await registration.pushManager.getSubscription();
    if (sub) {
      const removed = await Promise.allSettled([
        options.remove(sub.endpoint),
        sub.unsubscribe().then(done => {
          if (!done) throw new Error("The browser kept its subscription");
        }),
      ]);
      if (removed.every(r => r.status === "rejected"))
        throw new Error("Alerts could not be turned off");
    }
    rememberAlerts(options.userId, false);
    changed(false);
  });
}

/**
 * Bring this browser into line with what the signed-in person chose: save their subscription, and sign
 * up again if an update or the browser dropped it.
 *
 * A browser that allows alerts but has no subscription and no choice kept lost them in the update that
 * brought in choices. It may be shared, so nobody is signed up: they are asked to tap.
 */
export function syncAlerts(options: {
  userId: string;
  getKey: () => Promise<string>;
  save: (input: AlertsInput) => Promise<unknown>;
}): Promise<void> {
  return inTurn(async () => {
    if (!browserHasAlerts()) return;
    const registration = await navigator.serviceWorker.ready;
    let sub = await registration.pushManager.getSubscription();
    // turned on before choices were kept: it is theirs
    if (sub && alertsChoice(options.userId) === "unknown")
      rememberAlerts(options.userId, true);
    if (alertsChoice(options.userId) !== "on") {
      // someone else's, or left over: ended here, so none of their alerts come to this person's screen
      if (sub) await sub.unsubscribe();
      return changed(
        alertsChoice(options.userId) === "unknown" &&
          Notification.permission === "granted"
      );
    }
    if (Notification.permission !== "granted") return changed(false);
    const publicKey = await options.getKey();
    if (!publicKey) return;
    try {
      sub = await signUp(registration, publicKey);
    } catch {
      return changed(true);
    }
    await options.save(toInput(sub));
    changed(false);
  });
}

const SIGN_OUT_WAIT_MS = 3000;
/**
 * Before signing out: the server forgets this browser, so no more of this person's alerts come here.
 * Their choice is kept, and alerts come back when they next sign in. Never holds up signing out.
 */
export async function leaveAlerts(
  remove: (endpoint: string) => Promise<unknown>
): Promise<void> {
  if (!browserHasAlerts()) return;
  const work = async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const sub = await registration?.pushManager.getSubscription();
    if (sub) await remove(sub.endpoint);
  };
  await Promise.race([
    work().catch(() => {}),
    new Promise<void>(resolve => setTimeout(resolve, SIGN_OUT_WAIT_MS)),
  ]);
}
