import { useId } from "react";
import {
  resolveDepositPercentage,
  resolvePaymentTier,
  type PaymentTier,
} from "@shared/fees";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button, Notif, StatusLine } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icons";
import { Wallpaper } from "../Wallpaper";
import { readStoredServices, serviceQuote, serviceView } from "./servicesEdit";
import "./settings.css";

/** The amount as the reminder writes it ("$600.00"), the same wording on every channel. */
const reminderDollars = (cents: number) =>
  "$" + (cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2 });
const EXAMPLE_BALANCE_CENTS = 60000;

/**
 * Settings: reminders. Tattoi sends one reminder on a schedule: on the morning of a confirmed sitting
 * whose deposit is paid and which still has a balance owing, the client gets a secure link to pay it,
 * by email, text and app notification, whichever reach them, once. It is sent for every artist and
 * there is no setting that stops it, so this card shows it with no switch: a switch that did nothing
 * would be a promise the server does not keep. Device alerts and message templates are on the
 * Notifications page.
 */
export function RemindersCard({
  className,
  id,
  notificationsHref = "/settings?section=notifications",
}: {
  className?: string;
  id?: string;
  notificationsHref?: string;
}) {
  const { user } = useAuth();
  const settings = trpc.artistSettings.get.useQuery();
  const titleId = useId();
  const row = settings.data as
    | {
        businessName?: string | null;
        services?: string | null;
        depositPercentage?: number | null;
        subscriptionTier?: string | null;
      }
    | undefined;
  const artistName = row?.businessName || user?.name || "your artist";
  // the example uses the artist's first priced service: what is left to pay on the day after the deposit
  const tier: PaymentTier = resolvePaymentTier(row?.subscriptionTier);
  const first = (readStoredServices(row?.services) ?? [])
    .map(serviceView)
    .find(s => s.priceCents > 0);
  const balance = first
    ? serviceQuote({
        priceCents: first.priceCents,
        sittings: 1,
        tier,
        pct: resolveDepositPercentage(tier, row?.depositPercentage),
      }).onDayCents
    : EXAMPLE_BALANCE_CENTS;

  return (
    <div className={cx("tf-root", className)}>
      <section
        id={id}
        className="tf-card tf-set-card tf-set-card--jump"
        aria-labelledby={titleId}
      >
        <header className="tf-set-head">
          <div>
            <h2 className="tf-h" id={titleId}>
              Reminders
            </h2>
            <p className="tf-sub">What Tattoi sends your clients for you.</p>
          </div>
        </header>
        <div
          className="tf-set-lock"
          role="img"
          aria-label={`Your client’s lock screen on the morning of a sitting, with the balance reminder: Your sitting with ${artistName} is today. ${reminderDollars(balance)} is due on the day. Tap to pay securely.`}
        >
          <Wallpaper mini />
          <i className="tf-set-lock-island" />
          <div className="tf-set-lock-padlock">
            <Icon name="lock" size={14} />
          </div>
          <div className="tf-set-lock-date">The morning of the sitting</div>
          <div className="tf-set-lock-time">7:00</div>
          <div className="tf-set-lock-stack">
            <Notif
              title={`Your sitting with ${artistName} is today`}
              body={`${reminderDollars(balance)} is due on the day. Tap to pay securely.`}
              time="now"
            />
          </div>
          <i className="tf-set-lock-home" />
        </div>
        <div className="tf-set-rem-row">
          <span className="tf-grow">
            <span className="tf-set-lab">Balance link</span>
            <span className="tf-cap tf-set-block">
              Early on the morning of each sitting that still has a balance
              owing, once, by email, text and app notification, whichever reach
              the client. Shown here
              {first
                ? ` with your ${first.name.trim() || "first service"} price`
                : " with an example amount"}
              .
            </span>
          </span>
          <StatusLine tone="paid">Always on</StatusLine>
        </div>
        <p className="tf-sub">
          This is the one reminder Tattoi sends on a schedule, and it cannot be
          turned off yet. Alerts on your own devices and the message templates
          you send are on the Notifications page.
        </p>
        <Button small icon="bell" href={notificationsHref}>
          Notifications and message templates
        </Button>
      </section>
    </div>
  );
}
