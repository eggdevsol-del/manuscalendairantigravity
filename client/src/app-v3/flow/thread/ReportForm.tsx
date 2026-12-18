import { useEffect, useId, useRef, useState } from "react";
import { usePractice } from "@/features/practice/PracticeContext";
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
   server takes several a day. After a reload the same note comes from the server's record of the
   caller's own reports (safety.myReports), which says only whether a report has been reviewed. */
const sent = new Map<string, { reason: ReportReason; at: number }>();
const keyOf = (t: ReportTarget) =>
  t.messageId ? `m${t.messageId}` : `c${t.conversationId}`;
/** Forget remembered reports (tests). */
export function resetSentReports() {
  sent.clear();
}

/** One of the signed-in person's own reports, as safety.myReports gives it. */
export interface MyReport {
  id: number;
  conversationId: number | null;
  messageId: number | null;
  reason: ReportReason;
  createdAt: string | null;
  reviewed: boolean;
}

/**
 * The caller's own reports in one conversation, newest first. Practice has no server, so it asks
 * nothing and has none. A failed read is no reports: the note is a courtesy, never a gate.
 */
export function useMyReports(
  conversationId: number | undefined,
  enabled = true
): MyReport[] {
  return useMyReportsAnswer(conversationId, enabled).reports;
}

/**
 * The same, and whether the answer is in: `settled` is true once the read has finished (or
 * failed), and at once when nothing is asked (practice, or no conversation yet).
 */
function useMyReportsAnswer(
  conversationId: number | undefined,
  enabled = true
): { reports: MyReport[]; settled: boolean } {
  const practice = usePractice();
  const asks = enabled && !practice && !!conversationId && conversationId > 0;
  const query = trpc.safety.myReports.useQuery(
    { conversationId: conversationId ?? 0 },
    { enabled: asks, staleTime: 60_000, retry: false }
  );
  return {
    reports: (!practice && query.data) || [],
    settled: !asks || query.isSuccess || query.isError,
  };
}

/** The newest report of the caller's on this target: the message, or the whole conversation. */
export function reportedEarlier(
  reports: MyReport[],
  target: ReportTarget
): MyReport | null {
  return (
    reports.find(r =>
      target.messageId ? r.messageId === target.messageId : r.messageId == null
    ) || null
  );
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
  const [remembered] = useState(() => sent.get(keyOf(target)) || null);
  // After a reload, the server's record of the caller's own reports says the same. It is also
  // read once per opening, the first time the answer is in, so a refetch never adds or moves the
  // note while the form is open. An answer already in when the form opens goes above the
  // reasons; one that comes in later goes below the buttons, so nothing the person may be
  // tapping moves. Once a report is sent in this opening the server's answer is no longer read,
  // so "Report something else" shows the same form as before.
  const answer = useMyReportsAnswer(target.conversationId);
  const [stored, setStored] = useState<{
    report: MyReport | null;
    late: boolean;
  } | null>(() =>
    answer.settled
      ? { report: reportedEarlier(answer.reports, target), late: false }
      : null
  );
  const sentHere = useRef(false);
  const found = reportedEarlier(answer.reports, target);
  useEffect(() => {
    if (stored || !answer.settled || sentHere.current) return;
    setStored({ report: found, late: true });
  }, [stored, answer.settled, found]);
  const fromServer = remembered ? null : stored?.report;
  const earlier =
    remembered ?? (fromServer ? { reason: fromServer.reason } : null);
  const earlierLate = !remembered && !!stored?.late;
  const thanks = useRef<HTMLDivElement>(null);
  const utils = trpc.useUtils();
  const report = trpc.safety.report.useMutation({
    onSuccess: () => {
      const entry = { reason: reason!, at: Date.now() };
      sent.set(keyOf(target), entry);
      sentHere.current = true;
      setDone(entry);
      void utils.safety.myReports.invalidate();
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

  const earlierNote = earlier ? (
    <p className="tf-thr-fine" role="note">
      You reported {target.messageId ? subject : "this conversation"} earlier (
      {REPORT_REASON_LABELS[earlier.reason].toLowerCase()}). If something new
      has happened, you can report it again here.
    </p>
  ) : null;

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
      {earlier && !earlierLate ? earlierNote : null}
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
      {earlier && earlierLate ? earlierNote : null}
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
