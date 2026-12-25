import { useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { AvatarOrb } from "../Ring";
import { Button, Card, KV, Row, StatusDot, StatusLine } from "../controls";
import { Figure, Money } from "../Figure";
import { FlowSheet } from "../Sheet";
import { SlideBar, type SlideBarHandle } from "../SlideBar";
import { SplitBar } from "../SplitBar";
import { Icon, type IconName } from "../icons";
import { readableError } from "../useConfirmed";
import { formatAud } from "../money";
import { useArtistZone } from "../home/useArtistZone";
import { fmtDate, fmtDay, fmtTime } from "../home/zoneTime";
import { openSitting } from "../sitting";
import {
  bookingFeeWords,
  clientFeeName,
  byDay,
  paymentById,
  planFeeLine,
  type DisputeView,
  type PaymentView,
  type PayoutLink,
} from "./moneyData";

/** The amount, with its state under it: "A$588.00 / Not paid out yet". */
export function Amount({
  text,
  tone,
  sub,
}: {
  text: string;
  tone?: "paid" | "waiting" | "attention" | null;
  sub: string;
}) {
  return (
    <span className="tf-money-amt">
      <b className="tf-num">{text}</b>
      <span className="tf-money-amt-sub">
        {tone ? <StatusDot tone={tone} /> : null}
        <span>{sub}</span>
      </span>
    </span>
  );
}

export function PaymentRow({
  p,
  onOpen,
}: {
  p: PaymentView;
  onOpen: (p: PaymentView) => void;
}) {
  const shown = formatAud(p.dispute ? p.dispute.cents : p.netCents);
  return (
    <Row
      lead={<AvatarOrb name={p.name} size={40} />}
      title={p.name}
      sub={p.what}
      trail={<Amount text={shown} tone={p.tone} sub={p.state} />}
      label={`${p.name}, ${p.what}, ${p.dispute ? shown : `${shown} to you`}, ${p.state}`}
      onClick={() => onOpen(p)}
    />
  );
}

/** Payment rows under small day lines ("Yesterday", "Fri 11 Dec"). */
export function PaymentList({
  payments,
  now,
  onOpen,
}: {
  payments: readonly PaymentView[];
  now: number;
  onOpen: (p: PaymentView) => void;
}) {
  const { zone } = useArtistZone();
  return (
    <div className="tf-money-list">
      {byDay(payments, now, zone).map(g => (
        <div key={g.key} className="tf-money-daygroup">
          <p className="tf-money-day">{g.label}</p>
          {g.payments.map(p => (
            <PaymentRow key={p.id} p={p} onOpen={onOpen} />
          ))}
        </div>
      ))}
    </div>
  );
}

/*
 * Ledger rows whose refund was sent in this visit. The slide never fires twice, and this stops a second
 * send after the sheet is closed and opened again before the history catches up. The server's
 * idempotency key and expectedAmountCents check are what make a second send harmless.
 */
const refundsSent = new Set<number>();
/** For tests: forget the refunds sent. */
export function resetMoneyRefundGuard(): void {
  refundsSent.clear();
}

const METHOD_ICON: Record<string, IconName> = {
  cash: "cash",
  bank: "wallet",
  card: "card",
};

type Result = {
  success: boolean;
  status: string | null;
  amountCents: number;
  currency: string;
  /** The client was sent a message about it. */
  told?: boolean;
  /** The server's words when it found a refund already on its way. */
  note?: string;
};

/** The server's refusal while an earlier refund of the payment can still land. */
const ON_ITS_WAY = /already on its way/i;

function amountWords(cents: number, currency: string) {
  return currency.toLowerCase() === "aud"
    ? formatAud(cents)
    : `${formatAud(cents).replace("A$", "")} ${currency.toUpperCase()}`;
}

/** A refund's base amount per sitting, when the payment history carries it (payouts.ledgerEntryView). */
type WithSittingRefunds = PaymentView & {
  sittingRefunds?: readonly { appointmentId: number; cents: number }[];
};

/**
 * What refunds took off each sitting, by sitting id. For a payment: the refunds of it among the loaded
 * payments. For a refund: itself. A refund that names its split per sitting counts as split; one that
 * landed on a single sitting counts in full there; one spread over several sittings with no split is
 * left out rather than guessed.
 */
export function refundedBySitting(
  p: PaymentView,
  payments: readonly PaymentView[] = []
): Map<number, number> {
  const out = new Map<number, number>();
  const refunds = p.isRefund
    ? [p]
    : payments.filter(r => r.isRefund && r.originalLedgerId === p.id);
  for (const r of refunds as WithSittingRefunds[]) {
    const split = r.sittingRefunds?.length
      ? r.sittingRefunds.map(a => [a.appointmentId, a.cents] as const)
      : r.sittingIds.length === 1
        ? [[r.sittingIds[0], r.baseCents] as const]
        : [];
    for (const [id, cents] of split)
      if (cents > 0) out.set(id, (out.get(id) ?? 0) + cents);
  }
  return out;
}

/** A payment in full: where the client's money went, how they paid, and the refund for a card payment. */
export function PaymentSheet({
  payment,
  onClose,
  payments,
  onOpenPayment,
}: {
  payment: PaymentView | null;
  onClose: () => void;
  /** The payments loaded on the screen: the first payment of a refund or a dispute is found among them. */
  payments?: readonly PaymentView[];
  /** Show another payment in this sheet (the first payment of a refund or a dispute). */
  onOpenPayment?: (p: PaymentView) => void;
}) {
  const original =
    payment && payments && onOpenPayment
      ? paymentById(payments, payment.originalLedgerId)
      : null;
  return (
    <FlowSheet
      open={!!payment}
      onClose={onClose}
      title={payment?.name ?? "Payment"}
      className="tf-sheet--money"
    >
      {payment?.dispute ? (
        <DisputeBody
          key={payment.id}
          p={payment}
          dispute={payment.dispute}
          onSeeFirst={
            original && onOpenPayment
              ? () => onOpenPayment(original)
              : undefined
          }
        />
      ) : payment ? (
        <PaymentBody
          key={payment.id}
          p={payment}
          payments={payments}
          onClose={onClose}
          onSeeFirst={
            original && onOpenPayment
              ? () => onOpenPayment(original)
              : undefined
          }
        />
      ) : null}
    </FlowSheet>
  );
}

/**
 * When the payment reaches the artist's bank, from Stripe's own payout date. Shown only for a payment
 * Stripe has put in a payout: an unlinked one (no Connect, a manual payout, or one older than the
 * backfill) keeps its usual status line and gains no card, as no date may ever come for it.
 */
export function PayoutLine({ link }: { link: PayoutLink }) {
  const { zone } = useArtistZone();
  return (
    <Card className="tf-money-card" aria-label="Payout to your bank">
      <Row
        lead={
          <span className="tf-money-ico">
            <Icon name="wallet" size={20} />
          </span>
        }
        title={`${link.paid ? "Paid out" : "Lands"} ${fmtDate(link.arrival, zone)}`}
        sub={
          link.paid
            ? "Stripe paid it into your bank"
            : "Stripe’s date for your bank"
        }
      />
    </Card>
  );
}

/** What each stage of a dispute means for the artist's money: the line over the figure, and the note. */
function disputeWords(p: PaymentView, d: DisputeView): [string, string] {
  const who = p.first.charAt(0).toUpperCase() + p.first.slice(1);
  switch (d.state) {
    case "held":
      return [
        "Held while the bank decides",
        `${who} asked their bank for this money back. Nothing has been taken from you. If the bank sides with you, you keep your share. If it sides with ${p.first}, your share is taken back from your Stripe balance.`,
      ];
    case "won":
      return [
        "Nothing was taken from you",
        "The dispute is closed and you keep the money from this payment.",
      ];
    case "lost":
      return [
        "Nothing was taken from you",
        `The bank sided with ${p.first}. Nothing was taken from you for it.`,
      ];
    case "taking":
      return [
        "Being taken back",
        `The bank sided with ${p.first}. Your share is still to be taken from your Stripe balance. If the balance is too low, it is taken when there is enough.`,
      ];
    case "taken":
      return [
        "Taken back",
        `The bank sided with ${p.first}, so your share was taken back from your Stripe balance.`,
      ];
    case "returning":
      return [
        "Being returned to you",
        "The dispute was won in the end. The money that was taken back is on its way to your Stripe balance.",
      ];
  }
}

/** A disputed payment: where the dispute stands and what it means for the artist's money. */
function DisputeBody({
  p,
  dispute,
  onSeeFirst,
}: {
  p: PaymentView;
  dispute: DisputeView;
  /** Opens the payment that was disputed, when it is loaded. */
  onSeeFirst?: () => void;
}) {
  const { zone } = useArtistZone();
  const [over, note] = disputeWords(p, dispute);
  const quiet = dispute.state === "won" || dispute.state === "lost";
  return (
    <div className="tf-money-pay">
      <div className="tf-money-pay-head">
        <p className="tf-sub">
          {p.what} · {fmtDate(p.at, zone)}, {fmtTime(p.at, zone)}
        </p>
        <p className="tf-over">{over}</p>
        {quiet ? null : (
          <Figure small as="p">
            <Money cents={dispute.cents} format={formatAud} />
          </Figure>
        )}
        <p className="tf-money-pay-state">
          <StatusDot tone={p.tone} />
          {p.state}
        </p>
      </div>
      <Card className="tf-money-pay-card">
        {dispute.disputedCents || !quiet ? (
          <div className="tf-money-pay-lines">
            {dispute.disputedCents ? (
              <KV
                label="Amount disputed"
                value={formatAud(dispute.disputedCents)}
              />
            ) : null}
            {quiet ? null : (
              <KV
                label="Your share, after fees"
                value={formatAud(Math.abs(dispute.cents))}
              />
            )}
          </div>
        ) : null}
        <p className="tf-money-note">{note}</p>
      </Card>
      {onSeeFirst ? (
        <Button block icon="card" onClick={onSeeFirst}>
          See the payment
        </Button>
      ) : null}
    </div>
  );
}

function PaymentBody({
  p,
  payments,
  onClose,
  onSeeFirst,
}: {
  p: PaymentView;
  /** The payments loaded on the screen: what was refunded per sitting is read from them. */
  payments?: readonly PaymentView[];
  onClose: () => void;
  /** Opens the payment this refund gave back, when it is loaded. */
  onSeeFirst?: () => void;
}) {
  const now = Date.now();
  const { zone } = useArtistZone();
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const bar = useRef<SlideBarHandle>(null);
  const utils = trpc.useUtils();
  const preview = trpc.payouts.refundPreview.useQuery(
    { ledgerId: p.id },
    { enabled: asking && p.refundable && !result, retry: false, staleTime: 0 }
  );
  const refund = trpc.payouts.refundTransaction.useMutation();
  const pv = preview.data as
    | { amountCents: number; currency: string; sessionCount?: number }
    | undefined;
  const amount = pv?.amountCents ?? 0;
  const currency = pv?.currency ?? "aud";

  const send = async () => {
    if (!pv || amount <= 0 || refund.isPending)
      return { ok: false, quiet: true };
    if (refundsSent.has(p.id))
      return {
        ok: false,
        error:
          "This refund has already been sent. Payments change when Stripe confirms it.",
      };
    refundsSent.add(p.id);
    try {
      const r = await refund.mutateAsync({
        ledgerId: p.id,
        expectedAmountCents: amount,
      });
      // a refund Stripe turned down sent nothing, so it may be reviewed and sent again
      if (r.status === "failed" || r.status === "canceled")
        refundsSent.delete(p.id);
      setResult({
        success: !!r.success,
        status: r.status ?? null,
        amountCents: r.amountCents ?? amount,
        currency: r.currency ?? currency,
        told: r.told === true,
      });
      // the ledger and the booking change only when Stripe's confirmation arrives
      [0, 600, 1500].forEach(delay =>
        setTimeout(() => {
          void utils.payouts.invalidate();
          void utils.projects.invalidate();
          void utils.appointments.invalidate();
        }, delay)
      );
      return { ok: true };
    } catch (error) {
      const words = readableError(error);
      if (ON_ITS_WAY.test(words)) {
        // nothing new was sent, and one is already with Stripe: say so, and offer no second slide
        setResult({
          success: false,
          status: "pending",
          amountCents: amount,
          currency,
          note: words,
        });
        void utils.payouts.invalidate();
        return { ok: true };
      }
      refundsSent.delete(p.id);
      void preview.refetch();
      return { ok: false, error: words };
    }
  };

  // partial refunds per sitting: a refund of one sitting of a deposit paid for several, or a payment
  // whose sittings were refunded one at a time
  const perSitting = refundedBySitting(p, payments);
  const original = p.isRefund
    ? paymentById(payments ?? [], p.originalLedgerId)
    : null;
  const oneOfSeveral =
    p.isRefund &&
    p.sittingIds.length === 1 &&
    !!original &&
    original.sittingIds.length > 1;
  const minus = p.isRefund ? "" : "-";
  const when = `${fmtDate(p.at, zone)}, ${fmtTime(p.at, zone)}`;
  const stateText = p.isRefund
    ? `Refunded to ${p.first} on ${fmtDate(p.at, zone)}`
    : p.offPlatform
      ? p.method === "cash"
        ? "Paid in cash, straight to you"
        : "Paid by bank transfer, straight to you"
      : p.state;
  const sessions = pv?.sessionCount ?? 1;
  const forSitting = p.type === "deposit" || p.type === "balance";
  const refundWhy = [
    `${p.first} gets ${amountWords(amount, currency)} back${amount === p.clientPaidCents ? `, ${clientFeeName(p).toLowerCase()} included` : ", what is left of this payment"}.`,
    sessions > 1
      ? `It covers the deposits of all ${sessions} sittings paid together.`
      : null,
    forSitting
      ? `It does not cancel ${sessions > 1 ? "those sittings" : "the sitting"}: cancel from the calendar if it is not going ahead.`
      : null,
    "It comes out of your Stripe balance and cannot be taken back.",
  ]
    .filter(Boolean)
    .join(" ");

  let refundArea = null;
  if (p.isRefund)
    refundArea = onSeeFirst ? (
      <Button block icon="refund" onClick={onSeeFirst}>
        See the first payment
      </Button>
    ) : (
      <p className="tf-money-note">
        This is a refund. The payment it came from is listed separately, on the
        day it was paid.
      </p>
    );
  else if (p.offPlatform)
    refundArea = (
      <p className="tf-money-note">
        {p.method === "cash" ? "Cash" : "A bank transfer"} never goes through
        Tattoi, so there is nothing to refund here.
      </p>
    );
  else if (!p.refundable) refundArea = null;
  else if (result) {
    const failedRefund =
      !result.success &&
      (result.status === "failed" || result.status === "canceled");
    refundArea = (
      <div className="tf-money-refund" role={failedRefund ? "alert" : "status"}>
        <StatusLine
          tone={
            result.success ? "paid" : failedRefund ? "attention" : "waiting"
          }
        >
          {result.success
            ? `Stripe accepted the refund of ${amountWords(result.amountCents, result.currency)}`
            : failedRefund
              ? "Stripe did not refund this payment. Nothing was sent back."
              : result.note
                ? result.note
                : result.status === "requires_action"
                  ? "Stripe needs the client’s bank to confirm. This page updates when it does."
                  : "Refund pending at Stripe"}
        </StatusLine>
        {failedRefund ? (
          <>
            <p className="tf-money-note">
              Try again: check the amount with Stripe, then slide to refund it
              again.
            </p>
            <Button
              block
              onClick={() => {
                setResult(null);
                void preview.refetch();
              }}
            >
              Check again
            </Button>
          </>
        ) : (
          <>
            <p className="tf-money-note">
              {result.told ? `${p.first} has a message about it. ` : ""}
              This payment and the sitting change here when Stripe confirms the
              refund. {p.first}’s bank decides when the money shows on their
              statement.
            </p>
            <Button block onClick={onClose}>
              Done
            </Button>
          </>
        )}
      </div>
    );
  } else if (!asking)
    refundArea = (
      <Button block icon="refund" onClick={() => setAsking(true)}>
        Review a refund
      </Button>
    );
  else
    refundArea = (
      <div className="tf-money-refund">
        {preview.isLoading ? (
          <p className="tf-money-note" role="status">
            Checking what can be refunded with Stripe
          </p>
        ) : preview.error ? (
          <>
            <p className="tf-money-note" role="alert">
              {readableError(preview.error)}
            </p>
            <Button small onClick={() => void preview.refetch()}>
              Check again
            </Button>
          </>
        ) : amount <= 0 ? (
          <p className="tf-money-note">
            This payment has already been refunded.
          </p>
        ) : (
          <>
            <p className="tf-money-note">{refundWhy}</p>
            <SlideBar
              ref={bar}
              danger
              label={`Slide to refund ${amountWords(amount, currency)}`}
              busyLabel="Sending the refund to Stripe"
              doneLabel="Sent to Stripe"
              disabled={preview.isFetching}
              onConfirm={send}
            />
            <div className="tf-money-more">
              <Button
                kind="quiet"
                small
                disabled={refund.isPending}
                onClick={() => setAsking(false)}
              >
                Keep the payment
              </Button>
            </div>
          </>
        )}
      </div>
    );

  return (
    <div className="tf-money-pay">
      <div className="tf-money-pay-head">
        <p className="tf-sub">
          {p.what} ·{" "}
          {fmtDay(p.at, now, zone) === "Today"
            ? `Today, ${fmtTime(p.at, zone)}`
            : when}
        </p>
        <p className="tf-over">
          {p.isRefund ? "Came off your payout" : "You received"}
        </p>
        <Figure small as="p">
          <Money cents={p.netCents} format={formatAud} />
        </Figure>
        <p className="tf-money-pay-state">
          <StatusDot tone={p.tone} />
          {stateText}
        </p>
      </div>
      <Card className="tf-money-pay-card">
        <SplitBar
          height={18}
          label={
            p.isRefund
              ? "Where the refund came from"
              : `Where ${p.first}’s money went`
          }
          parts={[
            {
              value: Math.abs(p.netCents),
              tone: "accent",
              label: p.isRefund ? "From you" : "You received",
              amount: formatAud(p.netCents),
            },
            {
              value: p.planFeeCents,
              tone: "white",
              label: "Artist fee",
              amount: formatAud(p.planFeeCents),
            },
            {
              value: p.clientFeeCents,
              tone: "hatch",
              label: clientFeeName(p, original),
              amount: formatAud(p.clientFeeCents),
            },
          ]}
        />
        <div className="tf-money-pay-lines">
          <KV
            label={p.isRefund ? `${p.first} got back` : `${p.first} paid`}
            value={formatAud(p.clientPaidCents)}
          />
          <KV
            label={bookingFeeWords(p, original)}
            value={`${p.clientFeeCents ? minus : ""}${formatAud(p.clientFeeCents)}`}
          />
          <KV
            label={planFeeLine(p)}
            value={`${p.planFeeCents ? minus : ""}${formatAud(p.planFeeCents)}`}
          />
          <KV
            total
            label={p.isRefund ? "Came off your payout" : "You received"}
            value={formatAud(p.netCents)}
          />
        </div>
      </Card>
      {p.payout ? <PayoutLine link={p.payout} /> : null}
      <Card className="tf-money-card">
        <Row
          lead={
            <span className="tf-money-ico">
              <Icon name={METHOD_ICON[p.method] ?? "card"} size={20} />
            </span>
          }
          title={p.methodLabel}
          sub={
            p.isRefund ? `How ${p.first} was paid back` : `How ${p.first} paid`
          }
        />
      </Card>
      {p.sittingIds.length ? (
        <Card className="tf-money-card" aria-label="What it was for">
          {p.sittingIds.map((id, i) => {
            const count = p.sittingIds.length;
            const refunded = perSitting.get(id) ?? 0;
            const title = p.isRefund
              ? count > 1
                ? `Sitting ${i + 1} of ${count} refunded`
                : "The sitting refunded"
              : count > 1
                ? `Sitting ${i + 1} of ${count}`
                : "The sitting";
            const first =
              i === 0
                ? p.isRefund
                  ? oneOfSeveral
                    ? "Only this sitting’s share of the deposit"
                    : "What it was for"
                  : count > 1
                    ? "What it was for: paid together"
                    : "What it was for"
                : null;
            const money = refunded
              ? p.isRefund
                ? `${formatAud(refunded)} back for this sitting`
                : `${formatAud(refunded)} refunded`
              : null;
            const sub = [first, money].filter(Boolean).join(" · ") || undefined;
            return (
              <Row
                key={id}
                lead={
                  <span className="tf-money-ico">
                    <Icon name="calendar" size={20} />
                  </span>
                }
                title={title}
                sub={sub}
                chevron
                label={`What it was for: open ${count > 1 ? `sitting ${i + 1} of ${count}` : "the sitting"}${money ? `, ${money}` : ""}`}
                onClick={() => {
                  onClose();
                  openSitting({ appointmentId: id });
                }}
              />
            );
          })}
        </Card>
      ) : null}
      {refundArea}
    </div>
  );
}
