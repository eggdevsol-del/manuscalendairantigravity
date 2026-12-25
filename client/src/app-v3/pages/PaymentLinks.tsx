/**
 * The public payment pages: /pay/:token (an artist's payment request), /deposit/:token and
 * /balance/:id?token= (the link-based deposit and balance). They draw the same Flow Pay drawing as
 * the sheets, on the wallpaper, for people who may not be signed in. The token is the only thing
 * that opens them; every amount is the server's; paid is only what the server reports after
 * Stripe's webhook. Bank transfer and cash reports stay: they tell the artist, they never mark paid.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRoute, useSearch } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button, Card, CopyButton } from "../flow/controls";
import { FlowScreen, TopBar } from "../flow/FlowScreen";
import { formatAud } from "../flow/money";
import { BalanceOffers, useOfferBalance } from "../flow/pay/OfferPick";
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
  type PayNext,
} from "../flow/pay/PayParts";
import { balanceCaption } from "../flow/pay/BalancePay";
import {
  amountChanged,
  balanceLines,
  refusalOf,
  requestCheckoutRefusal,
  serverSaid,
  whenText,
  type Refusal,
} from "../flow/pay/payWords";
import {
  POLL_MS,
  payMarkKey,
  usePayMark,
  usePayRefresh,
  useSlow,
} from "../flow/pay/usePay";
import { SlideBar } from "../flow/SlideBar";
import { landingFor } from "../design/primitives";

/** Only clients have a bookings page; everyone else goes to their own home. */
const ownPlace = (role?: string | null) =>
  role === "client"
    ? { href: "/bookings", short: "My bookings", open: "Open my bookings" }
    : { href: landingFor(role), short: "Home", open: "Go home" };

/** The page around a token's Pay drawing: the wallpaper, and Sign in, My bookings or Home. */
function PayPage({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return (
    <FlowScreen name="pay" restoreScroll={false}>
      <TopBar
        titleAs="h2"
        right={
          user ? (
            <Button kind="quiet" small href={ownPlace(user.role).href}>
              {ownPlace(user.role).short}
            </Button>
          ) : (
            <Button kind="quiet" small href="/login">
              Sign in
            </Button>
          )
        }
      />
      <div className="tf-pay-page">{children}</div>
    </FlowScreen>
  );
}

/** Where to go once it is paid: bookings when signed in, else signing in. */
function useAfterPaid(): PayNext {
  const { user } = useAuth();
  if (user && user.role !== "client")
    return {
      title: "Home",
      sub: "Back to your own workspace",
      icon: "home",
      href: landingFor(user.role),
    };
  return user
    ? {
        title: "Your bookings",
        sub: "Every date, form and payment",
        icon: "calendar",
        href: "/bookings",
      }
    : {
        title: "Sign in",
        sub: "See your booking and its payments",
        icon: "user",
        href: "/login",
      };
}

/** Back from Stripe with ?redirect_status=succeeded (or our own ?status=success). */
function useReturned(): boolean {
  const search = new URLSearchParams(useSearch());
  return (
    search.get("redirect_status") === "succeeded" ||
    search.get("status") === "success"
  );
}

/* ================================================================ /pay/:token */

export function PaymentRequestPage() {
  const { user } = useAuth();
  const isClient = user?.role === "client";
  const offersList = trpc.offers.list.useQuery(undefined, {
    enabled: isClient,
    retry: false,
  });
  const [, params] = useRoute("/pay/:token");
  const token = params?.token || "";
  const returned = useReturned();
  // A payment sent from this tab and not yet shown by the server opens as Confirming again.
  const sent = usePayMark(payMarkKey.request(token));
  const [submitted, setSubmitted] = useState(returned || !!sent.mark);
  const [withoutOffers, setWithoutOffers] = useState(false);
  const [checkout, setCheckout] = useState<{
    secret: string;
    total: number;
  } | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const prepared = useRef<
    { secret: string; total: number } | "confirmed" | null
  >(null);
  const slowRef = useRef(false);
  const after = useAfterPaid();

  const query = trpc.funnel.getPaymentRequestInfo.useQuery(
    { token },
    {
      enabled: !!token,
      retry: false,
      refetchInterval: q =>
        submitted && !slowRef.current && q.state.data?.error !== "already_paid"
          ? POLL_MS
          : false,
    }
  );
  const create = trpc.funnel.createPaymentRequestCheckout.useMutation();
  const utils = trpc.useUtils();
  const data = query.data;
  const info =
    data &&
    !data.error &&
    data.requestId != null &&
    data.appointmentId != null &&
    data.amountCents != null &&
    data.fees
      ? {
          ...data,
          requestId: data.requestId,
          appointmentId: data.appointmentId,
          amountCents: data.amountCents,
          fees: data.fees,
        }
      : null;
  const offersOn =
    isClient && !!offersList.data?.enabled && !!info && !withoutOffers;
  const offers = useOfferBalance({
    bookingId: info?.appointmentId ?? 0,
    requestId: info?.requestId,
    enabled: offersOn,
  });
  const paid = data?.error === "already_paid";
  const waiting = submitted && !paid;
  const slow = useSlow(waiting, sent.slowMs);
  slowRef.current = slow;
  usePayRefresh(waiting);
  const forget = sent.clear;
  useEffect(() => {
    if (!paid) return;
    forget();
    // Home's "Payment requested" banner reads this list; the paid link leaves it now
    void utils.clientProfile.getMyPaymentRequests.invalidate();
  }, [paid, forget, utils]);
  // Tell the artist the link was opened: once per load, after the page has drawn a payable link.
  // Done here, not when the link is read, so link previews and mail scanners never count. A beacon
  // with nothing to cache or retry, so it goes by the app's client outside React Query (no cache, no
  // global error handling); a miss only leaves "Sent".
  const seenFor = useRef<string | null>(null);
  const payable = !!info;
  useEffect(() => {
    if (!payable || !token || seenFor.current === token) return;
    seenFor.current = token;
    void utils.client.funnel.markPaymentRequestSeen
      .mutate({ token })
      .catch(() => {});
  }, [payable, token, utils]);

  const refresh = () => {
    setRefusal(null);
    void query.refetch();
    if (offersOn) void offers.query.refetch();
  };
  const head = info ? (
    <PayHead
      name={info.artistName || "Your artist"}
      avatar={info.artistImage}
      sub={info.serviceName}
    />
  ) : null;

  let body: ReactNode;
  if (query.isLoading || (isClient && offersList.isLoading)) {
    body = (
      <PayColumn state="loading">
        <PayLoading label="Opening your payment" />
      </PayColumn>
    );
  } else if (paid) {
    body = (
      <PayColumn state="paid" fresh={submitted}>
        <PayDone
          title="Paid"
          caption="Your artist has the payment confirmation."
          next={after}
        />
      </PayColumn>
    );
  } else if (query.error) {
    body = (
      <PayColumn state="loading">
        <PayNotice
          action={
            <Button small onClick={() => void query.refetch()}>
              Check again
            </Button>
          }
        >
          {refusalOf(query.error).text}
        </PayNotice>
      </PayColumn>
    );
  } else if (waiting) {
    // A payment sent from here shows as confirming until the server records it, even when the
    // link reaches its 48 hours (or reads as closed) before Stripe's confirmation lands.
    body = (
      <PayColumn state="confirming">
        {head}
        <PayConfirming
          cents={
            checkout?.total ?? sent.mark?.total ?? info?.fees.clientTotalCents
          }
          slow={slow}
          checking={query.isFetching}
          onCheck={() => void query.refetch()}
        />
      </PayColumn>
    );
  } else if (data?.error === "expired") {
    body = (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="This payment link has expired"
          text="Nothing was charged. Ask your artist for the newest link."
        />
      </PayColumn>
    );
  } else if (data?.error === "cancelled") {
    body = (
      <PayColumn state="gone">
        <PayGone
          title="This payment link was closed"
          text="Your artist closed this link, so nothing will be charged. Ask them if you think you still owe something."
        />
      </PayColumn>
    );
  } else if (!info) {
    body = (
      <PayColumn state="gone">
        <PayGone
          tone="attention"
          title="This payment link isn’t available"
          text="Nothing was charged. Ask your artist to check the request, or try again."
        >
          <Button kind="white" big block onClick={() => void query.refetch()}>
            Check again
          </Button>
        </PayGone>
      </PayColumn>
    );
  } else if (checkout) {
    body = (
      <PayColumn state="card">
        {head}
        <PayFigure cents={checkout.total} caption="today, by card" />
        <PayCard
          clientSecret={checkout.secret}
          amountCents={checkout.total}
          artistName={info.artistName}
          onBack={() => setCheckout(null)}
          onComplete={() => {
            sent.save(checkout.total);
            setSubmitted(true);
            void query.refetch();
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
            }}
          >
            Cancel checkout and release the offer
          </Button>
        ) : null}
      </PayColumn>
    );
  } else {
    const quote = offersOn ? offers.quote : null;
    const total = quote ? quote.totalCents : info.fees.clientTotalCents;
    const lines = quote
      ? balanceLines({
          dueCents: quote.due,
          discountCents: quote.discountCents,
          creditCents: quote.creditCents,
          feeCents: quote.platformFeeCents,
          totalCents: quote.totalCents,
          label: "Requested payment",
        })
      : balanceLines({
          dueCents: info.amountCents,
          feeCents: info.fees.platformFeeCents,
          totalCents: info.fees.clientTotalCents,
          paidSoFarCents: info.paidSoFarCents,
          priceCents: info.totalPriceCents,
          label: "Requested payment",
        });
    const ready = !offersOn || offers.ready;
    const card = total > 0;
    // The sitting's start as an instant, read on the clock of the studio's time zone, so a
    // client in another state sees the time the artist booked. sessionDate is kept for older servers.
    const startsAt = info.sessionStartsAt || info.sessionDate;
    body = (
      <PayColumn state="due" busy={create.isPending || offers.starting}>
        {head}
        <PayFigure
          cents={total}
          caption={
            startsAt
              ? `for your sitting on ${whenText(startsAt, info.sessionTimeZone || undefined)}`
              : "for your appointment"
          }
        />
        {refusal ? (
          <PayRefusal
            refusal={refusal}
            refreshing={query.isFetching}
            onRefresh={refresh}
          />
        ) : offersOn && offers.query.error ? (
          <PayRefusal
            refusal={refusalOf(offers.query.error)}
            refreshing={offers.query.isFetching}
            onRefresh={refresh}
            other={
              offers.unavailable ? (
                <Button
                  small
                  kind="quiet"
                  onClick={() => setWithoutOffers(true)}
                >
                  Pay without an offer
                </Button>
              ) : null
            }
          />
        ) : null}
        <PayLines
          model={lines}
          label="This sitting"
          busy={offersOn && offers.pricing}
        />
        {offersOn ? <BalanceOffers offers={offers} /> : null}
        <PayTerms>
          Your artist asked for this payment. You pay it here by card, with its
          booking fee.
        </PayTerms>
        <PayPolicy policy={info.cancellationPolicy} />
        <div className="tf-pay-actions">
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
                : "Your offer covers this payment. Nothing is charged to a card."
            }
            onConfirm={async () => {
              setRefusal(null);
              try {
                if (offersOn) {
                  const r = await offers.start(info.cancellationPolicy?.text);
                  prepared.current = r.confirmed
                    ? "confirmed"
                    : r.clientSecret
                      ? { secret: r.clientSecret, total: r.totalCents }
                      : null;
                } else {
                  const r = await create.mutateAsync({
                    token,
                    policyShown: info.cancellationPolicy?.text,
                  });
                  if (r.error) {
                    const said = requestCheckoutRefusal(r.error);
                    if (r.error === "payment_confirming") {
                      prepared.current = "confirmed";
                      return { ok: true };
                    }
                    setRefusal(said);
                    void query.refetch();
                    return { ok: false, quiet: true };
                  }
                  prepared.current = r.clientSecret
                    ? { secret: r.clientSecret, total: r.fees.clientTotalCents }
                    : null;
                }
                if (!prepared.current) {
                  setRefusal({
                    kind: "other",
                    text: "Card checkout is not available right now. Nothing was charged.",
                  });
                  return { ok: false, quiet: true };
                }
                // Stripe's form only ever opens for the amount the client slid to agree to.
                if (
                  prepared.current !== "confirmed" &&
                  prepared.current.total !== total
                ) {
                  setRefusal(amountChanged(prepared.current.total));
                  prepared.current = null;
                  void query.refetch();
                  if (offersOn) void offers.query.refetch();
                  return { ok: false, quiet: true };
                }
                return { ok: true };
              } catch (e) {
                setRefusal(refusalOf(e));
                void query.refetch();
                if (offersOn) void offers.query.refetch();
                return { ok: false, quiet: true };
              }
            }}
            after={() => {
              const next = prepared.current;
              if (next === "confirmed") {
                sent.save(0);
                setSubmitted(true);
              } else if (next) setCheckout(next);
              void query.refetch();
            }}
          />
        </div>
      </PayColumn>
    );
  }
  return <PayPage>{body}</PayPage>;
}

/* ================================================================ /deposit/:token and /balance/:id */

export function PaymentLinkPage({
  kind,
  token,
  bookingId = 0,
}: {
  kind: "deposit" | "balance";
  token: string;
  bookingId?: number;
}) {
  const { user } = useAuth();
  const isClient = user?.role === "client";
  const offersList = trpc.offers.list.useQuery(undefined, {
    enabled: isClient,
    retry: false,
  });
  const isDeposit = kind === "deposit";
  const returned = useReturned();
  // A payment sent from this tab and not yet shown by the server opens as Confirming again.
  const sent = usePayMark(payMarkKey.link(kind, token || bookingId));
  const [manualMode, setManualMode] = useState(false);
  const [submitted, setSubmitted] = useState(returned || !!sent.mark);
  const [claimed, setClaimed] = useState<"bank" | "cash" | null>(null);
  const [bankOpen, setBankOpen] = useState(false);
  const [checkout, setCheckout] = useState<{
    secret: string;
    total: number;
  } | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const prepared = useRef<
    { secret: string; total: number } | "confirmed" | null
  >(null);
  const slowRef = useRef(false);
  const after = useAfterPaid();

  const poll = (done: boolean) =>
    submitted && !slowRef.current && !done ? POLL_MS + 1000 : false;
  const deposit = trpc.funnel.getDepositInfo.useQuery(
    { token },
    {
      enabled: isDeposit && !!token,
      retry: false,
      refetchInterval: q =>
        poll(
          ["deposit_verified", "scheduled", "completed"].includes(
            q.state.data?.status ?? ""
          )
        ),
    }
  );
  const balance = trpc.funnel.getBalanceInfo.useQuery(
    { bookingId, token: token || undefined },
    {
      enabled: !isDeposit && !!bookingId,
      retry: false,
      refetchInterval: q => poll(q.state.data?.status === "fully_paid"),
    }
  );
  const query = isDeposit ? deposit : balance;
  const data = query.data;
  const paid = isDeposit
    ? deposit.data?.status === "deposit_verified" ||
      deposit.data?.status === "scheduled" ||
      deposit.data?.status === "completed"
    : balance.data?.status === "fully_paid";
  const startDeposit = trpc.funnel.createDepositCheckout.useMutation();
  const startBalance = trpc.funnel.createBalanceCheckout.useMutation();
  const claimDeposit = trpc.funnel.confirmDeposit.useMutation();
  const claimBalance = trpc.funnel.confirmBalance.useMutation();
  const offersOn =
    !isDeposit &&
    isClient &&
    !!offersList.data?.enabled &&
    !manualMode &&
    !!data;
  const offers = useOfferBalance({
    bookingId,
    enabled: offersOn,
  });
  const claiming = claimDeposit.isPending || claimBalance.isPending;
  const waiting = submitted && !paid;
  const slow = useSlow(waiting, sent.slowMs);
  slowRef.current = slow;
  usePayRefresh(waiting);
  const forget = sent.clear;
  useEffect(() => {
    if (paid) forget();
  }, [paid, forget]);

  // the words on this page, kept with the payment and refused if the artist has changed them since
  const policyShown = data?.cancellationPolicy?.text;
  const amount = isDeposit
    ? deposit.data?.depositAmount || 0
    : balance.data?.remainingBalanceCents || 0;
  const refresh = () => {
    setRefusal(null);
    void query.refetch();
    if (offersOn) void offers.query.refetch();
  };
  const claim = async (method: "bank" | "cash") => {
    if (claiming || claimed) return;
    setRefusal(null);
    try {
      if (isDeposit)
        await claimDeposit.mutateAsync({
          token,
          paymentMethod: method,
          policyShown,
        });
      else
        await claimBalance.mutateAsync({
          bookingId,
          token: token || undefined,
          paymentMethod: method,
          policyShown,
        });
      setClaimed(method);
    } catch (e) {
      setRefusal(refusalOf(e));
    }
  };
  const head = data ? (
    <PayHead
      name={data.artistName || "Your artist"}
      avatar={data.artistImage}
      sub={data.projectType || "Your tattoo appointment"}
    />
  ) : null;

  let body: ReactNode;
  if (query.isLoading || (isClient && offersList.isLoading)) {
    body = (
      <PayColumn state="loading">
        <PayLoading label="Opening your payment" />
      </PayColumn>
    );
  } else if (query.error || !data) {
    body = (
      <PayColumn state="gone">
        <PayGone
          tone="attention"
          title="This payment link isn’t available"
          text={
            serverSaid(query.error) ??
            "It may have expired, or the booking may have changed. Nothing was charged. Ask your artist for a new link."
          }
        >
          <Button kind="white" big block onClick={() => void query.refetch()}>
            Try again
          </Button>
          {user ? (
            <Button kind="quiet" big block href={ownPlace(user.role).href}>
              {ownPlace(user.role).open}
            </Button>
          ) : null}
        </PayGone>
      </PayColumn>
    );
  } else if (paid) {
    body = (
      <PayColumn state="paid" fresh={submitted}>
        {head}
        <PayDone
          title={isDeposit ? "Deposit paid" : "Paid in full"}
          caption="Your artist has the payment confirmation."
          next={after}
        />
      </PayColumn>
    );
  } else if (claimed) {
    body = (
      <PayColumn state="gone">
        {head}
        <PayGone
          title="Sent for your artist to check"
          text={`You told your artist you paid ${formatAud(amount)} ${claimed === "bank" ? "by bank transfer" : "in cash"}. They will check it and update your booking. This report does not mark it paid.`}
        >
          <Button kind="white" big block onClick={() => void query.refetch()}>
            Check again
          </Button>
          {user ? (
            <Button kind="quiet" big block href={ownPlace(user.role).href}>
              {ownPlace(user.role).open}
            </Button>
          ) : null}
        </PayGone>
      </PayColumn>
    );
  } else if (waiting) {
    body = (
      <PayColumn state="confirming">
        {head}
        <PayConfirming
          cents={checkout?.total ?? sent.mark?.total ?? data.clientTotalCents}
          slow={slow}
          checking={query.isFetching}
          onCheck={() => void query.refetch()}
        />
      </PayColumn>
    );
  } else if (checkout) {
    body = (
      <PayColumn state="card">
        {head}
        <PayFigure cents={checkout.total} caption="today, by card" />
        <PayCard
          clientSecret={checkout.secret}
          amountCents={checkout.total}
          artistName={data.artistName}
          onBack={() => setCheckout(null)}
          onComplete={() => {
            sent.save(checkout.total);
            setSubmitted(true);
            void query.refetch();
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
            }}
          >
            Cancel checkout and release the offer
          </Button>
        ) : null}
      </PayColumn>
    );
  } else {
    const quote = offersOn ? offers.quote : null;
    const methods = data.paymentMethods;
    const others = !offersOn && (methods.bank || methods.cash);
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
          dueCents: amount,
          feeCents: data.platformFeeCents,
          totalCents: data.clientTotalCents,
          label: isDeposit ? "Deposit" : "Balance",
          totalLabel: others ? "Total by card" : undefined,
        });
    const canCard = offersOn || methods.stripe;
    const card = total > 0;
    const ready = !offersOn || offers.ready;
    const busy =
      startDeposit.isPending || startBalance.isPending || offers.starting;
    body = (
      <PayColumn state="due" busy={busy || claiming}>
        {head}
        <PayFigure
          cents={canCard ? total : amount}
          caption={
            isDeposit
              ? canCard
                ? "today by card, to secure your booking"
                : "to secure your booking"
              : balanceCaption(data.selectedDate, balance.data?.sessionTimeZone)
          }
        />
        {refusal ? (
          <PayRefusal
            refusal={refusal}
            refreshing={query.isFetching}
            onRefresh={refresh}
          />
        ) : offersOn && offers.query.error ? (
          <PayRefusal
            refusal={refusalOf(offers.query.error)}
            refreshing={offers.query.isFetching}
            onRefresh={refresh}
            other={
              offers.unavailable ? (
                <Button small kind="quiet" onClick={() => setManualMode(true)}>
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
        {isDeposit ? (
          <PayTerms>The deposit comes off your price.</PayTerms>
        ) : null}
        <PayPolicy policy={data.cancellationPolicy} />
        {canCard ? (
          <div className="tf-pay-actions">
            <SlideBar
              disabled={!ready || claiming}
              label={
                card
                  ? `Slide to pay ${formatAud(total)}${others ? " by card" : ""}`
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
                try {
                  if (offersOn) {
                    const r = await offers.start(policyShown);
                    prepared.current = r.confirmed
                      ? "confirmed"
                      : r.clientSecret
                        ? { secret: r.clientSecret, total: r.totalCents }
                        : null;
                  } else {
                    const r = isDeposit
                      ? await startDeposit.mutateAsync({ token, policyShown })
                      : await startBalance.mutateAsync({
                          bookingId,
                          balanceToken: token || undefined,
                          policyShown,
                        });
                    prepared.current = r.clientSecret
                      ? {
                          secret: r.clientSecret,
                          total: r.fees.clientTotalCents,
                        }
                      : null;
                  }
                  if (!prepared.current) {
                    setRefusal({
                      kind: "other",
                      text: "Card checkout is not available right now. Nothing was charged.",
                    });
                    return { ok: false, quiet: true };
                  }
                  // Stripe's form only ever opens for the amount the client slid to agree to.
                  if (
                    prepared.current !== "confirmed" &&
                    prepared.current.total !== total
                  ) {
                    setRefusal(amountChanged(prepared.current.total));
                    prepared.current = null;
                    void query.refetch();
                    if (offersOn) void offers.query.refetch();
                    return { ok: false, quiet: true };
                  }
                  return { ok: true };
                } catch (e) {
                  setRefusal(refusalOf(e));
                  void query.refetch();
                  if (offersOn) void offers.query.refetch();
                  return { ok: false, quiet: true };
                }
              }}
              after={() => {
                const next = prepared.current;
                if (next === "confirmed") {
                  sent.save(0);
                  setSubmitted(true);
                } else if (next) setCheckout(next);
                void query.refetch();
              }}
            />
          </div>
        ) : null}
        {offersOn && (methods.bank || methods.cash) ? (
          <Button kind="quiet" block onClick={() => setManualMode(true)}>
            Bank or cash without an offer
          </Button>
        ) : null}
        {manualMode ? (
          <Button kind="quiet" block onClick={() => setManualMode(false)}>
            Back to offers and card
          </Button>
        ) : null}
        {!offersOn && methods.bank && data.bankDetails ? (
          <Card className="tf-pay-other">
            <button
              type="button"
              className="tf-pay-other-toggle"
              aria-expanded={bankOpen}
              onClick={() => setBankOpen(v => !v)}
            >
              <span>Pay by bank transfer</span>
              <span className="tf-pay-sits-chev" aria-hidden="true">
                {bankOpen ? "\u2212" : "+"}
              </span>
            </button>
            {bankOpen ? (
              <div className="tf-pay-other-body">
                <p>
                  Transfer {formatAud(amount)} using your name as the reference.
                </p>
                <dl className="tf-pay-bank">
                  <div>
                    <dt>Account name</dt>
                    <dd>{data.bankDetails.accountName}</dd>
                  </div>
                  <div>
                    <dt>Bank code</dt>
                    <dd>
                      {data.bankDetails.bsb}
                      {data.bankDetails.bsb ? (
                        <CopyButton text={data.bankDetails.bsb}>
                          Copy<span className="tf-sr"> the bank code</span>
                        </CopyButton>
                      ) : null}
                    </dd>
                  </div>
                  <div>
                    <dt>Account</dt>
                    <dd>
                      {data.bankDetails.accountNumber}
                      {data.bankDetails.accountNumber ? (
                        <CopyButton text={data.bankDetails.accountNumber}>
                          Copy<span className="tf-sr"> the account number</span>
                        </CopyButton>
                      ) : null}
                    </dd>
                  </div>
                </dl>
                <Button
                  block
                  disabled={claiming || busy}
                  onClick={() => void claim("bank")}
                >
                  I’ve made the transfer
                </Button>
                <p className="tf-pay-small tf-pay-small--left">
                  Your artist will check it arrived before marking it paid.
                </p>
              </div>
            ) : null}
          </Card>
        ) : null}
        {!offersOn && methods.cash ? (
          <Button
            block
            disabled={claiming || busy}
            onClick={() => void claim("cash")}
          >
            Report a cash payment
          </Button>
        ) : null}
        {!methods.stripe && !methods.bank && !methods.cash && !offersOn ? (
          <PayNotice tone="waiting">
            Your artist hasn’t turned on a way to pay yet. Message them to sort
            it out.
          </PayNotice>
        ) : null}
      </PayColumn>
    );
  }
  return <PayPage>{body}</PayPage>;
}
