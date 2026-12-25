/**
 * The pieces of the Pay drawing: who is paid, the one big figure, the split bar with its plain
 * money rows, the sittings as dated dots, and the confirming, paid and cannot-pay states. They draw
 * what they are given; the flows (PlanPay, BalancePay, the token pages) decide what that is.
 */
import { useId, useState, type ReactNode } from "react";
import { DotsCheckout } from "@/components/ui/ssot/DotsCheckout";
import {
  CONSUMER_RIGHTS_LINE,
  cancellationPolicyOf,
  type CancellationPolicy,
} from "@shared/cancellationPolicy";
import { Button, Card, KV, StatusDot, type Tone } from "../controls";
import { cx } from "../cx";
import { Figure, Money } from "../Figure";
import { Icon, type IconName } from "../icons";
import { formatAud } from "../money";
import { AvatarOrb } from "../Ring";
import { SplitBar } from "../SplitBar";
import type { PayDot, PayLinesModel, Refusal } from "./payWords";
import "./pay.css";

/** The column every Pay state is drawn in. `fresh` lets the paid state rise in once. */
export function PayColumn({
  children,
  state,
  fresh,
  busy,
}: {
  children: ReactNode;
  state: "due" | "card" | "confirming" | "paid" | "gone" | "loading";
  fresh?: boolean;
  busy?: boolean;
}) {
  return (
    <div
      className={cx("tf-pay", `tf-pay--${state}`, fresh && "is-fresh")}
      aria-busy={busy || undefined}
    >
      {children}
    </div>
  );
}

/** Who is being paid, and for what. */
export function PayHead({
  name,
  avatar,
  sub,
}: {
  name: string;
  avatar?: string | null;
  sub?: ReactNode;
}) {
  return (
    <div className="tf-pay-head">
      <AvatarOrb name={name} src={avatar || undefined} size={44} />
      <div className="tf-pay-head-text">
        <p className="tf-pay-head-title">{name}</p>
        {sub ? <p className="tf-pay-head-sub">{sub}</p> : null}
      </div>
    </div>
  );
}

/** The one big figure: the exact total, rolling when it changes, with what it is for. */
export function PayFigure({
  cents,
  caption,
}: {
  cents: number;
  caption: ReactNode;
}) {
  return (
    <Figure
      className="tf-pay-figure"
      long={formatAud(cents).length > 9}
      caption={caption}
    >
      <Money cents={cents} format={formatAud} />
    </Figure>
  );
}

/** The split bar and the plain rows under it. */
export function PayLines({
  model,
  label,
  busy,
}: {
  model: PayLinesModel;
  label?: string;
  /** The server is pricing a new choice: the rows stay, at full contrast, until it answers. */
  busy?: boolean;
}) {
  return (
    <Card className="tf-pay-lines" aria-busy={busy || undefined}>
      {model.parts.length > 1 ? (
        <SplitBar parts={model.parts} height={16} label={label} />
      ) : null}
      <div className="tf-pay-rows">
        {model.rows.map(row => (
          <KV
            key={row.key}
            label={row.label}
            value={`${row.minus ? "\u2212" : ""}${formatAud(row.cents)}`}
            total={row.total}
          />
        ))}
      </div>
    </Card>
  );
}

/** The sittings as dated dots: one line, opening to each day and what is paid when. */
export function PaySittings({
  dots,
  summary,
  where,
}: {
  dots: PayDot[];
  summary: string;
  where?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (!dots.length) return null;
  const one = dots.length === 1;
  const hasDetail = one ? !!dots[0].note || !!where : true;
  const head = (
    <>
      {one ? (
        <span className="tf-pay-dots tf-pay-dots--one" aria-hidden="true">
          <Icon name="calendar" size={18} />
        </span>
      ) : (
        <span className="tf-pay-dots" aria-hidden="true">
          {dots.slice(0, 12).map(d => (
            <i key={d.key} className={`tf-pay-dot is-${d.state}`} />
          ))}
        </span>
      )}
      <span className="tf-pay-sits-sum">{summary}</span>
    </>
  );
  return (
    <div className={cx("tf-pay-sits", open && "is-open")}>
      {hasDetail ? (
        <button
          type="button"
          className="tf-pay-sits-toggle"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(v => !v)}
        >
          {head}
          <span className="tf-pay-sits-sr tf-sr">
            {open ? "Hide the detail" : "Show the detail"}
          </span>
          <span
            className={cx("tf-pay-sits-chev", open && "is-open")}
            aria-hidden="true"
          >
            <Icon name="down" size={18} />
          </span>
        </button>
      ) : (
        <div className="tf-pay-sits-toggle">{head}</div>
      )}
      {open ? (
        <div id={listId}>
          {one ? (
            dots[0].note ? (
              <p className="tf-pay-sit-one">{dots[0].note}</p>
            ) : null
          ) : (
            <ol className="tf-pay-sits-list">
              {dots.map(d => (
                <li key={d.key} className="tf-pay-sit">
                  <i
                    className={`tf-pay-dot is-${d.state}`}
                    aria-hidden="true"
                  />
                  <span className="tf-pay-sit-text">
                    <span className="tf-pay-sit-when">
                      {d.index ? `${d.index}, ` : ""}
                      {d.when}
                    </span>
                    {d.note ? (
                      <span className="tf-pay-sit-note">{d.note}</span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {where ? (
            <p className="tf-pay-where">
              <Icon name="pin" size={16} />
              <span>{where}</span>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** One quiet line of terms. */
export function PayTerms({ children }: { children: ReactNode }) {
  return <p className="tf-pay-terms">{children}</p>;
}

/**
 * The artist's cancellation policy, read before every payment: their own words as plain text, or the
 * standard line, then always the client's rights under consumer law, which no artist can take out.
 */
export function PayPolicy({
  policy,
}: {
  /** What the server sent; nothing reads as the standard policy. */
  policy?: CancellationPolicy | null;
}) {
  const titleId = useId();
  return (
    <section className="tf-card tf-pay-policy" aria-labelledby={titleId}>
      <h2 id={titleId} className="tf-pay-policy-title">
        Cancellation policy
      </h2>
      <p className="tf-pay-policy-text">
        {policy?.text || cancellationPolicyOf(null).text}
      </p>
      <p className="tf-pay-policy-rights">
        {CONSUMER_RIGHTS_LINE}{" "}
        <a href="/terms" target="_blank" rel="noreferrer">
          Read the Terms
        </a>
      </p>
    </section>
  );
}

/**
 * A calm notice: what the server said, and the one thing to do about it. Refusals are never a dead
 * end: there is always Refresh, or the way back.
 */
export function PayNotice({
  tone = "attention",
  children,
  action,
}: {
  tone?: Tone;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className="tf-pay-notice"
      role={tone === "attention" ? "alert" : "status"}
    >
      <div className="tf-pay-notice-text">
        <StatusDot tone={tone} />
        <span>{children}</span>
      </div>
      {action ? <div className="tf-pay-notice-act">{action}</div> : null}
    </div>
  );
}

/** A server refusal, with Refresh. Busy says "wait", never "try again". */
export function PayRefusal({
  refusal,
  onRefresh,
  refreshing,
  other,
}: {
  refusal: Refusal;
  onRefresh: () => void;
  refreshing?: boolean;
  /** A second way on, beside Refresh: "Pay without an offer". */
  other?: ReactNode;
}) {
  return (
    <PayNotice
      tone={refusal.kind === "busy" ? "waiting" : "attention"}
      action={
        <>
          <Button small icon="undo" disabled={refreshing} onClick={onRefresh}>
            {refreshing ? "Refreshing" : "Refresh"}
          </Button>
          {other}
        </>
      }
    >
      {refusal.text}
    </PayNotice>
  );
}

/** Cannot be paid any more, and why. Nothing here was charged. */
export function PayGone({
  tone = "waiting",
  title,
  text,
  children,
}: {
  tone?: Tone;
  title: string;
  text: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="tf-pay-gone" role="status">
        <span className={`tf-pay-mark is-${tone}`} aria-hidden="true">
          <Icon name={tone === "attention" ? "alert" : "hourglass"} size={26} />
        </span>
        <h1 className="tf-pay-gone-title">{title}</h1>
        <p className="tf-pay-gone-text">{text}</p>
      </div>
      {children ? <div className="tf-pay-actions">{children}</div> : null}
    </>
  );
}

/** Loading, in words. */
export function PayLoading({ label }: { label: string }) {
  return (
    <div className="tf-pay-loading" role="status">
      <span className="tf-pay-spin" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

/**
 * Submitted, not yet paid. The ring turns until the server shows the payment (the webhook), and
 * says plainly not to pay again. After a minute it says it is slow, which is not a failure.
 */
export function PayConfirming({
  cents,
  unverified,
  slow,
  checking,
  onCheck,
  children,
}: {
  cents?: number;
  unverified?: boolean;
  slow?: boolean;
  checking?: boolean;
  onCheck: () => void;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="tf-pay-wait" role="status" aria-live="polite">
        <span className="tf-pay-ring is-turning" aria-hidden="true">
          <svg viewBox="0 0 56 56" width="56" height="56" fill="none">
            <circle className="tf-pay-ring-track" cx="28" cy="28" r="25" />
            <circle className="tf-pay-ring-arc" cx="28" cy="28" r="25" />
          </svg>
        </span>
        <Figure
          small
          as="h1"
          className="tf-pay-wait-figure"
          caption={
            cents != null && cents > 0
              ? `${formatAud(cents)}, waiting for Stripe to confirm`
              : "Waiting for the server to confirm"
          }
        >
          Confirming
        </Figure>
        <p className="tf-pay-wait-text">
          {unverified
            ? "We can’t check the payment right now. This does not mean a payment was made, or that it failed. Check again before you try another payment."
            : slow
              ? "This is taking longer than usual. It does not mean the payment failed. Please don’t pay again; check back in a few minutes."
              : "Your payment was sent. It shows here as paid once Stripe confirms it, usually within a minute. Please don’t pay again."}
        </p>
      </div>
      <div className="tf-pay-actions">
        <Button big block disabled={checking} onClick={onCheck}>
          {checking ? "Checking" : "Check now"}
        </Button>
        {children}
      </div>
    </>
  );
}

/** What comes next after paying: a card that leads somewhere real. */
export interface PayNext {
  title: string;
  sub: string;
  icon: IconName;
  href?: string;
  onClick?: () => void;
}

/** One Next card: where it leads, and what is there. */
function PayNextCard({ next }: { next: PayNext }) {
  return (
    <Card
      className="tf-pay-next"
      {...(next.href
        ? {
            href: next.href,
            "aria-label": `Next: ${next.title}. ${next.sub}`,
          }
        : {
            onClick: next.onClick,
            "aria-label": `Next: ${next.title}. ${next.sub}`,
          })}
    >
      <span className="tf-pay-next-icon" aria-hidden="true">
        <Icon name={next.icon} size={22} />
      </span>
      <span className="tf-pay-next-text">
        <span className="tf-over">Next</span>
        <span className="tf-pay-next-title">{next.title}</span>
        <span className="tf-pay-next-sub">{next.sub}</span>
      </span>
      <span className="tf-pay-next-chev" aria-hidden="true">
        <Icon name="forward" size={20} />
      </span>
    </Card>
  );
}

/**
 * Paid: the server has it. A closed ring with a tick, the result, the bar filled. `next` is one card,
 * or a short list read in order (what needs doing first comes first).
 */
export function PayDone({
  title,
  caption,
  next,
  doneLabel,
  onDone,
  receipt,
  children,
}: {
  title: string;
  caption?: ReactNode;
  next?: PayNext | readonly PayNext[] | null;
  doneLabel?: string;
  onDone?: () => void;
  receipt?: string | null;
  /** The lines and dots, drawn between the result and the actions. */
  children?: ReactNode;
}) {
  const nexts: readonly PayNext[] = Array.isArray(next)
    ? next
    : next
      ? [next as PayNext]
      : [];
  return (
    <>
      <div className="tf-pay-done" role="status">
        <span className="tf-pay-ring is-done" aria-hidden="true">
          <svg viewBox="0 0 56 56" width="56" height="56" fill="none">
            <circle className="tf-pay-ring-full" cx="28" cy="28" r="25" />
            <path className="tf-pay-ring-tick" d="M19 28.8l6.2 6.2L37.5 22" />
          </svg>
        </span>
        <Figure small as="h1" className="tf-pay-done-figure" caption={caption}>
          {title}
        </Figure>
      </div>
      {children}
      <div className="tf-pay-actions">
        {nexts.map(item => (
          <PayNextCard key={item.title} next={item} />
        ))}
        {onDone ? (
          <Button
            kind={nexts.length ? "quiet" : "white"}
            big
            block
            onClick={onDone}
          >
            {doneLabel ?? (nexts.length ? "Later" : "Done")}
          </Button>
        ) : null}
        {receipt ? <p className="tf-pay-small">{receipt}</p> : null}
      </div>
    </>
  );
}

/**
 * The card step: Stripe's own secure form (DotsCheckout, wallets included where Stripe offers them).
 * Its Pay button is the charge. The words around Stripe's panel take the wallpaper's ink, so they
 * read on every wallpaper; the panel itself stays Stripe's light surface.
 */
export function PayCard({
  clientSecret,
  amountCents,
  artistName,
  onBack,
  onComplete,
}: {
  clientSecret: string;
  amountCents: number;
  artistName?: string;
  onBack?: () => void;
  onComplete: () => void;
}) {
  return (
    <section className="tf-pay-stripe" aria-label="Card details">
      <p className="tf-pay-stripe-lead">
        <Icon name="lock" size={16} />
        <span>
          Card details go on Stripe’s secure form. Nothing is charged until you
          press Pay.
        </span>
      </p>
      <DotsCheckout
        clientSecret={clientSecret}
        amountCents={amountCents}
        artistName={artistName}
        onBack={onBack}
        onComplete={onComplete}
      />
    </section>
  );
}
