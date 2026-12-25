import { RESCHEDULE_HOLD_HOURS } from "../../../../shared/reschedule";
import { DetailsSheet } from "../components/DetailsSheet";
import { useState, useEffect, useRef } from "react";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { trpc } from "@/lib/trpc";
import { SheetShell } from "@/components/ui/overlays/sheet-shell";
import { instant, money } from "@/features/workspace/bookingPresentation";
import { Action, Panel } from "../design/primitives";
import {
  OutsideHoursConfirm,
  useOutsideHours,
} from "../components/OutsideHoursConfirm";
import { outsideHoursKey } from "@shared/businessHours";
import { linkSentWords, reachOf } from "@shared/paymentLinkReach";
import {
  availableSessionActions,
  type SessionActionMode,
} from "../flow/sitting/sessionRules";
import { toast } from "../flow/Toast";
interface Session {
  id: number;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  status: string;
  remainingCents: number;
  clientName?: string | null;
  sessionPlanId?: number | null;
  pendingRequest?: {
    id: number;
    amountCents: number;
    expiresAt: string | null;
  } | null;
}
export {
  availableSessionActions,
  type SessionActionMode,
} from "../flow/sitting/sessionRules";
export function SessionActions({
  session: s,
  onChange,
  initialMode,
  onClose,
}: {
  session: Session;
  onChange: () => void;
  initialMode?: SessionActionMode;
  onClose?: () => void;
}) {
  const [mode, setMode] = useState<
    "finish" | "reschedule" | "cancel" | "no-show" | null
  >(null);
  const [date, setDate] = useState(""),
    [time, setTime] = useState("");
  const dateInput = useRef<HTMLInputElement>(null);
  const timeInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const update = trpc.appointments.update.useMutation();
  const [allowOutsideOfferDates, setAllowOutsideOfferDates] = useState(false);
  const [rescheduleTerms, setRescheduleTerms] = useState<any>(null);
  const reschedule = trpc.appointments.reschedule.useMutation();
  const cancel = trpc.appointments.cancelSession.useMutation();
  const cancelAll = trpc.appointments.cancelProjectSessions.useMutation();
  const request = trpc.dashboard.requestPayment.useMutation();
  const [all, setAll] = useState(false);
  const settings = trpc.artistSettings.get.useQuery(undefined, {
    enabled: mode === "reschedule",
  });
  const length = +instant(s.endsAt) - +instant(s.startsAt);
  const chosen = fromZonedTime(`${date}T${time}`, s.timeZone);
  const hours = useOutsideHours(
    mode === "reschedule" &&
      Number.isFinite(+chosen) &&
      +chosen !== +instant(s.startsAt)
      ? [{ start: chosen, end: new Date(+chosen + length) }]
      : [],
    settings.data?.workSchedule,
    s.timeZone
  );
  const [hoursAttention, setHoursAttention] = useState(0);
  const actions = availableSessionActions(s);
  const canFinish = s.status === "completed" || actions.includes("no-show");
  const open = (next: typeof mode) => {
    setError("");
    hours.reset();
    setAll(false);
    setDate(formatInTimeZone(instant(s.startsAt), s.timeZone, "yyyy-MM-dd"));
    setTime(formatInTimeZone(instant(s.startsAt), s.timeZone, "HH:mm"));
    setAllowOutsideOfferDates(false);
    setRescheduleTerms(null);
    setMode(next);
  };
  useEffect(() => {
    if (initialMode) open(initialMode);
  }, [initialMode, s.id]);
  async function save() {
    if (busy) return;
    if ((mode === "finish" || mode === "no-show") && !canFinish) {
      setError("This action is available once the confirmed session starts.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (mode === "reschedule") {
        // Read the edited native controls before a render can restore stale state.
        const start = fromZonedTime(
          `${dateInput.current?.value ?? date}T${timeInput.current?.value ?? time}`,
          s.timeZone
        );
        if (!Number.isFinite(+start) || start <= new Date())
          throw new Error("Choose a valid future time.");
        if (+start === +instant(s.startsAt))
          throw new Error("Choose a different date or time to reschedule.");
        const end = new Date(+start + length);
        if (hours.pending.some(i => i.key === outsideHoursKey(start, end))) {
          setHoursAttention(n => n + 1);
          throw new Error(
            "Confirm this sitting outside your business hours, or change the time."
          );
        }
        const result = await reschedule.mutateAsync({
          appointmentId: s.id,
          newStartTime: start.toISOString(),
          newEndTime: end.toISOString(),
          allowOutsideOfferDates,
          requestApproval: !!rescheduleTerms,
          confirmedOutsideHours: hours.confirmed,
        });
        if (result.requiresApproval && "terms" in result) {
          setRescheduleTerms(result.terms);
          return;
        }
      } else if (mode === "cancel") {
        if (all && s.sessionPlanId)
          await cancelAll.mutateAsync({
            sessionPlanId: s.sessionPlanId,
            fromAppointmentId: s.id,
          });
        else await cancel.mutateAsync({ appointmentId: s.id });
      } else if (mode === "no-show")
        await update.mutateAsync({ id: s.id, status: "no-show" });
      else if (mode === "finish") {
        if (s.remainingCents > 0) {
          const result = await request.mutateAsync({
            appointmentId: s.id,
            amountCents: s.remainingCents,
            completeSession: true,
          });
          // the sitting is finished, but the last link could not be closed yet, so none was sent
          const words = (result as { linkRefusal?: unknown } | null)
            ?.linkRefusal;
          if (typeof words === "string" && words)
            toast(`Sitting finished. No new link was sent. ${words}`, {
              tone: "attention",
              ms: 8000,
            });
          else if (reachOf(result)) {
            const first = s.clientName?.trim().split(/\s+/)[0] || "your client";
            toast(`Sitting finished. ${linkSentWords(first, reachOf(result))}`);
          }
        } else
          await update.mutateAsync({
            id: s.id,
            status: "completed",
            actualEndTime: new Date().toISOString(),
          });
      }
      setMode(null);
      onChange();
      onClose?.();
    } catch (e) {
      // Hours changed since this sheet loaded them: ask for the same confirmation.
      if (mode === "reschedule" && hours.refuse(e))
        setHoursAttention(n => n + 1);
      else
        setError(
          e instanceof Error
            ? e.message
            : "Couldn’t save this change. Try again."
        );
    } finally {
      setBusy(false);
    }
  }
  if (
    ["cancelled", "no-show"].includes(s.status) ||
    (s.status === "completed" && s.remainingCents <= 0)
  )
    return null;
  return (
    <>
      {!initialMode && (
        <>
          {s.pendingRequest && (
            <Panel>
              <strong>Payment request already sent</strong>
              <p>
                {money(s.pendingRequest.amountCents)} ·{" "}
                {!s.pendingRequest.expiresAt ||
                instant(s.pendingRequest.expiresAt) > new Date()
                  ? "Awaiting payment"
                  : "Link expired — review the existing request before sending another."}
              </p>
            </Panel>
          )}
          {canFinish && (s.status !== "completed" || !s.pendingRequest) && (
            <Action
              onClick={() => open("finish")}
              data-tour-description={
                s.remainingCents > 0
                  ? "Review the outstanding balance before sending a payment request. Opening this review does not collect payment or complete the session."
                  : "Review this fully paid session before marking it complete and recording its finish time."
              }
            >
              {s.status === "completed"
                ? "Request remaining balance"
                : "Finish session"}
            </Action>
          )}
          {s.status !== "completed" && (
            <>
              <Action
                tone="quiet"
                onClick={() => open("reschedule")}
                data-tour-description="Choose a replacement date and time. Saving moves this session while preserving its duration and existing payments."
              >
                Reschedule
              </Action>
              <DetailsSheet title={<> More session options </>}>
                {canFinish && (
                  <Action
                    tone="quiet"
                    onClick={() => open("no-show")}
                    data-tour-description="Open the no-show confirmation only if the client did not attend. Reviewing it does not yet change the appointment status."
                  >
                    Mark no-show
                  </Action>
                )}
                <Action tone="danger" onClick={() => open("cancel")}>
                  Cancel session
                </Action>
              </DetailsSheet>
            </>
          )}
        </>
      )}
      <SheetShell
        isOpen={!!mode}
        onClose={() => {
          if (!busy) {
            setMode(null);
            onClose?.();
          }
        }}
        title={
          mode === "reschedule"
            ? "Reschedule session"
            : mode === "cancel"
              ? "Cancel session"
              : mode === "no-show"
                ? "Mark no-show"
                : "Finish session"
        }
      >
        <div className="v3-stack">
          {mode === "reschedule" ? (
            <div className="v3-form">
              <label>
                New date
                <input
                  ref={dateInput}
                  type="date"
                  value={date}
                  onInput={e => {
                    setDate(e.currentTarget.value);
                    setRescheduleTerms(null);
                  }}
                  onChange={e => {
                    setDate(e.target.value);
                    setRescheduleTerms(null);
                  }}
                />
              </label>
              <label>
                New time
                <input
                  ref={timeInput}
                  type="time"
                  value={time}
                  onInput={e => {
                    setTime(e.currentTarget.value);
                    setRescheduleTerms(null);
                  }}
                  onChange={e => {
                    setTime(e.target.value);
                    setRescheduleTerms(null);
                  }}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={allowOutsideOfferDates}
                  onChange={e => {
                    setAllowOutsideOfferDates(e.target.checked);
                    setRescheduleTerms(null);
                  }}
                />
                Keep the confirmed promotion if moving outside its eligible
                dates
              </label>
              {rescheduleTerms && (
                <Panel>
                  <h3>Client approval required</h3>
                  <p>
                    Removing this sitting’s promotion changes its price from{" "}
                    {money(rescheduleTerms.oldEstimateCents)} to{" "}
                    {money(rescheduleTerms.estimateCents)}.
                  </p>
                  <p>
                    Already paid: {money(rescheduleTerms.paidCents)} · Revised
                    balance: {money(rescheduleTerms.remainingCents)}
                  </p>
                  <p>
                    The original sitting stays booked. The new time is held for
                    up to {RESCHEDULE_HOLD_HOURS} hours while the client reviews
                    the terms. No charge is made.
                  </p>
                </Panel>
              )}
              <OutsideHoursConfirm
                issues={hours.issues}
                confirmed={hours.confirmed}
                onToggle={key => {
                  setError("");
                  hours.toggle(key);
                }}
                onChangeTime={() => dateInput.current?.focus()}
                attention={hoursAttention}
              />
              <small>
                {s.timeZone.replaceAll("_", " ")}. The session duration and
                existing payments stay the same.
              </small>
            </div>
          ) : mode === "finish" ? (
            <Panel>
              <h2>
                {s.remainingCents > 0
                  ? `${money(s.remainingCents)} remaining`
                  : "Paid in full"}
              </h2>
              <p>
                {s.remainingCents > 0
                  ? "Mark this sitting complete and request the remaining balance. Payment will update automatically when your client pays."
                  : "Mark the session complete and record its finish time."}
              </p>
            </Panel>
          ) : (
            <>
              <p>
                {mode === "cancel"
                  ? "Cancel this session? Payment records remain available. Cancellation does not automatically issue a refund."
                  : "Record that the client did not attend this session? Any deposit is kept, payment links close and the rest of the time opens again. Your client is not sent a message."}
              </p>
              {mode === "cancel" && s.sessionPlanId && (
                <label className="v3-inline">
                  <input
                    type="checkbox"
                    data-tour-description="When selected, confirmation cancels all remaining sessions in this plan. Leave it unchecked to cancel only this session. Payment records are retained; refunds are separate."
                    checked={all}
                    onChange={e => setAll(e.target.checked)}
                  />
                  Cancel all remaining sessions in this plan
                </label>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <Action
            tone={
              mode === "cancel" || mode === "no-show" ? "danger" : "primary"
            }
            disabled={busy}
            onClick={save}
            data-tour-description={
              mode === "reschedule"
                ? "Save the new date and time for this session. The app checks the future time and availability; duration and existing payments stay the same."
                : mode === "cancel"
                  ? all
                    ? "Cancel all remaining sessions in this plan. This preserves payment records and does not automatically issue a refund."
                    : "Cancel only this session. This preserves payment records and does not automatically issue a refund."
                  : mode === "no-show"
                    ? "Record that the client did not attend this session. Only once it has started; the deposit is kept and your client is not messaged."
                    : s.remainingCents > 0
                      ? "Mark the sitting complete and send the client a payment request for its remaining balance."
                      : "Mark this fully paid session complete and record the current finish time."
            }
          >
            {busy
              ? "Saving…"
              : mode === "finish" && s.remainingCents > 0
                ? "Finish & request payment"
                : mode === "reschedule"
                  ? rescheduleTerms
                    ? "Send for client approval"
                    : "Review new time"
                  : mode === "cancel"
                    ? "Confirm cancellation"
                    : mode === "no-show"
                      ? "Confirm no-show"
                      : "Complete session"}
          </Action>
          <Action
            tone="quiet"
            disabled={busy}
            onClick={() => {
              setMode(null);
              onClose?.();
            }}
          >
            Go back
          </Action>
        </div>
      </SheetShell>
    </>
  );
}
