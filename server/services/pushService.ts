import { eq, and } from "drizzle-orm";
import webpush from "web-push";
import { pushSubscriptions } from "../../drizzle/schema";
import { getDb } from "./core";
import { sendAppPush } from "../_core/pushNotification";
import { alertTag } from "./alertTag";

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
}

export interface PushResult {
  /** The browser's subscription row; null for an iPhone or Android app. */
  id: number | null;
  channel: "web" | "app";
  status: "sent" | "failed" | "deleted";
  error?: string;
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

  try {
    // Find if this exact endpoint is already registered, regardless of the user
    const existingEndpoint = await db.query.pushSubscriptions.findFirst({
      where: eq(pushSubscriptions.endpoint, subscriptionData.endpoint),
    });

    if (existingEndpoint) {
      if (existingEndpoint.userId === userId) {
        // Update keys if changed for the SAME user
        await db
          .update(pushSubscriptions)
          .set({
            keys: JSON.stringify(subscriptionData.keys),
            userAgent: subscriptionData.userAgent,
          })
          .where(eq(pushSubscriptions.id, existingEndpoint.id));

        console.log(`[PushService] Updated subscription for user ${userId}`);
        return { success: true, subscriptionId: existingEndpoint.id };
      } else {
        // The endpoint belongs to a DIFFERENT user (e.g., they logged out and logged in as someone else)
        // We MUST reassign the hardware token to the new user so the old user stops receiving pushes
        await db
          .update(pushSubscriptions)
          .set({
            userId: userId,
            keys: JSON.stringify(subscriptionData.keys),
            userAgent: subscriptionData.userAgent,
          })
          .where(eq(pushSubscriptions.id, existingEndpoint.id));

        console.log(
          `[PushService] Reassigned subscription from user ${existingEndpoint.userId} to ${userId}`
        );
        return { success: true, subscriptionId: existingEndpoint.id };
      }
    } else {
      // Create new subscription
      const result = await db.insert(pushSubscriptions).values({
        userId,
        endpoint: subscriptionData.endpoint,
        keys: JSON.stringify(subscriptionData.keys),
        userAgent: subscriptionData.userAgent,
      });

      console.log(`[PushService] Created subscription for user ${userId}`);
      return { success: true, subscriptionId: result[0].insertId };
    }
  } catch (error: any) {
    console.error(
      `[PushService] Subscription failed for user ${userId}:`,
      error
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

    console.log(`[PushService] Unsubscribed user ${userId} from endpoint`);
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

/** Send to the browsers the person turned alerts on in. */
async function sendWebPush(
  userId: string,
  payload: PushNotificationPayload
): Promise<PushResult[]> {
  const subs = await getUserSubscriptions(userId);
  const results: PushResult[] = [];

  for (const sub of subs) {
    try {
      const keys = JSON.parse(sub.keys);
      const pushConfig = {
        endpoint: sub.endpoint,
        keys: keys,
      };

      const notificationPayload = JSON.stringify({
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

      await webpush.sendNotification(pushConfig, notificationPayload, {
        urgency: "high",
      });
      results.push({ id: sub.id, channel: "web", status: "sent" });
    } catch (error: any) {
      // the error object itself carries the browser's private push address: log only what went wrong
      console.error(
        `[PushService] Push failed for subscription ${sub.id}: ${error?.statusCode ?? error?.code ?? "no answer"}`
      );

      // Handle expired/invalid subscriptions
      if (error?.statusCode === 410 || error?.statusCode === 404) {
        await removeExpiredSubscription(sub.id);
        results.push({ id: sub.id, channel: "web", status: "deleted" });
      } else {
        results.push({
          id: sub.id,
          channel: "web",
          status: "failed",
          error: "The browser's push service did not accept it.",
        });
      }
    }
  }

  return results;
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
    return [{ id: null, channel: "app", status: "failed", error: app.error }];
  return []; // not set up, or no app with alerts on
}

/**
 * Send an alert to every device a person turned alerts on for: browsers through web push, the iPhone
 * and Android apps through OneSignal. The two never share a device, since OneSignal is only asked for
 * app devices. Success means at least one device's service accepted it.
 */
export async function sendPushNotification(
  userId: string,
  payload: PushNotificationPayload
): Promise<{ success: boolean; results: PushResult[] }> {
  const db = await getDb();
  if (!db) {
    console.error("[PushService] Database unavailable");
    throw new Error("Database unavailable");
  }

  const [web, app] = await Promise.all([
    sendWebPush(userId, payload),
    sendToApps(userId, payload),
  ]);
  const results = [...web, ...app];
  if (results.length === 0)
    console.warn(`[PushService] No device has alerts on for user ${userId}`);
  return { success: results.some(r => r.status === "sent"), results };
}

/**
 * Send a test push notification, the same way every real alert goes out
 */
export async function sendTestPush(
  userId: string,
  title?: string,
  body?: string
): Promise<{ success: boolean; results: PushResult[] }> {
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
