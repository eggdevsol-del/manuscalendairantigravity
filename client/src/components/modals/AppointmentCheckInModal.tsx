import { NumericInput } from "@/components/ui/numeric-input";
/**
 * AppointmentCheckInModal — SSOT multi-step check-in/out flow.
 *
 * Flow:
 * 1. ARRIVAL: "Has the client arrived?" → Yes / No / Rescheduled
 * 2. COMPLETION: "Client done?" → Yes / No
 * 3. PAYMENT: "Has the client paid?" → Yes / No
 * 4. PAYMENT_METHOD: Select payment method → Done
 * 5. SEND_PAYMENT: "Send payment details?" → Yes (select method) / No
 * 6. MANUAL_END: Enter end time + amount + payment method (if "No" to client done)
 */

import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerOverlay,
} from "@/components/ui/drawer";
import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import { trpc } from "@/lib/trpc";
import { tokens } from "@/ui/tokens";
import {
  CheckCircle2,
  XCircle,
  CalendarClock,
  CreditCard,
  DollarSign,
  Clock,
  Loader2,
} from "lucide-react";
import type { ActiveCheckIn } from "@/features/appointments/useAppointmentCheckIn";

type Step =
  | "arrival" // Has the client arrived?
  | "arrival_no" // Client didn't arrive — future: reschedule
  | "arrival_retry" // 10 mins later — did they show up?
  | "arrival_fail" // Second fail — no-show or reschedule?
  | "no_show_confirm" // Confirm no-show
  | "completion" // Client done?
  | "payment_check" // Has the client paid?
  | "payment_method" // Which payment method?
  | "send_payment" // Send payment details?
  | "send_method" // Which method to send?
  | "manual_end" // Provide end time + amount
  | "payment_link_sent" // Confirmation of sent link
  | "done"; // All data stored

interface Props {
  checkIn: ActiveCheckIn;
  onDismiss: () => void;
  updateAppointment: any; // useMutation return
  isOpen: boolean; // Added for Drawer control
}

const PAYMENT_METHODS = [
  { id: "stripe" as const, label: "Stripe", icon: CreditCard },
  { id: "paypal" as const, label: "PayPal", icon: CreditCard },
  { id: "bank" as const, label: "Bank Transfer", icon: DollarSign },
  { id: "cash" as const, label: "Cash", icon: DollarSign },
] as const;

/** The server's own words for a refusal ("You can check in on the day of your sitting."), or null
 *  when the error is not one a person should read. */
function refusalOf(error: unknown): string | null {
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message).trim()
      : "";
  if (!message || message.length > 140 || /[{}<>]|\bat\s+\S+:\d+/.test(message))
    return null;
  return message;
}

const Refusal = ({ words }: { words: string | null }) =>
  words ? (
    <p
      role="alert"
      className="text-xs font-semibold text-[var(--color-status-danger-text)]"
    >
      {words}
    </p>
  ) : null;

const StepContainer = ({
  children,
  stepKey,
}: {
  children: React.ReactNode;
  stepKey: string;
}) => (
  <AnimatePresence mode="wait">
    <motion.div
      key={stepKey}
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.95 }}
      transition={{ duration: 0.2 }}
      className="flex flex-col items-center gap-4 text-center w-full"
    >
      {children}
    </motion.div>
  </AnimatePresence>
);

const ActionButton = ({
  onClick,
  variant,
  children,
  disabled,
  isPending,
}: {
  onClick: () => void;
  variant: "primary" | "secondary" | "danger";
  children: React.ReactNode;
  disabled?: boolean;
  isPending?: boolean;
}) => {
  return (
    <Button
      onClick={onClick}
      disabled={disabled || isPending}
      variant={
        variant === "primary"
          ? "default"
          : variant === "danger"
            ? "destructive"
            : "secondary"
      }
      className="w-full h-12 text-sm font-bold uppercase tracking-wider relative"
    >
      {isPending && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
      {children}
    </Button>
  );
};

const MethodGrid = ({
  enabledMethods,
  selectedMethod,
  onSelect,
}: {
  enabledMethods: readonly { id: string; label: string; icon: any }[];
  selectedMethod: string | null;
  onSelect: (id: string) => void;
}) => (
  <div className="grid grid-cols-2 gap-2 w-full">
    {enabledMethods.map(m => (
      <button
        key={m.id}
        onClick={() => onSelect(m.id)}
        className={cn(
          "flex flex-col items-center gap-1.5 p-3 rounded-xl border transition-all",
          selectedMethod === m.id
            ? "border-primary bg-primary/10 text-primary"
            : "border-border bg-secondary/50 text-foreground/70 hover:bg-secondary/50"
        )}
      >
        <m.icon className="w-5 h-5" />
        <span className="text-xs font-semibold">{m.label}</span>
      </button>
    ))}
  </div>
);

export function AppointmentCheckInModal({
  checkIn,
  onDismiss,
  updateAppointment,
  isOpen,
}: Props) {
  const { appointment, phase } = checkIn;
  const [step, setStep] = useState<Step>(() =>
    phase === "arrival" ? "arrival" : "completion"
  );

  // Sync step with phase if not in 'done' state
  if (step !== "done") {
    const expectedStep = phase === "arrival" ? "arrival" : "completion";
    if (
      step !== expectedStep &&
      (step === "arrival" || step === "completion")
    ) {
      setStep(expectedStep);
    }
  }
  const [selectedMethod, setSelectedMethod] = useState<string | null>(null);
  const [manualEndTime, setManualEndTime] = useState("");
  const [manualAmount, setManualAmount] = useState("");
  const [useCustomAmount, setUseCustomAmount] = useState(false);
  const [customAmount, setCustomAmount] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  /** The server's refusal of the last step, shown where the artist acted (Arrived off the day). */
  const [refusal, setRefusal] = useState<string | null>(null);
  const cancelSession = trpc.appointments.cancelSession.useMutation();

  const isPending =
    updateAppointment.isLoading ||
    updateAppointment.status === "loading" ||
    cancelSession.isPending;

  // Fetch artist's enabled payment methods
  const { data: paymentSettings } = trpc.paymentMethodSettings.get.useQuery(
    undefined,
    {
      // This hook runs in artist context
    }
  );

  const enabledMethods = PAYMENT_METHODS.filter(m => {
    if (!paymentSettings) return true; // show all if not configured
    return paymentSettings[`${m.id}Enabled` as keyof typeof paymentSettings];
  });

  const handleUpdate = async (data: Record<string, any>) => {
    try {
      console.log("[AppointmentCheckIn] Updating with payload:", {
        id: appointment.id,
        ...data,
      });
      setRefusal(null);
      await updateAppointment.mutateAsync({
        id: appointment.id,
        ...data,
      });
      toast.success("Appointment updated");
    } catch (error: any) {
      console.error(
        "[AppointmentCheckIn] Failed to update appointment:",
        error
      );
      // Deep logging for debugging Railway/MySQL mismatches
      if (error?.shape?.message) {
        console.error(
          "[AppointmentCheckIn] Server error message:",
          error.shape.message
        );
      }
      const words = refusalOf(error);
      setRefusal(words);
      toast.error(words ?? "Failed to update appointment. Please try again.");
      throw error;
    }
  };

  // ── Step handlers ──────────────────────────────────

  // The server records the arrival time itself, and only on the sitting's day.
  const handleArrivalYes = async () => {
    await handleUpdate({
      clientArrived: 1,
      status: "confirmed",
    });
    setStep("done");
  };

  const handleArrivalNo = () => {
    if (retryCount === 0) {
      setStep("arrival_no");
      setRetryCount(1);
    } else {
      setStep("arrival_fail");
    }
  };

  // Cancelling goes through the one guarded path: payment links closed and the client told.
  const handleArrivalRescheduled = async () => {
    try {
      setRefusal(null);
      await cancelSession.mutateAsync({ appointmentId: appointment.id });
      toast.success("Sitting cancelled");
      setStep("done");
    } catch (error) {
      const words = refusalOf(error);
      setRefusal(words);
      toast.error(words ?? "Could not cancel the sitting. Please try again.");
    }
  };

  const handleNoShowBtn = () => setStep("no_show_confirm");

  const handleConfirmNoShow = async () => {
    await handleUpdate({ status: "no-show" });
    setStep("done");
  };

  const handleCompletionYes = async () => {
    // Record finish time in SSOT
    await handleUpdate({
      actualEndTime: new Date().toISOString(),
    });
    setStep("payment_check");
  };

  const handleCompletionNo = () => setStep("manual_end");

  const handlePaidYes = () => setStep("payment_method");
  const handlePaidNo = () => setStep("send_payment");

  const handlePaymentMethodDone = async () => {
    if (!selectedMethod) return;
    await handleUpdate({
      status: "completed",
      clientPaid: 1,
      amountPaid: appointment.price || 0,
      paymentMethod: selectedMethod,
    });
    setStep("done");
  };

  const handleSendPaymentYes = () => setStep("send_method");
  const handleSendPaymentNo = async () => {
    await handleUpdate({
      status: "completed",
      clientPaid: 0,
      actualEndTime: new Date().toISOString(),
    });
    setStep("done");
  };

  const handleSendMethodDone = async () => {
    const finalAmount = useCustomAmount
      ? parseInt(customAmount)
      : (appointment.price || 0) - (appointment.depositAmount || 0);

    await handleUpdate({
      status: "completed",
      clientPaid: 0,
      paymentMethod: selectedMethod,
      amountPaid: appointment.depositAmount || 0, // Recorded revenue is only deposit for now
    });
    // In reality we trigger a message with the payment link
    setStep("payment_link_sent");
  };

  const handleManualEndDone = async () => {
    const endTime = manualEndTime
      ? new Date(manualEndTime).toISOString()
      : new Date().toISOString();
    const amount = manualAmount
      ? parseInt(manualAmount)
      : appointment.price || 0;
    await handleUpdate({
      status: "completed",
      actualEndTime: endTime,
      amountPaid: amount,
      clientPaid: 1, // Assumed paid if manually entered with amount
      paymentMethod: selectedMethod,
    });
    setStep("done");
  };

  // ── Render step content ──────────────────────────────────

  const renderStep = () => {
    switch (step) {
      case "arrival":
        return (
          <StepContainer stepKey={step}>
            <div className="w-14 h-14 rounded-full bg-primary/10 flex items-center justify-center">
              <CalendarClock className="w-7 h-7 text-primary" />
            </div>
            <h3 className="text-lg font-bold text-foreground">
              Has the client arrived?
            </h3>
            <p className="text-xs text-muted-foreground">
              {appointment.title} — {appointment.clientName || "Client"}
            </p>
            <Refusal words={refusal} />
            <div className="w-full space-y-2">
              <ActionButton onClick={handleArrivalYes} variant="primary">
                Yes
              </ActionButton>
              <ActionButton onClick={handleArrivalNo} variant="secondary">
                No
              </ActionButton>
              <ActionButton
                onClick={handleArrivalRescheduled}
                variant="secondary"
              >
                Rescheduled
              </ActionButton>
              <ActionButton onClick={handleNoShowBtn} variant="danger">
                No-Show
              </ActionButton>
            </div>
          </StepContainer>
        );

      case "arrival_no":
        return (
          <StepContainer stepKey={step}>
            <div className="w-14 h-14 rounded-full bg-[var(--color-status-warning-bg)] flex items-center justify-center">
              <Clock className="w-7 h-7 text-[var(--color-status-warning-text)]" />
            </div>
            <h3 className="text-lg font-bold text-foreground">
              Client hasn't arrived
            </h3>
            <p className="text-xs text-muted-foreground">
              You'll be notified again shortly (10 mins). You can dismiss for
              now.
            </p>
            <ActionButton onClick={onDismiss} variant="secondary">
              Dismiss
            </ActionButton>
          </StepContainer>
        );

      case "arrival_fail":
        return (
          <StepContainer stepKey={step}>
            <div className="w-14 h-14 rounded-full bg-[var(--color-status-danger-bg)] flex items-center justify-center">
              <XCircle className="w-7 h-7 text-[var(--color-status-danger-text)]" />
            </div>
            <h3 className="text-lg font-bold text-foreground">
              Client still hasn't arrived?
            </h3>
            <p className="text-xs text-muted-foreground">Did the client:</p>
            <Refusal words={refusal} />
            <div className="w-full space-y-2">
              <ActionButton onClick={handleNoShowBtn} variant="danger">
                No-Show
              </ActionButton>
              <ActionButton
                onClick={handleArrivalRescheduled}
                variant="secondary"
              >
                Reschedule
              </ActionButton>
            </div>
          </StepContainer>
        );

      case "no_show_confirm":
        return (
          <StepContainer stepKey={step}>
            <div className="w-14 h-14 rounded-full bg-[var(--color-status-danger-bg)] flex items-center justify-center">
              <XCircle className="w-7 h-7 text-[var(--color-status-danger-text)]" />
            </div>
            <h3 className="text-lg font-bold text-foreground">
              Record as No-Show?
            </h3>
            <p className="text-xs text-muted-foreground">
              The deposit is kept, any payment link closes and the rest of the
              time opens again. Your client is not sent a message.
            </p>
            <div className="w-full space-y-2">
              <ActionButton onClick={handleConfirmNoShow} variant="danger">
                Yes, No-Show
              </ActionButton>
              <ActionButton
                onClick={() => setStep("arrival")}
                variant="secondary"
              >
                Back
              </ActionButton>
            </div>
          </StepContainer>
        );

      case "completion":
        return (
          <StepContainer stepKey={step}>
            <div className="w-14 h-14 rounded-full bg-[var(--color-status-success-bg)] flex items-center justify-center">
              <CheckCircle2 className="w-7 h-7 text-[var(--color-status-success-text)]" />
            </div>
            <h3 className="text-lg font-bold text-foreground">Client done?</h3>
            <p className="text-xs text-muted-foreground">
              {appointment.title} — {appointment.clientName || "Client"}
            </p>
            <div className="w-full space-y-2">
              <ActionButton onClick={handleCompletionYes} variant="primary">
                Yes
              </ActionButton>
              <ActionButton onClick={handleCompletionNo} variant="secondary">
                No
              </ActionButton>
            </div>
          </StepContainer>
        );

      case "payment_check":
        return (
          <StepContainer stepKey={step}>
            <div className="w-14 h-14 rounded-full bg-primary/10 flex items-center justify-center">
              <DollarSign className="w-7 h-7 text-primary" />
            </div>
            <h3 className="text-lg font-bold text-foreground">
              Has the client paid?
            </h3>
            <div className="w-full space-y-2">
              <ActionButton onClick={handlePaidYes} variant="primary">
                Yes
              </ActionButton>
              <ActionButton onClick={handlePaidNo} variant="secondary">
                No
              </ActionButton>
            </div>
          </StepContainer>
        );

      case "payment_method":
        return (
          <StepContainer stepKey={step}>
            <h3 className="text-lg font-bold text-foreground">
              Payment method
            </h3>
            <MethodGrid
              enabledMethods={enabledMethods}
              selectedMethod={selectedMethod}
              onSelect={id => setSelectedMethod(id)}
            />
            <ActionButton
              onClick={handlePaymentMethodDone}
              variant="primary"
              disabled={!selectedMethod}
            >
              Done
            </ActionButton>
          </StepContainer>
        );

      case "send_payment":
        return (
          <StepContainer stepKey={step}>
            <h3 className="text-lg font-bold text-foreground">
              Send payment details?
            </h3>
            <div className="w-full space-y-2">
              <ActionButton onClick={handleSendPaymentYes} variant="primary">
                Yes
              </ActionButton>
              <ActionButton onClick={handleSendPaymentNo} variant="secondary">
                No
              </ActionButton>
            </div>
          </StepContainer>
        );

      case "send_method":
        return (
          <StepContainer stepKey={step}>
            <h3 className="text-lg font-bold text-foreground">
              Specify Payment Link
            </h3>
            <div className="w-full space-y-4">
              <div className="flex items-center justify-between bg-secondary/50 p-3 rounded-xl">
                <span className="text-xs font-medium">Use Custom Amount?</span>
                <input
                  type="checkbox"
                  checked={useCustomAmount}
                  onChange={e => setUseCustomAmount(e.target.checked)}
                />
              </div>

              {useCustomAmount ? (
                <NumericInput
                  type="number"
                  value={customAmount}
                  onChange={e => setCustomAmount(e.target.value)}
                  placeholder="Enter amount ($)"
                  className="w-full rounded-xl border border-border bg-secondary/50 px-3 py-2.5 text-sm text-foreground"
                />
              ) : (
                <p className="text-xs text-muted-foreground">
                  Link for balance: $
                  {(appointment.price || 0) - (appointment.depositAmount || 0)}
                </p>
              )}

              <MethodGrid
                enabledMethods={enabledMethods}
                selectedMethod={selectedMethod}
                onSelect={id => setSelectedMethod(id)}
              />
              <ActionButton
                onClick={handleSendMethodDone}
                variant="primary"
                disabled={!selectedMethod}
              >
                Send & Complete
              </ActionButton>
            </div>
          </StepContainer>
        );

      case "payment_link_sent":
        return (
          <StepContainer stepKey={step}>
            <div className="w-14 h-14 rounded-full bg-[var(--color-status-success-bg)] flex items-center justify-center">
              <CheckCircle2 className="w-7 h-7 text-[var(--color-status-success-text)]" />
            </div>
            <h3 className="text-lg font-bold text-foreground">
              Payment Link Sent!
            </h3>
            <p className="text-xs text-muted-foreground">
              Procedure log was updated automatically.
            </p>
            <ActionButton onClick={onDismiss} variant="primary">
              Dismiss
            </ActionButton>
          </StepContainer>
        );

      case "manual_end":
        return (
          <StepContainer stepKey={step}>
            <h3 className="text-lg font-bold text-foreground">
              Session details
            </h3>
            <div className="w-full space-y-3">
              <div>
                <label className="block text-xs text-muted-foreground mb-1 text-left">
                  End time
                </label>
                <input
                  type="datetime-local"
                  value={manualEndTime}
                  onChange={e => setManualEndTime(e.target.value)}
                  className="w-full rounded-xl border border-border bg-secondary/50 px-3 py-2.5 text-sm text-foreground"
                />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1 text-left">
                  Amount paid ($)
                </label>
                <NumericInput
                  type="number"
                  value={manualAmount}
                  onChange={e => setManualAmount(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-xl border border-border bg-secondary/50 px-3 py-2.5 text-sm text-foreground"
                />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1 text-left">
                  Payment method
                </label>
                <MethodGrid
                  enabledMethods={enabledMethods}
                  selectedMethod={selectedMethod}
                  onSelect={id => setSelectedMethod(id)}
                />
              </div>
              <ActionButton onClick={handleManualEndDone} variant="primary">
                Complete Session
              </ActionButton>
            </div>
          </StepContainer>
        );

      case "done":
        return (
          <StepContainer stepKey={step}>
            <div className="w-14 h-14 rounded-full bg-[var(--color-status-success-bg)] flex items-center justify-center">
              <CheckCircle2 className="w-7 h-7 text-[var(--color-status-success-text)]" />
            </div>
            <h3 className="text-lg font-bold text-foreground">All done!</h3>
            <p className="text-xs text-muted-foreground">Session data saved.</p>
            <ActionButton onClick={onDismiss} variant="primary">
              Close
            </ActionButton>
          </StepContainer>
        );

      default:
        return null;
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: -20 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -20 }}
      transition={{ type: "spring", damping: 25, stiffness: 300 }}
      className="w-full rounded-[6px] bg-card border border-border shadow-lg px-4 py-3"
    >
      {renderStep()}
    </motion.div>
  );
}
