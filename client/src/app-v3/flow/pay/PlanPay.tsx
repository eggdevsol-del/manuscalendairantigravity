/**
 * A quote's deposit: the whole Pay drawing for sessionPlans.getById. The client only ever sends the
 * plan's id (sessionPlans.accept); every amount is the server's. Paid is only what the server
 * records after Stripe's webhook: until then the sheet says Confirming and keeps asking.
 */
import { useRef, useState, type MutableRefObject } from "react";
import { trpc } from "@/lib/trpc";
import { Button, Card } from "../controls";
import { formatAud } from "../money";
import { SheetFoot } from "../Sheet";
import type { SheetCloseReason } from "../sheetStack";
import { SlideBar } from "../SlideBar";
import { FormsSheet } from "../client/FormsSheet";
import { PlanOffers } from "./OfferPick";
import {
  PayCard,
  PayColumn,
  PayConfirming,
  PayDone,
  PayFigure,
  PayGone,
  PayHead,
  PayLines,
  PayLoading,
  PayNotice,
  PayRefusal,
  PaySittings,
  PayTerms,
  type PayNext,
} from "./PayParts";
import {
  amountChanged,
  dotsSummary,
  durationText,
  isLapsedRefusal,
  planDots,
  payByText,
  planDueLines,
  quoteRanOut,
  planMoney,
  useQuoteDeadline,
  planPaidLines,
  planClosedWhy,
  rangeText,
  refusalOf,
  refusalWords,
  whenText,
  type ItemCredit,
  type Refusal,
} from "./payWords";
import { POLL_MS, errorCode, usePayRefresh, useSlow } from "./usePay";

type Step = "review" | "card" | "confirming";

export interface PlanPayProps {
  sessionPlanId: number;
  conversationId: number;
  /** Close the sheet. */
  onClose: () => void;
  /** Set while a payment is being prepared: the sheet must not close under it. */
  onBusy?: (busy: boolean) => void;
  /**
   * The sheet asks this first when it is told to close. Answer true to keep it open (Escape or a tap
   * outside on "Decline this quote?" means Keep it).
   */
  closeGuard?: MutableRefObject<
    ((reason?: SheetCloseReason) => boolean) | null
  >;
}

export function PlanPay({
  sessionPlanId,
  conversationId,
  onClose,
  onBusy,
  closeGuard,
}: PlanPayProps) {
  const [step, setStep] = useState<Step>("review");
  const [checkout, setCheckout] = useState<{
    secret: string;
    total: number;
  } | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [declining, setDeclining] = useState(false);
  const [paidHere, setPaidHere] = useState(false);
  const [formsOpen, setFormsOpen] = useState(false);
  const prepared = useRef<{ secret: string; total: number } | null>(null);
  const slowRef = useRef(false);

  const query = trpc.sessionPlans.getById.useQuery(
    { sessionPlanId },
    {
      refetchInterval: q =>
        !slowRef.current &&
        (step === "confirming" || q.state.data?.paymentState) &&
        q.state.data?.status === "pending"
          ? POLL_MS
          : false,
    }
  );
  const offerQuote = trpc.sessionPlans.offerOptions.useQuery(
    { sessionPlanId },
    { retry: false }
  );
  const accept = trpc.sessionPlans.accept.useMutation();
  const decline = trpc.sessionPlans.decline.useMutation();

  const plan = query.data;
  const paid = !!plan && (plan.depositRecorded || plan.status === "accepted");
  const waiting =
    !!plan &&
    !paid &&
    plan.status === "pending" &&
    (step === "confirming" || !!plan.paymentState);
  const slow = useSlow(waiting);
  slowRef.current = slow;
  usePayRefresh(waiting || (paid && paidHere));
  // A held quote that runs out while this is open closes here at once, the card form included: it is
  // asked about again first, so a payment that went through just before is shown as confirming.
  const [, setDeadlineSeen] = useState(0);
  useQuoteDeadline(plan?.status === "pending" ? plan.expiresAt : null, () => {
    void query.refetch().finally(() => setDeadlineSeen(n => n + 1));
  });

  if (closeGuard)
    closeGuard.current = reason => {
      if (declining && reason !== "back" && reason !== "button") {
        setDeclining(false);
        return true;
      }
      return false;
    };

  const refresh = () => {
    setRefusal(null);
    void query.refetch();
    void offerQuote.refetch();
  };

  if (!plan) {
    if (query.isLoading)
      return (
        <PayColumn state="loading">
          <PayLoading label="Opening your quote" />
        </PayColumn>
      );
    const code = errorCode(query.error);
    if (code === "NOT_FOUND" || code === "FORBIDDEN")
      return (
        <PayColumn state="gone">
          <PayGone
            title="We could not find that quote"
            text="Nothing was charged. Open your messages for the latest quote from your artist."
          >
            <Button kind="white" big block onClick={onClose}>
              Close
            </Button>
          </PayGone>
        </PayColumn>
      );
    return (
      <PayColumn state="loading">
        <PayNotice
          action={
            <Button small onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        >
          {refusalOf(query.error).text}
        </PayNotice>
      </PayColumn>
    );
  }

  const artist = plan.artist?.name || "Your artist";
  const first = artist.split(" ")[0] || artist;
  // The server's quote for the offer in use: its credit, and each sitting's share of it.
  const applied = offerQuote.data?.applied as
    | { creditCents?: number; items?: ItemCredit[] }
    | null
    | undefined;
  const credit = plan.offerSummary?.creditCents ?? applied?.creditCents ?? 0;
  // the deposit before the voucher, as the server read it when the voucher was applied
  const m = planMoney(
    plan,
    Number(credit) || 0,
    Array.isArray(applied?.items) ? applied.items : null,
    plan.offerSummary ?? null
  );
  const many = m.items.length > 1;
  const sub = `${plan.projectName || "Your tattoo"}, ${
    many
      ? `${m.items.length} sittings`
      : m.items[0]
        ? durationText(m.items[0].durationMinutes)
        : "one sitting"
  }`;
  const head = <PayHead name={artist} avatar={plan.artist?.avatar} sub={sub} />;
  const message =
    conversationId > 0 ? (
      <Button
        kind="white"
        big
        block
        icon="message"
        href={`/chat/${conversationId}`}
      >
        Message {first}
      </Button>
    ) : null;
  const close = (
    <Button kind={message ? "quiet" : "white"} big block onClick={onClose}>
      Close
    </Button>
  );

  if (paid) {
    const firstSitting = m.items[0];
    // forms are made when the deposit books the sittings: the first thing left to do, when any
    const formsLeft = plan.unsignedFormCount ?? 0;
    const formsSitting = plan.unsignedFormAppointmentId ?? null;
    const formsItem = plan.items.find(i => i.appointmentId === formsSitting);
    const next: PayNext[] = [];
    if (formsLeft > 0 && formsSitting)
      next.push({
        title: "Sign your forms",
        sub:
          formsLeft === 1
            ? `One form for ${first}, before your sitting`
            : `${formsLeft} forms for ${first}, before your sitting`,
        icon: "sign",
        onClick: () => setFormsOpen(true),
      });
    if (conversationId > 0)
      next.push({
        title: "Your booking",
        sub: "Dates, forms and payments in one place",
        icon: "calendar",
        href: `/projects/${conversationId}`,
      });
    return (
      <PayColumn state="paid" fresh={paidHere}>
        {head}
        <PayDone
          title={many ? "Dates booked" : "Date booked"}
          caption={
            firstSitting
              ? `${many ? "First sitting " : ""}${whenText(firstSitting.startsAt)}`
              : undefined
          }
          next={next}
          onDone={onClose}
        >
          <PayLines model={planPaidLines(m)} label="The price" />
          <PaySittings dots={planDots(m, true)} summary={dotsSummary(m)} />
        </PayDone>
        {/* mounted only while a sitting has forms to sign, so a paid quote without any reads nothing */}
        {formsSitting ? (
          <FormsSheet
            open={formsOpen}
            onClose={() => setFormsOpen(false)}
            appointmentId={formsSitting}
            artistName={artist}
            sittingLine={
              formsItem
                ? rangeText(formsItem.startsAt, formsItem.durationMinutes)
                : null
            }
            onSigned={() => void query.refetch()}
          />
        ) : null}
      </PayColumn>
    );
  }

  if (plan.status === "declined")
    return (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="You declined this quote"
          text={`Nothing was charged. Message ${first} if you change your mind.`}
        >
          {message}
          {close}
        </PayGone>
      </PayColumn>
    );
  const closedWhy = planClosedWhy(plan);
  if (closedWhy === "taken")
    return (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="This time was booked by someone else"
          text={`Nothing was charged. Message ${first} about another time.`}
        >
          {message}
          {close}
        </PayGone>
      </PayColumn>
    );
  if (closedWhy === "refundTaken" || closedWhy === "refundClosed")
    return (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="Your deposit is on its way back"
          text={`${
            closedWhy === "refundTaken"
              ? "This time was taken just before your payment"
              : "This quote was closed just before your payment"
          }, so nothing was booked. Everything you paid, booking fee included, is being refunded to the card you used. Refunds usually show within 5 to 10 business days. Message ${first} about another time.`}
        >
          {message}
          {close}
        </PayGone>
      </PayColumn>
    );
  if (plan.status === "withdrawn")
    return (
      <PayColumn state="gone">
        {head}
        <PayGone
          title={`${first} took this quote back`}
          text={`Nothing was charged. Message ${first} to sort out new dates.`}
        >
          {message}
          {close}
        </PayGone>
      </PayColumn>
    );
  // a held quote whose time ran out: closed at once here, before the server's lapse run, and also
  // when the server refused it as lapsed while this device's clock still had time left
  if (
    plan.status === "lapsed" ||
    (plan.status === "pending" &&
      !waiting &&
      (plan.lapsed || quoteRanOut(plan.expiresAt) || isLapsedRefusal(refusal)))
  )
    return (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="This quote has lapsed"
          text={`The deposit was not paid in time, so its dates are free again. Nothing was charged. Ask ${first} for new dates.`}
        >
          {message}
          {close}
        </PayGone>
      </PayColumn>
    );
  if (plan.status !== "pending")
    return (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="This booking was refunded"
          text={`The refund goes back the way you paid. Message ${first} if anything looks wrong.`}
        >
          {message}
          {close}
        </PayGone>
      </PayColumn>
    );

  if (waiting)
    return (
      <PayColumn state="confirming">
        {head}
        <PayConfirming
          cents={checkout?.total ?? m.todayCents}
          unverified={plan.paymentState === "unverified"}
          slow={slow}
          checking={query.isFetching}
          onCheck={() => void query.refetch()}
        >
          <Button kind="quiet" big block onClick={onClose}>
            Close. Your bookings update once it is confirmed
          </Button>
        </PayConfirming>
      </PayColumn>
    );

  if (step === "card" && checkout)
    return (
      <PayColumn state="card">
        {head}
        <PayFigure cents={checkout.total} caption="today, by card" />
        <PayCard
          clientSecret={checkout.secret}
          amountCents={checkout.total}
          artistName={artist}
          onBack={() => setStep("review")}
          onComplete={() => {
            setStep("confirming");
            setPaidHere(true);
            void query.refetch();
          }}
        />
      </PayColumn>
    );

  if (!plan.requiresDeposit)
    return (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="There is a newer copy of this quote"
          text="Nothing was charged here. Open the latest quote in your messages to pay its deposit."
        >
          {message}
          {close}
        </PayGone>
      </PayColumn>
    );

  const lines = planDueLines(m);
  const payBy = payByText(plan.expiresAt);
  const card = m.todayCents > 0;
  const voucher = m.creditCents > 0;
  const caption = many
    ? `today, to book ${m.items.length === 2 ? "both" : `all ${m.items.length}`} dates`
    : m.items[0]
      ? `today, to book ${whenText(m.items[0].startsAt)}`
      : "today, to book your sitting";

  return (
    <PayColumn state="due" busy={accept.isPending}>
      {head}
      <PayFigure cents={m.todayCents} caption={caption} />
      {refusal ? (
        <PayRefusal
          refusal={{ ...refusal, text: refusalWords(refusal) }}
          refreshing={query.isFetching}
          onRefresh={refresh}
          other={
            refusal.kind === "taken" && conversationId > 0 ? (
              <Button small icon="message" href={`/chat/${conversationId}`}>
                Message {first}
              </Button>
            ) : undefined
          }
        />
      ) : null}
      <PayLines model={lines} label="The price" />
      <PaySittings dots={planDots(m, false)} summary={dotsSummary(m)} />
      <PlanOffers sessionPlanId={sessionPlanId} onChanged={refresh} />
      <PayTerms>
        {payBy ? `${payBy}. ` : ""}
        {card || voucher
          ? "The deposit comes off your price. Deposits are non-refundable under the booking terms. "
          : "Nothing is paid today. "}
        Each sitting’s balance is paid on its day, with its own booking fee.
      </PayTerms>
      {declining ? (
        <Card
          className="tf-pay-decline"
          role="group"
          aria-label="Decline this quote?"
        >
          <h2 className="tf-pay-decline-title">Decline this quote?</h2>
          <p className="tf-pay-decline-text">
            {first} will see that you declined. Nothing is charged.
          </p>
          <Button
            big
            block
            kind="white"
            onClick={() => setDeclining(false)}
            autoFocus
          >
            Keep it
          </Button>
          <SlideBar
            danger
            label="Slide to decline the quote"
            busyLabel="Declining"
            doneLabel="Declined"
            toast={`Quote declined. ${first} has been told`}
            onConfirm={async () => {
              try {
                await decline.mutateAsync({ sessionPlanId });
                return { ok: true };
              } catch (e) {
                setDeclining(false);
                setRefusal(refusalOf(e, first));
                void query.refetch();
                return { ok: false, quiet: true };
              }
            }}
            after={() => {
              void query.refetch();
              onClose();
            }}
          />
        </Card>
      ) : (
        <div className="tf-pay-quiet">
          <Button kind="quiet" onClick={() => setDeclining(true)}>
            Decline quote
          </Button>
        </div>
      )}
      {declining ? null : (
        <SheetFoot>
          <SlideBar
            label={
              card
                ? `Slide to pay ${formatAud(m.todayCents)}`
                : voucher
                  ? "Slide to book with your voucher"
                  : "Slide to book"
            }
            busyLabel={card ? "Getting the card form ready" : "Booking"}
            doneLabel={card ? "Card details next" : "Confirming"}
            hint={
              card
                ? "Your card details come next, on Stripe’s secure form."
                : voucher
                  ? "Your voucher covers the deposit. Nothing is charged to a card."
                  : "No deposit is needed for these dates."
            }
            onConfirm={async () => {
              setRefusal(null);
              onBusy?.(true);
              try {
                const result = await accept.mutateAsync({ sessionPlanId });
                prepared.current = result.clientSecret
                  ? { secret: result.clientSecret, total: result.totalCents }
                  : null;
                // Stripe's form only ever opens for the amount the client slid to agree to.
                if (
                  prepared.current &&
                  prepared.current.total !== m.todayCents
                ) {
                  setRefusal(amountChanged(prepared.current.total));
                  prepared.current = null;
                  void query.refetch();
                  void offerQuote.refetch();
                  return { ok: false, quiet: true };
                }
                return { ok: true };
              } catch (e) {
                setRefusal(refusalOf(e, first));
                void query.refetch();
                void offerQuote.refetch();
                return { ok: false, quiet: true };
              } finally {
                onBusy?.(false);
              }
            }}
            after={() => {
              const next = prepared.current;
              if (next) {
                setCheckout(next);
                setStep("card");
              } else {
                setPaidHere(true);
                setStep("confirming");
              }
              void query.refetch();
            }}
          />
        </SheetFoot>
      )}
    </PayColumn>
  );
}
