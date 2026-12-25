import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { bookingDate } from "@/features/workspace/bookingPresentation";
import {
  scheduleGapDays,
  scheduleGapNote,
} from "../../../../../shared/projectSchedule";
import { objectFromJson } from "../../data/messagePresentation";
import { SessionPlanCheckoutSheet } from "../../pages/Checkout";
import { Button, Card, KV, StatusLine, type Tone } from "../controls";
import { cx } from "../cx";
import { formatAud, formatAudShort } from "../money";
import { ProposalPreview } from "../ProposalPreview";
import { toast } from "../Toast";
import { openQuote } from "../quote/quoteStore";
import { useConfirmed } from "../useConfirmed";
import { planClosedWhy, planZone } from "../pay/payWords";
import { ZoneNote } from "../pay/ZoneNote";
import { savedPlanMoney } from "./planMoney";
import {
  canRemind,
  chaseLine,
  firstName,
  payByLine,
  plural,
  quoteLapsed,
  sittingZone,
  when,
  type Side,
} from "./threadData";

const SITTING_WORDS: Record<string, string> = {
  confirmed: "Booked",
  pending: "Awaiting confirmation",
  completed: "Done",
  cancelled: "Cancelled",
  "no-show": "No-show",
};
const PLAN_WORDS: Record<string, [Tone | undefined, string]> = {
  declined: ["attention", "Declined"],
  withdrawn: [undefined, "Withdrawn"],
  refunded: [undefined, "Refunded"],
  lapsed: ["attention", "Lapsed, the dates are free again"],
  replaced: [undefined, "Replaced by a new quote"],
  // another client's deposit booked the time first
  taken: [undefined, "Booked by someone else"],
  refundTaken: [undefined, "Refunded: the time was taken"],
  refundClosed: [undefined, "Refunded: the quote had closed"],
};

/**
 * A quote in the thread, for both people. An open quote is the same drawing the artist saw in the
 * Quote sheet (ProposalPreview), with what to do beneath it; a booked or closed one is a calm list of
 * its sittings and money. Every figure is the server's own: the plan (sessionPlans.getById) and the
 * sittings it became (projects.summary). Paying opens the existing checkout; nothing here says paid
 * before the server has the deposit.
 *
 * A quote that holds its dates says until when ("Pay by …" for the client, "Dates held until …" for the
 * artist), and once its hold runs out it reads as lapsed straight away, before the server's next lapse
 * run closes it. The artist can remind the client (sessionPlans.remind) at most once in 12 hours; the
 * last reminder is shown under the quote. A quote replaced in one step reads "Replaced by a new quote".
 */
export function PlanCard({
  id,
  conversationId,
  side,
  otherName,
}: {
  id: number;
  conversationId: number;
  side: Side;
  /** The other person's name, for "Waiting for Mia". */
  otherName: string;
}) {
  const utils = trpc.useUtils();
  const query = trpc.sessionPlans.getById.useQuery(
    { sessionPlanId: id },
    {
      enabled: id > 0,
      // a deposit on its way is checked until the server records it
      refetchInterval: q => (q.state.data?.paymentState ? 3000 : false),
    }
  );
  const summary = trpc.projects.summary.useQuery(
    { conversationId },
    { enabled: conversationId > 0 }
  );
  const me = trpc.auth.me.useQuery();
  const [checkout, setCheckout] = useState(false);
  const [closing, setClosing] = useState<"declined" | "withdrawn" | null>(null);
  const refresh = () => {
    void query.refetch();
    void summary.refetch();
    void utils.messages.list.invalidate({ conversationId });
  };
  const decline = trpc.sessionPlans.decline.useMutation();
  const withdraw = trpc.sessionPlans.withdraw.useMutation();
  const remind = trpc.sessionPlans.remind.useMutation();
  const sendReminder = async () => {
    try {
      await remind.mutateAsync({ sessionPlanId: id });
      toast(`Reminder sent to ${firstName(otherName)}`);
    } catch (e) {
      toast(
        e instanceof Error && e.message
          ? e.message
          : "The reminder did not send. Try again.",
        { tone: "attention", ms: 5000 }
      );
    }
    refresh();
  };
  // Neither can be undone on the server, so each is held for the Undo window before it is sent.
  const held = useConfirmed<"declined" | "withdrawn">({
    run: kind =>
      kind === "declined"
        ? decline.mutateAsync({ sessionPlanId: id })
        : withdraw.mutateAsync({ sessionPlanId: id }),
    optimistic: kind => {
      setClosing(kind);
      return () => setClosing(null);
    },
    text: kind =>
      kind === "declined" ? "Declining the quote" : "Withdrawing the quote",
    doneText: kind =>
      kind === "declined" ? "Quote declined" : "Quote withdrawn",
    undoneText: "Quote kept",
    onDone: refresh,
    onError: refresh,
  });

  const plan = query.data;
  if (query.isLoading)
    return (
      <Card className="tf-thr-card" aria-busy="true">
        <p className="tf-sub">Loading the quote…</p>
      </Card>
    );
  if (query.error || !plan)
    return (
      <Card className="tf-thr-card" role="alert">
        <p className="tf-sub">This quote couldn’t load.</p>
        <Button small onClick={() => void query.refetch()}>
          Try again
        </Button>
      </Card>
    );

  const meta = objectFromJson(plan.message?.metadata);
  const scheduling = meta.scheduling as
    | {
        frequency?: string;
        timeZone?: string;
        completedBy?: string;
        autoScheduled?: boolean;
      }
    | undefined;
  // the artist reads their saved zone; the client the one the quote was made in
  const artistZone = summary.data?.artistTimeZone;
  const zone = sittingZone(side, planZone(plan), artistZone);
  const offerSummary = plan.offerSummary;
  const sessions = (summary.data?.sessions || []).filter(
    s =>
      s.sessionPlanId === id || plan.items.some(i => i.appointmentId === s.id)
  );
  const now = new Date();
  // a hold that has run out reads as lapsed at once, unless a payment is already on its way; the
  // server's own reading (lapsed) counts too, when this device's clock is behind
  const ranOut =
    plan.status === "pending" &&
    !plan.paymentState &&
    !plan.depositRecorded &&
    (!!plan.lapsed || quoteLapsed(plan.expiresAt, now));
  const closedWhy = planClosedWhy(plan);
  const status =
    closing ||
    (ranOut
      ? "lapsed"
      : plan.status === "withdrawn" && plan.replacedBy
        ? "replaced"
        : (closedWhy ?? plan.status));
  const booked = !closing && (!!sessions.length || plan.status === "accepted");
  const confirming = !booked && status === "pending" && !!plan.paymentState;
  const payable =
    !booked &&
    !confirming &&
    status === "pending" &&
    (plan.requiresDeposit ?? true);
  const isClient = side === "client" && me.data?.id === plan.clientId;
  const name =
    sessions.find(s => s.projectName)?.projectName ||
    plan.projectName ||
    (typeof meta.serviceName === "string" ? meta.serviceName : "") ||
    "Tattoo sittings";
  const other = firstName(otherName);
  const fee = plan.platformFeeCents ?? 0;
  const payToday = plan.depositTotalCents + fee;

  const statusLine: { tone?: Tone; text: string } = booked
    ? sessions.length && sessions.every(s => s.status === "completed")
      ? { tone: "paid", text: "All sittings done" }
      : { tone: "paid", text: "Deposit paid, sittings booked" }
    : confirming
      ? {
          tone: "waiting",
          text:
            side === "client"
              ? "Payment confirming. Please don’t pay again."
              : `${other}’s deposit is confirming`,
        }
      : status === "pending"
        ? plan.depositRecorded
          ? { tone: "paid", text: "Deposit recorded" }
          : plan.requiresDeposit === false
            ? { text: "Already sent in another quote" }
            : {
                tone: "waiting",
                text:
                  side === "client"
                    ? "Waiting for your deposit"
                    : `Waiting for ${other}’s deposit`,
              }
        : {
            tone: PLAN_WORDS[status]?.[0],
            text: PLAN_WORDS[status]?.[1] || status,
          };

  const open = status === "pending" && !booked && !confirming;
  const payBy = open ? payByLine(plan.expiresAt, side, now, zone) : null;
  const chased =
    open && side === "artist" ? chaseLine(plan.nudgedAt, now, zone) : null;
  const deadline =
    payBy || chased ? (
      <div className="tf-thr-plan-notes">
        {payBy ? (
          <p className="tf-thr-fine">
            <b>{payBy}</b>
            {side === "client" ? " to keep these dates" : ""}
          </p>
        ) : null}
        {chased ? <p className="tf-thr-fine">{chased}</p> : null}
      </div>
    ) : null;

  const actions = (
    <>
      {isClient && payable ? (
        <div className="tf-thr-card-pay">
          <Button
            kind="white"
            big
            block
            icon="wallet"
            onClick={() => setCheckout(true)}
          >
            {payToday > 0
              ? `Review and pay ${formatAud(payToday)}`
              : "Review and book"}
          </Button>
          <p className="tf-thr-fine">
            {payToday > 0 ? (
              <>
                {formatAud(plan.depositTotalCents)} deposit plus the{" "}
                {formatAud(fee)} booking fee
              </>
            ) : (
              "Your voucher covers the deposit. Nothing is charged to a card."
            )}
          </p>
        </div>
      ) : null}
      {isClient && payable ? (
        <div className="tf-thr-card-actions">
          <Button
            small
            kind="quiet"
            disabled={held.pending}
            onClick={() => held.confirm("declined")}
          >
            Decline the quote
          </Button>
        </div>
      ) : null}
      {side === "artist" && open ? (
        <div className="tf-thr-card-actions">
          <Button
            small
            icon="bell"
            disabled={
              held.pending || remind.isPending || !canRemind(plan.nudgedAt, now)
            }
            aria-label={
              canRemind(plan.nudgedAt, now)
                ? `Remind ${other} to pay the deposit`
                : `Remind now. ${other} was reminded in the last 12 hours`
            }
            onClick={() => void sendReminder()}
          >
            Remind now
          </Button>
          <Button
            small
            icon="edit"
            disabled={held.pending}
            aria-label={`Change the quote. ${other} can then pay only the new one`}
            onClick={() => openQuote({ conversationId, replacesPlanId: id })}
          >
            Change quote
          </Button>
          <Button
            small
            disabled={held.pending}
            onClick={() => held.confirm("withdrawn")}
          >
            Withdraw
          </Button>
        </div>
      ) : null}
    </>
  );

  const shared =
    status === "pending" && !booked
      ? savedPlanMoney({
          totalEstimateCents: plan.totalEstimateCents,
          depositTotalCents: plan.depositTotalCents,
          platformFeeCents: plan.platformFeeCents,
          items: plan.items,
        })
      : null;

  const gaps = plan.items
    .map((item, i) => {
      if (!i || scheduling?.frequency !== "consecutive") return null;
      const days = scheduleGapDays(
        plan.items[i - 1].startsAt,
        item.startsAt,
        zone
      );
      if (days <= 0) return null;
      return scheduling.completedBy && scheduling.autoScheduled
        ? scheduleGapNote(days)
        : `${plural(days, "day")} between sittings ${i} and ${i + 1}.`;
    })
    .filter((g): g is string => !!g);
  const completedBy = scheduling?.completedBy
    ? `Complete by ${new Date(scheduling.completedBy).toLocaleDateString("en-AU", { timeZone: zone })}`
    : null;

  const sheet = checkout ? (
    <SessionPlanCheckoutSheet
      sessionPlanId={id}
      conversationId={conversationId}
      onClose={() => {
        setCheckout(false);
        refresh();
      }}
    />
  ) : null;

  // an open, even quote: the drawing the artist saw, with the actions under it
  if (shared && !offerSummary) {
    return (
      <div className="tf-thr-plan">
        <ProposalPreview
          className="tf-thr-card tf-thr-card--quote"
          title="Quote"
          serviceName={name}
          sittings={plan.items.length}
          minutes={shared.minutes}
          starts={plan.items
            .map(i => when(i.startsAt))
            .filter((d): d is Date => !!d)}
          money={shared.money}
          side={side}
          clientFirstName={side === "artist" ? other : undefined}
          status={{ tone: statusLine.tone ?? "waiting", text: statusLine.text }}
          timeZone={zone}
        />
        {completedBy || gaps.length ? (
          <div className="tf-thr-plan-notes">
            {completedBy ? <p className="tf-thr-fine">{completedBy}</p> : null}
            {gaps.map(g => (
              <p key={g} className="tf-thr-fine">
                {g}
              </p>
            ))}
          </div>
        ) : null}
        {deadline}
        {actions}
        {sheet}
      </div>
    );
  }

  const estimate = sessions.length
    ? sessions.reduce((sum, s) => sum + s.estimateCents, 0)
    : plan.totalEstimateCents;
  const remaining = sessions.reduce((sum, s) => sum + s.remainingCents, 0);
  const credit = offerSummary?.creditCents > 0;
  const closed = !booked && status !== "pending";
  return (
    <>
      <Card
        strong
        className={cx("tf-thr-card", closed && "tf-thr-card--closed")}
        aria-label={booked ? "Tattoo booking" : "Quote"}
      >
        <div className="tf-thr-card-head">
          <div className="tf-grow">
            <div className="tf-over">{booked ? "Booked" : "Quote"}</div>
            <h3 className="tf-thr-card-title">{name}</h3>
            <p className="tf-thr-fine">
              {plan.artist?.name || "Your artist"}
              {summary.data?.location ? `, ${summary.data.location}` : ""}
            </p>
          </div>
          <div className="tf-thr-card-price">
            <span className="tf-num">{formatAudShort(estimate)}</span>
            <small>
              {plural(sessions.length || plan.items.length || 1, "sitting")}
            </small>
          </div>
        </div>
        <StatusLine tone={statusLine.tone}>{statusLine.text}</StatusLine>
        {status === "refundTaken" || status === "refundClosed" ? (
          <p className="tf-thr-fine">
            {side === "client"
              ? "Nothing was booked. Everything you paid is on its way back to your card."
              : `Nothing was booked. ${other}’s deposit is being refunded in full.`}
          </p>
        ) : status === "taken" ? (
          <p className="tf-thr-fine">
            {side === "client"
              ? "Nothing was charged. Another client’s deposit booked this time first."
              : `Another client’s deposit booked this time first. Nothing was charged to ${other}.`}
          </p>
        ) : null}
        {status === "lapsed" ? (
          <p className="tf-thr-fine">
            {side === "client"
              ? `The deposit was not paid in time. Nothing was charged. Ask ${other} for new dates.`
              : `${other} did not pay the deposit in time. Send a new quote if they still want a date.`}
          </p>
        ) : null}
        {completedBy ? <p className="tf-thr-fine">{completedBy}</p> : null}
        <ul className="tf-thr-sits" aria-label="Sittings">
          {sessions.length
            ? sessions.map((s, i) => {
                const gone = s.status === "cancelled" || s.status === "no-show";
                return (
                  <li
                    key={s.id}
                    className={cx(
                      "tf-thr-sit",
                      s.status === "confirmed" && "is-held",
                      s.status === "completed" && "is-done",
                      gone && "is-gone"
                    )}
                  >
                    <i aria-hidden="true" />
                    <span>
                      <b className={cx(gone && "tf-strike")}>
                        Sitting {s.sessionIndex || i + 1},{" "}
                        {bookingDate(
                          s.startsAt,
                          sittingZone(side, s.timeZone, artistZone)
                        )}
                      </b>
                      <small>
                        {SITTING_WORDS[s.status] || s.status}
                        {s.rescheduled ? ", moved" : ""}.{" "}
                        {formatAud(s.remainingCents)} left of{" "}
                        {formatAud(s.estimateCents)}
                      </small>
                    </span>
                  </li>
                );
              })
            : plan.items.map((item, i) => (
                <li
                  key={item.id}
                  className={cx("tf-thr-sit", closed && "is-gone")}
                >
                  <i aria-hidden="true" />
                  <span>
                    <b className={cx(closed && "tf-strike")}>
                      Sitting {item.sessionIndex || i + 1},{" "}
                      {bookingDate(item.startsAt, zone)}
                    </b>
                    <small>
                      {item.durationMinutes} min,{" "}
                      {formatAud(item.estimateCents)},{" "}
                      {formatAud(item.depositCents)} deposit
                    </small>
                    {gaps[i - 1] && i > 0 ? <small>{gaps[i - 1]}</small> : null}
                  </span>
                </li>
              ))}
          {!sessions.length && !plan.items.length ? (
            <li className="tf-thr-sit">
              <i aria-hidden="true" />
              <span>
                <b>Dates to be arranged</b>
              </span>
            </li>
          ) : null}
        </ul>
        <ZoneNote timeZone={zone} className="tf-thr-fine" />
        {booked && !summary.data && summary.isLoading ? (
          <p className="tf-thr-fine">Loading the sittings…</p>
        ) : null}
        <div className="tf-thr-kvs">
          {offerSummary &&
          typeof offerSummary.originalTotalEstimateCents === "number" ? (
            <>
              <KV
                label="Original estimate"
                value={formatAud(offerSummary.originalTotalEstimateCents)}
              />
              {offerSummary.discountCents > 0 ? (
                <KV
                  label="Promotion discount"
                  value={`-${formatAud(offerSummary.discountCents)}`}
                />
              ) : null}
            </>
          ) : null}
          <KV
            label={sessions.length ? "Sittings estimate" : "Quote total"}
            value={formatAud(estimate)}
          />
          <KV
            label={
              credit
                ? plan.depositRecorded
                  ? "Cash deposit paid"
                  : "Cash deposit"
                : plan.depositRecorded
                  ? "Deposit paid"
                  : "Deposit"
            }
            value={formatAud(plan.depositTotalCents)}
          />
          {credit ? (
            <KV
              label="Voucher credit applied"
              value={formatAud(offerSummary!.creditCents)}
            />
          ) : null}
          <KV
            label={
              side === "client"
                ? "Booking fee, paid by you"
                : `Booking fee, paid by ${other}`
            }
            value={formatAud(fee)}
          />
          {sessions.length ? (
            <KV
              label="Balance still to pay"
              value={formatAud(remaining)}
              total
            />
          ) : null}
        </div>
        {deadline}
        {actions}
      </Card>
      {sheet}
    </>
  );
}
