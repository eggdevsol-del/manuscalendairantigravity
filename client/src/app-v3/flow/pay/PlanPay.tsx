/**
 * A quote's deposit: the whole Pay drawing for sessionPlans.getById. The client only ever sends the
 * plan's id (sessionPlans.accept); every amount is the server's. Paid is only what the server
 * records after Stripe's webhook: until then the sheet says Confirming and keeps asking.
 *
 * BookNowPay is the same drawing for a service booked without a quote: the client sends the service,
 * the opening they picked and the figures they were shown (sessionPlans.createFromService), the server
 * prices it from the artist's own rows and holds the time, and the card form opens for the server's
 * figure only. From there it is this plan's Pay sheet, from the card step.
 */
import { useId, useRef, useState, type MutableRefObject } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { parseDateOfBirth } from "@shared/age";
import type { CancellationPolicy } from "@shared/cancellationPolicy";
import { LegalConsent } from "../../pages/Legal";
import { Button, Card, Check, TextField } from "../controls";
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
  PayPolicy,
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
import {
  POLL_MS,
  errorCode,
  usePayRefresh,
  usePickRequestId,
  useSlow,
} from "./usePay";
import {
  bookNowPlan,
  bookNowRefusal,
  heldUntilText,
  planTitle,
  planZone,
  type BookNowPick,
} from "./payWords";
import { accountNeedsDob } from "../public/request";
import { ZoneNote } from "./ZoneNote";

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
  /**
   * A checkout the server has just started for this plan (book now): the sheet opens on Stripe's form
   * for exactly this amount, which the client already slid to agree to.
   */
  startCheckout?: { secret: string; total: number } | null;
}

export function PlanPay({
  sessionPlanId,
  conversationId,
  onClose,
  onBusy,
  closeGuard,
  startCheckout,
}: PlanPayProps) {
  const [step, setStep] = useState<Step>(startCheckout ? "card" : "review");
  const [checkout, setCheckout] = useState<{
    secret: string;
    total: number;
  } | null>(startCheckout ?? null);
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
  // a service booked without a quote: its time is held by holdUntil, not a quote's expiry
  const bookNow = plan?.source === "booknow";
  const holdUntil = bookNow ? (plan?.holdUntil ?? null) : null;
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
  useQuoteDeadline(
    plan?.status === "pending" ? (bookNow ? holdUntil : plan.expiresAt) : null,
    () => {
      void query.refetch().finally(() => setDeadlineSeen(n => n + 1));
    }
  );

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
  // every date and deadline here is on the artist's clock
  const zone = planZone(plan);
  const sub = `${planTitle(plan)}, ${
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
              ? `${many ? "First sitting " : ""}${whenText(firstSitting.startsAt, zone)}`
              : undefined
          }
          next={next}
          onDone={onClose}
        >
          <PayLines model={planPaidLines(m)} label="The price" />
          <PaySittings
            dots={planDots(m, true, zone)}
            summary={dotsSummary(m, zone)}
          />
          <ZoneNote timeZone={zone} />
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
                ? rangeText(formsItem.startsAt, formsItem.durationMinutes, zone)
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
          title={bookNow ? "You let this time go" : "You declined this quote"}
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
  // a held book-now time that was not paid for in time, or let go for another pick
  if (
    bookNow &&
    (plan.status === "withdrawn" ||
      (plan.status === "pending" &&
        !waiting &&
        (quoteRanOut(holdUntil) ||
          /no longer held/i.test(refusal?.text ?? ""))))
  )
    return (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="This time is no longer held"
          text={`It was not paid for while it was held, so it is free again. Nothing was charged. Pick another time on ${first}’s page.`}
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
  const payBy = bookNow
    ? heldUntilText(holdUntil, Date.now(), zone)
    : payByText(plan.expiresAt, Date.now(), zone);
  const card = m.todayCents > 0;
  const voucher = m.creditCents > 0;
  const caption = many
    ? `today, to book ${m.items.length === 2 ? "both" : `all ${m.items.length}`} dates`
    : m.items[0]
      ? `today, to book ${whenText(m.items[0].startsAt, zone)}`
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
      <PaySittings
        dots={planDots(m, false, zone)}
        summary={dotsSummary(m, zone)}
      />
      <ZoneNote timeZone={zone} />
      <PlanOffers sessionPlanId={sessionPlanId} onChanged={refresh} />
      <PayTerms>
        {payBy ? `${payBy}. ` : ""}
        {card || voucher
          ? "The deposit comes off your price. "
          : "Nothing is paid today. "}
        Each sitting’s balance is paid on its day, with its own booking fee.
      </PayTerms>
      {card || voucher ? <PayPolicy policy={plan.cancellationPolicy} /> : null}
      {declining ? (
        <Card
          className="tf-pay-decline"
          role="group"
          aria-label={bookNow ? "Let this time go?" : "Decline this quote?"}
        >
          <h2 className="tf-pay-decline-title">
            {bookNow ? "Let this time go?" : "Decline this quote?"}
          </h2>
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
            label={
              bookNow
                ? "Slide to let the time go"
                : "Slide to decline the quote"
            }
            busyLabel={bookNow ? "Letting it go" : "Declining"}
            doneLabel={bookNow ? "Let go" : "Declined"}
            toast={
              bookNow
                ? `Time let go. ${first} can see it in your conversation`
                : `Quote declined. ${first} can see it in your conversation`
            }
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
            {bookNow ? "Let this time go" : "Decline quote"}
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
                const result = await accept.mutateAsync({
                  sessionPlanId,
                  // the words on the sheet: refused if the artist has changed them since
                  policyShown:
                    card || voucher ? plan.cancellationPolicy?.text : undefined,
                });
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

export interface BookNowPayProps {
  /** The artist's link name, as their page has it. */
  artistSlug: string;
  artistName: string;
  artistAvatar?: string | null;
  pick: BookNowPick;
  /** The deposit percentage the page shows: the one checkout charges on the artist's plan. */
  depositPercent: number;
  /** The artist's cancellation policy, as their page has it. */
  policy?: CancellationPolicy | null;
  /** The artist's zone: the picked time is said on their clock. */
  timeZone: string;
  onClose: () => void;
  onBusy?: (busy: boolean) => void;
  /** Back to the times, to pick another. */
  onPickAgain: () => void;
  /** To the request form, when this service cannot be booked without a quote now. */
  onRequest?: () => void;
}

/**
 * Book now: what the picked time comes to, the 18+ check and the terms, then one slide that asks the
 * server to hold the time and start the deposit checkout (sessionPlans.createFromService). The card
 * form opens only for the server's own figure, and only when it is the one the client slid to agree
 * to; then it is the plan's Pay sheet, from the card step.
 */
export function BookNowPay({
  artistSlug,
  artistName,
  artistAvatar,
  pick,
  depositPercent,
  policy,
  timeZone,
  onClose,
  onBusy,
  onPickAgain,
  onRequest,
}: BookNowPayProps) {
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const create = trpc.sessionPlans.createFromService.useMutation();
  const requestId = usePickRequestId(`${pick.serviceName}|${pick.startsAt}`);
  const termsId = useId();
  const [terms, setTerms] = useState(false);
  const [dob, setDob] = useState("");
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  // the server's figure, once it has said a different one: the next slide agrees to it
  const [serverTotal, setServerTotal] = useState<number | null>(null);
  const [booked, setBooked] = useState<{
    planId: number;
    conversationId: number;
    secret: string;
    total: number;
  } | null>(null);
  const prepared = useRef<typeof booked>(null);

  if (booked)
    return (
      <PlanPay
        sessionPlanId={booked.planId}
        conversationId={booked.conversationId}
        startCheckout={{ secret: booked.secret, total: booked.total }}
        onClose={onClose}
        onBusy={onBusy}
      />
    );

  const first = artistName.split(" ")[0] || artistName;
  const m = planMoney(bookNowPlan(pick, depositPercent));
  const today = serverTotal ?? m.todayCents;
  const needsDob = accountNeedsDob(user);
  const dobOk = !needsDob || !!parseDateOfBirth(dob);
  const ready = terms && dobOk;
  const when = rangeText(pick.startsAt, pick.minutes, timeZone);

  return (
    <PayColumn state="due" busy={create.isPending}>
      <PayHead
        name={artistName}
        avatar={artistAvatar}
        sub={`${pick.serviceName}, ${durationText(pick.minutes)}`}
      />
      <PayFigure
        cents={today}
        caption={`today, to book ${whenText(pick.startsAt, timeZone)}`}
      />
      {refusal ? (
        <PayRefusal
          refusal={{ ...refusal, text: refusalWords(refusal) }}
          onRefresh={() => {
            setRefusal(null);
            if (refusal.kind === "time") onPickAgain();
          }}
          other={
            refusal.kind === "time" ? (
              <Button small icon="calendar" onClick={onPickAgain}>
                Pick another time
              </Button>
            ) : refusal.kind === "request" && onRequest ? (
              <Button small icon="send" onClick={onRequest}>
                Send a request
              </Button>
            ) : undefined
          }
        />
      ) : null}
      <PayLines model={planDueLines(m)} label="The price" />
      <Card className="tf-pay-lines" aria-label="Your sitting">
        <p className="tf-sub">{when}</p>
      </Card>
      <PayTerms>
        Sliding holds this time for you for 15 minutes while you pay. The
        deposit comes off your price. The rest is paid on the day, with its own
        booking fee.
      </PayTerms>
      <PayPolicy policy={policy} />
      {needsDob ? (
        <TextField
          label="Date of birth"
          type="date"
          value={dob}
          onChange={setDob}
          hint="Tattoo bookings are for people aged 18 or over. Tattoi keeps it on your account."
        />
      ) : null}
      <div className="pa-terms">
        <Check
          checked={terms}
          labelledBy={termsId}
          onChange={setTerms}
          className="pa-terms-check"
        />
        <p
          id={termsId}
          onClick={e => {
            if ((e.target as Element).closest("a")) return;
            setTerms(t => !t);
          }}
        >
          <LegalConsent />
        </p>
      </div>
      <SheetFoot>
        <SlideBar
          label={`Slide to pay ${formatAud(today)}`}
          busyLabel="Holding your time"
          doneLabel="Card details next"
          disabled={!ready}
          hint={
            ready
              ? "Your card details come next, on Stripe’s secure form."
              : !terms
                ? "Agree to the terms to book."
                : "Add your date of birth to book."
          }
          onConfirm={async () => {
            setRefusal(null);
            onBusy?.(true);
            try {
              const result = await create.mutateAsync({
                artistSlug,
                serviceName: pick.serviceName,
                startsAt: pick.startsAt,
                expectedPriceCents: pick.priceCents,
                expectedMinutes: pick.minutes,
                requestId,
                ...(needsDob ? { birthdate: dob } : {}),
                acceptedTerms: true,
                policyShown: policy?.text,
              });
              // Stripe's form only ever opens for the amount the client slid to agree to
              if (result.totalCents !== today) {
                setServerTotal(result.totalCents);
                setRefusal(amountChanged(result.totalCents));
                return { ok: false, quiet: true };
              }
              prepared.current = {
                planId: result.sessionPlanId,
                conversationId: result.conversationId,
                secret: result.clientSecret,
                total: result.totalCents,
              };
              return { ok: true };
            } catch (e) {
              setRefusal(bookNowRefusal(e, first));
              // the page's figures and its policy are read again, so the next slide agrees to them
              void utils.feed.getPublicArtistProfile.invalidate();
              return { ok: false, quiet: true };
            } finally {
              onBusy?.(false);
              // the booking keeps the date of birth on the account
              if (needsDob) void utils.auth.me.invalidate();
            }
          }}
          after={() => {
            if (prepared.current) setBooked(prepared.current);
          }}
        />
      </SheetFoot>
    </PayColumn>
  );
}
