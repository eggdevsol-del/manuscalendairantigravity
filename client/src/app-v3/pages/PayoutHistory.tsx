import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { money } from "@/features/workspace/bookingPresentation";
import { SheetShell } from "@/components/ui/overlays/sheet-shell";
import { Action, Feedback, Panel, Status } from "../design/primitives";
import { useNow } from "../design/LockParts";
import { FlowScreen, TopBar } from "../flow/FlowScreen";
import { Button, Card, Row, SectionLabel } from "../flow/controls";
import { Icon } from "../flow/icons";
import { formatAud } from "../flow/money";
import { plural } from "../flow/home/homeData";
import { useArtistZone } from "../flow/home/useArtistZone";
import { fmtDate } from "../flow/home/zoneTime";
import { Amount, PaymentList, PaymentSheet } from "../flow/money/Payments";
import {
  payoutDay,
  readPayments,
  type PaymentView,
} from "../flow/money/moneyData";
import "../flow/money/money.css";

const PAGE = 20;
const PAYOUT_STATE: Record<string, ["paid" | "waiting" | "attention", string]> =
  {
    paid: ["paid", "In your bank"],
    pending: ["waiting", "On its way"],
    in_transit: ["waiting", "On its way"],
    failed: ["attention", "Failed"],
    canceled: ["attention", "Cancelled"],
  };

/**
 * Payment history: every recorded payment (the newest 100), each opening the same Payment sheet as
 * Money, and the transfers Stripe has made to the artist's bank.
 */
export default function PayoutHistory() {
  const history = trpc.payouts.payoutHistory.useQuery({ limit: 100 });
  const now = useNow();
  // days are on the artist's saved clock, as on Money, so the lists wait until it is known
  const { zone, ready } = useArtistZone();
  const [shown, setShown] = useState(PAGE);
  const [payment, setPayment] = useState<PaymentView | null>(null);
  const data = history.data;
  const failed = history.error || (data && "error" in data ? data.error : null);
  const payments = readPayments(
    ((data && !("error" in data) ? data.entries : []) ?? []) as never[],
    now,
    zone
  );
  const payouts = data && !("error" in data) ? data.payouts : [];
  return (
    <FlowScreen name="payout-history" tourTitle="Payment history">
      <TopBar back="/money" title="Payment history" align="left" />
      {history.isLoading || !ready ? (
        <p className="tf-sub" role="status">
          Loading your payments
        </p>
      ) : failed ? (
        <Card className="tf-money-card" role="alert">
          <p className="tf-sub">Could not load your payment history.</p>
          <Button small onClick={() => void history.refetch()}>
            Try again
          </Button>
        </Card>
      ) : (
        <>
          <section className="tf-money-section">
            <SectionLabel
              trail={
                payments.length ? plural(payments.length, "payment") : null
              }
            >
              Client payments
            </SectionLabel>
            <Card className="tf-money-card">
              {payments.length ? (
                <PaymentList
                  payments={payments.slice(0, shown)}
                  now={now}
                  onOpen={setPayment}
                />
              ) : (
                <p className="tf-sub">
                  Your recorded client payments appear here.
                </p>
              )}
              {payments.length > shown ? (
                <div className="tf-money-more">
                  <Button
                    kind="quiet"
                    small
                    onClick={() => setShown(n => n + PAGE)}
                  >
                    Show more
                  </Button>
                </div>
              ) : null}
              {payments.length >= 100 ? (
                <p className="tf-money-note">
                  The newest 100 payments are listed. Older ones remain in
                  Stripe.
                </p>
              ) : null}
            </Card>
          </section>
          <section className="tf-money-section">
            <SectionLabel>Transfers to your bank</SectionLabel>
            <Card className="tf-money-card tf-money-bank">
              {!payouts.length ? (
                <p className="tf-sub">No bank payouts recorded yet.</p>
              ) : (
                <div className="tf-money-list">
                  {payouts.map(payout => {
                    const [tone, words] = PAYOUT_STATE[payout.status] ?? [
                      "waiting",
                      payout.status,
                    ];
                    const arrives = payoutDay(payout.arrivalDate, zone);
                    return (
                      <Row
                        key={payout.id}
                        lead={
                          <span className="tf-money-ico">
                            <Icon name="wallet" size={20} />
                          </span>
                        }
                        title={
                          arrives === null
                            ? "Bank transfer"
                            : fmtDate(arrives, zone)
                        }
                        sub={
                          payout.bankLast4
                            ? `Bank ending ${payout.bankLast4}`
                            : payout.description || "To your bank"
                        }
                        trail={
                          <Amount
                            text={
                              payout.currency?.toLowerCase() === "aud"
                                ? formatAud(payout.amountCents)
                                : money(payout.amountCents, payout.currency)
                            }
                            tone={tone}
                            sub={words}
                          />
                        }
                      />
                    );
                  })}
                </div>
              )}
            </Card>
          </section>
        </>
      )}
      <PaymentSheet
        payment={payment}
        onClose={() => setPayment(null)}
        payments={payments}
        onOpenPayment={setPayment}
      />
    </FlowScreen>
  );
}

export function RefundSheet({
  ledgerId,
  onClose,
  onSuccess,
}: {
  ledgerId: number;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const preview = trpc.payouts.refundPreview.useQuery(
    { ledgerId },
    { retry: false, staleTime: 0 }
  );
  const request = trpc.payouts.refundTransaction.useMutation();
  const utils = trpc.useUtils();
  const [acknowledged, setAcknowledged] = useState(false);
  const data = preview.data;
  async function submit() {
    if (!data || !acknowledged || request.isPending) return;
    try {
      await request.mutateAsync({
        ledgerId,
        expectedAmountCents: data.amountCents,
      });
      [0, 600, 1500].forEach(delay =>
        setTimeout(() => {
          void utils.payouts.invalidate();
          void utils.projects.invalidate();
          void utils.appointments.invalidate();
        }, delay)
      );
      onSuccess();
    } catch {}
  }
  return (
    <SheetShell
      isOpen
      title="Review refund"
      onClose={() => {
        if (!request.isPending) onClose();
      }}
    >
      <div className="v3-stack">
        {request.data ? (
          <>
            <Status tone={request.data.success ? "success" : "warning"}>
              {request.data.success
                ? "Stripe accepted the refund"
                : `Refund ${request.data.status || "pending"}`}
            </Status>
            <p>
              {money(request.data.amountCents, request.data.currency)} ·{" "}
              {request.data.currency.toUpperCase()}
            </p>
            <p>
              Your payment history and affected bookings update when Stripe’s
              confirmation arrives. The client’s bank controls when the funds
              become available.
            </p>
            <Action onClick={onClose}>Done</Action>
          </>
        ) : (
          <>
            {preview.isLoading && <Feedback loading />}
            {preview.error && <p role="alert">{preview.error.message}</p>}
            {preview.error && (
              <Action tone="secondary" onClick={() => preview.refetch()}>
                Check again
              </Action>
            )}
            {data && (
              <>
                <Panel>
                  <h2>{money(data.amountCents, data.currency)}</h2>
                  <p>
                    {data.currency.toUpperCase()} · remaining refundable amount
                  </p>
                </Panel>
                {data.amountCents > 0 ? (
                  <>
                    <p>
                      This refunds the remaining original payment, including its
                      remaining platform fee
                      {data.sessionCount > 1
                        ? ` and deposits for all ${data.sessionCount} sessions paid together`
                        : ""}
                      . It does not cancel appointments.
                    </p>
                    <label className="v3-inline">
                      <input
                        type="checkbox"
                        checked={acknowledged}
                        disabled={request.isPending}
                        onChange={e => setAcknowledged(e.target.checked)}
                      />
                      I’ve checked the amount and want to issue this refund.
                    </label>
                    {request.error && (
                      <p role="alert">{request.error.message}</p>
                    )}
                    <Action
                      tone="danger"
                      disabled={
                        !acknowledged || request.isPending || preview.isFetching
                      }
                      onClick={submit}
                    >
                      {request.isPending
                        ? "Submitting…"
                        : `Refund ${money(data.amountCents, data.currency)}`}
                    </Action>
                  </>
                ) : (
                  <p>This payment has already been fully refunded.</p>
                )}
              </>
            )}
          </>
        )}
      </div>
    </SheetShell>
  );
}
