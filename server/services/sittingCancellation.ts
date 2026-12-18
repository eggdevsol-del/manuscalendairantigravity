/**
 * sittingCancellation: the one way an artist cancels a sitting.
 *
 * cancelSitting(tx, { appointmentId, artistId, reason?, batch? }) runs inside withDatabaseTransaction:
 *   1. locks the artist's users row, then the appointment row (FOR UPDATE), the order every booking
 *      writer uses (reschedule, move requests), so a cancel queues behind them instead of deadlocking;
 *   2. refuses a sitting that is not the artist's (FORBIDDEN), not booked (CONFLICT: already
 *      cancelled, finished or a no-show) or under way (the client has checked in);
 *   3. looks at every way the client could still pay it, without changing anything, and refuses while
 *      a card payment is going through, so Stripe is only written to once the cancel can finish;
 *   4. closes those ways (closeOpenPaymentLinks), sets the status through updateAppointment, which
 *      joins this transaction, cancels any offered balance, restores offer credit and logs the change;
 *   5. withdraws the sitting's pending move requests and logs who cancelled and why (the reason stays
 *      in appointment_logs, never shown to the client);
 *   6. cancels the unpaid deposit payment the client may still hold for a pending sitting, last of
 *      all Stripe writes because a cancelled deposit payment cannot be brought back;
 *   7. unless batch: writes one system line in the thread, with the date on the sitting's own clock,
 *      and queues one push to the client (queuePush skips a blocked pair).
 *
 * cancelProjectSittings(tx, { sessionPlanId, artistId, fromAppointmentId?, reason? }) cancels the
 * sittings of one project still going ahead, from a sitting onwards (or from now), in the same
 * transaction, then tells the client once. Every sitting is checked, at home and at Stripe, before
 * the first one is changed. Finished, past and under-way sittings are never touched.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { logAppointmentAction, updateAppointment } from "../db";
import {
  formatWhen,
  postSystemMessage,
  queuePush,
  toInstant,
  type NotifyDb,
} from "./notify";
import { closeOpenPaymentLinks, isStripeError } from "./paymentRequestClose";
import { parseCheckoutSittingIds } from "./proposalConfirmation";
import { stripe } from "./stripe";

export const CANCEL_REASON_MAX = 120;

const ALREADY_CANCELLED = "This sitting is already cancelled.";
const FINISHED = "A finished sitting cannot be cancelled.";
const NO_SHOW =
  "This sitting is marked as a no-show, so it cannot be cancelled.";
const PAYMENT_BUSY =
  "A card payment for this sitting is going through. Wait a minute and refresh before cancelling.";
const LINK_UNKNOWN =
  "A payment link for this sitting needs checking before it can be cancelled. Contact support.";
const STRIPE_DOWN =
  "Stripe could not be reached, so nothing was cancelled. Try again in a minute.";
const UNDER_WAY =
  "The client has checked in, so this sitting cannot be cancelled. Undo Arrived first if that was a mistake.";

type AppointmentRow = typeof s.appointments.$inferSelect;

export interface CancelSittingInput {
  appointmentId: number;
  artistId: string;
  /** Why the artist cancelled; kept in the log for the artist, never sent to the client. */
  reason?: string | null;
  /** Part of a project cancel: the caller tells the client once for all of them. */
  batch?: boolean;
}

/** What a cancel did, for the caller to report or extend. */
export interface CancelledSitting {
  appointmentId: number;
  artistId: string;
  clientId: string;
  conversationId: number | null;
  sessionPlanId: number | null;
  title: string;
  /** The sitting's start as stored (UTC). */
  startTime: string;
  timeZone: string;
  /** "Tue 22 Dec, 10:00 am" on the sitting's own clock. */
  when: string;
  /** Payment links and offered balance payments that were closed. */
  linksClosed: number;
  /** Pending move requests that were withdrawn. */
  movesWithdrawn: number;
  /** The system line written in the thread; null for a batch or a sitting with no thread. */
  messageId: number | null;
  /** True when a push to the client was queued. */
  pushed: boolean;
}

const mysqlTime = (date: Date) =>
  date.toISOString().slice(0, 19).replace("T", " ");

/** A cancel reason as stored: trimmed, at most CANCEL_REASON_MAX characters, or null. */
export function cleanReason(reason: string | null | undefined): string | null {
  const text = (reason ?? "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, CANCEL_REASON_MAX) : null;
}

/** The refusal for a sitting that is not booked, or null when it can be cancelled. */
export function cancelRefusal(
  status: string | null | undefined
): string | null {
  if (status === "confirmed" || status === "pending") return null;
  if (status === "cancelled") return ALREADY_CANCELLED;
  if (status === "completed") return FINISHED;
  if (status === "no-show") return NO_SHOW;
  return "This sitting cannot be cancelled.";
}

/** The thread line for one cancelled sitting, on its own clock. */
export function cancelledLine(title: string | null | undefined, when: string) {
  return `${title?.trim() || "Sitting"} on ${when} has been cancelled.`;
}

/** The artist's users row, locked first as every booking writer does, so a cancel and a move
 *  request (users, request, appointment) queue instead of crossing. A no-op when already held. */
async function lockArtist(tx: NotifyDb, artistId: string) {
  await tx
    .select({ id: s.users.id })
    .from(s.users)
    .where(eq(s.users.id, artistId))
    .for("update");
}

async function lockSitting(tx: NotifyDb, appointmentId: number) {
  const [row] = await tx
    .select()
    .from(s.appointments)
    .where(eq(s.appointments.id, appointmentId))
    .for("update");
  return row as AppointmentRow | undefined;
}

/** The refusal for a locked sitting this artist may not cancel now, or null. */
function lockedRefusal(row: AppointmentRow): string | null {
  const refusal = cancelRefusal(row.status);
  if (refusal) return refusal;
  if (Number(row.clientArrived ?? 0) === 1) return UNDER_WAY;
  return null;
}

/** Stripe's refusals and faults in the words of a cancel; anything else goes through as itself, so a
 *  database fault rolls the transaction back whole. */
function asCancelRefusal(error: unknown): unknown {
  if (error instanceof TRPCError && error.code === "CONFLICT")
    return new TRPCError({
      code: "CONFLICT",
      message: /going through|processing/i.test(error.message)
        ? PAYMENT_BUSY
        : /needs checking/i.test(error.message)
          ? LINK_UNKNOWN
          : error.message,
      cause: error,
    });
  if (isStripeError(error))
    return new TRPCError({
      code: "CONFLICT",
      message: STRIPE_DOWN,
      cause: error,
    });
  return error;
}

async function asCancel<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw asCancelRefusal(error);
  }
}

const busy = () => new TRPCError({ code: "CONFLICT", message: PAYMENT_BUSY });

/** Still payable: Stripe has not started taking the money. */
const PAYABLE = [
  "requires_payment_method",
  "requires_confirmation",
  "requires_action",
];

/** Refuses while Stripe is taking, or has taken but not yet recorded, a payment on this intent. */
async function refuseIfPaying(
  tx: NotifyDb,
  intent: { id: string; status: string }
) {
  if (["processing", "requires_capture"].includes(intent.status)) throw busy();
  if (intent.status === "succeeded") {
    const [recorded] = await tx
      .select({ id: s.paymentLedger.id })
      .from(s.paymentLedger)
      .where(eq(s.paymentLedger.stripePaymentId, intent.id))
      .limit(1);
    if (!recorded) throw busy();
  }
}

/** Stripe's view of an intent, or null when Stripe no longer has it. */
async function retrieveIntent(id: string) {
  try {
    return await stripe.paymentIntents.retrieve(id);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "resource_missing")
      return null;
    throw error;
  }
}

/**
 * Looks at every way the client could still pay the sitting, and changes nothing: the pending payment
 * links, the balance payment stored on the sitting and older ones found by their metadata, and, for a
 * pending sitting whose deposit is unpaid, the deposit payments that cover it. Refuses (CONFLICT) while
 * a card payment is going through or a link is not one this server made, so a cancel that cannot
 * finish never writes to Stripe. Returns the unpaid deposit payments to cancel once the sitting is.
 */
async function lookAtPaymentWays(
  tx: NotifyDb,
  row: AppointmentRow
): Promise<string[]> {
  const requests = await tx
    .select({
      stripeCheckoutSessionId: s.paymentRequests.stripeCheckoutSessionId,
    })
    .from(s.paymentRequests)
    .where(
      and(
        eq(s.paymentRequests.appointmentId, row.id),
        eq(s.paymentRequests.status, "pending")
      )
    );
  for (const { stripeCheckoutSessionId: id } of requests) {
    if (!id) continue;
    if (id.startsWith("cs_")) {
      const session = await stripe.checkout.sessions.retrieve(id);
      if (session.status === "complete" || session.payment_status === "paid")
        throw busy();
    } else if (id.startsWith("pi_")) {
      const intent = await stripe.paymentIntents.retrieve(id);
      if (
        ["processing", "succeeded", "requires_capture"].includes(intent.status)
      )
        throw busy();
    } else throw new TRPCError({ code: "CONFLICT", message: LINK_UNKNOWN });
  }
  if (row.openBalancePaymentId) {
    const stored = await retrieveIntent(row.openBalancePaymentId);
    if (stored) await refuseIfPaying(tx, stored);
  }
  for await (const intent of stripe.paymentIntents.search({
    query: `metadata['bookingId']:'${row.id}'`,
    limit: 100,
  })) {
    if (intent.metadata?.type === "balance") await refuseIfPaying(tx, intent);
  }
  return unpaidDeposits(tx, row);
}

/**
 * The deposit payments the client could still pay for a pending sitting: those made for the sitting's
 * lead (funnel.createDepositCheckout) that cover it, or that recorded no list of sittings. A payment
 * already being taken refuses; one paid and recorded is left to the artist (it is held for review).
 * Stripe's search can lag about a minute, so a deposit page opened in the last minute may be missed;
 * paying it then lands in review as before.
 */
async function unpaidDeposits(
  tx: NotifyDb,
  row: AppointmentRow
): Promise<string[]> {
  if (
    row.status !== "pending" ||
    Number(row.depositPaid ?? 0) === 1 ||
    !row.conversationId
  )
    return [];
  const leads = await tx
    .select({ id: s.leads.id })
    .from(s.leads)
    .where(
      and(
        eq(s.leads.conversationId, row.conversationId),
        eq(s.leads.artistId, row.artistId)
      )
    );
  const open: string[] = [];
  for (const lead of leads)
    for await (const intent of stripe.paymentIntents.search({
      query: `metadata['leadId']:'${lead.id}' AND metadata['type']:'deposit'`,
      limit: 100,
    })) {
      // the same metadata key holds a session plan id for plan deposits: only lead deposits count
      if (intent.metadata?.type !== "deposit") continue;
      const covers = parseCheckoutSittingIds(intent.metadata?.appointmentIds);
      if (covers && !covers.includes(row.id)) continue;
      await refuseIfPaying(tx, intent);
      if (PAYABLE.includes(intent.status)) open.push(intent.id);
    }
  return open;
}

/** Cancels unpaid deposit payments. One Stripe has started taking since it was looked at refuses. */
async function cancelDeposits(ids: string[]) {
  for (const id of new Set(ids))
    try {
      await stripe.paymentIntents.cancel(id);
    } catch (error) {
      const current = await retrieveIntent(id).catch(() => null);
      if (!current || current.status === "canceled") continue;
      throw PAYABLE.includes(current.status) && isStripeError(error)
        ? new TRPCError({
            code: "CONFLICT",
            message: STRIPE_DOWN,
            cause: error,
          })
        : busy();
    }
}

/** Writes the thread line (when there is a thread) and queues the push. Neither runs for oneself. */
async function tellClient(
  tx: NotifyDb,
  input: {
    artistId: string;
    clientId: string;
    conversationId: number | null;
    text: string;
    pushTitle: string;
    pushBody: string;
    data: Record<string, unknown>;
  }
): Promise<{ messageId: number | null; pushed: boolean }> {
  // A personal reminder has the artist on both sides: there is nobody to tell.
  if (!input.clientId || input.clientId === input.artistId)
    return { messageId: null, pushed: false };
  const messageId = input.conversationId
    ? await postSystemMessage(tx, {
        conversationId: input.conversationId,
        senderId: input.artistId,
        text: input.text,
        metadata: { type: "appointment_cancelled", ...input.data },
      })
    : null;
  const pushed = await queuePush(tx, {
    toUserId: input.clientId,
    fromUserId: input.artistId,
    title: input.pushTitle,
    body: input.pushBody,
    url: "/bookings",
    data: { type: "appointment_cancelled", ...input.data },
  });
  return { messageId, pushed };
}

/**
 * Cancels a sitting that is locked, checked and looked at: closes its payment ways, sets the status,
 * withdraws its moves and logs it. Tells nobody and leaves deposit payments to the caller.
 */
async function cancelLocked(
  tx: NotifyDb,
  row: AppointmentRow,
  input: { artistId: string; reason: string | null; batch: boolean }
): Promise<Omit<CancelledSitting, "messageId" | "pushed">> {
  const linksClosed = await asCancel(() => closeOpenPaymentLinks(tx, row.id));
  // With offers on this also cancels the offered balance payment at Stripe.
  await asCancel(() =>
    updateAppointment(row.id, { status: "cancelled" }, input.artistId)
  );

  const moves = await tx
    .select({ id: s.rescheduleRequests.id })
    .from(s.rescheduleRequests)
    .where(
      and(
        eq(s.rescheduleRequests.appointmentId, row.id),
        eq(s.rescheduleRequests.status, "pending")
      )
    )
    .for("update");
  if (moves.length)
    await tx
      .update(s.rescheduleRequests)
      .set({ status: "withdrawn", resolvedAt: mysqlTime(new Date()) })
      .where(
        and(
          inArray(
            s.rescheduleRequests.id,
            moves.map(m => m.id)
          ),
          eq(s.rescheduleRequests.status, "pending")
        )
      );

  await logAppointmentAction({
    appointmentId: row.id,
    action: "cancelled",
    performedBy: input.artistId,
    newValue: JSON.stringify({
      cancelledBy: "artist",
      reason: input.reason,
      batch: input.batch,
      ...(row.sessionPlanId ? { sessionPlanId: row.sessionPlanId } : {}),
    }),
  });

  return {
    appointmentId: row.id,
    artistId: row.artistId,
    clientId: row.clientId,
    conversationId: row.conversationId ?? null,
    sessionPlanId: row.sessionPlanId ?? null,
    title: row.title,
    startTime: row.startTime,
    timeZone: row.timeZone,
    when: formatWhen(row.startTime, row.timeZone, "dayTime"),
    linksClosed,
    movesWithdrawn: moves.length,
  };
}

/** Cancels one sitting. Call inside withDatabaseTransaction; see the file comment. */
export async function cancelSitting(
  tx: NotifyDb,
  input: CancelSittingInput
): Promise<CancelledSitting> {
  await lockArtist(tx, input.artistId);
  const row = await lockSitting(tx, input.appointmentId);
  if (!row)
    throw new TRPCError({ code: "NOT_FOUND", message: "Sitting not found." });
  if (row.artistId !== input.artistId)
    throw new TRPCError({ code: "FORBIDDEN", message: "Not your sitting." });
  const refusal = lockedRefusal(row);
  if (refusal) throw new TRPCError({ code: "CONFLICT", message: refusal });

  // Stripe is read before anything is written, so a refusal leaves Stripe and the database as they were.
  const deposits = await asCancel(() => lookAtPaymentWays(tx, row));
  const done = await cancelLocked(tx, row, {
    artistId: input.artistId,
    reason: cleanReason(input.reason),
    batch: !!input.batch,
  });
  await cancelDeposits(deposits);

  const told = input.batch
    ? { messageId: null, pushed: false }
    : await tellClient(tx, {
        artistId: row.artistId,
        clientId: row.clientId,
        conversationId: row.conversationId ?? null,
        text: cancelledLine(row.title, done.when),
        pushTitle: "Sitting cancelled",
        pushBody: `Your sitting on ${done.when} has been cancelled.`,
        data: { appointmentId: row.id },
      });
  return { ...done, ...told };
}

export interface CancelProjectInput {
  sessionPlanId: number;
  artistId: string;
  /** Cancel this sitting and every later one; without it, every sitting from now on. */
  fromAppointmentId?: number;
  reason?: string | null;
  /** For tests. */
  now?: Date;
}

export interface CancelledProject {
  cancelled: CancelledSitting[];
  messageId: number | null;
  pushed: boolean;
}

const isLive = (row: {
  status: string | null;
  clientArrived?: number | boolean | null;
}) =>
  (row.status === "confirmed" || row.status === "pending") &&
  Number(row.clientArrived ?? 0) !== 1;

/**
 * The sittings a project cancel touches: booked ones (confirmed or pending) that start at or after
 * the chosen sitting and not before now, plus the chosen sitting itself while it is booked. In start
 * order. Finished, cancelled, no-show, past and under-way (client checked in) sittings are never
 * included.
 */
export function sittingsToCancel<
  T extends {
    id: number;
    status: string | null;
    startTime: string;
    clientArrived?: number | boolean | null;
  },
>(rows: T[], from: T | null, now: Date): T[] {
  const at = (row: T) => toInstant(row.startTime).getTime();
  const floor = from ? Math.max(at(from), now.getTime()) : now.getTime();
  return rows
    .filter(
      row => isLive(row) && ((from && row.id === from.id) || at(row) >= floor)
    )
    .sort((a, b) => at(a) - at(b) || a.id - b.id);
}

/** Cancels the remaining sittings of one project and tells the client once. Call inside
 *  withDatabaseTransaction. */
export async function cancelProjectSittings(
  tx: NotifyDb,
  input: CancelProjectInput
): Promise<CancelledProject> {
  await lockArtist(tx, input.artistId);
  const rows = (await tx
    .select()
    .from(s.appointments)
    .where(
      and(
        eq(s.appointments.sessionPlanId, input.sessionPlanId),
        eq(s.appointments.artistId, input.artistId)
      )
    )
    .orderBy(asc(s.appointments.id))
    .for("update")) as AppointmentRow[];
  let from: AppointmentRow | null = null;
  if (input.fromAppointmentId != null) {
    from = rows.find(row => row.id === input.fromAppointmentId) ?? null;
    if (!from)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "That sitting is not part of this project.",
      });
  }
  const targets = sittingsToCancel(rows, from, input.now ?? new Date());
  if (!targets.length)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "There are no booked sittings left to cancel in this project.",
    });

  // Name the sitting that stopped it: the whole project cancel rolls back. Kept under 140
  // characters, which the app shows in full.
  const naming = async <T>(row: AppointmentRow, work: () => Promise<T>) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof TRPCError && error.code === "CONFLICT")
        throw new TRPCError({
          code: "CONFLICT",
          message: `Nothing was cancelled. ${formatWhen(row.startTime, row.timeZone, "day")}: ${error.message}`,
          cause: error,
        });
      throw error;
    }
  };

  // Every sitting is looked at, at Stripe too, before the first is changed: one refusal then leaves
  // every link of every sitting as it was.
  const deposits: string[] = [];
  for (const row of targets)
    deposits.push(
      ...(await naming(row, () => asCancel(() => lookAtPaymentWays(tx, row))))
    );
  const reason = cleanReason(input.reason);
  const cancelled: CancelledSitting[] = [];
  for (const row of targets)
    cancelled.push({
      ...(await naming(row, () =>
        cancelLocked(tx, row, { artistId: input.artistId, reason, batch: true })
      )),
      messageId: null,
      pushed: false,
    });
  await cancelDeposits(deposits);

  const first = cancelled[0];
  const count = cancelled.length;
  const day = formatWhen(first.startTime, first.timeZone, "day");
  const told = await tellClient(tx, {
    artistId: first.artistId,
    clientId: first.clientId,
    conversationId:
      cancelled.find(c => c.conversationId)?.conversationId ?? null,
    text:
      count === 1
        ? cancelledLine(first.title, first.when)
        : `${count} sittings cancelled, from ${day}.`,
    pushTitle: count === 1 ? "Sitting cancelled" : "Sittings cancelled",
    pushBody:
      count === 1
        ? `Your sitting on ${first.when} has been cancelled.`
        : `${count} of your sittings have been cancelled, from ${day}.`,
    data: {
      appointmentId: first.appointmentId,
      appointmentIds: cancelled.map(c => c.appointmentId),
      sessionPlanId: input.sessionPlanId,
    },
  });
  return { cancelled, ...told };
}
