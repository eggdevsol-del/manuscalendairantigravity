/**
 * What a client is told when their artist refunds a payment without cancelling: a line in the
 * conversation, one alert and one email, with the amount going back to their card and the sittings still booked.
 * (A refund sent with a cancel is told in the cancel's own message: sittingCancellation.ts.)
 */
import { and, eq, inArray, like } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { emailRefunded } from "./clientEmails";
import { formatWhen, postSystemMessage, queuePush, toInstant } from "./notify";
import { audText } from "./paymentAlerts";

/** "Your sitting on Thu 4 Mar is still booked." for the sittings that are; empty for none. */
export function stillBookedText(
  sittings: readonly {
    status: string | null;
    startTime: string;
    endTime?: string | null;
    timeZone?: string | null;
  }[],
  now: Date = new Date()
): string {
  const booked = sittings
    .filter(
      s => s.status === "confirmed" && toInstant(s.endTime || s.startTime) > now
    )
    .sort((a, b) => +toInstant(a.startTime) - +toInstant(b.startTime));
  if (!booked.length) return "";
  const days = booked.map(s =>
    formatWhen(s.startTime, getBusinessTimezone(s.timeZone), "day")
  );
  if (days.length === 1) return `Your sitting on ${days[0]} is still booked.`;
  if (days.length === 2)
    return `Your sittings on ${days[0]} and ${days[1]} are still booked.`;
  return `Your ${days.length} sittings from ${days[0]} are still booked.`;
}

/**
 * Tells the client about one Stripe refund, once: a second answer for the same refund (two taps share
 * one refund) finds the first message, or the first alert, and writes nothing. Run in a transaction
 * after Stripe has accepted the refund.
 */
export async function tellRefundSent(
  db: any,
  refund: {
    refundId: string;
    artistId: string;
    amountCents: number;
    appointmentIds: readonly number[];
  }
): Promise<boolean> {
  const ids = [...new Set(refund.appointmentIds)].sort((a, b) => a - b);
  if (!ids.length || refund.amountCents <= 0) return false;
  // locked in id order, so two answers for one refund are told one after the other
  const rows: schema.SelectAppointment[] = (
    await db
      .select()
      .from(schema.appointments)
      .where(inArray(schema.appointments.id, ids))
      .for("update")
  ).filter((row: schema.SelectAppointment) => row.artistId === refund.artistId);
  const clientId = rows[0]?.clientId;
  if (!clientId || clientId === refund.artistId) return false;
  const conversationId = rows.find(row => row.conversationId)?.conversationId;
  if (conversationId) {
    const lines: { metadata: string | null }[] = await db
      .select({ metadata: schema.messages.metadata })
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.conversationId, conversationId),
          eq(schema.messages.messageType, "system")
        )
      );
    if (lines.some(line => line.metadata?.includes(`"${refund.refundId}"`)))
      return false;
  } else {
    const [told] = await db
      .select({ id: schema.notificationOutbox.id })
      .from(schema.notificationOutbox)
      .where(
        like(
          schema.notificationOutbox.payloadJson,
          `%"refundId":"${refund.refundId}"%`
        )
      )
      .limit(1);
    if (told) return false;
  }
  const text = [
    `${audText(refund.amountCents)} is being refunded to your card.`,
    stillBookedText(rows),
  ]
    .filter(Boolean)
    .join(" ");
  const data = {
    type: "payment_refunded",
    refundId: refund.refundId,
    amountCents: refund.amountCents,
    ...(ids.length === 1 ? { appointmentId: ids[0] } : {}),
  };
  if (conversationId)
    await postSystemMessage(db, {
      conversationId,
      senderId: refund.artistId,
      text,
      metadata: data,
    });
  const alerted = await queuePush(db, {
    toUserId: clientId,
    fromUserId: refund.artistId,
    title: "Refund on its way",
    body: text,
    url: conversationId ? `/chat/${conversationId}` : "/bookings",
    data,
  });
  const emailed = await emailRefunded(db, {
    refundId: refund.refundId,
    artistId: refund.artistId,
    clientId,
    amountCents: refund.amountCents,
    appointmentIds: ids,
  });
  return !!conversationId || alerted || emailed === "queued";
}
