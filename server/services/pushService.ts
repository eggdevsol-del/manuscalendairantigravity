import { eq, and, inArray } from "drizzle-orm";
import webpush from "web-push";
import { pushSubscriptions, users } from "../../drizzle/schema";
import { getDb, withDatabaseTransaction } from "./core";
import { sendAppPush } from "../_core/pushNotification";
import { alertTag } from "./alertTag";
import { isPushEndpoint, webPushReady } from "./webPushSetup";

/**
 * Push Service - SSOT for Push Notification Operations
 *
 * This service centralizes all push notification logic to ensure:
 * - Consistent subscription management
 * - Reliable notification delivery
 * - Proper error handling and logging
 * - Easy testing and maintenance
 */

export interface PushSubscriptionData {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  userAgent?: string;
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  data?: Record<string, any>;
  icon?: string;
  badge?: string;
  url?: string;
  /** Names this alert, so a retry never sends it twice to the same app (the outbox row, say). */
  dedupeKey?: string;
  /** How long the browser's push service keeps trying a device that is off. A day unless given. */
  ttlSeconds?: number;
}

/** One stuck push service must not hold up everything queued behind it. */
export const WEB_PUSH_TIMEOUT_MS = 10_000;
const DAY_SECONDS = 24 * 60 * 60;
const MAX_USER_AGENT = 255;

export interface PushResult {
  /** The browser's subscription row; null for an iPhone or Android app. */
  id: number | null;
  channel: "web" | "app";
  /**
   * failed: it may work if tried again. refused: the same alert would be refused again. deleted: the
   * browser is no longer signed up, and its row is gone.
   */
  status: "sent" | "failed" | "refused" | "deleted";
  error?: string;
}

/**
 * What became of one alert.
 *   sent       at least one device's service accepted it
 *   no_device  the person has no device with alerts on. Not a fault, and never worth a retry
 *   refused    every device's service turned it down for good (a key or an address it will not take)
 *   failed     nothing accepted it this time; it may work on a retry
 */
export type PushOutcome = "sent" | "no_device" | "refused" | "failed";

export interface PushSendResult {
  success: boolean;
  results: PushResult[];
  outcome: PushOutcome;
  /**
   * Set when nothing was sent and a retry cannot help. Finish the job with it instead of retrying:
   * the words are plain, safe to store, and hold nothing personal.
   */
  notSentReason?: string;
}

/**
 * Subscribe a user to push notifications
 */
export async function subscribeToPush(
  userId: string,
  subscriptionData: PushSubscriptionData
): Promise<{ success: boolean; subscriptionId?: number }> {
  const db = await getDb();
  if (!db) {
    console.error("[PushService] Database unavailable");
    throw new Error("Database unavailable");
  }

  if (!isPushEndpoint(subscriptionData.endpoint))
    throw new Error("Not a browser push address.");

  const saved = {
    userId,
    keys: JSON.stringify(subscriptionData.keys),
    userAgent: subscriptionData.userAgent?.slice(0, MAX_USER_AGENT),
  };
  try {
    return await withDatabaseTransaction(async tx => {
      // Turning alerts on and the app's own check can save the same browser at the same moment. The
      // person's row is held first, so the second one finds what the first one wrote.
      await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userId))
        .for("update");
      const rows = await tx
        .select({ id: pushSubscriptions.id })
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.endpoint, subscriptionData.endpoint));
      const [kept, ...extra] = rows;
      if (!kept) {
        const result = await tx.insert(pushSubscriptions).values({
          ...saved,
          endpoint: subscriptionData.endpoint,
        });
        return { success: true, subscriptionId: result[0].insertId };
      }
      // A browser belongs to whoever turned alerts on in it last, so the person before them stops
      // getting alerts there.
      await tx
        .update(pushSubscriptions)
        .set(saved)
        .where(eq(pushSubscriptions.id, kept.id));
      if (extra.length)
        await tx.delete(pushSubscriptions).where(
          inArray(
            pushSubscriptions.id,
            extra.map(row => row.id)
          )
        );
      return { success: true, subscriptionId: kept.id };
    });
  } catch (error: any) {
    // the database's own message repeats the browser's private address
    console.error(
      `[PushService] Subscription not saved: ${error?.code ?? "error"}`
    );
    throw error;
  }
}

/**
 * Unsubscribe a user from push notifications
 */
export async function unsubscribeFromPush(
  userId: string,
  endpoint: string
): Promise<{ success: boolean }> {
  const db = await getDb();
  if (!db) {
    console.error("[PushService] Database unavailable");
    throw new Error("Database unavailable");
  }

  try {
    await db
      .delete(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.userId, userId),
          eq(pushSubscriptions.endpoint, endpoint)
        )
      );

    return { success: true };
  } catch (error: any) {
    console.error(
      `[PushService] Unsubscribe failed for user ${userId}:`,
      error
    );
    throw error;
  }
}

/**
 * Get all active subscriptions for a user
 */
export async function getUserSubscriptions(userId: string) {
  const db = await getDb();
  if (!db) {
    console.error("[PushService] Database unavailable");
    return [];
  }

  try {
    const subs = await db.query.pushSubscriptions.findMany({
      where: eq(pushSubscriptions.userId, userId),
    });

    return subs;
  } catch (error: any) {
    console.error(
      `[PushService] Failed to get subscriptions for user ${userId}:`,
      error
    );
    return [];
  }
}

/**
 * Check if a user has any active push subscriptions
 */
export async function hasActiveSubscription(userId: string): Promise<boolean> {
  const subs = await getUserSubscriptions(userId);
  return subs.length > 0;
}

/**
 * The page an alert opens, as a path in the app. The apps run from their own address, so a full link to
 * our site is cut to its path; a link anywhere else opens the app's first page.
 */
export function appPath(url?: string): string {
  if (!url) return "/";
  if (url.startsWith("/") && !url.startsWith("//") && !url.includes("\\"))
    return url;
  try {
    const target = new URL(url);
    const ours = [
      process.env.APP_URL,
      process.env.VITE_APP_URL,
      "https://www.tattoi.app",
    ].some(site => {
      try {
        return !!site && new URL(site).origin === target.origin;
      } catch {
        return false;
      }
    });
    return ours ? `${target.pathname}${target.search}${target.hash}` : "/";
  } catch {
    return "/";
  }
}

/** Rejects when a push service has not answered in time, however slowly it trickles. */
async function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(Object.assign(new Error("Too slow"), { code: "timed out" })),
          WEB_PUSH_TIMEOUT_MS
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Answers that would be the same next time: a key, an address or an alert the service will not take. */
const REFUSED_FOR_GOOD = new Set([400, 401, 403, 413]);

type SavedSubscription = typeof pushSubscriptions.$inferSelect;

/**
 * The browsers to send to. Throws when they cannot be read, so a brief database fault is retried and
 * never taken for a person with no device.
 */
async function browsersToAlert(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  userId: string
): Promise<SavedSubscription[]> {
  try {
    return await db.query.pushSubscriptions.findMany({
      where: eq(pushSubscriptions.userId, userId),
    });
  } catch (error: any) {
    console.error(
      `[PushService] Subscriptions not read: ${error?.code ?? "error"}`
    );
    throw new Error("The person's devices could not be read.");
  }
}

/** Send to the browsers the person turned alerts on in, all at once and each browser once. */
async function sendWebPush(
  userId: string,
  saved: SavedSubscription[],
  payload: PushNotificationPayload
): Promise<PushResult[]> {
  const subs = [...new Map(saved.map(sub => [sub.endpoint, sub])).values()];
  if (!subs.length) return [];
  if (!webPushReady())
    return subs.map(sub => ({
      id: sub.id,
      channel: "web" as const,
      status: "refused" as const,
      error: "Browser alerts are not set up on the server.",
    }));

  const words = JSON.stringify({
    title: payload.title,
    body: payload.body,
    icon: payload.icon || "/icon-192.png",
    badge: payload.badge || "/icon-192.png",
    data: {
      url: payload.url || "/",
      ...payload.data,
      tag: alertTag(payload),
      recipientUserId: userId,
    },
  });

  return Promise.all(
    subs.map(async (sub): Promise<PushResult> => {
      const at = { id: sub.id, channel: "web" as const };
      if (!isPushEndpoint(sub.endpoint)) {
        console.error(
          `[PushService] Subscription ${sub.id} is not at a push service we know`
        );
        return {
          ...at,
          status: "refused",
          error: "Not a browser push address.",
        };
      }
      try {
        await inTime(
          webpush.sendNotification(
            { endpoint: sub.endpoint, keys: JSON.parse(sub.keys) },
            words,
            {
              urgency: "high",
              timeout: WEB_PUSH_TIMEOUT_MS,
              TTL: payload.ttlSeconds ?? DAY_SECONDS,
            }
          )
        );
        return { ...at, status: "sent" };
      } catch (error: any) {
        // the error object itself carries the browser's private push address: log only what went wrong
        console.error(
          `[PushService] Push failed for subscription ${sub.id}: ${error?.statusCode ?? error?.code ?? "no answer"}`
        );
        if (error?.statusCode === 410 || error?.statusCode === 404) {
          await removeExpiredSubscription(sub.id);
          return { ...at, status: "deleted" };
        }
        return {
          ...at,
          status: REFUSED_FOR_GOOD.has(error?.statusCode)
            ? "refused"
            : "failed",
          error: "The browser's push service did not accept it.",
        };
      }
    })
  );
}

/** Send to the person's iPhone and Android apps, as one result a device. */
async function sendToApps(
  userId: string,
  payload: PushNotificationPayload
): Promise<PushResult[]> {
  const app = await sendAppPush({
    userId,
    title: payload.title,
    message: payload.body,
    path: appPath(payload.url),
    data: payload.data,
    dedupeKey: payload.dedupeKey,
  });
  if (app.status === "sent")
    return Array.from({ length: app.devices }, () => ({
      id: null,
      channel: "app" as const,
      status: "sent" as const,
    }));
  if (app.status === "failed")
    return [
      {
        id: null,
        channel: "app",
        status: app.permanent ? "refused" : "failed",
        error: app.error,
      },
    ];
  return []; // not set up, or no app with alerts on
}

/**
 * Send an alert to every device a person turned alerts on for: browsers through web push, the iPhone
 * and Android apps through OneSignal. The two never share a device, since OneSignal is only asked for
 * app devices. Success means at least one device's service accepted it; `outcome` tells a person with
 * no device apart from a delivery that went wrong.
 */
export async function sendPushNotification(
  userId: string,
  payload: PushNotificationPayload
): Promise<PushSendResult> {
  const db = await getDb();
  if (!db) {
    console.error("[PushService] Database unavailable");
    throw new Error("Database unavailable");
  }

  // read before anything is sent, so a retry never repeats an alert the apps already got
  const browsers = await browsersToAlert(db, userId);
  const [web, app] = await Promise.all([
    sendWebPush(userId, browsers, payload),
    sendToApps(userId, payload),
  ]);
  const results = [...web, ...app];
  return { ...settle(results), results };
}

/** What a set of device results adds up to. */
function settle(results: PushResult[]): Omit<PushSendResult, "results"> {
  const any = (status: PushResult["status"]) =>
    results.some(r => r.status === status);
  if (any("sent")) return { success: true, outcome: "sent" };
  if (any("failed")) return { success: false, outcome: "failed" };
  if (any("refused"))
    return {
      success: false,
      outcome: "refused",
      notSentReason: "the alert service refused it",
    };
  return {
    success: false,
    outcome: "no_device",
    notSentReason: "no device has alerts on",
  };
}

/**
 * Send a test push notification, the same way every real alert goes out
 */
export async function sendTestPush(
  userId: string,
  title?: string,
  body?: string
): Promise<PushSendResult> {
  return sendPushNotification(userId, {
    title: title || "Tattoi",
    body: body || "Notifications are working on this device.",
    url: "/",
  });
}

/**
 * Broadcast a notification to multiple users
 */
export async function broadcastToUsers(
  userIds: string[],
  payload: PushNotificationPayload
): Promise<{ success: boolean; totalSent: number; totalFailed: number }> {
  let totalSent = 0;
  let totalFailed = 0;

  for (const userId of userIds) {
    try {
      const result = await sendPushNotification(userId, payload);
      const sent = result.results.filter(r => r.status === "sent").length;
      const failed = result.results.filter(r => r.status === "failed").length;

      totalSent += sent;
      totalFailed += failed;
    } catch (error) {
      console.error(
        `[PushService] Broadcast failed for user ${userId}:`,
        error
      );
      totalFailed++;
    }
  }

  console.log(
    `[PushService] Broadcast complete: ${totalSent} sent, ${totalFailed} failed`
  );
  return { success: true, totalSent, totalFailed };
}

/**
 * Remove an expired or invalid subscription
 */
export async function removeExpiredSubscription(
  subscriptionId: number
): Promise<void> {
  const db = await getDb();
  if (!db) {
    console.error("[PushService] Database unavailable");
    return;
  }

  try {
    await db
      .delete(pushSubscriptions)
      .where(eq(pushSubscriptions.id, subscriptionId));
    console.log(`[PushService] Removed expired subscription ${subscriptionId}`);
  } catch (error: any) {
    console.error(
      `[PushService] Failed to remove subscription ${subscriptionId}:`,
      error
    );
  }
}

/**
 * Validate a subscription object
 */
export function validateSubscription(subscription: any): boolean {
  if (!subscription) return false;
  if (!subscription.endpoint || typeof subscription.endpoint !== "string")
    return false;
  if (!subscription.keys || typeof subscription.keys !== "object") return false;
  if (!subscription.keys.p256dh || !subscription.keys.auth) return false;
  return true;
}
