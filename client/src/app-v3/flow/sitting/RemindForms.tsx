import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button, StatusLine } from "../controls";
import { cx } from "../cx";
import { toast } from "../Toast";
import { readableError } from "../useConfirmed";
import "./remind.css";

type Said = { tone: "paid" | "waiting" | "attention"; text: string };

/** A refusal the server explains calmly: already reminded today, or nothing left to sign. */
const calmCodes = new Set(["TOO_MANY_REQUESTS", "CONFLICT", "BAD_REQUEST"]);
const codeOf = (error: unknown) =>
  (error as { data?: { code?: string } } | null)?.data?.code;

/** What the button says once the server has answered. Exported for tests. */
export function remindAnswer(error: unknown | null): Said {
  if (!error) return { tone: "paid", text: "Reminder sent" };
  const code = codeOf(error);
  if (code && calmCodes.has(code)) {
    // the server's own calm words; "at 9:00 am" would read as a stack line to readableError
    const message = String(
      (error as { message?: unknown }).message ?? ""
    ).trim();
    return {
      tone: "waiting",
      text:
        message && message.length <= 140 && !/[{}<>]/.test(message)
          ? message
          : readableError(error),
    };
  }
  return { tone: "attention", text: readableError(error) };
}

export interface RemindFormsProps {
  appointmentId: number;
  /** The client's first name, for the button's spoken label. */
  first: string;
  /** Where the answer goes: a line under the button, or a toast where there is no room. */
  say?: "inline" | "toast";
  small?: boolean;
  className?: string;
  /** After a reminder, or a refusal that means the forms changed (all signed): read them again. */
  onChanged?: () => void;
}

/**
 * "Remind them": asks the client to sign the sitting's forms (forms.remind). The server writes a line
 * in the conversation and sends a notification, and refuses a second reminder within 20 hours with
 * the time of the first; that refusal is shown as said, not as a failure.
 */
export function RemindForms(props: RemindFormsProps) {
  // a host that cannot reach the forms API (a test double without it) draws nothing
  const api = (trpc as { forms?: { remind?: unknown } }).forms?.remind;
  return api ? <RemindFormsButton {...props} /> : null;
}

function RemindFormsButton({
  appointmentId,
  first,
  say = "inline",
  small,
  className,
  onChanged,
}: RemindFormsProps) {
  const remind = trpc.forms.remind.useMutation();
  const [said, setSaid] = useState<Said | null>(null);
  const sent = said?.tone === "paid";
  const answer = (next: Said) => {
    if (say === "toast") toast(next.text, { tone: next.tone, ms: 5000 });
    setSaid(next);
  };
  const send = () => {
    if (remind.isPending || sent) return;
    setSaid(null);
    remind.mutate(
      { appointmentId },
      {
        onSuccess: () => {
          answer(remindAnswer(null));
          onChanged?.();
        },
        onError: error => {
          answer(remindAnswer(error));
          if (codeOf(error) === "CONFLICT") onChanged?.();
        },
      }
    );
  };
  return (
    <div className={cx("tf-remind", className)}>
      <Button
        small={small}
        icon={sent ? "check" : "sign"}
        disabled={remind.isPending || sent}
        onClick={send}
        aria-label={
          sent
            ? `Reminder sent to ${first}`
            : `Remind ${first} to sign the forms`
        }
      >
        {sent ? "Reminded" : remind.isPending ? "Sending" : "Remind them"}
      </Button>
      {say === "inline" && said ? (
        <p
          className="tf-cap tf-remind-said"
          role={said.tone === "attention" ? "alert" : "status"}
        >
          <StatusLine tone={said.tone}>{said.text}</StatusLine>
        </p>
      ) : null}
    </div>
  );
}
