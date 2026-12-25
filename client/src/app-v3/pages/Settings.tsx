import { usePractice } from "@/features/practice/PracticeContext";
import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch, Redirect } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { APP_VERSION } from "@/lib/version";
import { forceUpdate } from "@/lib/pwa";
import { BookingLink } from "./ArtistProfile";
import Forms from "./Forms";
import { AccountRemoval, Consultations } from "./AccountControls";
import DataImport from "./DataImport";
import Travel from "./Travel";
import Notifications from "./Notifications";
import { InstagramImport } from "./Integrations";
import { AccountEditor, BusinessEditor } from "./SettingsEditors";
import {
  AppearanceCard,
  BookingCard,
  DepositCard,
  HoursCard,
  RemindersCard,
  ServicesCard,
} from "../flow/settings";
import { PlanCard } from "../flow/money/index";
import {
  AvatarOrb,
  Chip,
  Figure,
  FlowScreen,
  Icon,
  Row,
  TopBar,
  useReducedMotion,
  type IconName,
} from "../flow";
import { trpc } from "@/lib/trpc";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@shared/support";
import { parseSchedule } from "../design/calendarDays";

/** The cards of the artist's Settings page, in order, with the chip that jumps to each. */
const ARTIST_CARDS = [
  ["booking", "Booking page"],
  ["hours", "Hours"],
  ["services", "Services"],
  ["deposit", "Deposit"],
  // drawn straight under the deposit, by DepositCard
  ["policy", "Cancellation policy"],
  ["reminders", "Reminders"],
  ["wallpaper", "Wallpaper"],
  ["plan", "Your plan"],
  ["more", "More"],
] as const;
const OTHER_CARDS = [
  ["wallpaper", "Wallpaper"],
  ["more", "More"],
] as const;
const cardId = (key: string) => `settings-${key}`;

/**
 * Settings: one page of live cards, each a control beside its preview, saved as it is touched. Chips at
 * the top jump to a card; "/settings?show=<card>" opens the page at one (show=deposit as before).
 *
 * Pages the cards do not cover keep their own ?section= addresses and are listed on the last card, so
 * every one of them stays one tap away.
 */
export default function Settings() {
  const { user } = useAuth();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const section = params.get("section");
  const artist = user?.role === "artist" || user?.role === "admin";
  const settingsPath =
    user?.role === "merchant" ? "/account-settings" : "/settings";
  if (section === "profile") return <AccountEditor />;
  if (section === "notifications") return <Notifications />;
  if (section === "business" && artist) return <BusinessEditor />;
  // each takes the old address's place, or Back would land on it and be sent forward again
  if (section === "work-hours" && artist)
    return <Redirect to="/work-hours" replace />;
  if (section === "studio" && artist) return <Redirect to="/studio" replace />;
  if (section === "booking-link" && artist) return <BookingLink />;
  if (section === "regulation" && artist) return <Forms />;
  if (section === "travel" && artist) return <Travel />;
  if (section === "data-import" && artist) return <DataImport />;
  if (section === "instagram" && artist) return <InstagramImport />;
  if (section === "how-tos") return <Redirect to={settingsPath} replace />;
  if (section === "consultations" && artist) return <Consultations />;
  if (section === "danger-zone") return <AccountRemoval />;
  if (section === "portfolio")
    return <Redirect to="/artist-profile" replace />;
  return (
    <SettingsCards
      artist={artist}
      settingsPath={settingsPath}
      show={params.get("show")}
    />
  );
}

function SettingsCards({
  artist,
  settingsPath,
  show,
}: {
  artist: boolean;
  settingsPath: string;
  show: string | null;
}) {
  const { user } = useAuth();
  const reduced = useReducedMotion();
  const cards = artist ? ARTIST_CARDS : OTHER_CARDS;
  const jump = (key: string) => {
    document.getElementById(cardId(key))?.scrollIntoView?.({
      block: "start",
      behavior: reduced ? "auto" : "smooth",
    });
  };
  // a link to another card than the deposit (which brings itself into view once drawn) scrolls once
  const shown = useRef(false);
  // the cards above the one asked for grow as these arrive and would push it down the page
  const below = {
    enabled: artist && !!show && show !== "deposit" && show !== "booking",
  };
  const settings = trpc.artistSettings.get.useQuery(undefined, below);
  const plan = trpc.billing.subscriptionStatus.useQuery(undefined, below);
  const settling = below.enabled && (settings.isLoading || plan.isLoading);
  useEffect(() => {
    if (!user || shown.current || !show || show === "deposit") return;
    if (settling) return;
    if (!cards.some(([key]) => key === show)) return;
    shown.current = true;
    const frame = requestAnimationFrame(() =>
      document
        .getElementById(cardId(show))
        ?.scrollIntoView?.({ block: "start" })
    );
    return () => cancelAnimationFrame(frame);
  }, [user, show, cards, settling]);
  return (
    <FlowScreen name="settings" tourTitle="Settings">
      <TopBar
        back={
          artist
            ? "/dashboard"
            : user?.role === "merchant"
              ? "/settings"
              : "/bookings"
        }
        align="left"
      />
      <Figure small caption="Everything saves as you touch it.">
        Settings
      </Figure>
      <nav className="tf-set-jump" aria-label="Jump to a card">
        {cards.map(([key, words]) => (
          <Chip key={key} onClick={() => jump(key)}>
            {words}
          </Chip>
        ))}
      </nav>
      {user && artist ? (
        <>
          <BookingCard id={cardId("booking")} />
          <HoursCard id={cardId("hours")} />
          <ServicesCard id={cardId("services")} />
          <div id={cardId("deposit")} className="tf-set-anchor">
            <DepositCard scrollIntoViewWhenReady={show === "deposit"} />
          </div>
          <RemindersCard
            id={cardId("reminders")}
            notificationsHref={`${settingsPath}?section=notifications`}
          />
        </>
      ) : null}
      <div id={cardId("wallpaper")} className="tf-set-anchor">
        <AppearanceCard />
      </div>
      {user && artist ? (
        <div id={cardId("plan")} className="tf-set-anchor tf-root">
          <PlanCard />
        </div>
      ) : null}
      <MoreSettings artist={artist} settingsPath={settingsPath} />
    </FlowScreen>
  );
}

type MoreRow = {
  title: string;
  sub: string;
  icon: IconName;
  href: string;
};

/** The last card: every settings page the cards above do not cover, then the account and the device. */
function MoreSettings({
  artist,
  settingsPath,
}: {
  artist: boolean;
  settingsPath: string;
}) {
  const practice = usePractice();
  const { user, logout } = useAuth();
  const [, go] = useLocation();
  const [error, setError] = useState("");
  const values = useSettingValues(artist);
  const at = (s: string) => `${settingsPath}?section=${s}`;
  const rows: MoreRow[] = [
    {
      title: "Notifications",
      sub:
        values.alerts ??
        (artist
          ? "Device alerts and saved message templates"
          : "Device alerts for updates and messages"),
      icon: "bell",
      href: at("notifications"),
    },
    ...(artist
      ? ([
          {
            title: "Business details",
            sub: values.business ?? "Location, contact information and licence",
            icon: "pin",
            href: at("business"),
          },
          {
            title: "Bank and payouts",
            sub: values.payouts ?? "Payment account and verification",
            icon: "card",
            href: "/bank-payouts",
          },
          {
            title: "Business",
            sub: "Earnings, shopfront, offers and studio",
            icon: "wallet",
            href: "/business",
          },
          {
            title: "Travel and guest spots",
            sub: values.travel ?? "Dates, destinations and nearby clients",
            icon: "move",
            href: at("travel"),
          },
          {
            title: "Forms and consent",
            sub: "Consent and medical templates",
            icon: "sign",
            href: at("regulation"),
          },
          {
            title: "Requests",
            sub: "The idea behind each booking",
            icon: "message",
            href: at("consultations"),
          },
          {
            title: "Studio",
            sub: values.studio ?? "Team and shared workspace",
            icon: "people",
            href: "/studio",
          },
          {
            title: "Import clients",
            sub: "Bring your existing records",
            icon: "box",
            href: at("data-import"),
          },
          {
            title: "Instagram import",
            sub: "Manage connected portfolio media",
            icon: "image",
            href: at("instagram"),
          },
        ] satisfies MoreRow[])
      : []),
    {
      title: "Your data and account",
      sub: "Download your data or delete your account",
      icon: "shield",
      href: at("danger-zone"),
    },
    {
      title: "Privacy",
      sub: "What we collect and your choices",
      icon: "eye",
      href: "/privacy",
    },
    {
      title: "Terms",
      sub: "Fees, deposits and cancellations",
      icon: "note",
      href: "/terms",
    },
  ];
  return (
    <div className="tf-root">
      <section
        id={cardId("more")}
        className="tf-card tf-set-card tf-set-card--jump tf-set-more"
        aria-label="More settings"
      >
        <h2 className="tf-h">More settings</h2>
        <Row
          href={at("profile")}
          lead={<AvatarOrb name={user?.name} src={user?.avatar} size={40} />}
          title={user?.name || "Your account"}
          sub={user?.email || "Name, photo and contact details"}
          chevron
        />
        {rows.map(row => (
          <Row
            key={row.href}
            href={row.href}
            lead={
              <span className="tf-set-more-icon">
                <Icon name={row.icon} size={20} />
              </span>
            }
            title={row.title}
            sub={row.sub}
            chevron
          />
        ))}
        <a href={SUPPORT_MAILTO} className="tf-row">
          <span className="tf-set-more-icon">
            <Icon name="info" size={20} />
          </span>
          <span className="tf-row-main">
            <span className="tf-row-title">Help</span>
            <span className="tf-row-sub">Email {SUPPORT_EMAIL}</span>
          </span>
        </a>
        <Row
          onClick={() =>
            practice ? practice.simulate("App update preview") : forceUpdate()
          }
          lead={
            <span className="tf-set-more-icon">
              <Icon name="undo" size={20} />
            </span>
          }
          title="Reload latest version"
          sub={`Version ${APP_VERSION}`}
        />
        <Row
          onClick={async () => {
            try {
              await logout();
              go("/login");
            } catch {
              setError("Couldn’t sign out. Please try again.");
            }
          }}
          lead={
            <span className="tf-set-more-icon">
              <Icon name="out" size={20} />
            </span>
          }
          title="Sign out"
        />
        {error ? (
          <p className="tf-set-warn" role="alert">
            {error}
          </p>
        ) : null}
      </section>
    </div>
  );
}

/** The current value of each setting, shown on the More settings card. Every value is read
 *  from the artist's own data; a row keeps its usual description until its value has loaded. */
function useSettingValues(enabled: boolean) {
  const settings = trpc.artistSettings.get.useQuery(undefined, { enabled });
  const stripe = trpc.artistSettings.getStripeConnectStatus.useQuery(
    undefined,
    {
      enabled,
    }
  );
  const studio = trpc.studios.getCurrentStudio.useQuery(undefined, { enabled });
  const values: Partial<
    Record<"alerts" | "business" | "travel" | "payouts" | "studio", string>
  > = {};
  if (typeof Notification !== "undefined")
    values.alerts =
      Notification.permission === "granted"
        ? "Alerts are on for this device"
        : Notification.permission === "denied"
          ? "Alerts are blocked on this device"
          : "Alerts are off on this device";
  const s = settings.data as any;
  if (s) {
    values.business =
      [s.businessName, s.businessAddress].filter(Boolean).join(" · ") ||
      "Add your business name and address";
    const trips = (parseSchedule(s.travelDates) as any[])
      .filter(
        t => t?.endDate && t.endDate >= new Date().toLocaleDateString("en-CA")
      )
      .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
    values.travel = trips[0]
      ? `${trips[0].location || "Next trip"} from ${new Date(`${trips[0].startDate}T12:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short" })}${trips.length > 1 ? ` · ${trips.length - 1} more` : ""}`
      : "No trips planned";
  }
  if (stripe.data)
    values.payouts = !stripe.data.connected
      ? "Not set up"
      : !stripe.data.statusAvailable
        ? "Status unavailable"
        : stripe.data.payoutsEnabled
          ? "Payouts on"
          : stripe.data.pendingVerification
            ? "Verification in progress"
            : "Needs attention";
  if (studio.isFetched)
    values.studio = studio.data?.name ? studio.data.name : "Not in a studio";
  return values;
}
