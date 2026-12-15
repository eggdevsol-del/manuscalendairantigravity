import { MasterDev, MasterDevLogin } from "@/app-v3/pages/MasterDev";
import React, { Suspense } from "react";
import { Feedback, Screen } from "@/app-v3/design/primitives";
import { ActionPanel } from "@/components/ActionPanel";
import { Toaster, TooltipProvider } from "@/components/ui";
import { UIDebugProvider } from "@/_core/contexts/UIDebugContext";
import { BottomNavProvider } from "@/contexts/BottomNavContext";

import NotFound from "@/pages/NotFound";
import { Route, Switch, useLocation } from "wouter";
import { PrivacyPolicy, TermsOfService } from "@/app-v3/pages/Legal";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { useAuth } from "@/_core/hooks/useAuth";
import { TeaserProvider } from "@/contexts/TeaserContext";
import { SplashScreen } from "@/components/SplashScreen";
import { UpdateBanner } from "@/components/UpdateBanner";
import { PaymentRequestBanner } from "@/components/PaymentRequestBanner";
import { TooltipTourProvider } from "@/components/tooltip-tour";
import { useVersionCheck } from "@/lib/useVersionCheck";
import { FlowHost } from "@/app-v3/flow/FlowHost";
import { ToastHost } from "@/app-v3/flow/Toast";
import PublicArtistProfile from "@/app-v3/pages/PublicArtist";

import {
  Login,
  Signup,
  PasswordRecovery,
  PasswordRecovery as SetPassword,
  MagicLink,
  CompleteProfile,
} from "@/app-v3/pages/Identity";

import PublicStudioFunnel from "./app-v3/pages/PublicStudio";
import { DepositSheet } from "./pages/funnel/DepositSheet";
import { BalanceSheet } from "./pages/funnel/BalanceSheet";
import { PaymentRequestPage as PaymentRequestSheet } from "./app-v3/pages/PaymentLinks";
import { PublicStorefront, PublicEvents } from "./app-v3/pages/PublicCommerce";

const ArtistShell = React.lazy(() => import("./shells/ArtistShell"));
const ClientShell = React.lazy(() => import("./shells/ClientShell"));
const MerchantShell = React.lazy(() => import("./shells/MerchantShell"));

function getRedirectUrlForRole(role: string, path: string = "") {
  const { hostname, port, protocol } = window.location;
  const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

  // Localhost dev setup mapping
  if (
    LOCAL_HOSTS.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".lvh.me")
  ) {
    const baseHost = hostname.replace(/^(artist|merchant|app)\./, "");
    let subdomain = "";
    if (role === "artist" || role === "admin") subdomain = "artist.";
    if (role === "merchant") subdomain = "merchant.";

    const portStr = port ? `:${port}` : "";
    return `${protocol}//${subdomain}${baseHost}${portStr}${path}`;
  }

  // Production setup mapping
  let subdomain = "app";
  if (role === "artist" || role === "admin") subdomain = "artist";
  if (role === "merchant") subdomain = "merchant";

  return `${protocol}//${subdomain}.tattoi.app${path}`;
}

/**
 * GuardedShell — selects the correct shell based on the logged-in user's role.
 * No subdomain redirects — single entrypoint serves all roles.
 */
function GuardedShell() {
  const { user, loading, isSessionChecked } = useAuth();
  const [, setLocation] = useLocation();

  React.useEffect(() => {
    // Only redirect once the me query has fully settled (isFetched).
    // Using !loading alone creates a single-frame gap where loading=false
    // but user hasn't populated yet, causing a premature /login redirect.
    if (isSessionChecked && !loading && !user) {
      // Remember the page only when the session lapsed, not after the person signed out themselves.
      if (!sessionStorage.getItem("tattoi-signed-out"))
        sessionStorage.setItem(
          "tattoi-return-to",
          window.location.pathname + window.location.search
        );
      setLocation("/login");
    }
  }, [user, loading, isSessionChecked, setLocation]);

  if (loading || !isSessionChecked) return null;
  if (!user || user.role === "master_dev") return null;

  const userRole = user.role;
  const isArtist = userRole === "artist" || userRole === "admin";
  const isMerchant = userRole === "merchant";

  return (
    <Suspense
      fallback={
        <Screen title="Opening your workspace">
          <Feedback loading />
        </Screen>
      }
    >
      {isArtist ? (
        <ArtistShell />
      ) : isMerchant ? (
        <MerchantShell />
      ) : (
        <ClientShell />
      )}
    </Suspense>
  );
}

// Known first-segment app routes used by the shells.
// Any path starting with one of these is an authenticated app route, not an artist slug.
const KNOWN_APP_ROUTES = new Set([
  "artist-setup",
  "practice",
  "business",
  "products",
  "artist-events",
  "store-orders",
  "supplies",
  "money",
  "artist-profile",
  "calendar",
  "conversations",
  "chat",
  "dashboard",
  "settings",
  "account-settings",
  "work-hours",
  "clients",
  "bank-payouts",
  "payout-history",
  "notifications-management",
  "subscriptions",
  "lead",
  "admin",
  "profile",
  "merchant",
  "discover",
  "complete-profile",
  "bookings",
  "purchases",
  "studio",
  "waitlist",
  "projects",
  "supply-orders",
  "home",
  "today",
  "shopfront",
  "onboarding",
  "offers",
  "privacy",
  "terms",
]);

/**
 * Smart catch-all that disambiguates between app routes and public slug pages.
 * - Known app routes → GuardedShell (handles auth + role-based shell)
 * - Multi-segment paths → GuardedShell
 * - On client app, unknown single-segment paths → public pages (ArtistHub, Storefront, Events)
 * - On artist/merchant apps, everything → GuardedShell
 */
function CatchAllRoute() {
  const [location] = useLocation();
  const { user } = useAuth();

  // Extract the first path segment (e.g. "/calendar" → "calendar", "/shop/xyz" → "shop")
  const segments = location.replace(/^\//, "").split("/");
  const firstSegment = segments[0] || "";

  // For client users (or unauthenticated), route unknown slugs to public pages
  const isClient = !user || user.role === "client";
  if (firstSegment && !KNOWN_APP_ROUTES.has(firstSegment)) {
    // /shop/:slug → PublicStorefront
    if (firstSegment === "shop" && segments.length >= 2) {
      return <PublicStorefront />;
    }
    // /events/:slug → PublicEvents
    if (firstSegment === "events" && segments.length >= 2) {
      return <PublicEvents />;
    }
    // /:slug (single segment, not a known route) → ArtistHub
    if (segments.length === 1) {
      return <PublicArtistProfile hub />;
    }
  }

  // Everything else → authenticated shell
  return <GuardedShell />;
}

function Router() {
  const [location] = useLocation();
  const { user } = useAuth();

  // Only relative app paths can be opened through a cold-start deep link.
  React.useEffect(() => {
    const deeplink = new URLSearchParams(window.location.search).get(
      "deeplink"
    );
    if (
      deeplink &&
      deeplink.startsWith("/") &&
      !deeplink.startsWith("//") &&
      !deeplink.includes("\\")
    ) {
      window.location.replace(deeplink);
    }
  }, []);

  // Initialize OneSignal
  React.useEffect(() => {
    void import("@/lib/onesignal")
      .then(({ initializeOneSignal }) => initializeOneSignal())
      .catch(error =>
        console.error("[OneSignal] Initialization failed", error)
      );
  }, []);

  // Initialize OneSignal user & request push permissions
  React.useEffect(() => {
    let cancelled = false;
    if (user?.id && user.role !== "master_dev") {
      import("@/lib/onesignal").then(({ setExternalUserId }) => {
        if (!cancelled) void setExternalUserId(user.id);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const isPublicFunnel =
    location.startsWith("/start/") ||
    location.startsWith("/deposit/") ||
    location.startsWith("/balance/") ||
    location.startsWith("/pay/") ||
    location.startsWith("/studio/") ||
    location.startsWith("/book/");

  return (
    <div className="min-h-screen">
      {!isPublicFunnel && <SplashScreen />}
      <Switch>
        <Route path="/dev/login" component={MasterDevLogin} />
        <Route path="/dev" component={MasterDev} />
        <Route path="/" component={Login} />
        <Route path="/login" component={Login} />
        <Route path="/signup" component={Signup} />
        <Route path="/privacy" component={PrivacyPolicy} />
        <Route path="/terms" component={TermsOfService} />
        <Route path="/set-password" component={SetPassword} />
        <Route path="/forgot-password" component={PasswordRecovery} />
        <Route path="/auth/magic" component={MagicLink} />
        <Route path="/auth/reset-password" component={PasswordRecovery} />
        <Route path="/complete-profile" component={CompleteProfile} />

        {/* Public funnel - no auth required */}
        <Route path="/shop/:slug" component={PublicStorefront} />
        <Route path="/events/:slug" component={PublicEvents} />
        <Route path="/shop/:slug" component={PublicStorefront} />
        <Route path="/events/:slug" component={PublicEvents} />
        <Route path="/studio/:slug" component={PublicStudioFunnel} />
        <Route path="/start/:slug">
          <PublicArtistProfile />
        </Route>
        <Route path="/book/:slug">
          <PublicArtistProfile />
        </Route>
        <Route path="/deposit/:token" component={DepositSheet} />
        <Route path="/balance/:id" component={BalanceSheet} />
        <Route path="/pay/:token" component={PaymentRequestSheet} />

        {/* Smart catch-all: app routes vs public slug pages */}
        <Route path="*">
          <CatchAllRoute />
        </Route>
      </Switch>
    </div>
  );
}

/** Account-specific banners only; updates must also work before sign-in. */
function AuthOnlyBanners() {
  const { user } = useAuth();
  const [path] = useLocation();
  if (!user || user.role === "master_dev" || path === "/practice") return null;
  return (
    <>
      {/* InstallAppBanner is off until Tattoi has its own App Store and Google Play listings: it named an
          old app and linked to another company's store pages. */}
      <PaymentRequestBanner />
    </>
  );
}

/**
 * RoleThemeWrapper — Reads the user's role from auth and sets the theme.
 * Client users get dark mode, artist/merchant get light mode.
 */
function RoleThemeWrapper({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const isClient = !user || user.role === "client";
  return <ThemeProvider forceTheme="light">{children}</ThemeProvider>;
}

function App() {
  // Check client version against server on boot + periodically
  useVersionCheck();

  return (
    <RoleThemeWrapper>
      <TeaserProvider>
        <UIDebugProvider>
          <BottomNavProvider>
            <TooltipTourProvider>
              <TooltipProvider>
                <Toaster />
                <ToastHost />
                <UpdateBanner />
                <AuthOnlyBanners />
                <ActionPanel />
                <ErrorBoundary boundary="app-root">
                  <FlowHost>
                    <Router />
                  </FlowHost>
                </ErrorBoundary>
              </TooltipProvider>
            </TooltipTourProvider>
          </BottomNavProvider>
        </UIDebugProvider>
      </TeaserProvider>
    </RoleThemeWrapper>
  );
}

export default App;
