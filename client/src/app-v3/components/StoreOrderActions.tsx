/** What a seller does with one paid store order: send it, correct its tracking, refund it. */
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { CARRIERS } from "@shared/carriers";
import { money } from "@/features/workspace/bookingPresentation";
import { Action, Feedback, Panel, Section } from "../design/primitives";

type SellerOrder = {
  id: number;
  status: string;
  currency: string;
  fulfillmentMethod: string;
  carrier?: string | null;
  trackingNumber?: string | null;
};

const OTHER = "other";

/** Carrier and tracking for a delivery; one button for pickup and digital orders. */
export function SendOrder({
  order,
  onSaved,
}: {
  order: SellerOrder;
  onSaved: () => void;
}) {
  const sent = order.status === "fulfilled";
  const delivery = order.fulfillmentMethod === "delivery";
  const listed = CARRIERS.some(c => c.name === order.carrier);
  const [editing, setEditing] = useState(false);
  const [pick, setPick] = useState(
    order.carrier ? (listed ? order.carrier : OTHER) : ""
  );
  const [other, setOther] = useState(listed ? "" : order.carrier || "");
  const [number, setNumber] = useState(order.trackingNumber || "");
  const save = trpc.storefront.dispatchOrder.useMutation({
    onSuccess: () => {
      setEditing(false);
      onSaved();
    },
  });
  if (sent && !editing)
    return (
      <>
        {save.isSuccess && <p role="status">Saved.</p>}
        {delivery && (
          <Action tone="secondary" onClick={() => setEditing(true)}>
            {order.trackingNumber ? "Edit tracking" : "Add tracking"}
          </Action>
        )}
      </>
    );
  return (
    <form
      className="v3-form"
      onSubmit={e => {
        e.preventDefault();
        if (save.isPending) return;
        save.mutate({
          orderId: order.id,
          ...(delivery
            ? {
                carrier: (pick === OTHER ? other : pick).trim(),
                trackingNumber: number.trim(),
              }
            : {}),
        });
      }}
    >
      {delivery && (
        <>
          <label>
            Carrier (optional)
            <select value={pick} onChange={e => setPick(e.target.value)}>
              <option value="">Not set</option>
              {CARRIERS.map(c => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
              <option value={OTHER}>Another carrier</option>
            </select>
          </label>
          {pick === OTHER && (
            <label>
              Carrier name
              <input
                value={other}
                maxLength={100}
                onChange={e => setOther(e.target.value)}
              />
            </label>
          )}
          <label>
            Tracking number (optional)
            <input
              value={number}
              maxLength={255}
              autoComplete="off"
              onChange={e => setNumber(e.target.value)}
            />
          </label>
        </>
      )}
      <p className="v3-muted">
        {sent
          ? "The buyer is told if the tracking number changes."
          : delivery
            ? "Mark it once you have handed it to the carrier. The buyer is told then."
            : "Mark it once the buyer can have it. The buyer is told then."}
      </p>
      {save.error && <p role="alert">{save.error.message}</p>}
      <Action type="submit" disabled={save.isPending}>
        {save.isPending
          ? "Saving…"
          : sent
            ? "Save tracking"
            : delivery
              ? "Mark as sent"
              : "Mark as ready"}
      </Action>
      {sent && (
        <Action tone="quiet" onClick={() => setEditing(false)}>
          Cancel
        </Action>
      )}
    </form>
  );
}

/** A full refund, shown with its amounts before anything is sent. */
export function RefundOrder({
  order,
  onRefunded,
  again = false,
}: {
  order: SellerOrder;
  onRefunded: () => void;
  /** The order was refunded before: Stripe is asked whether that refund came back. */
  again?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const preview = trpc.storefront.refundPreview.useQuery(
    { orderId: order.id },
    { enabled: asking, retry: false, staleTime: 0 }
  );
  const refund = trpc.storefront.refundOrder.useMutation({
    onSuccess: () => {
      setAsking(false);
      onRefunded();
    },
  });
  if (refund.isSuccess)
    return (
      <p role="status">
        Refund sent: {money(refund.data.amountCents, refund.data.currency)}.{" "}
        {again
          ? "Let the buyer know it is on its way again."
          : "The order changes to Refunded when Stripe confirms it, and the buyer is told then."}
      </p>
    );
  if (!asking)
    return (
      <Action tone="quiet" onClick={() => setAsking(true)}>
        {again ? "The buyer didn’t get the refund?" : "Refund this order"}
      </Action>
    );
  const due = preview.data;
  return (
    <Section title={again ? "Send the refund again" : "Refund this order"}>
      <Panel>
        <Feedback
          loading={preview.isLoading}
          error={preview.error}
          onRetry={() => preview.refetch()}
        />
        {due && (
          <>
            <p>
              The buyer gets {money(due.amountCents, due.currency)} back to
              their card.
            </p>
            <p className="v3-muted">
              {again
                ? "The earlier refund came back to Stripe, so this sends it again."
                : due.fromSellerCents === null
                  ? `${money(due.alreadyRefundedCents, due.currency)} was refunded before. Your share of the rest comes out of your Stripe balance.`
                  : `${money(due.fromSellerCents, due.currency)} of it comes out of your Stripe balance. Tattoi returns its fees.`}{" "}
              {again
                ? ""
                : due.sent
                  ? "You marked this order as sent, so its stock is not added back."
                  : "Its stock is added back, so don’t send the order."}
            </p>
            {refund.error && <p role="alert">{refund.error.message}</p>}
            <Action
              tone="danger"
              disabled={refund.isPending || preview.isFetching}
              onClick={() =>
                refund.mutate(
                  { orderId: order.id, expectedAmountCents: due.amountCents },
                  { onError: () => void preview.refetch() }
                )
              }
            >
              {refund.isPending
                ? "Refunding…"
                : `Refund ${money(due.amountCents, due.currency)}`}
            </Action>
          </>
        )}
        <Action
          tone="quiet"
          disabled={refund.isPending}
          onClick={() => {
            refund.reset();
            setAsking(false);
          }}
        >
          {again ? "Close" : "Keep this order"}
        </Action>
      </Panel>
    </Section>
  );
}
