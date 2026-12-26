import { usePractice } from "@/features/practice/PracticeContext";
import { useState, useEffect, useCallback } from "react";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { Capacitor } from "@capacitor/core";
import { useAuth } from "@/_core/hooks/useAuth";
import {
  ALERTS_CHANGED,
  alertsChoice,
  alertsNeedTap,
  browserHasAlerts,
  rememberAsked,
  turnAlertsOff,
  turnAlertsOn,
} from "@/lib/webAlerts";
import {
  disableNativePush,
  enableNativePush,
  nativePushState,
  type NativePushState,
} from "@/lib/onesignal";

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
  const { user } = useAuth();
  const userId = user?.id;
  const [status, setStatus] = useState<WebPushStatus>("loading");
  const [subscription, setSubscription] = useState<PushSubscription | null>(
    null
  );
  const [isSubscribing, setIsSubscribing] = useState(false);
  /** True once this device has said whether it is signed up. */
  const [checked, setChecked] = useState(false);
  const [isTurningOff, setIsTurningOff] = useState(false);
  /** Alerts were on here and were lost: one tap brings them back. */
  const [needsTap, setNeedsTap] = useState(false);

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
            if (gone) return;
            applyNative(state);
            setChecked(true);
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
    let gone = false;
    const checkStatus = async () => {
      if (!browserHasAlerts()) {
        setStatus("unsupported");
        setChecked(true);
        return;
      }
      setStatus(Notification.permission);
      setNeedsTap(alertsNeedTap());

      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.getSubscription();
      if (gone) return;
      // this browser may still be signed up for someone else who uses it
      const mine = !userId || alertsChoice(userId) !== "off";
      setSubscription(mine ? sub : null);
      setChecked(true);
    };
    const check = () => void checkStatus().catch(() => {});

    check();
    window.addEventListener(ALERTS_CHANGED, check);
    return () => {
      gone = true;
      window.removeEventListener(ALERTS_CHANGED, check);
    };
  }, [practice, applyNative, userId]);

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

      const permission = await Notification.requestPermission();
      setStatus(permission);
      if (permission === "denied")
        toast.error(
          "Notifications are blocked. Allow them in your browser or device settings."
        );
      // "default" is the question closed without an answer: nothing to say, and it can be asked again
      if (permission !== "granted" || !userId) return;

      const { data: keyData } = await publicKeyQuery.refetch();
      if (!keyData?.publicKey) {
        console.error("[Push] The server has no VAPID public key");
        toast.error("Notifications are not available right now.");
        return;
      }

      const sub = await turnAlertsOn({
        userId,
        publicKey: keyData.publicKey,
        save: input => subscribeMutation.mutateAsync(input),
      });
      setSubscription(sub);
      toast.success("Notifications enabled!");
    } catch (error: any) {
      console.error("Subscription failed", error);
      toast.error("We could not turn on notifications just now. Try again.");
    } finally {
      setIsSubscribing(false);
    }
  }, [
    practice,
    status,
    userId,
    publicKeyQuery,
    subscribeMutation,
    applyNative,
  ]);

  /** Off on this device only; the person's other devices keep theirs. */
  const turnOff = useCallback(async () => {
    if (practice) {
      setStatus("default");
      practice.simulate("Notifications turned off");
      return;
    }
    setIsTurningOff(true);
    try {
      if (Capacitor.isNativePlatform()) {
        const state = await disableNativePush();
        applyNative(state);
        if (state.registered) throw new Error("Still signed up");
      } else {
        if (!userId) return;
        await turnAlertsOff({
          userId,
          remove: endpoint => unsubscribeMutation.mutateAsync({ endpoint }),
        });
        setSubscription(null);
      }
      // chosen on purpose, so they are not offered again
      if (userId) rememberAsked(userId);
      toast.success("Notifications are off on this device.");
    } catch (error) {
      console.error("Turning notifications off failed", error);
      toast.error("We could not turn off notifications just now. Try again.");
    } finally {
      setIsTurningOff(false);
    }
  }, [practice, userId, unsubscribeMutation, applyNative]);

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
    checked,
    subscription,
    subscribe,
    isSubscribing,
    turnOff,
    isTurningOff,
    needsTap,
    sendTestPush,
    isTesting: testPushMutation.isPending,
  };
}
