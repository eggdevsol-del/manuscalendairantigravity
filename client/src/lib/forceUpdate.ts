/** Who is signed in, for sw.js to match alerts to. Clearing it would hide what alerts say. */
const OWNER_CACHE = "tattoi-notification-owner";
const INSTALL_WAIT_MS = 10_000;
const TAKEOVER_WAIT_MS = 3_000;
const wait = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

/** The new worker once it has finished installing, or null when there is none. */
async function newWorker(
  registration: ServiceWorkerRegistration
): Promise<ServiceWorker | null> {
  const { installing } = registration;
  if (installing)
    await Promise.race([
      new Promise<void>(done => {
        const check = () => {
          if (installing.state !== "installing") done();
        };
        installing.addEventListener("statechange", check);
        check();
      }),
      wait(INSTALL_WAIT_MS),
    ]);
  return registration.waiting;
}

/**
 * Load the newest version. Call this when you need to force an update.
 *
 * The service worker is updated, never unregistered: unregistering drops the browser's alert
 * subscription, so an update used to turn a person's alerts off without telling them.
 */
export async function forceUpdate(): Promise<void> {
  console.log("[PWA] Force updating app...");

  let looked = false;
  let next: ServiceWorker | null = null;
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) {
      looked = await Promise.race([
        registration.update().then(() => true),
        wait(INSTALL_WAIT_MS).then(() => false),
      ]);
      next = await newWorker(registration);
    }
  } catch (error) {
    console.warn("[PWA] Could not look for a new version:", error);
  }

  if ("caches" in window && (looked || next || navigator.onLine)) {
    // The saved copy of the app itself goes only when no worker could say whether it is current: then
    // the page has to come from the network.
    const keepApp = looked || !!next;
    const cacheNames = (await caches.keys()).filter(
      name => name !== OWNER_CACHE && !(keepApp && name.includes("precache"))
    );
    await Promise.all(cacheNames.map(cacheName => caches.delete(cacheName)));
  }

  if (next) {
    const taken = new Promise<void>(done =>
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        () => done(),
        {
          once: true,
        }
      )
    );
    next.postMessage({ type: "SKIP_WAITING" });
    await Promise.race([taken, wait(TAKEOVER_WAIT_MS)]);
  }

  // Reload with a cache-busting query param to bypass browser disk cache
  console.log("[PWA] Reloading page...");
  window.location.href =
    window.location.href.split("?")[0] + "?_v=" + Date.now();
}
