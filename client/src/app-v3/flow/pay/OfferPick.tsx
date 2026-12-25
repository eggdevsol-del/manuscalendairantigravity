/**
 * Vouchers and discounts inside the Pay sheet. The same procedures and inputs the older checkout
 * used (sessionPlans.offerOptions / setOffer / cancelOfferCheckout for a quote, offers.balanceQuote /
 * balanceCheckout / cancelBalanceCheckout for a balance); only the drawing is new. A choice the
 * server says cannot be used is shown greyed with the server's reason.
 */
import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import { OFFER_TERMS } from "@shared/offerRules";
import { Button, Chips, type ChipOption } from "../controls";
import { formatAud } from "../money";
import { PayNotice } from "./PayParts";
import { refusalOf } from "./payWords";

interface Choice {
  id: number;
  name: string;
  reason: string | null;
}

const NONE = 0;

/** Pick one offer, or none. Locked while a checkout is open. */
function OfferChips({
  choices,
  value,
  locked,
  onPick,
}: {
  choices: readonly Choice[];
  value: number | null;
  locked: boolean;
  onPick: (id: number | null) => void;
}) {
  const options: ChipOption<number>[] = [
    { value: NONE, label: "No offer", disabled: locked },
    ...choices.map(c => ({
      value: Number(c.id),
      label: c.name,
      sub: c.reason || undefined,
      icon: "tag" as const,
      disabled: locked || !!c.reason,
    })),
  ];
  return (
    <Chips
      label="Use an offer"
      options={options}
      value={value ?? NONE}
      onChange={v => onPick(v ? v : null)}
    />
  );
}

/** A quote's offers: apply a voucher or discount to its deposit before paying. */
export function PlanOffers({
  sessionPlanId,
  onChanged,
}: {
  sessionPlanId: number;
  onChanged: () => void;
}) {
  const query = trpc.sessionPlans.offerOptions.useQuery(
    { sessionPlanId },
    { retry: false }
  );
  const change = trpc.sessionPlans.setOffer.useMutation({
    onSuccess: () => {
      void query.refetch();
      onChanged();
    },
  });
  const cancel = trpc.sessionPlans.cancelOfferCheckout.useMutation({
    onSuccess: () => {
      void query.refetch();
      onChanged();
    },
  });
  const data = query.data;
  if (!data?.choices.length) return null;
  const applied = data.applied as
    | { offerId?: number; discountCents?: number; creditCents?: number }
    | null
    | undefined;
  const failed = change.error || cancel.error;
  return (
    <section className="tf-pay-offers" aria-label="Your offers">
      <p className="tf-over">Your offers</p>
      <OfferChips
        choices={data.choices as Choice[]}
        value={applied?.offerId ?? null}
        locked={change.isPending || !!data.checkoutStarted}
        onPick={offerId => change.mutate({ sessionPlanId, offerId })}
      />
      {applied ? (
        <p className="tf-pay-small tf-pay-small--left">
          {applied.discountCents
            ? `${formatAud(applied.discountCents)} discount applied`
            : `${formatAud(applied.creditCents || 0)} voucher credit applied`}
          . Kept for you until this booking is paid or cancelled.
        </p>
      ) : null}
      {data.checkoutStarted ? (
        <Button
          kind="quiet"
          small
          disabled={cancel.isPending}
          onClick={() => cancel.mutate({ sessionPlanId })}
        >
          Cancel checkout to change offer
        </Button>
      ) : null}
      {failed ? <PayNotice>{refusalOf(failed).text}</PayNotice> : null}
      <p className="tf-pay-small tf-pay-small--left">{OFFER_TERMS}</p>
    </section>
  );
}

/** What offers.balanceQuote prices: the balance before and after an offer, and its booking fee. */
export interface OfferQuote {
  due: number;
  discountCents: number;
  creditCents: number;
  cashCents: number;
  platformFeeCents: number;
  totalCents: number;
  offerId: number | null;
}

/**
 * The offers path of a balance: the quote for the chosen offer (or none), and starting or
 * cancelling its checkout. Shared by the balance sheet and the token pages.
 */
export function useOfferBalance(input: {
  bookingId: number;
  requestId?: number;
  enabled: boolean;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const query = trpc.offers.balanceQuote.useQuery(
    {
      bookingId: input.bookingId,
      requestId: input.requestId,
      offerId: selected,
    },
    {
      enabled: input.enabled && input.bookingId > 0,
      retry: false,
      // A new choice keeps the last price on screen (and the chips under the finger) until the
      // server prices it; the slide waits for it.
      placeholderData: prev => prev,
    }
  );
  // An offer the server cannot price falls back to no offer, once; a failure with no offer is shown
  // with a way to pay without offers.
  const failed = !!query.error && !query.isFetching;
  useEffect(() => {
    if (failed && selected != null) setSelected(null);
  }, [failed, selected]);
  const create = trpc.offers.balanceCheckout.useMutation();
  const cancel = trpc.offers.cancelBalanceCheckout.useMutation({
    onSuccess: () => {
      create.reset();
      void query.refetch();
    },
  });
  const quote = (query.data?.quote ?? null) as OfferQuote | null;
  const active = !!query.data?.active;
  const offerId = active ? (quote?.offerId ?? null) : selected;
  const pricing = query.isPlaceholderData || query.isFetching;
  return {
    query,
    quote,
    active,
    /** The quote on screen is the server's price for the choice shown: the slide may go. */
    ready: !!quote && !pricing && !query.error,
    /** The server is pricing a new choice. */
    pricing,
    /** The first read is still out: nothing to draw yet. */
    firstLoad: query.isLoading && !query.data,
    /** The quote cannot be read even with no offer: pay without offers instead. */
    unavailable: failed && selected == null && !active,
    choices: (query.data?.choices ?? []) as Choice[],
    offerId,
    select: setSelected,
    /** Start the checkout for the chosen offer, under the cancellation policy on the screen. */
    start: (policyShown?: string) =>
      create.mutateAsync({
        bookingId: input.bookingId,
        requestId: input.requestId,
        offerId,
        policyShown,
      }),
    starting: create.isPending,
    cancel: () => cancel.mutate({ bookingId: input.bookingId }),
    cancelling: cancel.isPending,
    cancelError: cancel.error,
  };
}

export type OfferBalance = ReturnType<typeof useOfferBalance>;

/** The chooser for a balance's offers, with Cancel checkout while one is open. */
export function BalanceOffers({ offers }: { offers: OfferBalance }) {
  if (!offers.choices.length && !offers.active) return null;
  return (
    <section className="tf-pay-offers" aria-label="Your offers">
      <p className="tf-over">Your offers</p>
      {offers.choices.length ? (
        <OfferChips
          choices={offers.choices}
          value={offers.offerId}
          locked={offers.active || offers.starting}
          onPick={offers.select}
        />
      ) : null}
      {offers.active ? (
        <Button
          kind="quiet"
          small
          disabled={offers.cancelling}
          onClick={offers.cancel}
        >
          Cancel checkout to change offer
        </Button>
      ) : null}
      {offers.cancelError ? (
        <PayNotice>{refusalOf(offers.cancelError).text}</PayNotice>
      ) : null}
      <p className="tf-pay-small tf-pay-small--left">{OFFER_TERMS}</p>
    </section>
  );
}

/* ---------------------------------------------------------------- an offered earlier time */

/**
 * The ways to take an offered time (a waitlist offer or a last-minute slot). As a new booking it goes
 * to the deposit, like any quote; instead of a booked sitting of the same length it moves that sitting
 * (waitlist.takeAsMove) and asks for no deposit, because the one already paid stays with the sitting.
 * The move is shown only when there is such a sitting, and only the client chooses it.
 */
export function OfferTakeWays({
  moveFrom,
  busy,
  pending,
  onDeposit,
  onMove,
}: {
  /** The booked sitting this time could replace ("Thu 24 Dec, 10:00 am"); null when none. */
  moveFrom: string | null;
  busy: boolean;
  /** Which way is being sent, for the button's words. */
  pending: "deposit" | "move" | null;
  onDeposit: () => void;
  onMove: () => void;
}) {
  return (
    <div className="tf-stack" role="group" aria-label="Ways to take this time">
      {moveFrom ? (
        <>
          <Button kind="primary" big block disabled={busy} onClick={onMove}>
            {pending === "move"
              ? "Moving your booking…"
              : "Take it instead of my booking"}
          </Button>
          <p className="tf-pay-small tf-pay-small--left">
            Your {moveFrom} sitting moves to this time. The deposit and payments
            you have made stay with it, so there is nothing to pay now.
          </p>
        </>
      ) : null}
      <Button
        kind={moveFrom ? undefined : "primary"}
        big
        block
        disabled={busy}
        onClick={onDeposit}
      >
        {pending === "deposit"
          ? "Checking the time…"
          : moveFrom
            ? "Take it as a new booking, review the deposit"
            : "Take it, review the deposit"}
      </Button>
    </div>
  );
}
