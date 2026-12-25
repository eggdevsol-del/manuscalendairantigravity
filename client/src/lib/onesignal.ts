import OneSignal from "react-onesignal";
import { Capacitor } from "@capacitor/core";
import type { OneSignalPlugin } from "onesignal-cordova-plugin";
import { navigate } from "wouter/use-browser-location";
// Re-added react-onesignal ONLY for SMS/Email campaign targeting.
// Web Push functionality is deliberately bypassed to allow custom VAPID SW to render Android UI.

const ONESIGNAL_APP_ID = import.meta.env.VITE_ONESIGNAL_APP_ID;

let isInitialized = false;
let initialization: Promise<void> | null = null;

/** The person this app should be signed in as with OneSignal, kept in case the plugin starts late. */
let wantedUserId: string | null = null;

/**
 * The native plugin (onesignal-cordova-plugin 5.3). It puts itself at window.plugins.OneSignal;
 * window.OneSignal is its whole module, or the web SDK that index.html loads, so each place is checked
 * for the plugin's own calls before it is used.
 */
const getNativeOneSignal = (): OneSignalPlugin | null => {
  if (!Capacitor.isNativePlatform()) return null;
  const w = window as any;
  return (
    [
      w.plugins?.OneSignal,
      w.OneSignal?.default,
      w.OneSignal,
      w.cordova?.plugins?.OneSignal,
    ].find(
      os =>
        typeof os?.initialize === "function" &&
        typeof os?.Notifications?.getPermissionAsync === "function"
    ) ?? null
  );
};

/** A plugin call can go unanswered: after this long, carry on with the fallback. */
function within<T>(call: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    call.catch(() => fallback),
    new Promise<T>(resolve => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The page a tapped alert opens, or null to leave the app where it is. */
export function notificationPath(data: unknown): string | null {
  const { url, recipientUserId } = (data ?? {}) as Record<string, unknown>;
  if (
    typeof url !== "string" ||
    url === "/" ||
    !url.startsWith("/") ||
    url.startsWith("//") ||
    url.includes("\\")
  )
    return null;
  // an alert for the account signed in here before: its page is not this person's
  try {
    const here = JSON.parse(
      localStorage.getItem("manus-runtime-user-info") || "null"
    )?.id;
    if (here && recipientUserId && here !== recipientUserId) return null;
  } catch {
    // nothing readable is kept: the page itself checks who may open it
  }
  return url;
}

export function initializeOneSignal(): Promise<void> {
  if (isInitialized || !ONESIGNAL_APP_ID) return Promise.resolve();
  if (!initialization)
    initialization = initializeOnce().finally(() => {
      initialization = null;
    });
  return initialization;
}
async function initializeOnce() {
  if (isInitialized || !ONESIGNAL_APP_ID) {
    if (!ONESIGNAL_APP_ID) console.warn("[OneSignal] Missing App ID");
    return;
  }

  // Helper to wait for plugin to be available
  const waitForPlugin = async (
    retries = 5
  ): Promise<OneSignalPlugin | null> => {
    for (let i = 0; i < retries; i++) {
      const os = getNativeOneSignal();
      if (os) return os;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    return null;
  };

  try {
    if (Capacitor.isNativePlatform()) {
      console.log("[OneSignal] Initializing Native SDK...");
      const NativeOneSignal = await waitForPlugin();
      if (NativeOneSignal) {
        NativeOneSignal.initialize(ONESIGNAL_APP_ID);
        // added once: a tap that started the app is handed over as soon as this is listening
        NativeOneSignal.Notifications.addEventListener("click", event => {
          const path = notificationPath(event.notification?.additionalData);
          if (path) navigate(path);
        });
        if (wantedUserId) NativeOneSignal.login(wantedUserId);
      } else {
        // left uninitialised, so the next call looks for the plugin again
        console.warn("[OneSignal] Native plugin not found.");
        return;
      }
    } else {
      console.log(
        "[OneSignal] Initializing Web SDK for SMS/Email CRM ONLY. Push is handled by VAPID."
      );
      await initWebOneSignal();
    }

    isInitialized = true;
  } catch (error) {
    console.error("[OneSignal] Initialization failed:", error);
  }
}

async function initWebOneSignal() {
  try {
    await Promise.race([
      OneSignal.init({
        appId: ONESIGNAL_APP_ID,
        allowLocalhostAsSecureOrigin: true,
        // CRITICAL DECOUPLING: Do NOT supply `serviceWorkerPath`.
        // If we configure OneSignal for Web Push, its proprietary SW swallows the push events
        // and suppresses Android vibrate matrices. By omitting this, OneSignal tracks CRM
        // for SMS and Email, but completely ignores Push.
      }),
      new Promise<void>((_, reject) =>
        setTimeout(() => reject(new Error("Web SDK init timed out")), 5000)
      ),
    ]);
    console.log("[OneSignal] CRM Web SDK initialized successfully.");
  } catch (error) {
    console.warn("[OneSignal] Web SDK initialization warning/timeout:", error);
    throw error;
  }
}

export interface NativePushState {
  /** False when this build has no notification service set up. */
  available: boolean;
  /** The phone lets Tattoi show notifications. */
  permission: boolean;
  /** This device is signed up, so alerts can reach it. */
  registered: boolean;
}
const NO_NATIVE_PUSH: NativePushState = {
  available: false,
  permission: false,
  registered: false,
};

async function readNativePush(os: OneSignalPlugin): Promise<NativePushState> {
  const sub = os.User.pushSubscription;
  const [permission, id, optedIn] = await Promise.all([
    within(os.Notifications.getPermissionAsync(), 2000, false),
    within(sub.getIdAsync(), 2000, null),
    within(sub.getOptedInAsync(), 2000, false),
  ]);
  return {
    available: true,
    permission,
    registered: permission && !!id && optedIn,
  };
}

/** Whether alerts can reach this iPhone or Android app right now. */
export async function nativePushState(): Promise<NativePushState> {
  await initializeOneSignal();
  const os = isInitialized ? getNativeOneSignal() : null;
  return os ? readNativePush(os) : NO_NATIVE_PUSH;
}

/** Ask for permission in the app, then wait a little for the device to be signed up. */
export async function enableNativePush(): Promise<NativePushState> {
  await initializeOneSignal();
  const os = isInitialized ? getNativeOneSignal() : null;
  if (!os) return NO_NATIVE_PUSH;
  // long enough to read the phone's question; its own answer is then read back either way
  await within(os.Notifications.requestPermission(true), 60_000, false);
  let state = await readNativePush(os);
  if (!state.permission) return state;
  if (!state.registered) os.User.pushSubscription.optIn();
  for (let i = 0; i < 10 && !state.registered; i++) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    state = await readNativePush(os);
  }
  return state;
}

export async function requestNotificationPermission(): Promise<boolean> {
  try {
    if (Capacitor.isNativePlatform())
      return (await enableNativePush()).permission;

    // Core Web Push / PWA VAPID native prompt:
    if ("Notification" in window) {
      const nativeWebPerm = await window.Notification.requestPermission();
      return nativeWebPerm === "granted";
    }

    return false;
  } catch (error) {
    console.error("[OneSignal/PushManager] Permission request failed:", error);
    return false;
  }
}

export async function setExternalUserId(userId: string) {
  if (!ONESIGNAL_APP_ID) return;
  wantedUserId = userId;
  await initializeOneSignal();
  // signed out, or in as someone else, while the plugin was starting
  if (!isInitialized || wantedUserId !== userId) return;
  try {
    if (Capacitor.isNativePlatform()) {
      getNativeOneSignal()?.login(userId);
      return;
    }

    // Web: Sync External ID to OneSignal for SMS/Email campaign targeting
    await OneSignal.login(userId);
  } catch (error) {
    console.error("[OneSignal] Failed to set external user ID:", error);
  }
}

export async function removeExternalUserId() {
  wantedUserId = null;
  if (!ONESIGNAL_APP_ID) return;
  // the app keeps its last sign-in between launches, so it must be cleared even if it never started here
  if (Capacitor.isNativePlatform()) await initializeOneSignal();
  if (!isInitialized) return;
  try {
    if (Capacitor.isNativePlatform()) {
      if (wantedUserId === null) getNativeOneSignal()?.logout();
      return;
    }

    // Web: Unbind External ID from OneSignal session
    await OneSignal.logout();
    console.log("[OneSignal] CRM Web external user ID removed");
  } catch (error) {
    console.error("[OneSignal] Failed to remove external user ID:", error);
  }
}

export async function isSubscribed(): Promise<boolean> {
  try {
    if (Capacitor.isNativePlatform())
      return (await nativePushState()).registered;

    // Core Web Push Check
    if ("serviceWorker" in navigator && "PushManager" in window) {
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.getSubscription();
      return !!sub;
    }

    return false;
  } catch (error) {
    console.error(
      "[OneSignal/PushManager] Failed to check subscription status:",
      error
    );
    return false;
  }
}

export async function addTag(key: string, value: string) {
  try {
    if (Capacitor.isNativePlatform()) {
      const NativeOneSignal = getNativeOneSignal();
      if (NativeOneSignal) {
        NativeOneSignal.User.addTag(key, value);
        return;
      }
    }
  } catch (error) {
    console.error("[OneSignal] Failed to add tag:", error);
  }
}

export async function removeTag(key: string) {
  try {
    if (Capacitor.isNativePlatform()) {
      const NativeOneSignal = getNativeOneSignal();
      if (NativeOneSignal) {
        NativeOneSignal.User.removeTag(key);
        return;
      }
    }
  } catch (error) {
    console.error("[OneSignal] Failed to remove tag:", error);
  }
}

export function isOneSignalAvailable(): boolean {
  return !!getNativeOneSignal() || !!OneSignal;
}
