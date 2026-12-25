import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { calculateTransactionFees, type PaymentTier } from "@shared/fees";
import { noShowKept, noShowLine } from "@shared/noShowWords";
import { trpc } from "@/lib/trpc";
import { getAssetUrl } from "@/lib/assets";
import { Button, Card, Chips, Toggle } from "../controls";
import { cx } from "../cx";
import { Icon } from "../icons";
import { formatAud, formatAudShort } from "../money";
import { AvatarOrb } from "../Ring";
import { FlowSheet, SheetFoot } from "../Sheet";
import { SlideBar, type SlideBarHandle } from "../SlideBar";
import * as scheduling from "../scheduling";
import { readableError, useConfirmed } from "../useConfirmed";
import { sittingActions } from "./sessionRules";
import {
  depositPayment,
  fillHref,
  firstOf,
  laterSittings,
  whatLine,
  whenLine,
  type SittingView,
} from "./sittingData";
import type { SittingData } from "./useSitting";

export type MoreMode = "noshow" | "cancel" | "refund" | "cancelrefund";

/** The refusal the server gives a deposit that paid for sittings still going ahead. */
export const bundledWords = (count: number) =>
  `This deposit covers ${count} sittings. Cancel the rest too, or refund in Payments.`;

/**
 * Whether Cancel and refund can refund this deposit with this sitting alone: the deposit paid for this
 * sitting only, or every other sitting it paid for is already cancelled. Null when it can; else the
 * number of sittings it covers, for the refusal. Sittings the summary does not list count as going ahead.
 */
export function bundledCount(
  sittingId: number,
  deposit: { sittingIds?: readonly number[] } | null | undefined,
  sessions: readonly { id: number; status: string }[] | undefined,
  previewCount?: number | null
): number | null {
  const ids = [...new Set(deposit?.sittingIds ?? [sittingId])];
  const covered = Math.max(ids.length, previewCount ?? 0);
  if (covered <= 1) return null;
  const others = ids.filter(id => id !== sittingId);
  if (ids.length < covered) return covered;
  const open = others.some(
    id => sessions?.find(x => x.id === id)?.status !== "cancelled"
  );
  return open ? covered : null;
}

/** Why the artist cancelled: kept in the sitting's history for the artist, never sent to the client. */
export const CANCEL_REASONS = [
  "Client asked",
  "I’m unwell",
  "Diary clash",
  "Design not ready",
] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

export interface MoreSheetProps {
  open: boolean;
  /** The choice to start on, when the screen that opened it asked for one (No-show on the Now card). */
  mode?: MoreMode;
  data: SittingData;
  onClose: () => void;
  /** "Move it instead". */
  onMove: () => void;
  /** "Fill this time" after a cancel, on the opener's own screen. Without it, a link to the calendar. */
  onFill?: () => void;
}

/*
 * Ledger payments whose refund is on its way or was accepted in this visit. The slide never fires
 * twice, and this stops a second send after the sheet is closed and opened again before the payment
 * history catches up. The server's idempotency key and expectedAmountCents check are what make any
 * second send harmless; this keeps the artist from seeing a refusal for it.
 */
const refundsSent = new Set<number>();
/** For tests: forget the refunds sent. */
export function resetRefundGuard(): void {
  refundsSent.clear();
}

/**
 * What the artist keeps of money already paid: all of it, less the plan fee the payment records say was
 * taken. Cash, bank and imported money had none. Without that figure (an older server's answer), the fee
 * of their plan on the whole amount.
 */
export function keptCents(
  paidCents: number,
  planFeeCents: number | undefined,
  tier: PaymentTier
): number {
  if (paidCents <= 0) return 0;
  return planFeeCents === undefined
    ? calculateTransactionFees(paidCents, tier).artistPayoutCents
    : Math.min(paidCents, Math.max(0, paidCents - planFeeCents));
}

/**
 * What Tell sends, in the server's own words (shared/noShowWords): "deposit kept" only when no more
 * than the deposit was paid. Without the deposit figure (a sitting read only from its project), it
 * says what the line covers rather than guess.
 */
export function noShowCaption(paidCents: number, depositCents?: number) {
  if (paidCents > 0 && depositCents === undefined)
    return "Sends “Marked as a no-show” in your thread, saying what you keep, with a notification.";
  const line = noShowLine(noShowKept(paidCents, depositCents ?? 0));
  return `Sends “${line.replace(/\.$/, "")}” in your thread, with a notification.`;
}

/** The part of the refund preview Cancel and refund reads: this sitting's share of the deposit. */
type SharePreview = {
  amountCents: number;
  shareCents?: number | null;
  share?: {
    shareCents: number;
    baseCents: number;
    payoutReductionCents: number;
    wholeCharge: boolean;
  } | null;
};

/**
 * What Cancel and refund sends for this sitting: its share of the deposit when the server worked one out
 * (a deposit paid for several sittings refunds only this sitting's part), else the whole refundable
 * amount, as an older answer without shares had it. Null while there is no preview.
 */
export function cancelRefundCents(
  pv: SharePreview | null | undefined
): number | null {
  if (!pv) return null;
  if ("share" in pv) return pv.share?.shareCents ?? 0;
  return pv.amountCents;
}

/** Cancel, no-show and refund for one sitting. */
export function MoreSheet({
  open,
  mode,
  data,
  onClose,
  onMove,
  onFill,
}: MoreSheetProps) {
  const v = data.view;
  const live =
    v && (v.home.status === "confirmed" || v.home.status === "pending");
  // the title is the one it opened with: once a no-show or cancel goes through the sitting is no
  // longer live, and the sheet saying what happened must not rename itself "Refund"
  const opened = useRef<string | null>(null);
  const titleNow = live ? "Cancel or change" : "Refund";
  if (!open) opened.current = null;
  else if (opened.current == null && v) opened.current = titleNow;
  return (
    <FlowSheet
      open={open && !!v}
      onClose={onClose}
      title={opened.current ?? titleNow}
      className="tf-sheet--sit-more"
    >
      {open && v ? (
        <MoreBody
          v={v}
          data={data}
          initial={mode}
          onClose={onClose}
          onMove={onMove}
          onFill={onFill}
        />
      ) : null}
    </FlowSheet>
  );
}

type Done =
  | {
      kind: "cancel";
      count: number;
      keptCents: number;
      afterFees: string;
      freed: boolean;
    }
  | { kind: "noshow"; keptCents: number; afterFees: string; told: boolean }
  | {
      kind: "refund";
      success: boolean;
      status: string | null;
      amountCents: number;
      currency: string;
      /** The client was sent a message about it. */
      told: boolean;
    }
  | {
      kind: "cancelrefund";
      status: string | null;
      amountCents: number;
      currency: string;
      freed: boolean;
    };

interface Held {
  kind: "cancel" | "noshow";
  ids: number[];
  reason?: CancelReason | null;
  /** No-show: send the client a line in the thread and a push. */
  tell?: boolean;
}

/** A refusal the server gave on purpose: nothing was sent, so nothing is left to finish. */
const REFUSED = ["CONFLICT", "BAD_REQUEST", "FORBIDDEN", "NOT_FOUND"];
function refused(error: unknown) {
  const code = (error as { data?: { code?: unknown } } | null)?.data?.code;
  return typeof code === "string" && REFUSED.includes(code);
}

/** Where Stripe has the refund, in words: never Stripe's own status name. */
function refundWords(status: string | null, money: string) {
  return status === "succeeded"
    ? `${money} refunded`
    : `The refund of ${money} is on its way at Stripe`;
}

function amountWords(cents: number, currency: string) {
  return currency.toLowerCase() === "aud"
    ? formatAud(cents)
    : `${formatAud(cents).replace("A$", "")} ${currency.toUpperCase()}`;
}

function MoreBody({
  v,
  data,
  initial,
  onClose,
  onMove,
  onFill,
}: {
  v: SittingView;
  data: SittingData;
  initial?: MoreMode;
  onClose: () => void;
  onMove: () => void;
  onFill?: () => void;
}) {
  const s = v.home;
  const first = firstOf(v);
  const now = data.now;
  const actions = sittingActions({
    startsAt: new Date(s.start).toISOString(),
    status: s.status,
    remainingCents: s.remainingCents,
    pendingRequest: v.pendingRequest,
  });
  // a client in the chair is neither a no-show nor a cancel, as the Now card has it
  const canNoShow = actions.includes("no-show") && !s.arrived;
  const canCancel = actions.includes("cancel") && !s.arrived;
  const canMove = s.status === "confirmed" && !s.arrived;
  const ledger = depositPayment(v, data.summary);
  const later = laterSittings(v, data.summary, now);
  const paid = s.paidCents;
  const kept = keptCents(
    paid,
    data.summary?.sessions?.find(x => x.id === v.id)?.planFeeCents,
    data.tier
  );
  const afterFees = kept < paid ? " after fees" : "";
  const live = s.status === "confirmed" || s.status === "pending";

  const offered: MoreMode[] = [
    ...(canNoShow ? (["noshow"] as const) : []),
    ...(canCancel ? (["cancel"] as const) : []),
    ...(canCancel && ledger ? (["cancelrefund"] as const) : []),
    ...(ledger ? (["refund"] as const) : []),
  ];
  const [mode, setMode] = useState<MoreMode | null>(
    initial && offered.includes(initial)
      ? initial
      : offered.length === 1
        ? offered[0]
        : null
  );
  const [all, setAll] = useState(false);
  const [reason, setReason] = useState<CancelReason | null>(null);
  // a no-show tells the client nothing unless the artist turns this on
  const [tell, setTell] = useState(false);
  // the server's words when it refused the no-show (the sitting has not started, it changed)
  const [noShowRefusal, setNoShowRefusal] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  /* The amount of a cancel and refund that failed without a refusal (a lost answer, a save that did
     not go through): Stripe may have taken the refund while the sitting stayed booked. While it is
     set and nothing is left to refund, the slide finishes the cancel, and the server cancels without
     a second refund only if Stripe holds a refund naming this sitting. */
  const [retryCents, setRetryCents] = useState<number | null>(null);
  const bar = useRef<SlideBarHandle>(null);

  const preview = trpc.payouts.refundPreview.useQuery(
    // the sitting too, so the preview says this sitting's share of a deposit paid for several
    { ledgerId: ledger?.id ?? 0, appointmentId: v.id },
    {
      enabled:
        !!ledger && (mode === "refund" || mode === "cancelrefund") && !done,
      retry: false,
      staleTime: 0,
    }
  );
  const refund = trpc.payouts.refundTransaction.useMutation();
  const cancel = trpc.appointments.cancelSession.useMutation();
  const update = trpc.appointments.update.useMutation();
  const utils = trpc.useUtils();

  const ids =
    all && mode === "cancel" ? [v.id, ...later.map(x => x.id)] : [v.id];
  const held = useConfirmed<Held>({
    run: async x => {
      if (x.kind === "noshow")
        return update.mutateAsync({
          id: v.id,
          status: "no-show",
          ...(x.tell ? { tellClient: true } : {}),
        });
      const why = x.reason ? { reason: x.reason } : {};
      // the rest of the project in one step on the server: all of them, or none if one is refused
      if (x.ids.length > 1 && s.sessionPlanId) {
        try {
          // called through the client: only the answer is needed, not a hook's state
          const r =
            await utils.client.appointments.cancelProjectSessions.mutate({
              sessionPlanId: s.sessionPlanId,
              fromAppointmentId: v.id,
              ...why,
            });
          return r?.cancelledCount ?? x.ids.length;
        } catch (error) {
          void data.refresh();
          throw error;
        }
      }
      await cancel.mutateAsync({ appointmentId: v.id, ...why });
      return 1;
    },
    text: x =>
      x.kind === "noshow"
        ? `Marking ${first} as a no-show`
        : x.ids.length > 1
          ? `Cancelling ${x.ids.length} sittings`
          : `Cancelling ${first}’s sitting`,
    doneText: (x, r) => {
      const count = typeof r === "number" && r > 0 ? r : x.ids.length;
      return x.kind === "noshow"
        ? "Marked as a no-show"
        : count > 1
          ? `${count} sittings cancelled`
          : "Sitting cancelled";
    },
    undoneText: x =>
      x.kind === "noshow"
        ? "Not marked. Nothing was sent"
        : "Not cancelled. Nothing was sent",
    onUndo: () => bar.current?.reset(),
    onError: (error, x) => {
      bar.current?.reset();
      if (x.kind === "noshow") {
        setNoShowRefusal(readableError(error));
        void data.refresh();
      }
    },
    onDone: (r, x) => {
      setDone(
        x.kind === "noshow"
          ? { kind: "noshow", keptCents: kept, afterFees, told: !!x.tell }
          : {
              kind: "cancel",
              count: typeof r === "number" && r > 0 ? r : x.ids.length,
              keptCents: kept,
              afterFees,
              freed: s.end > Date.now(),
            }
      );
      void data.refresh();
    },
  });

  const sendRefund = async () => {
    const amount = preview.data?.amountCents ?? 0;
    if (!ledger || amount <= 0 || refund.isPending)
      return { ok: false, quiet: true };
    if (refundsSent.has(ledger.id))
      return {
        ok: false,
        error:
          "This refund has already been sent. Payments change when Stripe confirms it.",
      };
    refundsSent.add(ledger.id);
    try {
      const r = await refund.mutateAsync({
        ledgerId: ledger.id,
        expectedAmountCents: amount,
      });
      setDone({
        kind: "refund",
        success: !!r.success,
        status: r.status ?? null,
        amountCents: r.amountCents,
        currency: r.currency,
        told: r.told === true,
      });
      // the payment history and the booking change when Stripe's confirmation arrives
      [0, 600, 1500].forEach(delay =>
        setTimeout(() => {
          void utils.payouts.invalidate();
          void utils.projects.invalidate();
          void utils.appointments.invalidate();
        }, delay)
      );
      return { ok: true };
    } catch (error) {
      refundsSent.delete(ledger.id);
      void preview.refetch();
      return { ok: false, error: readableError(error) };
    }
  };

  /* Cancel and refund: one step on the server, which sends the refund last and cancels nothing if
     Stripe does not take it. Sent at once, like a refund, because a refund cannot be taken back. */
  const sendCancelRefund = async () => {
    const shown = cancelRefundCents(preview.data) ?? 0;
    const amount = shown > 0 ? shown : (retryCents ?? 0);
    if (!ledger || amount <= 0 || cancel.isPending)
      return { ok: false, quiet: true };
    if (refundsSent.has(ledger.id))
      return {
        ok: false,
        error:
          "This refund has already been sent. Payments change when Stripe confirms it.",
      };
    refundsSent.add(ledger.id);
    try {
      const r = await cancel.mutateAsync({
        appointmentId: v.id,
        ...(reason ? { reason } : {}),
        refund: { expectedRefundCents: amount },
      });
      setRetryCents(null);
      setDone({
        kind: "cancelrefund",
        status: r.refund?.status ?? null,
        amountCents: r.refund?.amountCents ?? amount,
        currency: r.refund?.currency ?? preview.data?.currency ?? "aud",
        freed: s.end > Date.now(),
      });
      void data.refresh();
      // the payment history and the paid amounts change when Stripe's confirmation arrives
      [0, 600, 1500].forEach(delay =>
        setTimeout(() => {
          void utils.payouts.invalidate();
          void utils.projects.invalidate();
        }, delay)
      );
      return { ok: true };
    } catch (error) {
      refundsSent.delete(ledger.id);
      setRetryCents(refused(error) ? null : amount);
      void preview.refetch();
      void data.refresh();
      return { ok: false, error: readableError(error) };
    }
  };

  if (done)
    return (
      <Result
        v={v}
        done={done}
        data={data}
        onClose={onClose}
        onFill={onFill}
        onCancelToo={() => {
          setDone(null);
          setMode(canCancel ? "cancel" : null);
        }}
        canCancel={canCancel && s.status !== "cancelled"}
        ledger={!!ledger}
        onRefund={() => {
          setDone(null);
          setMode("refund");
        }}
      />
    );

  if (!offered.length)
    return (
      <Card className="tf-sit-notice" role="status">
        <p className="tf-h">
          {s.status === "completed"
            ? "This sitting is finished"
            : "Nothing to change here"}
        </p>
        <p className="tf-sub">
          {s.status === "completed"
            ? "There is nothing to cancel."
            : "It is no longer booked, and no deposit is linked to it."}
        </p>
        <Button block onClick={onClose}>
          Close
        </Button>
      </Card>
    );

  const pv = preview.data;
  const refundAmount = pv?.amountCents ?? 0;
  const refundCurrency = pv?.currency ?? "aud";
  // a preview with shares refunds only this sitting's part of a deposit paid for several sittings
  const perSitting = !!pv && "share" in pv;
  const share = perSitting ? (pv?.share ?? null) : null;
  const cancelAmount = cancelRefundCents(pv) ?? 0;
  // this sitting's part of a deposit that paid for other sittings too
  const partShare = !!share && !share.wholeCharge;
  // an answer without shares (practice) still refuses a deposit that paid for sittings going ahead
  const sessionCount = pv?.sessionCount;
  const bundled =
    !pv || perSitting
      ? null
      : bundledCount(v.id, ledger, data.summary?.sessions, sessionCount);
  // an earlier try may have sent the refund without saving the cancel: the slide finishes it
  const finishing =
    retryCents != null && !!pv && cancelAmount <= 0 && bundled == null;
  const what = ids.length > 1 ? `${ids.length} sittings` : "this sitting";
  const choices: {
    id: MoreMode;
    title: ReactNode;
    sub: ReactNode;
    disabled?: boolean;
  }[] = [];
  if (canNoShow)
    choices.push({
      id: "noshow",
      title: "No-show",
      sub: `${paid ? `You keep ${formatAud(kept)} of the ${formatAudShort(paid)} paid.` : "Nothing has been paid."} The rest of the time opens again. ${first} is ${mode === "noshow" && tell ? "sent a message." : "not sent a message unless you choose to."}`,
    });
  if (canCancel)
    choices.push({
      id: "cancel",
      title: paid
        ? `Cancel, keep the ${formatAudShort(paid)} deposit`
        : `Cancel ${what}`,
      sub: paid
        ? `You keep ${formatAud(kept)}${afterFees}.${ledger ? (bundled == null ? " To give it back, choose Cancel and refund." : " To give it back, choose Refund as well.") : ""}`
        : "Nothing has been paid, so there is nothing to refund.",
    });
  if (canCancel && ledger)
    choices.push({
      id: "cancelrefund",
      title:
        mode === "cancelrefund" && pv && cancelAmount > 0 && bundled == null
          ? `Cancel and refund ${amountWords(cancelAmount, refundCurrency)}${partShare ? " (this sitting’s deposit)" : ""}`
          : "Cancel and refund the deposit",
      sub:
        bundled != null
          ? bundledWords(bundled)
          : mode !== "cancelrefund"
            ? "One step: the sitting is cancelled and the deposit goes back. See the amount first."
            : preview.isLoading
              ? "Checking what can be refunded"
              : preview.error
                ? preview.error.message
                : pv && cancelAmount > 0 && partShare && share
                  ? `${first} gets ${amountWords(cancelAmount, refundCurrency)} back: this sitting’s deposit and its part of the booking fee. Your payout goes down by ${amountWords(share.payoutReductionCents, refundCurrency)}. The other sittings on the deposit stay paid. If the refund does not go through, nothing is cancelled.`
                  : pv && cancelAmount > 0
                    ? `${first} gets ${amountWords(cancelAmount, refundCurrency)} back from the original payment, booking fee included, and the sitting is cancelled. If the refund does not go through, nothing is cancelled.`
                    : finishing
                      ? "Stripe has the refund, but the sitting is still booked. Slide to finish cancelling. No second refund is sent."
                      : perSitting && !share
                        ? "This payment did not pay for this sitting. Cancel the sitting on its own."
                        : partShare
                          ? "This sitting’s deposit has already been refunded. Cancel the sitting on its own."
                          : "This payment has already been refunded. Cancel the sitting on its own.",
      disabled: bundled != null,
    });
  if (ledger)
    choices.push({
      id: "refund",
      title:
        mode === "refund" && pv && refundAmount > 0
          ? `Refund ${amountWords(refundAmount, refundCurrency)}`
          : "Refund the deposit",
      sub:
        mode !== "refund"
          ? live
            ? "See the amount first. A refund does not cancel the sitting."
            : "See the amount first, then slide to send it."
          : preview.isLoading
            ? "Checking what can be refunded"
            : preview.error
              ? preview.error.message
              : pv && refundAmount > 0
                ? `${first} gets ${amountWords(refundAmount, refundCurrency)} back from the original payment, booking fee included${pv.sessionCount > 1 ? `, with the deposits of all ${pv.sessionCount} sittings paid together` : ""}.${live ? ` It does not cancel ${pv.sessionCount > 1 ? "any sitting" : "the sitting"}.` : ""}`
                : "This payment has already been refunded.",
    });

  const label =
    mode === "noshow"
      ? "Slide to mark as a no-show"
      : mode === "cancel"
        ? ids.length > 1
          ? `Slide to cancel ${ids.length} sittings`
          : paid
            ? `Slide to cancel, keep ${formatAudShort(paid)}`
            : `Slide to cancel ${what}`
        : mode === "refund"
          ? refundAmount > 0
            ? `Slide to refund ${amountWords(refundAmount, refundCurrency)}`
            : "Nothing to refund"
          : mode === "cancelrefund"
            ? cancelAmount > 0 && bundled == null
              ? `Slide to cancel and refund ${amountWords(cancelAmount, refundCurrency)}`
              : finishing
                ? "Slide to finish cancelling (the refund was sent)"
                : "Nothing to refund"
            : paid
              ? "Choose what happens to the deposit"
              : "Choose what happens";
  const hint =
    mode === "noshow"
      ? tell
        ? `${first} sees a message in your thread. You can take it back for a few seconds after.`
        : "You can take it back for a few seconds after."
      : mode === "cancel"
        ? v.conversationId
          ? `${first} sees a message in your thread.`
          : undefined
        : mode === "cancelrefund" && finishing
          ? `Nothing more is sent to Stripe.${v.conversationId ? ` ${first} sees a message in your thread.` : ""}`
          : mode === "refund" || mode === "cancelrefund"
            ? `Sent once to Stripe. A refund cannot be taken back.${v.conversationId ? ` ${first} sees a message in your thread.` : ""}`
            : undefined;

  return (
    <>
      <div className="tf-sit-more-head">
        <AvatarOrb
          name={s.name}
          src={v.clientAvatar ? getAssetUrl(v.clientAvatar) : null}
          size={44}
        />
        <div className="tf-grow">
          <p className="tf-sit-panel-title">{s.name}</p>
          <p className="tf-cap">{whatLine(v)}</p>
          <p className="tf-cap">{whenLine(v, now)}</p>
        </div>
      </div>
      <div className="tf-sit-choices">
        <Choices
          choices={choices}
          value={mode}
          disabled={held.pending || refund.isPending || cancel.isPending}
          onChange={m => {
            setMode(m);
            setNoShowRefusal(null);
            if (m !== "cancel") setAll(false);
          }}
        />
        {canMove ? (
          <button
            type="button"
            className="tf-sit-choice tf-sit-choice--go"
            disabled={held.pending}
            onClick={() => {
              onClose();
              onMove();
            }}
          >
            <span className="tf-sit-choice-main">
              <span className="tf-sit-choice-title">Move it instead</span>
              <span className="tf-sit-choice-sub">
                Pick another free time. Payments stay as they are.
              </span>
            </span>
            <Icon name="forward" size={18} />
          </button>
        ) : null}
      </div>
      {(mode === "refund" || mode === "cancelrefund") && preview.error ? (
        <Button small onClick={() => void preview.refetch()}>
          Check again
        </Button>
      ) : null}
      {mode === "noshow" ? (
        <Card tight>
          <div className="tf-line tf-line--between">
            <span className="tf-grow" id="tf-sit-tell">
              <span className="tf-sit-panel-title">Tell {first}</span>
              <span className="tf-cap tf-sit-block">
                {noShowCaption(paid, s.depositCents)}
              </span>
            </span>
            <Toggle
              checked={tell}
              labelledBy="tf-sit-tell"
              disabled={held.pending}
              onChange={setTell}
            />
          </div>
        </Card>
      ) : null}
      {mode === "noshow" && noShowRefusal ? (
        <p className="tf-sit-warn" role="alert">
          <span>{noShowRefusal}</span>
        </p>
      ) : null}
      {mode === "cancel" && later.length ? (
        <Card tight>
          <div className="tf-line tf-line--between">
            <span className="tf-grow" id="tf-sit-all">
              <span className="tf-sit-panel-title">All remaining sittings</span>
              <span className="tf-cap tf-sit-block">
                Also cancels the{" "}
                {later.length === 1
                  ? "next sitting"
                  : `${later.length} later sittings`}{" "}
                of this project, from{" "}
                {scheduling.dayLabel(later[0].startsAt, v.timeZone, now)}.
                Finished sittings stay as they are.
              </span>
            </span>
            <Toggle
              checked={all}
              labelledBy="tf-sit-all"
              disabled={held.pending}
              onChange={setAll}
            />
          </div>
        </Card>
      ) : null}
      {mode === "cancel" || mode === "cancelrefund" ? (
        <div className="tf-stack">
          <p className="tf-cap">Why, for your records. Only you see it.</p>
          <Chips
            label="Why it is cancelled, for your records"
            options={CANCEL_REASONS}
            value={reason}
            allowNone
            onChange={next => {
              if (!held.pending) setReason(next);
            }}
          />
        </div>
      ) : null}
      <SheetFoot>
        <SlideBar
          ref={bar}
          key={mode ?? "none"}
          danger
          label={label}
          held={held.state === "held"}
          busyLabel={
            mode === "refund"
              ? "Sending the refund"
              : mode === "cancelrefund"
                ? "Cancelling and refunding"
                : undefined
          }
          doneLabel={
            held.state === "held"
              ? mode === "noshow"
                ? "Marking in a moment"
                : "Cancelling in a moment"
              : mode === "refund"
                ? "Sent to Stripe"
                : mode === "cancelrefund"
                  ? "Cancelled and refunded"
                  : "Done"
          }
          disabled={
            !mode ||
            (mode === "refund" && (refundAmount <= 0 || preview.isFetching)) ||
            (mode === "cancelrefund" &&
              ((cancelAmount <= 0 && !finishing) ||
                preview.isFetching ||
                bundled != null))
          }
          hint={hint}
          onConfirm={() => {
            if (mode === "refund") return sendRefund();
            if (mode === "cancelrefund") return sendCancelRefund();
            if (mode === "noshow") {
              setNoShowRefusal(null);
              return held.confirm({ kind: "noshow", ids: [v.id], tell });
            }
            if (mode === "cancel")
              return held.confirm({ kind: "cancel", ids, reason });
            return { ok: false, quiet: true };
          }}
        />
      </SheetFoot>
    </>
  );
}

/** A radio group drawn as cards. Arrow keys move the choice; the choice in force is the one Tab stop. */
function Choices({
  choices,
  value,
  disabled,
  onChange,
}: {
  choices: {
    id: MoreMode;
    title: ReactNode;
    sub: ReactNode;
    disabled?: boolean;
  }[];
  value: MoreMode | null;
  disabled?: boolean;
  onChange: (mode: MoreMode) => void;
}) {
  const refs = useRef(new Map<MoreMode, HTMLButtonElement>());
  const onKeyDown = (e: KeyboardEvent) => {
    const step =
      e.key === "ArrowDown" || e.key === "ArrowRight"
        ? 1
        : e.key === "ArrowUp" || e.key === "ArrowLeft"
          ? -1
          : 0;
    if (!step || choices.length < 2) return;
    e.preventDefault();
    const at = Math.max(
      0,
      choices.findIndex(c => c.id === value)
    );
    const next =
      choices[
        (at + (value == null ? 0 : step) + choices.length) % choices.length
      ];
    onChange(next.id);
    refs.current.get(next.id)?.focus();
  };
  return (
    <div
      className="tf-sit-choices"
      role="radiogroup"
      aria-label="What should happen"
      onKeyDown={onKeyDown}
    >
      {choices.map((c, i) => {
        const on = value === c.id;
        return (
          <button
            type="button"
            role="radio"
            key={c.id}
            ref={el => {
              if (el) refs.current.set(c.id, el);
              else refs.current.delete(c.id);
            }}
            aria-checked={on}
            tabIndex={on || (value == null && i === 0) ? 0 : -1}
            disabled={disabled || c.disabled}
            className={cx(
              "tf-sit-choice",
              c.id === "refund" && "tf-sit-choice--refund"
            )}
            onClick={() => onChange(c.id)}
          >
            <span className="tf-sit-choice-main">
              <span className="tf-sit-choice-title">{c.title}</span>
              <span className="tf-sit-choice-sub">{c.sub}</span>
            </span>
            <i className="tf-sit-choice-mark" aria-hidden="true">
              {on ? <Icon name="check" size={14} /> : null}
            </i>
          </button>
        );
      })}
    </div>
  );
}

function Result({
  v,
  done,
  data,
  onClose,
  onFill,
  onCancelToo,
  onRefund,
  canCancel,
  ledger,
}: {
  v: SittingView;
  done: Done;
  data: SittingData;
  onClose: () => void;
  onFill?: () => void;
  onCancelToo: () => void;
  onRefund: () => void;
  canCancel: boolean;
  ledger: boolean;
}) {
  const first = firstOf(v);
  const now = data.now;
  let title: string;
  let sub: string | null = null;
  if (done.kind === "noshow") {
    title = "Marked as a no-show.";
    sub = `${done.keptCents ? `You keep ${formatAud(done.keptCents)}${done.afterFees}. ` : ""}The rest of the time is free to book. ${done.told ? `${first} sees a message in your thread.` : `Nothing was sent to ${first}.`}`;
  } else if (done.kind === "cancel") {
    title =
      done.count > 1
        ? `${done.count} sittings cancelled.`
        : "Sitting cancelled.";
    sub =
      `${done.count > 1 ? "Deposits paid on them stay with you. " : done.keptCents ? `You keep ${formatAud(done.keptCents)} of the deposit${done.afterFees}. ` : ""}${v.conversationId ? `${first} sees a message in your thread.` : ""}`.trim();
  } else if (done.kind === "cancelrefund") {
    const money = amountWords(done.amountCents, done.currency);
    title = `Sitting cancelled${done.status === "succeeded" ? " and" : "."} ${refundWords(done.status, money)}.`;
    sub = `${v.conversationId ? `${first} sees a message in your thread. ` : ""}Payments change when Stripe confirms the refund. The client’s bank decides when the money arrives.`;
  } else {
    title = done.success
      ? `Stripe accepted the refund of ${amountWords(done.amountCents, done.currency)}.`
      : `${refundWords(done.status, amountWords(done.amountCents, done.currency))}.`;
    sub =
      (done.told && v.conversationId
        ? `${first} sees a message in your thread. `
        : "") +
      "Payments and this booking change when Stripe confirms it. The client’s bank decides when the money arrives." +
      (canCancel ? " The sitting is still booked." : "");
  }
  return (
    <>
      <div className="tf-sit-result" role="status">
        <span className="tf-sit-result-tick" aria-hidden="true">
          <Icon name="check" size={30} />
        </span>
        <p className="tf-sit-result-text">{title}</p>
        {sub ? <p className="tf-sub">{sub}</p> : null}
      </div>
      {(done.kind === "cancel" || done.kind === "cancelrefund") &&
      done.freed ? (
        <Card>
          <div className="tf-stack">
            <p className="tf-over">Free again</p>
            <p className="tf-now-title">{whenLine(v, now)}</p>
            {onFill ? (
              <Button kind="primary" big icon="calendar" onClick={onFill}>
                Fill this time
              </Button>
            ) : (
              <Button kind="primary" big icon="calendar" href={fillHref(v)}>
                Fill this time
              </Button>
            )}
          </div>
        </Card>
      ) : null}
      {done.kind === "refund" && canCancel ? (
        <Button block onClick={onCancelToo}>
          Cancel the sitting as well
        </Button>
      ) : null}
      {done.kind === "cancel" && ledger && done.keptCents ? (
        <Button block onClick={onRefund}>
          Refund the deposit
        </Button>
      ) : null}
      <Button block kind="quiet" onClick={onClose}>
        Close
      </Button>
    </>
  );
}
