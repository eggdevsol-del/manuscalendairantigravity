import { usePractice } from "@/features/practice/PracticeContext";
/**
 * DotsCheckout — SSOT Custom Checkout Component
 *
 * Single source of truth for ALL payment checkout UI in d.o.t.s.
 * Replaces the Stripe Embedded Checkout iframe with a native d.o.t.s
 * design using Stripe Payment Element for PCI-compliant card collection.
 *
 * EVERY checkout in the app MUST use this component.
 *
 * Features:
 * - Apple Pay / Google Pay when available through Stripe Elements
 * - Card payment (via Payment Element)
 * - Stripe Link integration (auto-detected by Payment Element)
 * - Theme-aware appearance matching the app design system
 * - 🔒 "Payments secured by Stripe" trust badge
 *
 * @version 1.0.0
 */

import React, { useState, useCallback, useRef, useEffect } from "react";
import { type Appearance } from "@stripe/stripe-js";
import {
  Elements,
  PaymentElement,
  useStripe,
  useElements,
} from "@stripe/react-stripe-js";
import { Loader2, Lock } from "lucide-react";

import { getStripePromise } from "@/lib/stripe";
import { isNativeApp } from "@/lib/platform";
import { PUBLIC_WEB_ORIGIN } from "@/const";
import {
  CheckoutElementsProvider,
  useCheckoutElements,
  PaymentElement as SessionPaymentElement,
  ShippingAddressElement,
} from "@stripe/react-stripe-js/checkout";

// Ivory fallback. usePaymentAppearance resolves the active light/dark tokens.
const originalAppearance: Appearance = {
  theme: "stripe",
  variables: {
    colorPrimary: "#382c24",
    colorBackground: "#fffdfa",
    colorText: "#29231e",
    colorTextSecondary: "#746c64",
    colorDanger: "#9d342e",
    borderRadius: "12px",
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    fontSizeBase: "15px",
    spacingGridRow: "16px",
    spacingGridColumn: "12px",
  },
  rules: {
    ".Input": {
      border: "1px solid #e5e0d9",
      backgroundColor: "#fffdfa",
      color: "#29231e",
      padding: "14px 12px",
      fontSize: "15px",
      transition: "border-color 200ms ease, box-shadow 200ms ease",
    },
    ".Input:focus": {
      border: "1px solid #382c24",
      boxShadow: "0 0 0 2px rgba(56,44,36,0.12)",
    },
    ".Input::placeholder": {
      color: "#746c64",
    },
    ".Label": {
      color: "#746c64",
      fontSize: "12px",
      fontWeight: "500",
      textTransform: "none" as any,
      letterSpacing: "0",
      marginBottom: "6px",
    },
    ".Tab": {
      border: "1px solid #e5e0d9",
      backgroundColor: "#fffdfa",
      color: "#29231e",
      borderRadius: "12px",
    },
    ".Tab--selected": {
      border: "1px solid #382c24",
      backgroundColor: "#fffdfa",
      color: "#29231e",
      boxShadow: "0 0 0 2px rgba(56,44,36,0.12)",
    },
    ".Tab:hover": {
      border: "1px solid #746c64",
    },
    ".Error": {
      color: "#9d342e",
      fontSize: "13px",
    },
  },
};

// Stripe requires resolved colours rather than CSS var() expressions. Resolve the
// same app tokens for both payment integrations, preserving the deposit layout.
function usePaymentAppearance() {
  const [appearance, setAppearance] = useState(originalAppearance);
  useEffect(() => {
    const update = () => {
      const root = document.documentElement;
      const css = getComputedStyle(root);
      const value = (name: string, fallback: string) =>
        css.getPropertyValue(name).trim() || fallback;
      const primary = value("--primary", "#382c24");
      const foreground = value("--foreground", "#29231e");
      const surface = value("--card", "#fffdfa");
      const muted = value("--muted-foreground", "#746c64");
      const border = value("--border", "#e5e0d9");
      // the wallpaper's own warning colour, as the rest of the form uses: pale red on dark, deep on White
      const warning = value("--attention", "#9d342e");
      setAppearance({
        ...originalAppearance,
        theme: root.classList.contains("dark") ? "night" : "stripe",
        variables: {
          ...originalAppearance.variables,
          colorPrimary: primary,
          colorBackground: surface,
          colorText: foreground,
          colorTextSecondary: muted,
          colorDanger: warning,
          fontSizeBase: "16px",
        },
        rules: {
          ...originalAppearance.rules,
          ".Input": {
            ...originalAppearance.rules?.[".Input"],
            backgroundColor: surface,
            color: foreground,
            border: `1px solid ${border}`,
            fontSize: "16px",
          },
          ".Input:focus": {
            border: `1px solid ${primary}`,
            boxShadow: `0 0 0 1px ${primary}`,
          },
          ".Input::placeholder": { color: muted },
          ".Label": { ...originalAppearance.rules?.[".Label"], color: muted },
          ".Tab": {
            ...originalAppearance.rules?.[".Tab"],
            backgroundColor: surface,
            color: foreground,
            border: `1px solid ${border}`,
          },
          ".Tab--selected": {
            ...originalAppearance.rules?.[".Tab--selected"],
            border: `1px solid ${primary}`,
            boxShadow: `0 0 0 1px ${primary}`,
            backgroundColor: surface,
            color: foreground,
          },
          ".Error": { ...originalAppearance.rules?.[".Error"], color: warning },
        },
      });
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-wall"],
    });
    return () => observer.disconnect();
  }, []);
  return appearance;
}

// ── Props ────────────────────────────────────────────────────────────────────
export interface DotsCheckoutProps {
  /** PaymentIntent or custom Checkout Session client_secret from the server */
  clientSecret: string;
  /** Required only by store orders that collect a contact phone. */
  collectPhone?: boolean;
  /** Total amount in cents (for display) */
  amountCents: number;
  /** Currency code (default: "aud") */
  currency?: string;
  /** Artist name — used in UI context */
  artistName?: string;
  /** Called after successful payment confirmation */
  onComplete: () => void;
  /** Called on payment error */
  onError?: (error: string) => void;
  /** Back button handler */
  onBack?: () => void;
}

// ── Main Component (wraps Elements provider) ─────────────────────────────────
export function DotsCheckout({
  clientSecret,
  collectPhone,
  amountCents,
  currency = "aud",
  artistName,
  onComplete,
  onError,
  onBack,
}: DotsCheckoutProps) {
  const practice = usePractice();
  const appearance = usePaymentAppearance();
  if (practice) return <div className="v3-stack"><p>Practice payment · No card details or charges.</p><button type="button" className="v3-action" onClick={async () => { await practice.simulate("Complete practice payment"); onComplete?.(); }}>Simulate successful payment</button>{onBack && <button type="button" onClick={onBack}>Go back</button>}</div>;
  const stripePromise = getStripePromise();
  if (!clientSecret) return null;
  if (!stripePromise)
    return (
      <div className="v3-stack">
        <p role="alert" className="p-5">
          Card payments are temporarily unavailable. Please contact your artist
          or try again later.
        </p>
        {onBack && (
          <button
            type="button"
            className="v3-action v3-action-secondary"
            onClick={onBack}
          >
            Back to checkout
          </button>
        )}
      </div>
    );
  if (clientSecret.startsWith("cs_"))
    return (
      <CheckoutElementsProvider
        key={clientSecret}
        stripe={stripePromise}
        options={{ clientSecret, elementsOptions: { appearance } }}
      >
        <SessionCheckoutForm
          collectPhone={collectPhone}
          onComplete={onComplete}
          onError={onError}
          onBack={onBack}
        />
      </CheckoutElementsProvider>
    );

  return (
    <Elements
      stripe={stripePromise}
      options={{
        clientSecret,
        appearance,
        loader: "auto",
      }}
    >
      <CheckoutForm
        amountCents={amountCents}
        currency={currency}
        artistName={artistName}
        onComplete={onComplete}
        onError={onError}
        onBack={onBack}
      />
    </Elements>
  );
}

/** When Stripe.js throws rather than answering, the charge may or may not have gone through. */
export const CONNECTION_LOST =
  "The connection dropped before Stripe answered. Check your booking before you pay again, so you aren’t charged twice.";

/**
 * Where a bank's full-page check sends the client back to. In a browser it is this page. The packaged
 * app's own address (capacitor://localhost, https://localhost) means nothing to a bank, so there it is
 * the same page on the public website.
 */
export const checkoutReturnUrl = () => {
  const { href, pathname, search, hash } = window.location;
  return isNativeApp()
    ? `${PUBLIC_WEB_ORIGIN}${pathname}${search}${hash}`
    : href;
};

// ── Inner Checkout Form ──────────────────────────────────────────────────────
function CheckoutForm({
  amountCents,
  currency,
  artistName,
  onComplete,
  onError,
  onBack,
}: Omit<DotsCheckoutProps, "clientSecret">) {
  const stripe = useStripe();
  const elements = useElements();
  const [isProcessing, setIsProcessing] = useState(false);
  const submitting = useRef(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isReady, setIsReady] = useState(false);

  const formattedAmount = formatCurrency(amountCents, currency);

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();

      if (!stripe || !elements || submitting.current) return;
      submitting.current = true;
      setIsProcessing(true);
      setErrorMessage(null);

      try {
        const { error } = await stripe.confirmPayment({
          elements,
          confirmParams: {
            // Authentication redirects return to this page; ordinary card payments complete inline.
            return_url: checkoutReturnUrl(),
          },
          redirect: "if_required",
        });

        if (error) {
          const msg =
            error.type === "card_error" || error.type === "validation_error"
              ? error.message || "Payment failed"
              : "An unexpected error occurred. Please try again.";
          setErrorMessage(msg);
          onError?.(msg);
        } else {
          // Payment succeeded without redirect
          onComplete();
        }
      } catch {
        // Stripe.js itself failed (a dropped connection): its words ("Failed to fetch") mean nothing
        // to a client, and the charge may or may not have gone through
        setErrorMessage(CONNECTION_LOST);
        onError?.(CONNECTION_LOST);
      } finally {
        submitting.current = false;
        setIsProcessing(false);
      }
    },
    [stripe, elements, onComplete, onError]
  );

  return (
    <CheckoutLayout
      amount={formattedAmount}
      onSubmit={handleSubmit}
      processing={isProcessing}
      ready={!!stripe && !!elements && isReady}
      error={errorMessage}
      onBack={onBack}
    >
      <PaymentElement
        onReady={() => setIsReady(true)}
        onLoadError={() => {
          setErrorMessage(
            "Payment form could not load. Please reopen checkout."
          );
        }}
        options={{
          layout: { type: "tabs" },
          wallets: { applePay: "auto", googlePay: "auto" },
        }}
      />
    </CheckoutLayout>
  );
}

function SessionCheckoutForm({
  onComplete,
  onError,
  onBack,
  collectPhone,
}: Pick<
  DotsCheckoutProps,
  "onComplete" | "onError" | "onBack" | "collectPhone"
>) {
  const state = useCheckoutElements();
  const [processing, setProcessing] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const submitting = useRef(false);
  if (state.type === "loading")
    return (
      <p role="status" className="p-4 text-foreground">
        Loading secure payment form…
      </p>
    );
  if (state.type === "error")
    return (
      <div role="alert" className="p-4 text-foreground">
        {state.error.message}
        <button type="button" onClick={onBack} className="block py-3 underline">
          Back to checkout
        </button>
      </div>
    );
  const { checkout } = state;
  const recurring = !!checkout.recurring;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setProcessing(true);
    setError(null);
    try {
      const result = await checkout.confirm({
        redirect: "if_required",
        ...(!checkout.email ? { email } : {}),
        ...(phone ? { phoneNumber: phone } : {}),
      });
      if (result.type === "error") {
        const message =
          result.error.message || "Payment failed. Please try again.";
        setError(message);
        onError?.(message);
        return;
      }
      onComplete(); // Callers verify paid/active state through the server webhook.
    } catch {
      // Stripe.js itself failed (a dropped connection): see CONNECTION_LOST
      setError(CONNECTION_LOST);
      onError?.(CONNECTION_LOST);
    } finally {
      submitting.current = false;
      setProcessing(false);
    }
  };
  return (
    <CheckoutLayout
      amount={formatCurrency(
        checkout.total.total.minorUnitsAmount,
        checkout.currency
      )}
      onSubmit={submit}
      processing={processing}
      ready={ready}
      error={error}
      onBack={onBack}
      recurring={recurring}
    >
      {!checkout.email && (
        <label className="block mb-4 text-sm text-foreground">
          Email
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            className="block w-full mt-2 rounded-xl border border-border bg-card p-3"
          />
        </label>
      )}
      {collectPhone && !checkout.phoneNumber && (
        <label className="block mb-4 text-sm text-foreground">
          Phone
          <input
            type="tel"
            required
            autoComplete="tel"
            value={phone}
            onChange={e => setPhone(e.target.value)}
            className="block w-full mt-2 rounded-xl border border-border bg-card p-3"
          />
        </label>
      )}
      {checkout.shippingOptions.length > 0 && (
        <div className="mb-4">
          <h3 className="text-sm text-foreground mb-3">Delivery address</h3>
          <ShippingAddressElement />
        </div>
      )}
      <SessionPaymentElement
        onReady={() => setReady(true)}
        onLoadError={() =>
          setError("Payment form could not load. Please reopen checkout.")
        }
        options={{ layout: { type: "tabs" } }}
      />
    </CheckoutLayout>
  );
}

function CheckoutLayout({
  amount: formattedAmount,
  onSubmit: handleSubmit,
  processing: isProcessing,
  ready: isReady,
  error: errorMessage,
  onBack,
  recurring,
  children,
}: {
  amount: string;
  onSubmit: (event: React.FormEvent) => void;
  processing: boolean;
  ready: boolean;
  error: string | null;
  onBack?: () => void;
  recurring?: boolean;
  children: React.ReactNode;
}) {
  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      {/* Amount display */}
      <div className="flex items-center justify-between px-1 pt-1 pb-2">
        <span
          style={{
            color: "var(--muted-foreground)",
            fontSize: 13,
            fontWeight: 500,
          }}
        >
          Paying
        </span>
        <span
          style={{
            color: "var(--foreground)",
            fontSize: 22,
            fontWeight: 700,
            fontFamily: "var(--ivory-body)",
          }}
        >
          {formattedAmount}
        </span>
      </div>

      {/* Stripe owns sensitive fields; the guide targets their containing panel. */}
      <div
        data-tour-title="Secure payment details"
        data-tour-description="Choose an available payment method and complete Stripe’s secure fields yourself. Review the displayed total and any recurring terms before selecting Pay or Subscribe. The guide does not enter card details or submit payment."
        style={{
          background: "var(--card)",
          border: "1px solid var(--border)",
          borderRadius: 16,
          padding: 16,
          minHeight: isReady ? undefined : 200,
          position: "relative",
        }}
      >
        {!isReady && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Loader2
              className="w-6 h-6 animate-spin"
              style={{ color: "var(--primary)" }}
            />
          </div>
        )}
        {children}
      </div>

      {/* Error message */}
      {errorMessage && (
        <div
          role="alert"
          style={{
            background: "var(--v3-red-soft)",
            border: "1px solid var(--v3-red)",
            borderRadius: 12,
            padding: "10px 14px",
            color: "var(--v3-red)",
            fontSize: 13,
            fontWeight: 500,
          }}
        >
          {errorMessage}
        </div>
      )}

      {recurring && (
        <p className="text-sm text-muted-foreground">
          {formattedAmount} charged monthly until canceled. Manage or cancel
          your subscription in Billing.
        </p>
      )}
      {/* Trust badge */}
      <div
        className="flex items-center justify-center gap-1.5"
        style={{
          color: "var(--muted-foreground)",
          fontSize: 12,
          padding: "4px 0",
        }}
      >
        <Lock className="w-3 h-3" />
        <span>Payments secured by Stripe</span>
      </div>

      {/* Pay button */}
      <button
        type="submit"
        disabled={isProcessing || !isReady}
        className="w-full flex items-center justify-center gap-2 font-bold transition-all duration-200 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
        style={{
          height: 52,
          borderRadius: 14,
          fontSize: 16,
          fontFamily: "var(--ivory-body)",
          background: "var(--primary)",
          color: "var(--primary-foreground)",
          border: "none",
          cursor: isProcessing ? "wait" : "pointer",
          boxShadow: "var(--ivory-shadow)",
        }}
      >
        {isProcessing ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin" />
            <span>Processing…</span>
          </>
        ) : (
          <span>
            {recurring ? "Subscribe for" : "Pay"} {formattedAmount}
            {recurring ? "/month" : ""}
          </span>
        )}
      </button>

      {/* Back link */}
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          disabled={isProcessing}
          className="flex items-center justify-center gap-1 transition-colors"
          style={{
            color: "var(--muted-foreground)",
            fontSize: 14,
            fontWeight: 500,
            padding: "8px 0",
            background: "none",
            border: "none",
            cursor: "pointer",
          }}
        >
          Back
        </button>
      )}
    </form>
  );
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function formatCurrency(cents: number, currency = "aud"): string {
  const amount = cents / 100;
  const prefix = currency.toUpperCase() === "AUD" ? "A$" : "$";
  return `${prefix}${amount.toLocaleString("en-AU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
