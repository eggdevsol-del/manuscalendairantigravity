import { createHash } from "node:crypto";
import { ENV } from "./env";

const ONESIGNAL_API = "https://api.onesignal.com";
const TIMEOUT_MS = 8000;
/**
 * The subscriptions that belong to the store apps. A browser may also be known to OneSignal, but
 * browsers get their alerts from web push (services/pushService), so they are never sent to here.
 */
const APP_TYPES = new Set([
  "iOSPush",
  "AndroidPush",
  "HuaweiPush",
  "FireOSPush",
]);

export interface AppPushOptions {
  userId: string;
  title: string;
  message: string;
  /** The page to open when the alert is tapped, as a path in the app. */
  path?: string;
  data?: Record<string, unknown>;
  /** The same key never sends the same alert twice, however often the send is retried. */
  dedupeKey?: string;
}

/**
 * off: OneSignal is not set up here. none: the person has no app with alerts on. failed: OneSignal
 * could not be reached or refused. sent: accepted for this many devices.
 */
export interface AppPushResult {
  status: "sent" | "none" | "failed" | "off";
  devices: number;
  error?: string;
  /** The same alert would be turned down again: a wrong key, say. */
  permanent?: boolean;
}

/**
 * A steady UUID for a key: OneSignal answers a repeated one without sending again. It is hashed from
 * the key but marked version 4, the kind OneSignal is known to take.
 */
export function idempotencyUuid(key: string): string {
  const hex = createHash("sha256").update(key).digest("hex");
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

function headers(apiKey: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    // keys made since late 2024 use the Key scheme; the older ones still use Basic
    Authorization: `${apiKey.startsWith("os_v2_") ? "Key" : "Basic"} ${apiKey}`,
  };
}

function failed(error: string, httpStatus?: number): AppPushResult {
  // never the response body: it can carry subscription ids
  console.error(`[PushNotification] App alert not sent: ${error}`);
  const permanent =
    !!httpStatus &&
    httpStatus >= 400 &&
    httpStatus < 500 &&
    ![408, 409, 429].includes(httpStatus);
  return {
    status: "failed",
    devices: 0,
    error,
    ...(permanent && { permanent }),
  };
}

/** The person's own store-app devices with alerts on, each once. */
async function appSubscriptionIds(
  appId: string,
  apiKey: string,
  userId: string
): Promise<string[] | { error: string; httpStatus: number }> {
  const response = await fetch(
    `${ONESIGNAL_API}/apps/${encodeURIComponent(appId)}/users/by/external_id/${encodeURIComponent(userId)}`,
    { headers: headers(apiKey), signal: AbortSignal.timeout(TIMEOUT_MS) }
  );
  if (response.status === 404) return []; // never signed in on an app
  if (!response.ok)
    return {
      error: `device lookup answered ${response.status}`,
      httpStatus: response.status,
    };
  const user = (await response.json()) as {
    subscriptions?: Array<{
      id?: string;
      type?: string;
      token?: string;
      enabled?: boolean;
    }>;
  };
  // a reinstalled app can be listed twice with one push token: that is still one device
  const byDevice = new Map<string, string>();
  for (const sub of user.subscriptions ?? [])
    if (sub.id && sub.enabled === true && APP_TYPES.has(sub.type ?? ""))
      byDevice.set(sub.token || sub.id, sub.id);
  return [...byDevice.values()];
}

/** Send one alert to a person's iPhone and Android apps through OneSignal. Never throws. */
export async function sendAppPush(
  options: AppPushOptions
): Promise<AppPushResult> {
  const appId = ENV.oneSignalAppId;
  const apiKey = ENV.oneSignalApiKey;
  if (!appId || !apiKey) return { status: "off", devices: 0 };

  try {
    const ids = await appSubscriptionIds(appId, apiKey, options.userId);
    if (!Array.isArray(ids)) return failed(ids.error, ids.httpStatus);
    if (!ids.length) return { status: "none", devices: 0 };

    const response = await fetch(`${ONESIGNAL_API}/notifications?c=push`, {
      method: "POST",
      headers: headers(apiKey),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        app_id: appId,
        target_channel: "push",
        include_subscription_ids: ids,
        headings: { en: options.title },
        contents: { en: options.message },
        priority: 10,
        // the page goes in data, not url: a url would open the phone's browser, not the app
        data: {
          ...options.data,
          url: options.path || "/",
          recipientUserId: options.userId,
        },
        ...(options.dedupeKey && {
          idempotency_key: idempotencyUuid(
            `${options.dedupeKey}:${options.userId}`
          ),
        }),
      }),
    });
    if (!response.ok)
      return failed(`send answered ${response.status}`, response.status);
    const result = (await response.json()) as {
      id?: string;
      errors?: { invalid_player_ids?: string[] } | string[];
    };
    // 200 with an empty id means no device was still subscribed
    if (!result.id) return { status: "none", devices: 0 };
    const gone =
      result.errors && !Array.isArray(result.errors)
        ? (result.errors.invalid_player_ids?.length ?? 0)
        : 0;
    return { status: "sent", devices: Math.max(1, ids.length - gone) };
  } catch (error) {
    return failed(
      error instanceof Error && error.name === "TimeoutError"
        ? "OneSignal did not answer in time"
        : "OneSignal could not be reached"
    );
  }
}
