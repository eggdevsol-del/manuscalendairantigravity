import { useRef, useState } from "react";
import { linkSentWords, reachOf } from "@shared/paymentLinkReach";
import { trpc } from "@/lib/trpc";
import { Button } from "../controls";
import { Icon } from "../icons";
import { readableError, useConfirmed } from "../useConfirmed";
import { SEND_AGAIN_NOTE, SEND_LIMIT, type Tracker } from "./requestTracker";

/**
 * "Link sent 2 h ago" / "Seen yesterday" / "Paid" / "Lapsed" for the artist, from requestTracker.
 * Renders nothing without a tracker (a client's view never has one).
 */
export function LinkTracker({
  tracker,
  className,
}: {
  tracker: Tracker | null;
  className?: string;
}) {
  if (!tracker) return null;
  return (
    <p
      className={`${className ?? "tf-thr-fine"} tf-track`}
      data-state={tracker.state}
    >
      <Icon
        name={
          tracker.state === "paid"
            ? "check"
            : tracker.state === "seen"
              ? "eye"
              : "link"
        }
        size={16}
      />{" "}
      {tracker.label}
    </p>
  );
}

/**
 * Send again on a live payment link (dashboard.resendPaymentRequest). The server signs a new link,
 * closes any checkout opened on the old one and tells the client once; the old link stops
 * working, which the line under the button says. Held for Undo like every sending action, so
 * nothing reaches the client until the hold ends. Refusals (sent within the hour, five sends, paid
 * meanwhile, balance changed) are shown in the server's words.
 *
 * Each send carries the count the screen saw when it was tapped. After a failed send the next tap
 * carries that same count, so if the failed one went through and only its answer was lost, the
 * server hands that send back as done instead of refusing it as too soon.
 */
export function SendAgain(props: {
  tracker: Tracker | null;
  /** The client's first name, for the Undo pill and the label. */
  first: string;
  label?: string;
  onSent?: () => void;
  noteClassName?: string;
}) {
  // only a live link the artist sent can go again; no hooks run otherwise
  if (!props.tracker?.canSendAgain) return null;
  return <SendAgainButton {...props} tracker={props.tracker} />;
}

function SendAgainButton({
  tracker,
  first,
  label = "Send again",
  onSent,
  noteClassName,
}: {
  tracker: Tracker;
  first: string;
  label?: string;
  onSent?: () => void;
  noteClassName?: string;
}) {
  const utils = trpc.useUtils();
  const resend = trpc.dashboard.resendPaymentRequest.useMutation();
  const [refusal, setRefusal] = useState<string | null>(null);
  // the count a failed send was tapped with, until a send goes through
  const tried = useRef<{ requestId: number; sendCount: number | null } | null>(
    null
  );
  const again = useConfirmed<{ requestId: number; sendCount: number | null }>({
    run: v =>
      resend.mutateAsync(
        v.sendCount
          ? { requestId: v.requestId, sendCount: v.sendCount }
          : { requestId: v.requestId }
      ),
    optimistic: () => {
      setRefusal(null);
    },
    text: `Sending ${first} a fresh link`,
    doneText: (_v, result) => linkSentWords(first, reachOf(result), true),
    undoneText: "Nothing was sent",
    onError: (error, v) => {
      tried.current = v;
      setRefusal(readableError(error));
      void utils.projects.summary.invalidate();
    },
    onDone: () => {
      tried.current = null;
      void utils.projects.summary.invalidate();
      onSent?.();
    },
  });
  const note = noteClassName ?? "tf-thr-fine";
  if ((tracker.sendCount ?? 0) >= SEND_LIMIT)
    return (
      <p className={note}>
        This link has been sent {SEND_LIMIT} times. Message {first} instead.
      </p>
    );
  return (
    <>
      <Button
        small
        icon="link"
        disabled={again.pending}
        aria-label={`${label}: send ${first} a fresh payment link`}
        onClick={() =>
          again.confirm({
            requestId: tracker.requestId,
            sendCount:
              tried.current?.requestId === tracker.requestId
                ? tried.current.sendCount
                : tracker.sendCount,
          })
        }
      >
        {label}
      </Button>
      <p className={note}>{SEND_AGAIN_NOTE}</p>
      {refusal ? (
        <p className={note} role="status">
          {refusal}
        </p>
      ) : null}
    </>
  );
}
