/** What a seller does with a paid order in their own store: send it, correct its tracking, refund it. */
import { TRPCError } from "@trpc/server";
import { and, eq, isNotNull, ne, or } from "drizzle-orm";
import { orders, paymentLedger } from "../../drizzle/schema";
import { previewArtistRefund, requestArtistRefund } from "./artistRefund";
import { getDb } from "./core";
import type { NotifyDb } from "./notify";
import { tellStoreOrderSent } from "./storeOrderAlerts";

type Order = typeof orders.$inferSelect;

/**
 * Orders people should see: paid ones, whatever became of them. A cancelled order with no payment was a
 * checkout nobody finished, and a pending one is still open.
 */
export const paidOrders = () =>
  and(
    ne(orders.status, "pending"),
    or(ne(orders.status, "cancelled"), isNotNull(orders.stripePaymentIntentId))
  );

/** A cancelled order that had been paid was refunded in full. There is no other way to get there. */
export const wasRefunded = (
  order: Pick<Order, "status" | "stripePaymentIntentId">
) => order.status === "cancelled" && !!order.stripePaymentIntentId;

const notFound = () =>
  new TRPCError({ code: "NOT_FOUND", message: "Order not found." });

/**
 * Marks the seller's own order as sent (or ready, for pickup and digital), or changes its tracking. The
 * order is locked, so the buyer is told once when it goes, and again only when the tracking number
 * changes. Leave a field out to keep it; an empty one clears it.
 */
export async function dispatchStoreOrder(
  db: NotifyDb,
  sellerId: string,
  input: { orderId: number; carrier?: string; trackingNumber?: string }
): Promise<{ success: true }> {
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, input.orderId), eq(orders.artistId, sellerId)))
    .for("update");
  if (!order || order.artistId !== sellerId) throw notFound();
  if (order.status !== "paid" && order.status !== "fulfilled")
    throw new TRPCError({
      code: "CONFLICT",
      message: wasRefunded(order)
        ? "This order was refunded, so there is nothing to send."
        : "Only a paid order can be marked as sent.",
    });
  const next = (given: string | undefined, saved: string | null) =>
    given === undefined ? saved : given.trim() || null;
  const carrier = next(input.carrier, order.carrier);
  const trackingNumber = next(input.trackingNumber, order.trackingNumber);
  const first = order.status === "paid";
  if (
    !first &&
    carrier === order.carrier &&
    trackingNumber === order.trackingNumber
  )
    return { success: true };
  await db
    .update(orders)
    .set({
      status: "fulfilled",
      carrier,
      trackingNumber,
      ...(first ? { dispatchedAt: order.dispatchedAt ?? new Date() } : {}),
      updatedAt: new Date(),
    })
    .where(eq(orders.id, order.id));
  if (first) await tellStoreOrderSent(db, order.id);
  else if (trackingNumber && trackingNumber !== order.trackingNumber)
    await tellStoreOrderSent(db, order.id, true);
  return { success: true };
}

/**
 * The seller's own paid order and the ledger row of its payment, which is what a refund is made on. One
 * already refunded is let through: a bank can turn a refund back days later, and only Stripe knows how
 * much is left to send.
 */
async function refundable(sellerId: string, orderId: number) {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  const order = await db.query.orders.findFirst({
    where: and(eq(orders.id, orderId), eq(orders.artistId, sellerId)),
  });
  if (!order || order.artistId !== sellerId) throw notFound();
  if (order.status === "cancelled" && !wasRefunded(order))
    throw new TRPCError({
      code: "CONFLICT",
      message: "This order was never paid.",
    });
  const payment = order.stripePaymentIntentId
    ? await db.query.paymentLedger.findFirst({
        where: and(
          eq(paymentLedger.artistId, sellerId),
          eq(paymentLedger.transactionType, "store_order"),
          eq(paymentLedger.stripePaymentId, order.stripePaymentIntentId)
        ),
      })
    : undefined;
  if (!payment)
    throw new TRPCError({
      code: "CONFLICT",
      message: "This order has no card payment to refund.",
    });
  return { order, payment };
}

/** What a full refund gives the buyer, and what it costs the seller. */
export async function previewStoreRefund(sellerId: string, orderId: number) {
  const { order, payment } = await refundable(sellerId, orderId);
  const preview = await previewArtistRefund(sellerId, payment.id);
  const again = wasRefunded(order);
  if (again && preview.amountCents <= 0)
    throw new TRPCError({
      code: "CONFLICT",
      message: "This order has already been refunded. Nothing is left to send.",
    });
  return {
    amountCents: preview.amountCents,
    currency: preview.currency,
    alreadyRefundedCents: preview.alreadyRefundedCents,
    /** An earlier refund came back, so this sends it again. */
    again,
    /** Comes out of the seller's Stripe balance. Null when any was refunded before: Stripe works it out. */
    fromSellerCents:
      preview.alreadyRefundedCents || again
        ? null
        : payment.amountCents - (payment.artistFeeCents || 0),
    sent: order.status === "fulfilled",
  };
}

/** Refunds everything left on the order. Stripe's refund event closes it and tells the buyer. */
export async function refundStoreOrder(
  sellerId: string,
  orderId: number,
  expectedAmountCents: number
) {
  const { payment } = await refundable(sellerId, orderId);
  const refund = await requestArtistRefund(
    sellerId,
    payment.id,
    expectedAmountCents
  );
  if (refund.status === "failed" || refund.status === "canceled")
    throw new TRPCError({
      code: "CONFLICT",
      message: "Stripe turned the refund down, so nothing was sent. Try again.",
    });
  return { amountCents: refund.amountCents, currency: refund.currency };
}
