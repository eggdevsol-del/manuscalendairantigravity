import { useEffect, useId, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import {
  REPORT_DETAILS_MAX,
  REPORT_REASONS,
  REPORT_REASON_LABELS,
  REPORT_THANKS,
  type ReportReason,
} from "@shared/safety";
import { Button, Chips, StatusLine } from "../controls";
import { FlowSheet } from "../Sheet";

export type ReportTarget = { conversationId?: number; messageId?: number };

/* A report sent from a conversation is remembered while the app is open, so the form can say so
   when it is opened again. It never stops a new report: each opening starts a new one, as the
   server takes several a day. The server keeps no record the reporter can read back. */
const sent = new Map<string, { reason: ReportReason; at: number }>();
const keyOf = (t: ReportTarget) =>
  t.messageId ? `m${t.messageId}` : `c${t.conversationId}`;
/** Forget remembered reports (tests). */
export function resetSentReports() {
  sent.clear();
}

/**
 * Report a conversation or one message, with the reasons the Terms promise (shared/safety). The
 * reported person is not told who reported them. The server works out who is reported from the
 * conversation, never from what the app sends.
 */
export function ReportForm({
  target,
  subject,
  onCancel,
  onDone,
  autoFocus,
}: {
  target: ReportTarget;
  /** Who or what is reported, as the reader knows it: "Mia" or "this message". */
  subject: string;
  onCancel?: () => void;
  onDone?: () => void;
  autoFocus?: boolean;
}) {
  const id = useId();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState("");
  const [done, setDone] = useState<{ reason: ReportReason; at: number } | null>(
    null
  );
  // read once per opening: a report sent earlier is mentioned above a fresh form
  const [earlier] = useState(() => sent.get(keyOf(target)) || null);
  const thanks = useRef<HTMLDivElement>(null);
  const report = trpc.safety.report.useMutation({
    onSuccess: () => {
      const entry = { reason: reason!, at: Date.now() };
      sent.set(keyOf(target), entry);
      setDone(entry);
    },
  });
  useEffect(() => {
    if (done) thanks.current?.focus();
  }, [done]);
  const again = () => {
    report.reset();
    setReason(null);
    setDetails("");
    setDone(null);
  };

  if (done)
    return (
      <div
        className="tf-thr-report-done"
        ref={thanks}
        tabIndex={-1}
        role="status"
      >
        <h3 className="tf-thr-info-h">Report sent</h3>
        <StatusLine tone="paid">{REPORT_THANKS}</StatusLine>
        <p className="tf-sub">
          Reason: {REPORT_REASON_LABELS[done.reason].toLowerCase()}. We remove
          content and accounts that break our terms. They are not told who
          reported them.
        </p>
        <div className="tf-thr-card-actions">
          {onDone ? (
            <Button small onClick={onDone}>
              Done
            </Button>
          ) : null}
          <Button small kind="quiet" onClick={again}>
            Report something else
          </Button>
        </div>
      </div>
    );

  return (
    <form
      className="tf-thr-report"
      aria-labelledby={`${id}-h`}
      onSubmit={e => {
        e.preventDefault();
        if (!reason || report.isPending) return;
        report.mutate({
          ...target,
          reason,
          details: details.trim() || undefined,
        });
      }}
    >
      <div>
        <h3 className="tf-thr-info-h" id={`${id}-h`}>
          Report {subject}
        </h3>
        <p className="tf-sub">
          Pick the closest reason. They are not told who reported them.
        </p>
      </div>
      {earlier ? (
        <p className="tf-thr-fine" role="note">
          You reported {subject} earlier (
          {REPORT_REASON_LABELS[earlier.reason].toLowerCase()}). If something
          new has happened, you can report it again here.
        </p>
      ) : null}
      <Chips
        options={REPORT_REASONS.map(value => ({
          value,
          label: REPORT_REASON_LABELS[value],
        }))}
        value={reason}
        onChange={v => setReason(v)}
        label="What is wrong?"
      />
      <label className="tf-thr-field-label" htmlFor={`${id}-details`}>
        Details (optional)
      </label>
      <textarea
        id={`${id}-details`}
        className="tf-input tf-textarea"
        value={details}
        maxLength={REPORT_DETAILS_MAX}
        rows={3}
        autoFocus={autoFocus}
        placeholder="Anything that helps us understand what happened"
        onChange={e => setDetails(e.target.value)}
      />
      <p className="tf-thr-fine">
        If someone is in immediate danger, call emergency services.
      </p>
      {report.error ? (
        <p className="tf-thr-fine tf-thr-bad" role="alert">
          {report.error.message ||
            "We couldn’t send your report. Please try again."}
        </p>
      ) : null}
      <div className="tf-thr-card-actions tf-thr-card-actions--fill">
        {onCancel ? (
          <Button kind="quiet" onClick={onCancel} disabled={report.isPending}>
            Not now
          </Button>
        ) : null}
        <Button
          kind="primary"
          type="submit"
          disabled={!reason || report.isPending}
        >
          {report.isPending ? "Sending…" : "Send report"}
        </Button>
      </div>
    </form>
  );
}

export interface ReportChoice {
  messageId: number;
  /** A few words of the message, or "Photo". */
  text: string;
}

/**
 * Report from the stream, in a sheet of its own. A run of several messages asks which one first,
 * so each message can still be reported on its own.
 */
export function ReportSheet({
  conversationId,
  choices,
  onClose,
}: {
  conversationId: number;
  /** The messages of the run, oldest first. Null while the sheet is closed. */
  choices: ReportChoice[] | null;
  onClose: () => void;
}) {
  const [shown, setShown] = useState<ReportChoice[] | null>(choices);
  const [picked, setPicked] = useState<number | null>(null);
  // counts openings, so each one starts a new report
  const [opening, setOpening] = useState(0);
  useEffect(() => {
    if (!choices) return;
    setShown(choices);
    setPicked(choices.length === 1 ? choices[0].messageId : null);
    setOpening(n => n + 1);
  }, [choices]);
  return (
    <FlowSheet open={!!choices} onClose={() => onClose()} title="Report">
      {shown && shown.length > 1 ? (
        <div className="tf-thr-report-pick">
          <h3 className="tf-thr-info-h">Which message?</h3>
          <Chips
            label="Which message?"
            options={shown.map(c => ({ value: c.messageId, label: c.text }))}
            value={picked}
            onChange={v => setPicked(v)}
          />
        </div>
      ) : null}
      {shown && picked ? (
        <ReportForm
          key={`${opening}-${picked}`}
          target={{ conversationId, messageId: picked }}
          subject="this message"
          onCancel={onClose}
          onDone={onClose}
        />
      ) : shown ? (
        <p className="tf-sub">Choose the message to report.</p>
      ) : null}
    </FlowSheet>
  );
}
