/**
 * noShow: the one way an artist marks a sitting as a no-show.
 *
 * markNoShow(tx, { appointmentId, artistId, tellClient }) runs inside withDatabaseTransaction:
 *   1. locks the artist's users row, then the appointment row (FOR UPDATE), the order every booking
 *      writer uses, so it queues behind a move, a cancel or a payment instead of crossing them;
 *   2. refuses a sitting that is not the artist's (FORBIDDEN), not booked (CONFLICT: cancelled,
 *      finished, still waiting for its deposit), under way (the client has checked in), or that has
 *      not started yet (BAD_REQUEST). A sitting already marked is handed back unchanged, so a retry
 *      after a lost answer changes nothing and tells nobody twice;
 *   3. looks at every way the client could still pay it by card, without changing anything, and
 *      refuses while a card payment is going through, so Stripe is only written to once the no-show
 *      can finish (lookAtCardPayments, as a cancel does);
 *   4. closes those ways: the payment links and balance payments (closeOpenPaymentLinks) and, with
 *      offers on, the offered balance payment (cancelOfferBalance). Nothing is left to pay;
 *   5. sets the status through updateAppointment, which joins this transaction and keeps today's
 *      rule that a no-show earns only its deposit;
 *   6. closes any move request still waiting on the sitting, quietly;
 *   7. only when the artist asked (tellClient), writes one system line in the thread and queues one
 *      push to the client, naming a closed move request in the same line. Off by default: nothing at
 *      all is sent unless the artist sends it.
 *
 * Because a no-show is only ever marked once the sitting has started, the busy-time rules that let a
 * no-show's time be booked again (busyTime.ts) free only what is left of the current sitting.
 */
import { SUPPORT_EMAIL } from "../../shared/support";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { getAppointment, updateAppointment } from "../db";
import {
  noShowKept,
  noShowLine,
  noShowPushBody,
} from "../../shared/noShowWords";
import {
  formatWhen,
  postSystemMessage,
  queuePush,
  toInstant,
  type NotifyDb,
} from "./notify";
import { cancelOfferBalance } from "./offerBalance";
import { closeOpenPaymentLinks, isStripeError } from "./paymentRequestClose";
import {
  closePendingMoveRequests,
  MOVE_CLOSED_CLAUSE,
} from "./rescheduleApproval";
import { lookAtCardPayments } from "./sittingCancellation";

export const NO_SHOW_TOO_SOON =
  "You can mark a no-show once the sitting has started.";
export const NO_SHOW_UNDER_WAY =
  "The client has checked in, so this is not a no-show. Undo Arrived first if that was a mistake.";
const NO_SHOW_CANCELLED =
  "This sitting is cancelled, so it cannot be marked as a no-show.";
const NO_SHOW_FINISHED =
  "This sitting is finished, so it cannot be marked as a no-show.";
const NO_SHOW_UNBOOKED =
  "Only a booked sitting can be marked as a no-show. This one is still waiting for its deposit.";
const NO_SHOW_STRIPE_DOWN =
  "Stripe could not be reached, so nothing was changed. Try again in a minute.";
export const NO_SHOW_PAYMENT_BUSY =
  "A card payment for this sitting is going through, so it was not marked. Wait a minute and try again.";
export const NO_SHOW_LINK_UNKNOWN =
  `A payment link for this sitting needs checking, so it was not marked. Email ${SUPPORT_EMAIL}.`;

type AppointmentRow = typeof s.appointments.$inferSelect;

export interface MarkNoShowInput {
  appointmentId: number;
  artistId: string;
  /** Send the client the thread line and a push. Off unless the artist turns it on. */
  tellClient?: boolean;
  /** For tests. */
  now?: Date;
}

export interface MarkedNoShow {
  /** The sitting as it is now, as updateAppointment returns it. */
  appointment: unknown;
  /** False when the sitting was already a no-show: nothing was changed or sent. */
  changed: boolean;
  /** Payment links and offered balance payments that were closed. */
  linksClosed: number;
  /** Waiting move requests that were closed. */
  movesClosed: number;
  /** The thread line written for the client, when the artist asked for one. */
  messageId: number | null;
  /** True when a push to the client was queued. */
  pushed: boolean;
}

/** The refusal for a locked sitting that cannot be marked now, or null. */
export function noShowRefusal(
  row: Pick<AppointmentRow, "status" | "clientArrived" | "startTime">,
  now: Date
): TRPCError | null {
  if (row.status === "cancelled")
    return new TRPCError({ code: "CONFLICT", message: NO_SHOW_CANCELLED });
  if (row.status === "completed")
    return new TRPCError({ code: "CONFLICT", message: NO_SHOW_FINISHED });
  if (row.status !== "confirmed")
    return new TRPCError({ code: "CONFLICT", message: NO_SHOW_UNBOOKED });
  if (Number(row.clientArrived ?? 0) === 1)
    return new TRPCError({ code: "CONFLICT", message: NO_SHOW_UNDER_WAY });
  if (+toInstant(row.startTime) > +now)
    return new TRPCError({ code: "BAD_REQUEST", message: NO_SHOW_TOO_SOON });
  return null;
}

/** What the no-show keeps, read the way payments read a sitting (offerBalance's bookingAmounts):
 *  nothing is refunded, so whatever was paid is kept. */
function keptOf(row: AppointmentRow) {
  const deposit = Math.round(Number(row.depositAmount ?? 0) * 100);
  const paid =
    Number(row.totalPaidAmountCents ?? 0) ||
    (Number(row.depositPaid ?? 0) === 1 ? deposit : 0);
  return noShowKept(paid, deposit);
}

/** A refusal or Stripe fault in the words of a no-show; anything else goes through as itself, so a
 *  database fault rolls the transaction back whole. */
function asNoShowRefusal(error: unknown): unknown {
  if (error instanceof TRPCError && error.code === "CONFLICT")
    return new TRPCError({
      code: "CONFLICT",
      message: /going through|processing/i.test(error.message)
        ? NO_SHOW_PAYMENT_BUSY
        : /needs checking/i.test(error.message)
          ? NO_SHOW_LINK_UNKNOWN
          : error.message,
      cause: error,
    });
  if (isStripeError(error))
    return new TRPCError({
      code: "CONFLICT",
      message: NO_SHOW_STRIPE_DOWN,
      cause: error,
    });
  return error;
}

async function asNoShow<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw asNoShowRefusal(error);
  }
}

/** Marks one sitting as a no-show. Call inside withDatabaseTransaction; see the file comment. */
export async function markNoShow(
  tx: NotifyDb,
  input: MarkNoShowInput
): Promise<MarkedNoShow> {
  const now = input.now ?? new Date();
  await tx
    .select({ id: s.users.id })
    .from(s.users)
    .where(eq(s.users.id, input.artistId))
    .for("update");
  const [row] = (await tx
    .select()
    .from(s.appointments)
    .where(eq(s.appointments.id, input.appointmentId))
    .for("update")) as AppointmentRow[];
  if (!row)
    throw new TRPCError({ code: "NOT_FOUND", message: "Sitting not found." });
  if (row.artistId !== input.artistId)
    throw new TRPCError({ code: "FORBIDDEN", message: "Not your sitting." });
  if (row.status === "no-show")
    return {
      appointment: await getAppointment(row.id),
      changed: false,
      linksClosed: 0,
      movesClosed: 0,
      messageId: null,
      pushed: false,
    };
  const refusal = noShowRefusal(row, now);
  if (refusal) throw refusal;

  // Stripe is read before anything is written to it, so a payment going through refuses with Stripe
  // and the database as they were
  await asNoShow(() => lookAtCardPayments(tx, row));
  // nothing is left to pay on a sitting that did not happen: the links, the balance payments and,
  // with offers on, the offered balance payment the client may still hold open
  const linksClosed = await asNoShow(() => closeOpenPaymentLinks(tx, row.id));
  await asNoShow(() => cancelOfferBalance(tx, row.id));
  const appointment = await updateAppointment(
    row.id,
    { status: "no-show" },
    input.artistId
  );
  // quietly: the client hears of it only in the artist's own line, when the artist sends one
  const movesClosed = await closePendingMoveRequests(
    tx,
    row.id,
    input.artistId,
    undefined,
    { quiet: true }
  );

  let messageId: number | null = null;
  let pushed = false;
  // a personal reminder has the artist on both sides: there is nobody to tell
  if (input.tellClient && row.clientId && row.clientId !== row.artistId) {
    const kept = keptOf(row);
    const moved = (line: string) =>
      movesClosed ? `${line} ${MOVE_CLOSED_CLAUSE}` : line;
    if (row.conversationId)
      messageId = await postSystemMessage(tx, {
        conversationId: row.conversationId,
        senderId: row.artistId,
        text: moved(noShowLine(kept)),
        metadata: { type: "appointment_no_show", appointmentId: row.id },
      });
    const when = formatWhen(row.startTime, row.timeZone, "dayTime");
    pushed = await queuePush(tx, {
      toUserId: row.clientId,
      fromUserId: row.artistId,
      title: "Marked as a no-show",
      body: moved(noShowPushBody(when, kept)),
      url: row.conversationId ? `/chat/${row.conversationId}` : "/bookings",
      data: {
        type: "appointment_no_show",
        appointmentId: row.id,
        ...(row.conversationId ? { conversationId: row.conversationId } : {}),
      },
    });
  }
  return {
    appointment,
    changed: true,
    linksClosed,
    movesClosed,
    messageId,
    pushed,
  };
}
