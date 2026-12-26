import { registerSW } from "virtual:pwa-register";
import { forceUpdate } from "./forceUpdate";

export { forceUpdate };

/**
 * Module-level reference to the updateSW function from vite-plugin-pwa.
 * Stored so the UpdateBanner can call it when the user taps "Update".
 */
let _pendingUpdateSW: ((reloadPage?: boolean) => Promise<void>) | null = null;


/**
 * Called by the UpdateBanner when the user taps the update button.
 *
 * Priority order:
 *  1. _pendingUpdateSW — set by onNeedRefresh when a new SW is waiting (preferred).
 *     Sends SKIP_WAITING via workbox-window, new SW activates, page reloads cleanly.
 *  2. registration.waiting — direct send for cases where waiting SW exists but
 *     onNeedRefresh raced with the banner (X-App-Version detected first).
 *  3. forceUpdate() — looks for the new version itself, then reloads.
 */
export async function triggerSWUpdate() {
  if (_pendingUpdateSW) {
    // Preferred: workbox-window handles SKIP_WAITING + controllerchange + reload
    _pendingUpdateSW(true);
    return;
  }

  // Check if a waiting SW is already installed but onNeedRefresh raced
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration?.waiting) {
      console.log("[PWA] Found waiting SW — sending SKIP_WAITING directly");
      // Tell the waiting SW to skip waiting and take control
      registration.waiting.postMessage({ type: "SKIP_WAITING" });
      // When the new SW claims control, reload the page
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        () => window.location.reload(),
        { once: true }
      );
      return;
    }
  } catch {
    // getRegistration failed — fall through to forceUpdate
  }

  // Last resort: X-App-Version mismatch was detected but no new SW has installed yet.
  // Fetch the new worker, then reload.
  console.log("[PWA] No waiting SW — using forceUpdate() to load fresh from network");
  await forceUpdate();
}

/**
 * Register service worker for PWA functionality.
 *
 * Update strategy:
 * - New SW installs silently in the background and enters "waiting" state
 * - onNeedRefresh fires, dispatching "pwa-update-available" DOM event
 * - React UpdateBanner shows a non-blocking banner
 * - User taps "Update" → SKIP_WAITING → new SW activates → page reloads
 * - Public pages (/book/:slug) auto-send SKIP_WAITING on mount since
 *   they have no UpdateBanner
 */
export async function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    console.log("[PWA] Registering service worker...");

    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        console.log("[PWA] New version available — showing update banner");
        // Store the update function for the banner to call
        _pendingUpdateSW = updateSW;
        // Dispatch a DOM event so the React banner can listen without coupling
        window.dispatchEvent(new CustomEvent("pwa-update-available"));
      },
      onOfflineReady() {
        console.log("[PWA] App ready to work offline");
      },
      onRegistered(registration) {
        console.log("[PWA] Service Worker registered successfully");

        if (registration) {
          // Check for SW updates every 30 seconds (reduced from 60s for faster deploy detection)
          setInterval(() => {
            registration.update().catch(err => {
              console.error("[PWA] Update check failed:", err);
            });
          }, 30_000);

          // Also check on page visibility change (user switches back to the app)
          document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible") {
              registration.update().catch(err => {
                console.error("[PWA] Visibility update check failed:", err);
              });
            }
          });
        }
      },
      onRegisterError(error) {
        console.error("[PWA] SW registration error:", error);
      },
    });

    return updateSW;
  }
}

/**
 * Auto-activate waiting SW on public pages.
 * Call this on mount in public route components (e.g., PublicArtistProfile)
 * that don't render the UpdateBanner.
 */
export async function activateWaitingSWForPublicPage() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (registration?.waiting) {
      console.log("[PWA] Public page: auto-activating waiting SW");
      registration.waiting.postMessage({ type: "SKIP_WAITING" });
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        () => window.location.reload(),
        { once: true }
      );
    }
  } catch {
    // Silent failure
  }
}

/**
 * Get current service worker version
 */
export async function getServiceWorkerVersion(): Promise<string | null> {
  if (!("serviceWorker" in navigator)) return null;

  const registration = await navigator.serviceWorker.ready;
  const activeWorker = registration.active;
  if (!activeWorker) return null;

  return new Promise(resolve => {
    const messageChannel = new MessageChannel();
    messageChannel.port1.onmessage = event => {
      resolve(event.data?.version || null);
    };
    activeWorker.postMessage({ type: "GET_VERSION" }, [messageChannel.port2]);

    // Timeout after 1 second
    setTimeout(() => resolve(null), 1000);
  });
}

/**
 * Check if app is running as PWA
 */
export function isPWA(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (window.navigator as any).standalone === true
  );
}

// Module-level variable to capture event even before React mounts
// This is critical because beforeinstallprompt often fires before our components are ready
let globalDeferredPrompt: any = null;

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault();
    globalDeferredPrompt = e;
    console.log("[PWA] Global install prompt captured");
  });
}

/**
 * Show install prompt for PWA (Legacy)
 */
export function setupInstallPrompt() {
  return {
    showPrompt: async () => {
      if (!globalDeferredPrompt) {
        console.log("[PWA] Install prompt not available");
        return false;
      }

      globalDeferredPrompt.prompt();
      const { outcome } = await globalDeferredPrompt.userChoice;
      console.log("[PWA] User choice:", outcome);
      globalDeferredPrompt = null;
      return outcome === "accepted";
    },
    isAvailable: () => globalDeferredPrompt !== null,
  };
}
