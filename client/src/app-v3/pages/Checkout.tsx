/**
 * The two payment sheets the client screens open: a quote's deposit and a sitting's balance. Both
 * are the Flow Pay sheet (flow/pay): one figure, the split bar with its plain rows, slide to pay the
 * exact amount, Stripe's own card form, then Confirming until the server has the payment.
 * The export names and props are kept, so every screen that opens them keeps working.
 */
import { useRef, useState } from "react";
import { FlowSheet } from "@/app-v3/flow/Sheet";
import type { SheetCloseReason } from "@/app-v3/flow/sheetStack";
import { BalancePay } from "@/app-v3/flow/pay/BalancePay";
import { PlanPay } from "@/app-v3/flow/pay/PlanPay";
import { useLeaving } from "@/app-v3/flow/pay/usePay";

export function SessionPlanCheckoutSheet({
  sessionPlanId,
  conversationId,
  onClose,
}: {
  sessionPlanId: number;
  conversationId: number;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const guard = useRef<((reason?: SheetCloseReason) => boolean) | null>(null);
  const sheet = useLeaving(true, onClose, busy);
  return (
    <FlowSheet
      open={sheet.shown}
      bare
      label="Pay your deposit"
      className="tf-sheet--pay"
      onClose={reason => {
        if (guard.current?.(reason)) return;
        sheet.close();
      }}
    >
      <PlanPay
        sessionPlanId={sessionPlanId}
        conversationId={conversationId}
        onClose={sheet.close}
        onBusy={setBusy}
        closeGuard={guard}
      />
    </FlowSheet>
  );
}

export function BalanceCheckoutSheet({
  open,
  onClose,
  appointmentId,
  artistName,
  projectName,
  onSent,
}: {
  open: boolean;
  onClose: () => void;
  appointmentId: number;
  balanceDueCents?: number;
  artistName: string;
  projectName: string;
  /** The payment has been sent to Stripe and is waiting for the server (see flow/client/payingMark). */
  onSent?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const sheet = useLeaving(open, onClose, busy);
  return (
    <FlowSheet
      open={sheet.shown}
      bare
      label="Pay your balance"
      className="tf-sheet--pay"
      onClose={() => sheet.close()}
    >
      {open ? (
        <BalancePay
          key={appointmentId}
          appointmentId={appointmentId}
          artistName={artistName}
          projectName={projectName}
          onClose={sheet.close}
          onBusy={setBusy}
          onSent={onSent}
        />
      ) : null}
    </FlowSheet>
  );
}
