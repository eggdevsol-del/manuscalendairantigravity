import webpush from "web-push";

/**
 * The browsers' own push services. An address a browser gives us is posted to by this server, so only
 * these are ever accepted: anything else could point the server at itself or at a stranger.
 */
const PUSH_HOSTS = [
  "fcm.googleapis.com", // Chrome, Edge on Android, Samsung Internet, Opera, Brave
  "android.googleapis.com", // Chrome's older address
  "jmt17.google.com", // Chrome's test address, still given to some people
  "web.push.apple.com", // Safari, and Tattoi on an iPhone's Home Screen
];
const PUSH_HOST_ENDINGS = [
  ".push.apple.com",
  ".push.services.mozilla.com", // Firefox
  ".notify.windows.com", // Edge on Windows
];
/** The column holds this many characters. */
export const MAX_ENDPOINT = 500;

/** True for an https address at a push service we know. */
export function isPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > MAX_ENDPOINT) return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.port || url.username || url.password)
      return false;
    return (
      PUSH_HOSTS.includes(url.hostname) ||
      PUSH_HOST_ENDINGS.some(end => url.hostname.endsWith(end))
    );
  } catch {
    return false;
  }
}

/** Who the browsers' push services can contact about our alerts: they ask for an email or a site. */
function contact(): string {
  const set = process.env.VAPID_SUBJECT?.trim();
  if (set)
    return /^(mailto:|https:)/i.test(set) || !set.includes("@")
      ? set
      : `mailto:${set}`;
  const support = process.env.SUPPORT_EMAIL?.trim();
  return support?.includes("@")
    ? `mailto:${support}`
    : "https://www.tattoi.app";
}

let ready: boolean | undefined;

/**
 * Gives web-push our keys, once. False when they are missing or cannot be used: browser alerts are then
 * off, and everything else carries on. A mistyped key must never stop the server.
 */
export function webPushReady(): boolean {
  if (ready !== undefined) return ready;
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) {
    console.warn("[WebPush] VAPID keys are not set. Browser alerts are off.");
    return (ready = false);
  }
  try {
    webpush.setVapidDetails(contact(), publicKey, privateKey);
    return (ready = true);
  } catch {
    // the library's message can quote the value it was given, so it is not printed
    console.error(
      "[WebPush] The VAPID keys or VAPID_SUBJECT cannot be used. Browser alerts are off."
    );
    return (ready = false);
  }
}

/** The key browsers sign up with, or "" while browser alerts are off. */
export function webPushPublicKey(): string {
  return webPushReady() ? process.env.VAPID_PUBLIC_KEY!.trim() : "";
}
