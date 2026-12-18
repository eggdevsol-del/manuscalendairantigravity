import { useId, useState, type ReactNode } from "react";
import {
  resolveDepositPercentage,
  resolvePaymentTier,
  type PaymentTier,
} from "@shared/fees";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button, Chips, Notif, Toggle } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icons";
import { Wallpaper } from "../Wallpaper";
import { readStoredServices, serviceQuote, serviceView } from "./servicesEdit";
import { useSerialSave } from "./useSerialSave";
import "./settings.css";

/** The amount as the reminder writes it ("$600.00"), the same wording on every channel. */
const reminderDollars = (cents: number) =>
  "$" + (cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2 });
const EXAMPLE_BALANCE_CENTS = 60000;

/** The hold a quote gets when the artist turns holding on. */
export const DEFAULT_QUOTE_HOLD_HOURS = 48;

/** The morning hour reminders go out from when the artist has not chosen one, as the server uses. */
export const DEFAULT_REMINDER_HOUR = 7;
/** The hours offered: early morning to midday, on each sitting's own clock (the server takes 0-23). */
const FIRST_HOUR = 5;
const LAST_HOUR = 12;

/** The hours to choose from, with a stored hour outside them kept in its place. */
const hourOptions = (current: number) => {
  const hours: number[] = [];
  for (let h = FIRST_HOUR; h <= LAST_HOUR; h++) hours.push(h);
  if (!hours.includes(current)) hours.push(current);
  return hours.sort((x, y) => x - y);
};

/** "7:00" as a lock screen shows it. */
const clockOf = (hour: number) => `${hour % 12 || 12}:00`;
/** "7:00 am" in words. */
export const hourWords = (hour: number) =>
  `${clockOf(hour)} ${hour < 12 ? "am" : "pm"}`;

/** A stored switch: 1/true is on, 0/false is off, and nothing stored is the default. */
const switchOf = (value: unknown, fallback: boolean) =>
  value == null ? fallback : value === true || Number(value) === 1;

/** The artist's stored hour, or the default when it is missing or not an hour. */
const hourOf = (value: unknown) => {
  const hour = Number(value);
  return value != null && Number.isInteger(hour) && hour >= 0 && hour <= 23
    ? hour
    : DEFAULT_REMINDER_HOUR;
};

type ReminderKey = "sendAutomatedReminders" | "remindForms" | "remindAftercare";

/**
 * Settings: reminders. What Tattoi sends the artist's clients for them, each with its own switch that
 * the server honours, and the morning hour they go out from (artistSettings.reminderHour, on each
 * sitting's own clock; 7 am unless the artist picks another).
 *  - Balance link (sendAutomatedReminders, on by default as it always was): on the morning of a confirmed
 *    sitting with a balance owing, a secure link to pay it, by email, text and app notification, once.
 *  - Forms the day before (remindForms, off until turned on): one reminder when forms are unsigned.
 *  - Two quote settings (quoteHoldHours and remindQuote, off until turned on): holding a quote's dates
 *    and a nudge half-way through the hold. The nudge needs a hold, so it can only be turned on with one.
 *  - Aftercare check-ins (remindAftercare, off until turned on): a note as each phase of the plan begins.
 * Every switch saves at once. Device alerts and message templates are on the Notifications page.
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
  const utils = trpc.useUtils();
  const save = trpc.artistSettings.upsert.useMutation();
  const titleId = useId();
  const row = settings.data as
    | {
        businessName?: string | null;
        services?: string | null;
        depositPercentage?: number | null;
        subscriptionTier?: string | null;
        quoteHoldHours?: number | null;
        remindQuote?: number | boolean | null;
        sendAutomatedReminders?: number | boolean | null;
        remindForms?: number | boolean | null;
        remindAftercare?: number | boolean | null;
        reminderHour?: number | null;
      }
    | undefined;
  const ready = !!row;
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

  // each switch shows the saved value and, while saving, the value asked for; a failure puts it back
  const [asked, setAsked] = useState<Partial<Record<ReminderKey, boolean>>>({});
  const [error, setError] = useState("");
  const on = {
    sendAutomatedReminders:
      asked.sendAutomatedReminders ??
      switchOf(row?.sendAutomatedReminders, true),
    remindForms: asked.remindForms ?? switchOf(row?.remindForms, false),
    remindAftercare:
      asked.remindAftercare ?? switchOf(row?.remindAftercare, false),
  };
  const failWords: Record<ReminderKey, string> = {
    sendAutomatedReminders: "The balance link did not save. Try again.",
    remindForms: "The forms reminder did not save. Try again.",
    remindAftercare: "Aftercare check-ins did not save. Try again.",
  };
  const change = async (key: ReminderKey, next: boolean) => {
    setError("");
    setAsked(a => ({ ...a, [key]: next }));
    try {
      await save.mutateAsync({ [key]: next });
      await utils.artistSettings.get.invalidate();
    } catch {
      setError(failWords[key]);
    } finally {
      setAsked(a => ({ ...a, [key]: undefined }));
    }
  };

  // the hour: one save at a time, and only the newest of quick taps is sent after it
  const [hourAsked, setHourAsked] = useState<number | null>(null);
  const [hourError, setHourError] = useState("");
  const hourSaver = useSerialSave<number>({
    send: reminderHour => save.mutateAsync({ reminderHour }),
    // keep the asked hour on screen until the saved one is read back, unless a newer one is asked
    onSaved: saved => {
      void utils.artistSettings.get
        .invalidate()
        .finally(() => setHourAsked(h => (h === saved ? null : h)));
    },
    onError: () => {
      setHourAsked(null);
      setHourError("The reminder time did not save. Try again.");
    },
  });
  const hour = hourAsked ?? hourOf(row?.reminderHour);
  const pickHour = (next: number) => {
    setHourError("");
    setHourAsked(next);
    hourSaver.save(next);
  };

  const lockWords = on.sendAutomatedReminders
    ? `Your client’s lock screen at ${hourWords(hour)} on the morning of a sitting, with the balance reminder: Your sitting with ${artistName} is today. ${reminderDollars(balance)} is due on the day. Tap to pay securely.`
    : `Your client’s lock screen at ${hourWords(hour)} on the morning of a sitting. The balance link is off, so no reminder is shown.`;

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
        <div className="tf-set-lock" role="img" aria-label={lockWords}>
          <Wallpaper mini />
          <i className="tf-set-lock-island" />
          <div className="tf-set-lock-padlock">
            <Icon name="lock" size={14} />
          </div>
          <div className="tf-set-lock-date">The morning of the sitting</div>
          <div className="tf-set-lock-time">{clockOf(hour)}</div>
          {on.sendAutomatedReminders ? (
            <div className="tf-set-lock-stack">
              <Notif
                title={`Your sitting with ${artistName} is today`}
                body={`${reminderDollars(balance)} is due on the day. Tap to pay securely.`}
                time="now"
              />
            </div>
          ) : null}
          <i className="tf-set-lock-home" />
        </div>
        <div>
          <span className="tf-set-lab">
            Morning reminders at {hourWords(hour)}
          </span>
          <span className="tf-cap tf-set-block">
            On each sitting’s own clock, wherever the client is. The balance
            link goes out from this time on the day, the forms reminder from
            this time until 9 pm the day before, and aftercare check-ins from
            this time until 9 pm.
            {hour > DEFAULT_REMINDER_HOUR
              ? ` A sitting that starts before ${hourWords(hour)} gets its balance link two hours ahead, not before ${hourWords(DEFAULT_REMINDER_HOUR)}.`
              : null}
          </span>
          <Chips
            scroll
            label="Time the morning reminders go out"
            value={hour}
            options={hourOptions(hour).map(h => ({
              value: h,
              label: hourWords(h),
              disabled: !ready,
            }))}
            onChange={next => {
              if (next != null) pickHour(next);
            }}
          />
        </div>
        {hourError ? (
          <p className="tf-set-warn" role="alert">
            {hourError}
          </p>
        ) : null}
        <SwitchRow
          label="Balance link"
          checked={on.sendAutomatedReminders}
          disabled={!ready || save.isPending}
          onChange={next => void change("sendAutomatedReminders", next)}
        >
          {on.sendAutomatedReminders
            ? `On the morning of each sitting that still has a balance owing, once, by email, text and app notification, whichever reach the client. Shown here${
                first
                  ? ` with your ${first.name.trim() || "first service"} price`
                  : " with an example amount"
              }.`
            : "Off: clients are not sent a link to pay the balance. You can still send one yourself from the sitting."}
        </SwitchRow>
        <SwitchRow
          label="Forms the day before"
          checked={on.remindForms}
          disabled={!ready || save.isPending}
          onChange={next => void change("remindForms", next)}
        >
          {on.remindForms
            ? "The day before a sitting, a client with forms still to sign gets one reminder. Not sent if you reminded them yourself in the two days before."
            : "Off: you can remind a client yourself from the sitting."}
        </SwitchRow>
        <QuoteHoldRows
          holdHours={row?.quoteHoldHours ?? null}
          remind={!!row?.remindQuote}
          ready={ready}
        />
        <SwitchRow
          label="Aftercare check-ins"
          checked={on.remindAftercare}
          disabled={!ready || save.isPending}
          onChange={next => void change("remindAftercare", next)}
        >
          {on.remindAftercare
            ? "As each part of your aftercare plan begins, the client gets a short note with that day’s care. Their replies come to you in the thread."
            : "Off: clients see their aftercare plan in the app, without notes."}
        </SwitchRow>
        {error ? (
          <p className="tf-set-warn" role="alert">
            {error}
          </p>
        ) : null}
        <p className="tf-sub">
          Every reminder is yours to turn on or off. Alerts on your own devices
          and the message templates you send are on the Notifications page.
        </p>
        <Button small icon="bell" href={notificationsHref}>
          Notifications and message templates
        </Button>
      </section>
    </div>
  );
}

/** One reminder switch with its name and what it does. */
function SwitchRow({
  label,
  checked,
  disabled,
  onChange,
  children,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  children: ReactNode;
}) {
  const labelId = useId();
  return (
    <div className="tf-set-rem-row">
      <span className="tf-grow">
        <span className="tf-set-lab" id={labelId}>
          {label}
        </span>
        <span className="tf-cap tf-set-block">{children}</span>
      </span>
      <Toggle
        checked={checked}
        labelledBy={labelId}
        disabled={disabled}
        onChange={onChange}
      />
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
