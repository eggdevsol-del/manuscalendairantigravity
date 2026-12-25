/**
 * StripeExpressOnboarding — Embedded Connect Onboarding (Desktop Only)
 *
 * Renders the Stripe Connect embedded onboarding component for Custom accounts.
 * Uses @stripe/connect-js + @stripe/react-connect-js.
 *
 * Browsers only: Stripe does not support it inside the iPhone and Android apps,
 * which open the website's payout page in the phone's browser instead.
 */

import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@shared/support";
import { useState } from "react";
import {
    ConnectComponentsProvider,
    ConnectAccountOnboarding,
} from "@stripe/react-connect-js";
import { loadConnectAndInitialize } from "@stripe/connect-js";
import { trpcVanilla } from "@/lib/trpcVanilla";
import { trpc } from "@/lib/trpc";
import { isNativeApp } from "@/lib/platform";
import { Button } from "@/components/ui/button";
import {
    PAYOUT_SETUP_NOTE,
    openPayoutSetup,
    useAppReturn,
} from "./payoutSetupInBrowser";
import { Loader2, CheckCircle2 } from "lucide-react";

interface StripeExpressOnboardingProps {
    onComplete?: () => void;
    isResuming?: boolean;
}

export function StripeExpressOnboarding(props: StripeExpressOnboardingProps) {
    return isNativeApp() ? <BrowserOnboarding /> : <EmbeddedOnboarding {...props} />;
}

function BrowserOnboarding() {
    const utils = trpc.useUtils();
    const refresh = trpc.artistSettings.refreshStripeConnectStatus.useMutation({
        onSettled: () => {
            void utils.artistSettings.get.invalidate();
            void utils.artistSettings.getStripeConnectStatus.invalidate();
        },
    });
    useAppReturn(true, () => refresh.mutate());
    return (
        <div className="text-center p-6 space-y-4">
            <p className="text-sm text-muted-foreground">{PAYOUT_SETUP_NOTE}</p>
            <Button onClick={openPayoutSetup} className="w-full">
                Set up payouts in your browser
            </Button>
        </div>
    );
}

function EmbeddedOnboarding({
    onComplete,
    isResuming = false,
}: StripeExpressOnboardingProps) {
    const [completed, setCompleted] = useState(false);
    const [fetchError, setFetchError] = useState<string | null>(null);
    const utils = trpc.useUtils();

    const publishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY || "";

    const [stripeConnectInstance] = useState(() => {
        if (!publishableKey) return null;

        return loadConnectAndInitialize({
            publishableKey,
            fetchClientSecret: async () => {
                try {
                    const result = await trpcVanilla.artistSettings.createStripeAccountSession.mutate();
                    return result.clientSecret;
                } catch (err: any) {
                    console.error("[StripeExpressOnboarding] fetchClientSecret error:", err);
                    setFetchError(err.message || "Failed to initialize Stripe securely.");
                    return "";
                }
            },
            appearance: {
                overlays: "dialog",
                variables: {
                    colorPrimary: "#E09F3E",
                    colorBackground: "#0b1120",
                    colorText: "#ffffff",
                    colorDanger: "#ef4444",
                    borderRadius: "12px",
                },
            },
        });
    });

    const handleExit = () => {
        setCompleted(true);
        utils.artistSettings.get.invalidate();
        utils.artistSettings.getStripeConnectStatus.invalidate();
        onComplete?.();
    };

    if (!publishableKey) {
        return (
            <div className="text-center p-6">
                <p className="text-sm text-[var(--color-status-danger-text)]">
                    Payments cannot be set up right now. Email{" "}
                    <a href={SUPPORT_MAILTO}>{SUPPORT_EMAIL}</a>.
                </p>
            </div>
        );
    }

    if (completed) {
        return (
            <div className="text-center p-6 space-y-3">
                <CheckCircle2 className="w-10 h-10 text-[var(--color-status-success-text)] mx-auto" />
                <h3 className="font-bold text-foreground">Onboarding Complete</h3>
                <p className="text-sm text-muted-foreground">
                    Your Stripe account is now set up. Payouts will begin automatically.
                </p>
            </div>
        );
    }

    if (!stripeConnectInstance) {
        return (
            <div className="flex flex-col items-center justify-center p-8 mt-4 space-y-4">
                <Loader2 className="w-8 h-8 animate-spin text-primary" />
                <p className="text-xs text-muted-foreground animate-pulse">
                    Connecting to Stripe...
                </p>
            </div>
        );
    }

    if (fetchError) {
        return (
            <div className="text-center p-6 mt-10">
                <p className="text-sm text-[var(--color-status-danger-text)] font-semibold mb-2">Connection Error</p>
                <p className="text-xs text-muted-foreground">{fetchError}</p>
            </div>
        );
    }

    return (
        <div className="space-y-3 w-full">
            {isResuming && (
                <div className="bg-[var(--color-status-warning-bg)] border border-[var(--color-status-warning-border)] rounded-xl p-3">
                    <p className="text-xs text-[var(--color-status-warning-text)] font-semibold">
                        Your onboarding is incomplete. Please finish the
                        remaining steps below.
                    </p>
                </div>
            )}

            <div style={{ width: "100%", minHeight: "600px" }}>
                <ConnectComponentsProvider connectInstance={stripeConnectInstance}>
                    <div style={{ width: "100%", minHeight: "600px" }}>
                        <ConnectAccountOnboarding onExit={handleExit} />
                    </div>
                </ConnectComponentsProvider>
            </div>
        </div>
    );
}
