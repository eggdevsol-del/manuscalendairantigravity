import { TRPCError } from "@trpc/server";
import { and, eq, inArray, sql, gt, lt, isNotNull } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { withDatabaseTransaction } from "./core";
import * as bookings from "./appointmentService";
import { sittingFinancials } from "./sittingFinancials";
import { revisedBookingPrice } from "../domain/paymentState";
import { createMessage } from "./conversationService";
import { RESCHEDULE_HOLD_HOURS } from "../../shared/reschedule";
import { checkoutOverlaps } from "./moveCheckoutGuard";
import { offerBalanceCheckoutOpen } from "./offerBalanceGuard";
import { emailMoved } from "./clientEmails";
import { formatWhen, postSystemMessage, queuePush } from "./notify";
const mysql = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
export const utc = (d: string) =>
  new Date(d.includes("T") ? d : d.replace(" ", "T") + "Z");
const fail = (message: string): never => {
  throw new TRPCError({ code: "CONFLICT", message });
};
export async function queueReschedulePush(
  tx: any,
  toUserId: string,
  fromUserId: string,
  conversationId: number,
  appointmentId: number,
  body: string
) {
  await queuePush(tx, {
    toUserId,
    fromUserId,
    title: "Reschedule update",
    body,
    url: `/chat/${conversationId}`,
    // the sitting, so an update about one never takes the place of an update about another (alertTag)
    data: { appointmentId, conversationId },
  });
}
export function reschedulePriceTerms(
  booking: any,
  original: any,
  quote: any,
  itemId: number,
  kind: string
) {
  const old = sittingFinancials(booking);
  const base = original.items.find((x: any) => x.id === itemId);
  const discounted = quote.items.find((x: any) => x.id === itemId);
  if (!base || !discounted)
    fail("The sitting's original promotion allocation could not be verified.");
  const removed =
    kind === "discount"
      ? Math.max(0, base.estimateCents - discounted.estimateCents)
      : 0;
  const estimateCents = old.estimateCents + removed;
  return {
    oldEstimateCents: old.estimateCents,
    estimateCents,
    paidCents: old.paidCents,
    remainingCents: Math.max(0, estimateCents - old.paidCents),
    removedDiscountCents: removed,
  };
}
export async function proposeReschedule(
  tx: any,
  booking: any,
  application: any,
  rules: any,
  start: Date,
  end: Date,
  confirm: boolean
) {
  if (!booking.conversationId)
    fail("A conversation is required for client approval.");
  const item = await tx.query.sessionPlanItems.findFirst({
    where: eq(s.sessionPlanItems.appointmentId, booking.id),
  });
  const original = JSON.parse(application.originalJson),
    quote = JSON.parse(application.quoteJson);
  const price = reschedulePriceTerms(
    booking,
    original,
    quote,
    item?.id,
    rules.kind
  );
  const terms = {
    ...price,
    oldStart: booking.startTime,
    oldEnd: booking.endTime,
    newStart: start.toISOString(),
    newEnd: end.toISOString(),
    timeZone: booking.timeZone,
    sessionIndex: booking.sessionIndex || 1,
    offerName: rules.name,
    applicationId: application.id,
    itemId: item.id,
    kind: rules.kind,
  };
  if (!confirm)
    return {
      success: false,
      requiresApproval: true,
      depositForfeited: false,
      terms,
    };
  if (
    await bookings.checkAppointmentOverlap(
      booking.artistId,
      start,
      end,
      booking.id
    )
  )
    fail("This time is already booked or held for another client.");
  // Do not reserve over another proposal whose provider checkout is already active.
  const checkouts = await tx
    .select({ id: s.sessionPlans.id })
    .from(s.sessionPlanItems)
    .innerJoin(
      s.sessionPlans,
      eq(s.sessionPlanItems.sessionPlanId, s.sessionPlans.id)
    )
    .where(
      and(
        eq(s.sessionPlans.artistId, booking.artistId),
        eq(s.sessionPlans.status, "pending"),
        isNotNull(s.sessionPlans.stripeSessionId),
        lt(s.sessionPlanItems.startsAt, mysql(end)),
        sql`DATE_ADD(${s.sessionPlanItems.startsAt}, INTERVAL ${s.sessionPlanItems.durationMinutes} MINUTE) > ${mysql(start)}`
      )
    )
    .limit(1);
  if (checkouts.length)
    fail(
      "Another client is checking out for this time. Choose a different time."
    );
  const now = new Date(),
    expires = new Date(
      Math.min(+now + RESCHEDULE_HOLD_HOURS * 3600000, +start)
    );
  const pending = await tx
    .select()
    .from(s.rescheduleRequests)
    .where(
      and(
        eq(s.rescheduleRequests.appointmentId, booking.id),
        eq(s.rescheduleRequests.status, "pending")
      )
    );
  for (const request of pending) {
    if (+utc(request.expiresAt) > +now) {
      if (
        JSON.stringify(JSON.parse(request.termsJson)) === JSON.stringify(terms)
      )
        return {
          success: true,
          requiresApproval: true,
          depositForfeited: false,
          requestId: request.id,
        };
      // only the person who asked may withdraw: a client's ask is the artist's to answer
      fail(
        request.initiator === "client"
          ? "Your client has asked to move this sitting. Agree or decline that first."
          : "A reschedule request is already awaiting the client. Withdraw it before sending another."
      );
    }
  }
  const result = await tx.insert(s.rescheduleRequests).values({
    appointmentId: booking.id,
    artistId: booking.artistId,
    clientId: booking.clientId,
    conversationId: booking.conversationId,
    startsAt: mysql(start),
    endsAt: mysql(end),
    expiresAt: mysql(expires),
    createdAt: mysql(now),
    termsJson: JSON.stringify(terms),
  });
  const requestId = Number(result[0].insertId);
  await createMessage({
    conversationId: booking.conversationId,
    senderId: booking.artistId,
    messageType: "system",
    content:
      "Please review the proposed date and promotion change. Your original sitting stays booked until you accept.",
    metadata: JSON.stringify({ type: "reschedule_request", requestId }),
  });
  await queueReschedulePush(
    tx,
    booking.clientId,
    booking.artistId,
    booking.conversationId,
    booking.id,
    "Your artist proposed a new sitting date outside the promotion dates. Review the revised terms before accepting."
  );
  return {
    success: true,
    requiresApproval: true,
    depositForfeited: false,
    requestId,
  };
}
export async function resolveReschedule(
  requestId: number,
  userId: string,
  action: "accept" | "decline" | "withdraw"
) {
  return withDatabaseTransaction(async tx => {
    // Match booking-writer lock order: artist first, then request and appointment.
    const found = await tx.query.rescheduleRequests.findFirst({
      where: eq(s.rescheduleRequests.id, requestId),
    });
    // Whoever asked may withdraw; the other person agrees or declines. Older rows are the artist's.
    const askedByClient = found?.initiator === "client";
    const asker = askedByClient ? found?.clientId : found?.artistId;
    const answerer = askedByClient ? found?.artistId : found?.clientId;
    if (!found || (action === "withdraw" ? asker : answerer) !== userId)
      throw new TRPCError({ code: "FORBIDDEN" });
    await tx
      .select({ id: s.users.id })
      .from(s.users)
      .where(eq(s.users.id, found.artistId))
      .for("update");
    const [r] = await tx
      .select()
      .from(s.rescheduleRequests)
      .where(eq(s.rescheduleRequests.id, requestId))
      .for("update");
    if (r.status !== "pending") return { status: r.status };
    const now = new Date();
    if (+utc(r.expiresAt) <= +now) {
      await tx
        .update(s.rescheduleRequests)
        .set({ status: "expired", resolvedAt: mysql(now) })
        .where(eq(s.rescheduleRequests.id, r.id));
      return { status: "expired" };
    }
    const terms = JSON.parse(r.termsJson);
    const [b] = await tx
      .select()
      .from(s.appointments)
      .where(eq(s.appointments.id, r.appointmentId))
      .for("update");
    if (askedByClient) return answerClientAsk(tx, r, b, terms, userId, action);
    if (action === "accept") {
      if (!b) fail("The sitting is no longer available.");
      const amounts = sittingFinancials(b);
      if (
        !b ||
        b.status !== "confirmed" ||
        +utc(b.startTime) !== +utc(terms.oldStart) ||
        +utc(b.endTime) !== +utc(terms.oldEnd) ||
        amounts.estimateCents !== terms.oldEstimateCents ||
        amounts.paidCents !== terms.paidCents
      )
        fail(
          "The booking or payments changed. Ask your artist to send updated terms."
        );
      const start = utc(r.startsAt),
        end = utc(r.endsAt);
      if (start <= now) fail("The proposed sitting time has passed.");
      // Business hours were settled with the artist when they proposed this time; the client is not asked.
      if (await bookings.checkAppointmentOverlap(r.artistId, start, end, b.id))
        fail("This time is no longer available.");
      // Release this hold inside the transaction so the shared overlap check permits the move.
      await tx
        .update(s.rescheduleRequests)
        .set({ status: "accepted", resolvedAt: mysql(now) })
        .where(eq(s.rescheduleRequests.id, r.id));
      const active = await tx.query.paymentRequests.findFirst({
        where: and(
          eq(s.paymentRequests.appointmentId, b.id),
          eq(s.paymentRequests.status, "pending")
        ),
      });
      if (active)
        fail(
          "An outstanding payment request must be cancelled before changing this sitting's terms."
        );
      await bookings.updateAppointment(
        b.id,
        {
          startTime: start.toISOString(),
          endTime: end.toISOString(),
          ...revisedBookingPrice(b, terms.estimateCents / 100),
        },
        userId
      );
      await tx
        .update(s.sessionPlanItems)
        .set({ startsAt: mysql(start), estimateCents: terms.estimateCents })
        .where(eq(s.sessionPlanItems.id, terms.itemId));
      await tx
        .update(s.sessionPlans)
        .set({
          totalEstimateCents: sql`${s.sessionPlans.totalEstimateCents} + ${terms.removedDiscountCents}`,
        })
        .where(eq(s.sessionPlans.id, b.sessionPlanId!));
      const app = await tx.query.offerApplications.findFirst({
        where: eq(s.offerApplications.id, terms.applicationId),
      });
      if (!app || app.status !== "redeemed")
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "The promotion changed. Ask your artist to send updated terms.",
        });
      const q = JSON.parse(app.quoteJson);
      const item = q.items.find((x: any) => x.id === terms.itemId);
      item.estimateCents += terms.removedDiscountCents;
      q.totalEstimateCents += terms.removedDiscountCents;
      q.discountCents -= terms.removedDiscountCents;
      q.amount -= terms.removedDiscountCents;
      await tx
        .update(s.offerApplications)
        .set({ quoteJson: JSON.stringify(q) })
        .where(eq(s.offerApplications.id, app.id));
    } else
      await tx
        .update(s.rescheduleRequests)
        .set({
          status: action === "decline" ? "declined" : "withdrawn",
          resolvedAt: mysql(now),
        })
        .where(eq(s.rescheduleRequests.id, r.id));
    const content =
      action === "accept"
        ? "Reschedule accepted. The sitting date and agreed balance are updated; existing payments remain credited."
        : "Reschedule request closed. The original booking remains unchanged.";
    await createMessage({
      conversationId: r.conversationId,
      senderId: userId,
      messageType: "system",
      content,
    });
    await queueReschedulePush(
      tx,
      userId === r.artistId ? r.clientId : r.artistId,
      userId,
      r.conversationId,
      r.appointmentId,
      content
    );
    return {
      status:
        action === "accept"
          ? "accepted"
          : action === "decline"
            ? "declined"
            : "withdrawn",
    };
  });
}

/**
 * The artist answers a client's ask (agree or decline), or the client withdraws it. Runs inside
 * resolveReschedule's transaction with its locks already taken (artist, request, appointment) and the
 * request known to be pending and live. Agreeing moves the sitting and its plan item to the asked-for
 * time; nothing about money changes, so open payment links stay valid and promotions are not rewritten.
 * For the same reason a payment that lands between the ask and the answer does not block agreeing: only
 * the sitting's status and times are re-checked, with the time still free and the sitting not begun.
 * A discounted balance checkout still open does block, as its offer was judged against the old date.
 */
async function answerClientAsk(
  tx: any,
  r: any,
  b: any,
  terms: any,
  userId: string,
  action: "accept" | "decline" | "withdraw"
) {
  const now = new Date();
  const zone = terms.timeZone || b?.timeZone;
  const start = utc(r.startsAt),
    end = utc(r.endsAt);
  if (action === "accept") {
    if (
      !b ||
      b.status !== "confirmed" ||
      +utc(b.startTime) !== +utc(terms.oldStart) ||
      +utc(b.endTime) !== +utc(terms.oldEnd)
    )
      fail(
        "This sitting changed after the request was sent, so it can no longer be agreed here. Decline it and message your client."
      );
    if (+utc(b.startTime) <= +now)
      fail(
        "This sitting has already started, so it can no longer be moved here. Decline it and message your client."
      );
    if (start <= now) fail("The asked-for time has passed.");
    if (await offerBalanceCheckoutOpen(tx, b.id))
      fail(
        "Your client has a discounted balance payment open for this sitting. Agree once it has gone through or been cancelled."
      );
    // the sitting's own time and its own request never block; everything else does
    if (
      (await bookings.checkAppointmentOverlap(r.artistId, start, end, b.id)) ||
      (await checkoutOverlaps(tx, r.artistId, start, end))
    )
      fail("This time is no longer available.");
    await tx
      .update(s.rescheduleRequests)
      .set({ status: "accepted", resolvedAt: mysql(now) })
      .where(eq(s.rescheduleRequests.id, r.id));
    await bookings.updateAppointment(
      b.id,
      { startTime: start.toISOString(), endTime: end.toISOString() },
      userId
    );
    if (terms.itemId)
      await tx
        .update(s.sessionPlanItems)
        .set({ startsAt: mysql(start) })
        .where(eq(s.sessionPlanItems.id, terms.itemId));
  } else
    await tx
      .update(s.rescheduleRequests)
      .set({
        status: action === "decline" ? "declined" : "withdrawn",
        resolvedAt: mysql(now),
      })
      .where(eq(s.rescheduleRequests.id, r.id));
  const when = formatWhen(start, zone);
  const text =
    action === "accept"
      ? `Move agreed. Sitting ${terms.sessionIndex || 1} is now ${when}. Payments and the price are unchanged.`
      : action === "decline"
        ? `Sitting ${terms.sessionIndex || 1} stays as it is. The request to move to ${when} was declined.`
        : `The request to move to ${when} was withdrawn. The sitting stays as it is.`;
  await postSystemMessage(tx, {
    conversationId: r.conversationId,
    senderId: userId,
    text,
    metadata: {
      type: "reschedule_update",
      requestId: r.id,
      status:
        action === "accept"
          ? "accepted"
          : action === "decline"
            ? "declined"
            : "withdrawn",
    },
  });
  await queuePush(tx, {
    toUserId: userId === r.artistId ? r.clientId : r.artistId,
    fromUserId: userId,
    title: action === "accept" ? "Sitting moved" : "Move request closed",
    body: text,
    url: `/chat/${r.conversationId}`,
    data: {
      type: "reschedule_update",
      requestId: r.id,
      appointmentId: r.appointmentId,
      conversationId: r.conversationId,
    },
  });
  if (action === "accept")
    await emailMoved(tx, {
      appointmentId: b.id,
      artistId: r.artistId,
      clientId: r.clientId,
      from: utc(terms.oldStart),
      to: start,
      end,
    });
  return {
    status:
      action === "accept"
        ? "accepted"
        : action === "decline"
          ? "declined"
          : "withdrawn",
  };
}

/** The clause a caller that closes move requests quietly adds to the one line it sends. */
export const MOVE_CLOSED_CLAUSE = "The move request is closed.";

/** The words closePendingMoveRequests writes when the caller gives none. */
export const MOVE_CLOSED_NOTE =
  "Your artist moved this sitting, so the move request is closed";

/**
 * Closes every pending move request on a sitting, for a write that changes the sitting itself (the
 * artist moves, edits or cancels it, marks a no-show, or a waitlist opening is taken as the move). Live
 * requests become 'withdrawn' and one system message and one push tell the other person; requests that
 * had already run out become 'expired' quietly. Each row is claimed with a conditional UPDATE, so a
 * request answered or expired meanwhile is left alone and a second call does nothing. Call it inside
 * the caller's transaction, holding the artist's users row lock as every booking writer does. Returns
 * how many live requests it closed.
 *
 * With quiet, the rows are claimed the same way but nobody is told: for a caller that tells the client
 * itself in one line (a cancel, a move, a no-show), or that must not tell them at all (a no-show the
 * artist chose not to send, one sitting of a project cancel).
 */
export async function closePendingMoveRequests(
  tx: any,
  appointmentId: number,
  byUserId: string,
  note: string = MOVE_CLOSED_NOTE,
  options: { quiet?: boolean } = {}
): Promise<number> {
  const now = new Date();
  const rows: any[] = await tx
    .select()
    .from(s.rescheduleRequests)
    .where(
      and(
        eq(s.rescheduleRequests.appointmentId, appointmentId),
        eq(s.rescheduleRequests.status, "pending")
      )
    );
  const closed: any[] = [];
  for (const row of rows) {
    const live = +utc(row.expiresAt) > +now;
    const [claim] = await tx
      .update(s.rescheduleRequests)
      .set({ status: live ? "withdrawn" : "expired", resolvedAt: mysql(now) })
      .where(
        and(
          eq(s.rescheduleRequests.id, row.id),
          eq(s.rescheduleRequests.status, "pending")
        )
      );
    if (live && Number(claim?.affectedRows) === 1) closed.push(row);
  }
  if (!closed.length || options.quiet) return closed.length;
  const first = closed[0];
  const text = /[.!?]$/.test(note.trim()) ? note.trim() : `${note.trim()}.`;
  await postSystemMessage(tx, {
    conversationId: first.conversationId,
    senderId: byUserId,
    text,
    metadata: {
      type: "reschedule_update",
      requestId: first.id,
      requestIds: closed.map(r => r.id),
      status: "withdrawn",
    },
  });
  await queuePush(tx, {
    toUserId: byUserId === first.artistId ? first.clientId : first.artistId,
    fromUserId: byUserId,
    title: "Move request closed",
    body: text,
    url: `/chat/${first.conversationId}`,
    data: {
      type: "reschedule_update",
      appointmentId,
      conversationId: first.conversationId,
    },
  });
  return closed.length;
}
