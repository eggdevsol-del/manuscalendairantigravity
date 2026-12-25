import { useEffect, useRef } from "react";
import { PUBLIC_WEB_ORIGIN } from "@/const";

/**
 * Payout setup in the iPhone and Android apps. Stripe does not support its embedded account setup in
 * an app's web view, so there it opens on the website, in the phone's own browser.
 */
export const PAYOUT_SETUP_NOTE =
  "Payout setup opens in your browser. Sign in there with your Tattoi account, then come back here.";

/** The packaged apps hand a new window to the phone's browser. */
export const openPayoutSetup = () =>
  void window.open(`${PUBLIC_WEB_ORIGIN}/bank-payouts`, "_blank");

/** Runs each time the app comes back to the front, while `active`. */
export function useAppReturn(active: boolean, onReturn: () => void) {
  const latest = useRef(onReturn);
  latest.current = onReturn;
  useEffect(() => {
    if (!active) return;
    const visible = () => {
      if (document.visibilityState === "visible") latest.current();
    };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [active]);
}
