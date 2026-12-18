import { useId, useState } from "react";
import {
  resolveDepositPercentage,
  resolvePaymentTier,
  type PaymentTier,
} from "@shared/fees";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button, Notif, StatusLine, Toggle } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icons";
import { Wallpaper } from "../Wallpaper";
import { readStoredServices, serviceQuote, serviceView } from "./servicesEdit";
import "./settings.css";

/** The amount as the reminder writes it ("$600.00"), the same wording on every channel. */
const reminderDollars = (cents: number) =>
  "$" + (cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2 });
const EXAMPLE_BALANCE_CENTS = 60000;

/** The hold a quote gets when the artist turns holding on. */
export const DEFAULT_QUOTE_HOLD_HOURS = 48;

/**
 * Settings: reminders. Tattoi sends one reminder on a schedule for every artist: on the morning of a
 * confirmed sitting whose deposit is paid and which still has a balance owing, the client gets a secure
 * link to pay it, by email, text and app notification, whichever reach them, once. There is no setting
 * that stops it, so it has no switch: a switch that did nothing would be a promise the server does not
 * keep. Two quote settings are the artist's own and off until they turn them on: holding a quote's
 * dates (artistSettings.quoteHoldHours; the quote lapses when the hold runs out) and a nudge half-way
 * through the hold (remindQuote). The nudge needs a hold, so it can only be turned on with one.
 * Device alerts and message templates are on the Notifications page.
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
        quoteHoldHours?: number | null;
        remindQuote?: number | boolean | null;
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
        <QuoteHoldRows
          holdHours={row?.quoteHoldHours ?? null}
          remind={!!row?.remindQuote}
          ready={!!row}
        />
        <p className="tf-sub">
          The balance link always goes out and cannot be turned off yet. The
          quote settings are yours to turn on. Alerts on your own devices and
          the message templates you send are on the Notifications page.
        </p>
        <Button small icon="bell" href={notificationsHref}>
          Notifications and message templates
        </Button>
      </section>
    </div>
  );
}

/**
 * The two quote switches. Each saves at once (artistSettings.upsert); the switch shows the saved value
 * and, while saving, the value asked for. A failure puts it back and says so.
 */
function QuoteHoldRows({
  holdHours,
  remind,
  ready,
}: {
  holdHours: number | null;
  remind: boolean;
  ready: boolean;
}) {
  const utils = trpc.useUtils();
  const save = trpc.artistSettings.upsert.useMutation();
  const holdId = useId();
  const nudgeId = useId();
  const [asked, setAsked] = useState<{
    hold?: boolean;
    nudge?: boolean;
  }>({});
  const [error, setError] = useState("");
  const holding = asked.hold ?? holdHours != null;
  const nudging = holding && (asked.nudge ?? remind);
  const hours = holdHours ?? DEFAULT_QUOTE_HOLD_HOURS;

  const change = async (
    key: "hold" | "nudge",
    next: boolean,
    input: { quoteHoldHours?: 48 | null; remindQuote?: boolean }
  ) => {
    setError("");
    setAsked(a => ({ ...a, [key]: next }));
    try {
      await save.mutateAsync(input);
      await utils.artistSettings.get.invalidate();
    } catch {
      setError(
        key === "hold"
          ? "Holding quoted dates did not save. Try again."
          : "The quote nudge did not save. Try again."
      );
    } finally {
      setAsked(a => ({ ...a, [key]: undefined }));
    }
  };

  return (
    <>
      <div className="tf-set-rem-row">
        <span className="tf-grow">
          <span className="tf-set-lab" id={holdId}>
            Hold quoted dates for {hours} hours
          </span>
          <span className="tf-cap tf-set-block">
            {holding
              ? `Nobody else can book the dates of a quote you send for ${hours} hours, or until its first sitting if that is sooner. If the deposit is not paid by then, the quote lapses and the dates are free again.`
              : "Off: quotes you send do not hold their dates and never lapse. Anyone can book those dates until the deposit is paid. A quote sent while this was on keeps its hold until it ends."}
          </span>
        </span>
        <Toggle
          checked={holding}
          labelledBy={holdId}
          disabled={!ready || save.isPending}
          onChange={next =>
            void change("hold", next, {
              quoteHoldHours: next ? DEFAULT_QUOTE_HOLD_HOURS : null,
            })
          }
        />
      </div>
      <div className="tf-set-rem-row">
        <span className="tf-grow">
          <span className="tf-set-lab" id={nudgeId}>
            Nudge a quote half-way
          </span>
          <span className="tf-cap tf-set-block">
            {holding
              ? `Half-way through the hold, the client gets one reminder to pay the deposit before the dates are let go. You can also remind them yourself from the quote.`
              : "Works with held dates: turn on holding first. You can always remind a client yourself from the quote."}
          </span>
        </span>
        <Toggle
          checked={nudging}
          labelledBy={nudgeId}
          disabled={!ready || !holding || save.isPending}
          onChange={next => void change("nudge", next, { remindQuote: next })}
        />
      </div>
      {error ? (
        <p className="tf-set-warn" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}
