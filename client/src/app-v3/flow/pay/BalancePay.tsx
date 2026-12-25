/**
 * One sitting's balance, for a signed-in client: funnel.getBalanceInfo for what is owed, then
 * appointments.createBalancePaymentIntent (or, with offers on, offers.balanceCheckout) for Stripe.
 * The client sends only the sitting's id and the offer it picked. Paid is the server's
 * "fully_paid", read after the webhook; until then the sheet says Confirming.
 */
import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import {
  readerElsewhere,
  zoneName,
} from "@/features/workspace/bookingPresentation";
import { getBusinessTimezone } from "@shared/utils/timezone";
import { Button } from "../controls";
import { formatAud } from "../money";
import { SheetFoot } from "../Sheet";
import { SlideBar } from "../SlideBar";
import { BalanceOffers, useOfferBalance } from "./OfferPick";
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
  PayTerms,
} from "./PayParts";
import {
  amountChanged,
  balanceLines,
  dayText,
  refusalOf,
  type Refusal,
} from "./payWords";
import {
  POLL_MS,
  payMarkKey,
  usePayMark,
  usePayRefresh,
  useSlow,
} from "./usePay";

type Step = "review" | "card" | "confirming";

export interface BalancePayProps {
  appointmentId: number;
  artistName: string;
  projectName: string;
  onClose: () => void;
  onBusy?: (busy: boolean) => void;
  /** Stripe's form (or the voucher) has sent the payment; the server has not shown it yet. */
  onSent?: () => void;
}

/**
 * "the balance for Thu 24 Dec", or plain words when the server has no date. The day is the artist's
 * (their zone when the server sends it, else the business default), named when the client is elsewhere.
 */
export function balanceCaption(
  selectedDate?: string | null,
  timeZone?: string | null
): string {
  if (!selectedDate || selectedDate === "TBC")
    return "the balance for your sitting";
  const t = Date.parse(selectedDate);
  return Number.isNaN(t)
    ? "the balance for your sitting"
    : `the balance for ${dayText(new Date(t), getBusinessTimezone(timeZone))}${
        timeZone && readerElsewhere(timeZone) ? `, ${zoneName(timeZone)}` : ""
      }`;
}

export function BalancePay({
  appointmentId,
  artistName,
  projectName,
  onClose,
  onBusy,
  onSent,
}: BalancePayProps) {
  // A payment sent from this tab and not yet shown by the server opens as Confirming again.
  const sent = usePayMark(payMarkKey.balance(appointmentId));
  const [step, setStep] = useState<Step>(() =>
    sent.mark ? "confirming" : "review"
  );
  const [checkout, setCheckout] = useState<{
    secret: string;
    total: number;
  } | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [paidHere, setPaidHere] = useState(() => !!sent.mark);
  const [withoutOffers, setWithoutOffers] = useState(false);
  const prepared = useRef<
    { secret: string; total: number } | "confirmed" | null
  >(null);
  const slowRef = useRef(false);

  const offersList = trpc.offers.list.useQuery(undefined, { retry: false });
  const offersOn = !!offersList.data?.enabled && !withoutOffers;
  const info = trpc.funnel.getBalanceInfo.useQuery(
    { bookingId: appointmentId },
    {
      enabled: appointmentId > 0,
      refetchInterval: q =>
        step === "confirming" &&
        !slowRef.current &&
        q.state.data?.status !== "fully_paid"
          ? POLL_MS
          : false,
    }
  );
  const offers = useOfferBalance({
    bookingId: appointmentId,
    enabled: offersOn,
  });
  const create = trpc.appointments.createBalancePaymentIntent.useMutation();

  const data = info.data;
  const paid = data?.status === "fully_paid";
  const waiting = step === "confirming" && !paid && data?.status !== "refunded";
  const slow = useSlow(waiting, sent.slowMs);
  slowRef.current = slow;
  usePayRefresh(waiting || (paid && paidHere));
  const forget = sent.clear;
  useEffect(() => {
    if (paid || data?.status === "refunded") forget();
  }, [paid, data?.status, forget]);

  const name = artistName || data?.artistName || "Your artist";
  const first = name.split(" ")[0] || name;
  const head = (
    <PayHead name={name} avatar={data?.artistImage} sub={projectName} />
  );
  const refresh = () => {
    setRefusal(null);
    void info.refetch();
    if (offersOn) void offers.query.refetch();
  };

  if (info.isLoading || offersList.isLoading)
    return (
      <PayColumn state="loading">
        {head}
        <PayLoading label="Checking what is owed" />
      </PayColumn>
    );
  if (info.error)
    return (
      <PayColumn state="loading">
        {head}
        <PayNotice
          action={
            <Button small onClick={() => void info.refetch()}>
              Try again
            </Button>
          }
        >
          {refusalOf(info.error).text}
        </PayNotice>
      </PayColumn>
    );

  if (paid)
    return (
      <PayColumn state="paid" fresh={paidHere}>
        {head}
        <PayDone
          title="Paid in full"
          caption={`Thank you. ${first} can see it now.`}
          onDone={onClose}
        />
      </PayColumn>
    );

  if (waiting)
    return (
      <PayColumn state="confirming">
        {head}
        <PayConfirming
          cents={checkout?.total ?? sent.mark?.total}
          slow={slow}
          checking={info.isFetching}
          onCheck={() => void info.refetch()}
        >
          <Button kind="quiet" big block onClick={onClose}>
            Close. Your bookings update once it is confirmed
          </Button>
        </PayConfirming>
      </PayColumn>
    );

  if (!data)
    return (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="This sitting is no longer booked"
          text={`There is nothing to pay here. Message ${first} if that looks wrong.`}
        >
          <Button kind="white" big block onClick={onClose}>
            Close
          </Button>
        </PayGone>
      </PayColumn>
    );
  if (data.status === "refunded")
    return (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="This sitting was refunded"
          text={`There is nothing to pay. Message ${first} if anything looks wrong.`}
        >
          <Button kind="white" big block onClick={onClose}>
            Close
          </Button>
        </PayGone>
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
          artistName={name}
          onBack={() => setStep("review")}
          onComplete={() => {
            sent.save(checkout.total);
            onSent?.();
            setPaidHere(true);
            setStep("confirming");
            void info.refetch();
          }}
        />
        {offersOn && offers.active ? (
          <Button
            kind="quiet"
            block
            disabled={offers.cancelling}
            onClick={() => {
              offers.cancel();
              setCheckout(null);
              setStep("review");
            }}
          >
            Cancel checkout and release the offer
          </Button>
        ) : null}
      </PayColumn>
    );

  if (data.remainingBalanceCents <= 0)
    return (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="Nothing to pay right now"
          text={`There is no balance owing on this sitting. ${first} will send a request if that changes.`}
        >
          <Button kind="white" big block onClick={onClose}>
            Close
          </Button>
        </PayGone>
      </PayColumn>
    );

  const quote = offersOn ? offers.quote : null;
  if (offersOn && offers.firstLoad)
    return (
      <PayColumn state="loading">
        {head}
        <PayLoading label="Checking your offers" />
      </PayColumn>
    );
  const total = quote ? quote.totalCents : data.clientTotalCents;
  const lines = quote
    ? balanceLines({
        dueCents: quote.due,
        discountCents: quote.discountCents,
        creditCents: quote.creditCents,
        feeCents: quote.platformFeeCents,
        totalCents: quote.totalCents,
      })
    : balanceLines({
        dueCents: data.remainingBalanceCents,
        feeCents: data.platformFeeCents,
        totalCents: data.clientTotalCents,
      });
  const offersError = offersOn ? offers.query.error : null;
  const card = total > 0;
  const ready = !offersOn || offers.ready;
  // the words on this sheet: refused, and read again here, if the artist has changed them since
  const policyShown = data.cancellationPolicy?.text;

  return (
    <PayColumn state="due" busy={create.isPending || offers.starting}>
      {head}
      <PayFigure
        cents={total}
        caption={balanceCaption(data.selectedDate, data.sessionTimeZone)}
      />
      {refusal ? (
        <PayRefusal
          refusal={refusal}
          refreshing={info.isFetching}
          onRefresh={refresh}
        />
      ) : null}
      {offersError && !refusal ? (
        <PayRefusal
          refusal={refusalOf(offersError)}
          refreshing={offers.query.isFetching}
          onRefresh={refresh}
          other={
            offers.unavailable ? (
              <Button small kind="quiet" onClick={() => setWithoutOffers(true)}>
                Pay without an offer
              </Button>
            ) : null
          }
        />
      ) : null}
      <PayLines
        model={lines}
        label="This payment"
        busy={offersOn && offers.pricing}
      />
      {offersOn ? <BalanceOffers offers={offers} /> : null}
      <PayTerms>This pays the balance of this sitting in full.</PayTerms>
      <PayPolicy policy={data.cancellationPolicy} />
      <SheetFoot>
        <SlideBar
          disabled={!ready}
          label={
            card
              ? `Slide to pay ${formatAud(total)}`
              : "Slide to pay with your voucher"
          }
          busyLabel={card ? "Getting the card form ready" : "Paying"}
          doneLabel={card ? "Card details next" : "Confirming"}
          hint={
            card
              ? "Your card details come next, on Stripe’s secure form."
              : "Your offer covers the balance. Nothing is charged to a card."
          }
          onConfirm={async () => {
            setRefusal(null);
            onBusy?.(true);
            try {
              if (offersOn) {
                const r = await offers.start(policyShown);
                prepared.current = r.confirmed
                  ? "confirmed"
                  : r.clientSecret
                    ? { secret: r.clientSecret, total: r.totalCents }
                    : null;
              } else {
                const r = await create.mutateAsync({
                  appointmentId,
                  policyShown,
                });
                prepared.current = {
                  secret: r.clientSecret,
                  total: r.totalCents,
                };
              }
              if (!prepared.current)
                return {
                  ok: false,
                  error:
                    "Card checkout is not available right now. Nothing was charged.",
                };
              // Stripe's form only ever opens for the amount the client slid to agree to.
              if (
                prepared.current !== "confirmed" &&
                prepared.current.total !== total
              ) {
                setRefusal(amountChanged(prepared.current.total));
                prepared.current = null;
                void info.refetch();
                if (offersOn) void offers.query.refetch();
                return { ok: false, quiet: true };
              }
              return { ok: true };
            } catch (e) {
              setRefusal(refusalOf(e));
              void info.refetch();
              if (offersOn) void offers.query.refetch();
              return { ok: false, quiet: true };
            } finally {
              onBusy?.(false);
            }
          }}
          after={() => {
            const next = prepared.current;
            if (next === "confirmed") {
              sent.save(0);
              onSent?.();
              setPaidHere(true);
              setStep("confirming");
            } else if (next) {
              setCheckout(next);
              setStep("card");
            }
            void info.refetch();
          }}
        />
      </SheetFoot>
    </PayColumn>
  );
}
