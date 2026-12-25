import { useEffect, useId, useRef, useState } from "react";
import {
  CANCELLATION_POLICY_MAX,
  CONSUMER_RIGHTS_LINE,
  DEFAULT_CANCELLATION_POLICY,
  cancellationPolicyOf,
  cleanPolicyText,
} from "@shared/cancellationPolicy";
import { trpc } from "@/lib/trpc";
import { Button, TextField } from "../controls";
import { cx } from "../cx";
import { readableError } from "../useConfirmed";
import { SavedTick, useSavedTick } from "./SavedTick";
import "./settings.css";

interface PolicyRow {
  id: number;
  policyType: string;
  content: string;
  enabled?: number | boolean | null;
}

/**
 * Settings: the cancellation policy clients read before they pay. The box holds the artist's words and
 * the panel under it is what a client sees, with the consumer law line the artist cannot change.
 *
 * Unlike the other cards it has a Save button: half a sentence must never become the policy someone
 * pays under. Going back to the standard policy asks first, since it removes the artist's words.
 */
export function PolicyCard({
  id,
  className,
}: {
  id?: string;
  className?: string;
}) {
  const titleId = useId();
  const list = trpc.policies.list.useQuery();
  const utils = trpc.useUtils();
  const save = trpc.policies.upsert.useMutation();
  const remove = trpc.policies.delete.useMutation();
  const tick = useSavedTick();
  // null while the box shows what is saved
  const [draft, setDraft] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState("");
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const rows = (list.data ?? []) as PolicyRow[];
  const row = rows.find(r => r.policyType === "cancellation") ?? null;
  const saved = cancellationPolicyOf(row);
  const text = draft ?? saved.text;
  const clean = cleanPolicyText(text);
  const over = clean.length - CANCELLATION_POLICY_MAX;
  const changed = draft !== null && clean !== saved.text;
  const busy = save.isPending || remove.isPending;
  // an empty box, or the standard words, is the standard policy: nothing of the artist's to keep
  const standard = !clean || clean === DEFAULT_CANCELLATION_POLICY;

  const send = async (work: () => Promise<unknown>) => {
    setProblem("");
    try {
      await work();
      await utils.policies.invalidate();
      if (!live.current) return;
      setDraft(null);
      setAsking(false);
      tick.show();
    } catch (error) {
      if (live.current) setProblem(readableError(error));
    }
  };
  const reset = () =>
    send(async () => {
      if (row) await remove.mutateAsync(row.id);
    });
  const keep = () =>
    standard
      ? reset()
      : send(() =>
          save.mutateAsync({
            policyType: "cancellation",
            title: "Cancellation policy",
            content: clean,
            enabled: true,
          })
        );

  return (
    <div className={cx("tf-root", className)}>
      <section
        id={id}
        className="tf-card tf-set-card tf-set-card--jump"
        aria-labelledby={titleId}
      >
        <header className="tf-set-head">
          <div>
            <h2 className="tf-h" id={titleId}>
              Cancellation policy
            </h2>
            <p className="tf-sub">Your clients read this before they pay.</p>
          </div>
          <SavedTick on={tick.on} words="Cancellation policy saved" />
        </header>
        {!list.data ? (
          list.isError ? (
            <div className="tf-set-note" role="alert">
              <span className="tf-sub">Your policy could not be loaded.</span>
              <Button small onClick={() => void list.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <p className="tf-sub" role="status">
              Loading your policy
            </p>
          )
        ) : (
          <>
            <TextField
              multiline
              rows={5}
              label="Your policy"
              value={text}
              disabled={busy}
              onChange={next => {
                setDraft(next);
                setAsking(false);
                setProblem("");
              }}
              counter={`${clean.length} of ${CANCELLATION_POLICY_MAX}`}
              tone={over > 0 ? "bad" : undefined}
              hint={
                over > 0
                  ? `Take out ${over} ${over === 1 ? "character" : "characters"} to save it.`
                  : "Leave it empty to use the standard policy."
              }
            />
            <div
              className="tf-set-policy"
              role="group"
              aria-label="What your clients see"
            >
              <div className="tf-over">What your clients see</div>
              <p className="tf-set-policy-text">
                {clean || DEFAULT_CANCELLATION_POLICY}
              </p>
              <p className="tf-set-policy-rights">{CONSUMER_RIGHTS_LINE}</p>
            </div>
            <p className="tf-sub">
              The last line is always shown and cannot be removed.
            </p>
            {problem ? (
              <p className="tf-set-warn" role="alert">
                {problem}
              </p>
            ) : null}
            {asking ? (
              <div
                className="tf-set-note"
                role="group"
                aria-label="Use the standard policy?"
              >
                <span className="tf-sub">
                  This removes your own words and uses “
                  {DEFAULT_CANCELLATION_POLICY}”
                </span>
                <Button small disabled={busy} onClick={() => setAsking(false)}>
                  Keep mine
                </Button>
                <Button
                  small
                  kind="primary"
                  disabled={busy}
                  onClick={() => void reset()}
                >
                  Use standard
                </Button>
              </div>
            ) : (
              <div className="tf-set-note">
                <Button
                  kind="primary"
                  disabled={!changed || over > 0 || busy}
                  onClick={() => void keep()}
                >
                  {save.isPending ? "Saving" : "Save policy"}
                </Button>
                {saved.custom ? (
                  <Button
                    kind="quiet"
                    disabled={busy}
                    onClick={() => setAsking(true)}
                  >
                    Use the standard policy
                  </Button>
                ) : null}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
