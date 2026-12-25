import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  PAYMENT_TIERS,
  resolveDepositPercentage,
  resolvePaymentTier,
} from "@shared/fees";
import { isNativeApp } from "@/lib/platform";
import { trpc } from "@/lib/trpc";
import { Button, KV } from "../controls";
import { cx } from "../cx";
import { Money } from "../Figure";
import { formatAud, formatAudShort } from "../money";
import { useConfirmed } from "../useConfirmed";
import { DepositBar } from "./DepositBar";
import {
  DEPOSIT_RANGE,
  EXAMPLE_SITTING_CENTS,
  depositExample,
} from "./depositExample";
import { PolicyCard } from "./PolicyCard";
import { SavedTick, useSavedTick } from "./SavedTick";
import "./settings.css";

/** How long the note stays lit after the locked bar is pressed. */
const POINT_MS = 1200;

/**
 * Settings: the deposit. The bar is the control and the figures above it are the preview: what a
 * client pays today to hold an A$800 sitting, by the same shared rules the server charges with.
 *
 * There is no Save button. A change is held for the Undo window and only then sent, so a slip of the
 * finger never reaches a client's quote; the Saved tick shows once the server has taken it. On a
 * plan with a fixed deposit the bar shows the split and does not move.
 *
 * What happens to that deposit if the client cancels is the card straight under it (PolicyCard).
 */
export function DepositCard({
  className,
  scrollIntoViewWhenReady = false,
}: {
  className?: string;
  /** Bring the card into view once its bar is drawn, for a link that opens Settings at the deposit. */
  scrollIntoViewWhenReady?: boolean;
}) {
  const settings = trpc.artistSettings.get.useQuery();
  const plan = trpc.billing.subscriptionStatus.useQuery();
  const utils = trpc.useUtils();
  const save = trpc.artistSettings.upsert.useMutation();
  const tick = useSavedTick();
  const titleId = useId();
  const noteId = useId();
  const note = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const scrolled = useRef(false);
  const pointed = useRef<ReturnType<typeof setTimeout> | null>(null);
  // the words of the note, read out when the locked bar is pressed
  const [said, setSaid] = useState("");
  // the value on its way to the server, which is what the server will hold once it answers
  const sentPct = useRef<number | null>(null);
  // the value while a finger is on the bar, then the value waiting out its Undo window
  const [live, setLive] = useState<number | null>(null);
  const [waiting, setWaiting] = useState<number | null>(null);

  const row = settings.data as
    | { depositPercentage?: number | null; subscriptionTier?: string | null }
    | null
    | undefined;
  // the plan the server will hold the change to; the saved tier is only a fallback if that fails
  const tier = plan.data
    ? resolvePaymentTier(plan.data.tier)
    : plan.isLoading
      ? null
      : resolvePaymentTier(row?.subscriptionTier);
  const locked = tier ? !PAYMENT_TIERS[tier].depositCustomisable : true;
  const saved = tier
    ? resolveDepositPercentage(tier, row?.depositPercentage)
    : null;

  const held = useConfirmed<{ pct: number; from: number }>({
    run: async ({ pct }) => {
      sentPct.current = pct;
      try {
        return await save.mutateAsync({ depositPercentage: pct });
      } catch (error) {
        if (sentPct.current === pct) sentPct.current = null;
        void plan.refetch();
        // the server's refusal names a plan to buy, which the native app must not show
        if (
          isNativeApp() &&
          (error as { data?: { code?: string } })?.data?.code === "FORBIDDEN"
        )
          throw new Error("Your plan uses a fixed deposit");
        throw error;
      }
    },
    optimistic: ({ pct }) => {
      setWaiting(pct);
      // back to what the server will hold, unless a newer change has taken the screen since
      return () => setWaiting(now => (now === pct ? sentPct.current : now));
    },
    text: ({ pct }) => `Deposit going to ${pct}%`,
    undoneText: ({ from }) => `Deposit left at ${from}%`,
    onDone: (_result, { pct }) => {
      if (sentPct.current === pct) sentPct.current = null;
      utils.artistSettings.get.setData(undefined, (old: any) =>
        old ? { ...old, depositPercentage: pct } : old
      );
      setWaiting(now => (now === pct ? null : now));
      tick.show();
      void utils.artistSettings.invalidate();
      void utils.feed.invalidate();
    },
  });
  // leaving the card ends the hold: the change is sent now
  const flush = useRef(held.flush);
  flush.current = held.flush;
  useEffect(
    () => () => {
      flush.current();
      if (pointed.current) clearTimeout(pointed.current);
    },
    []
  );

  const change = (pct: number) => {
    if (saved == null || locked) return;
    // a second change inside the Undo window replaces the first, so only the last one is ever sent
    if (held.state === "held") held.discard();
    // while a change is on its way, the server is about to hold that one, not the saved one
    const base = sentPct.current ?? saved;
    if (pct !== base) held.confirm({ pct, from: base });
  };

  const head = (
    <header className="tf-set-head">
      <div>
        <h2 className="tf-h" id={titleId}>
          Deposit
        </h2>
        <p className="tf-sub">How much of the price holds the date.</p>
      </div>
      <SavedTick on={tick.on} words="Deposit saved" />
    </header>
  );
  const shell = (body: ReactNode) => (
    <div className={cx("tf-root", className)}>
      <section
        ref={card}
        className="tf-card tf-set-card tf-set-card--deposit"
        aria-labelledby={titleId}
      >
        {head}
        {body}
      </section>
      <PolicyCard id="settings-policy" className="tf-set-policy-card" />
    </div>
  );

  const ready = Boolean(tier && saved != null && row);
  useEffect(() => {
    if (!scrollIntoViewWhenReady || !ready || scrolled.current) return;
    scrolled.current = true;
    card.current?.scrollIntoView?.({ block: "start" });
  }, [scrollIntoViewWhenReady, ready]);

  if (!tier || saved == null || !row) {
    const failed = settings.isError || (settings.isFetched && !row);
    return shell(
      failed ? (
        <div className="tf-set-note" role="alert">
          <span className="tf-sub">Your deposit could not be loaded.</span>
          <Button small onClick={() => void settings.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <p className="tf-sub" role="status">
          Loading your deposit
        </p>
      )
    );
  }

  const pct = live ?? waiting ?? saved;
  const example = depositExample(pct, tier);
  const fixed = PAYMENT_TIERS[tier].defaultDepositPercent;
  // figures land at once under a finger and roll when the change settles
  const roll = live == null;
  const money = (cents: number) => (
    <Money cents={cents} format={formatAud} roll={roll} />
  );
  const noteWords = isNativeApp()
    ? `Your plan keeps the deposit at ${fixed}%.`
    : `Fixed at ${fixed}% on ${PAYMENT_TIERS[tier].label}.`;
  // the bar is pressed but cannot move: light up the reason, and say it for those who cannot see it
  const pointAtNote = () => {
    const el = note.current;
    if (el) {
      el.classList.remove("is-pointed");
      void el.offsetWidth;
      el.classList.add("is-pointed");
    }
    setSaid(noteWords);
    if (pointed.current) clearTimeout(pointed.current);
    pointed.current = setTimeout(() => {
      note.current?.classList.remove("is-pointed");
      setSaid("");
    }, POINT_MS);
  };
  return shell(
    <div className="tf-set-dep-body">
      <div className="tf-set-pay">
        <div className="tf-over">Your client pays today</div>
        <div className="tf-set-pay-fig">{money(example.clientPaysCents)}</div>
        <div className="tf-cap">
          to hold an {formatAudShort(EXAMPLE_SITTING_CENTS)} sitting
        </div>
        <div className="tf-set-pay-rows">
          <KV label={`Deposit, ${pct}%`} value={money(example.depositCents)} />
          <KV label={example.feeLabel} value={money(example.feeCents)} />
          <KV label="Left for the day" value={money(example.onDayCents)} />
          {example.artistFeeCents > 0 ? (
            <KV
              label={example.artistFeeLabel}
              value={money(example.artistFeeCents)}
            />
          ) : null}
          <KV
            total
            label="You keep from the deposit"
            value={money(example.artistKeepsCents)}
          />
        </div>
      </div>
      <div className="tf-set-dep-side">
        <DepositBar
          value={waiting ?? saved}
          locked={locked}
          onInput={setLive}
          onChange={change}
          onRefused={pointAtNote}
          valueWords={v =>
            `client pays ${formatAud(depositExample(v, tier).clientPaysCents)} today`
          }
          describedBy={noteId}
        />
        <div className="tf-set-note" id={noteId} ref={note}>
          {locked ? (
            isNativeApp() ? (
              <span className="tf-sub">{noteWords}</span>
            ) : (
              <>
                <span className="tf-sub">{noteWords}</span>
                <Button small href="/subscriptions">
                  Choose your own on {PAYMENT_TIERS.pro.label}
                </Button>
              </>
            )
          ) : (
            <span className="tf-sub">
              Drag the bar itself. {DEPOSIT_RANGE.min}% to {DEPOSIT_RANGE.max}%,
              in steps of {DEPOSIT_RANGE.step}.
            </span>
          )}
        </div>
        <span className="tf-sr" role="status" aria-live="polite">
          {said}
        </span>
      </div>
    </div>
  );
}
