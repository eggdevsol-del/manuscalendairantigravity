import { usePractice } from "@/features/practice/PracticeContext";
import { useState, useEffect, useCallback } from "react";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { Capacitor } from "@capacitor/core";
import {
  enableNativePush,
  nativePushState,
  type NativePushState,
} from "@/lib/onesignal";

// Helper to convert VAPID key
function urlBase64ToUint8Array(base64String: string) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");

  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);

  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

// Safe conversion for TS downlevelIteration
function arrayBufferToBase64(buffer: ArrayBuffer | null) {
  if (!buffer) return "";
  const binary = new Uint8Array(buffer);
  let str = "";
  for (let i = 0; i < binary.length; i++) {
    str += String.fromCharCode(binary[i]);
  }
  return btoa(str);
}

export type WebPushStatus =
  | "default"
  | "granted"
  | "denied"
  | "unsupported"
  | "loading";

/** Stands in for a browser subscription when OneSignal looks after this device (the native app). */
const NATIVE_SUBSCRIPTION = { endpoint: "onesignal" } as PushSubscription;

export function useWebPush() {
  const practice = usePractice();
  const [status, setStatus] = useState<WebPushStatus>("loading");
  const [subscription, setSubscription] = useState<PushSubscription | null>(
    null
  );
  const [isSubscribing, setIsSubscribing] = useState(false);

  // tRPC mutations
  const subscribeMutation = trpc.push.subscribe.useMutation();
  const unsubscribeMutation = trpc.push.unsubscribe.useMutation();
  const testPushMutation = trpc.push.test.useMutation();
  const publicKeyQuery = trpc.push.getPublicKey.useQuery(undefined, {
    enabled: false, // Only fetch on demand
    staleTime: Infinity,
  });

  const applyNative = useCallback((state: NativePushState) => {
    setSubscription(state.registered ? NATIVE_SUBSCRIPTION : null);
    setStatus(current =>
      !state.available
        ? "unsupported"
        : state.permission
          ? "granted"
          : current === "denied"
            ? "denied"
            : "default"
    );
  }, []);

  // Check support and current status
  useEffect(() => {
    if (practice) {
      setStatus("default");
      return;
    }
    if (Capacitor.isNativePlatform()) {
      let gone = false;
      const check = () =>
        void nativePushState()
          .then(state => {
            if (!gone) applyNative(state);
          })
          .catch(() => {
            if (!gone) setStatus("default");
          });
      // back from the phone's settings: read what was chosen there
      const onVisible = () => {
        if (document.visibilityState === "visible") check();
      };
      check();
      document.addEventListener("visibilitychange", onVisible);
      return () => {
        gone = true;
        document.removeEventListener("visibilitychange", onVisible);
      };
    }
    const checkStatus = async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        setStatus("unsupported");
        return;
      }

      // Check permission
      if (Notification.permission === "denied") {
        setStatus("denied");
      } else if (Notification.permission === "granted") {
        setStatus("granted");
      } else {
        setStatus("default");
      }

      // Check if already subscribed
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.getSubscription();
      setSubscription(sub);
    };

    checkStatus();
  }, [practice, applyNative]);

  const subscribe = useCallback(async () => {
    if (practice) {
      setStatus("granted");
      practice.simulate("Notification permission approved");
      return;
    }
    if (status === "unsupported" || status === "denied") {
      toast.error(
        status === "denied"
          ? "Notifications are blocked. Allow them in your browser or device settings."
          : "Notifications are not available on this device."
      );
      return;
    }

    setIsSubscribing(true);
    try {
      if (Capacitor.isNativePlatform()) {
        const state = await enableNativePush();
        applyNative(state);
        if (!state.available)
          toast.error("Notifications are not set up in this app yet.");
        else if (!state.permission) {
          setStatus("denied");
          toast.error(
            "Notifications are blocked. Allow them in your phone’s settings."
          );
        } else if (state.registered) toast.success("Notifications enabled!");
        else
          toast.info(
            "Notifications are allowed, but this phone is not connected yet. Try again in a minute."
          );
        return;
      }

      // 1. Request Permission
      const permission = await Notification.requestPermission();
      if (permission === "denied") {
        setStatus("denied");
        toast.error(
          "Notifications are blocked. Allow them in your browser or device settings."
        );
        return;
      }
      setStatus("granted");

      // ... rest of web logic ...
      // (Keeping it similar to original for safety)
      const { data: keyData } = await publicKeyQuery.refetch();
      if (!keyData?.publicKey) {
        console.error("[Push] The server has no VAPID public key");
        toast.error("Notifications are not available right now.");
        return;
      }

      const registration = await navigator.serviceWorker.ready;
      const existingSub = await registration.pushManager.getSubscription();
      if (existingSub) await existingSub.unsubscribe();

      const sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
      });

      const p256dh = sub.getKey("p256dh");
      const auth = sub.getKey("auth");
      if (!p256dh || !auth) throw new Error("Failed to generate keys");

      await subscribeMutation.mutateAsync({
        endpoint: sub.endpoint,
        keys: {
          p256dh: arrayBufferToBase64(p256dh),
          auth: arrayBufferToBase64(auth),
        },
        userAgent: navigator.userAgent,
      });

      setSubscription(sub);
      toast.success("Notifications enabled!");
    } catch (error: any) {
      console.error("Subscription failed", error);
      toast.error("We could not turn on notifications just now. Try again.");
    } finally {
      setIsSubscribing(false);
    }
  }, [practice, status, publicKeyQuery, subscribeMutation, applyNative]);

  const sendTestPush = useCallback(
    // The server only ever pushes a test to the caller's own devices.
    async (options?: { title?: string; body?: string }) => {
      if (practice) {
        practice.simulate("Test push notification");
        return { success: true };
      }
      try {
        const result = await testPushMutation.mutateAsync({
          title: options?.title,
          body: options?.body,
        });
        if (result.success) {
          const sentCount =
            result.results?.filter((r: any) => r.status === "sent").length || 0;
          const failCount = result.results?.length
            ? result.results.length - sentCount
            : 0;

          if (sentCount > 0) {
            toast.success(
              `Test sent to ${sentCount} device${sentCount !== 1 ? "s" : ""}`
            );
          }
          if (failCount > 0) {
            toast.warning(
              `${failCount} device${failCount !== 1 ? "s" : ""} could not be reached. Turn notifications on again there.`
            );
          }
          if (
            sentCount === 0 &&
            failCount === 0 &&
            result.results?.length === 0
          ) {
            // Should be covered by "No subscriptions found" check in backend, but just in case
            toast.info("None of your devices has notifications turned on.");
          }
        } else {
          toast.error(result.message || "The test could not be sent.");
        }
      } catch (error: any) {
        console.error("Test push failed", error);
        toast.error("The test could not be sent. Try again in a few minutes.");
      }
    },
    [practice, testPushMutation]
  );

  return {
    status,
    subscription,
    subscribe,
    isSubscribing,
    sendTestPush,
    isTesting: testPushMutation.isPending,
  };
}
