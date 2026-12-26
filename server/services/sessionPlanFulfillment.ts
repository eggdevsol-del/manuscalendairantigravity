import {
  firstBusyConflict,
  itemRange,
  offerGroupOfPlan,
  overlappingPendingPlans,
  type BusyKind,
} from "./busyTime";
import { consumePlanOffer, releasePlanOffer } from "./offerCheckout";
import { eq, and, asc, inArray } from "drizzle-orm";
import type Stripe from "stripe";
import * as schema from "../../drizzle/schema";
import { generateRequiredForms } from "./appointmentService";
import { formatWhen, postSystemMessage, queuePush } from "./notify";
import { BOOK_NOW_REFUNDED_TEXT } from "./bookNowHolds";
import { emailUnbookedRefund } from "./clientEmails";
import { alertSafely, tellClientBooked, tellDepositPaid } from "./paymentAlerts";
import { planZone } from "./planZone";
import { stripe } from "./stripe";
import {
  readStamp,
  releaseTakenOffers,
  returnPlanEntry,
  tellTaken,
} from "./waitlistOffers";
import { SLOT_TAKEN_TEXT as SLOT_OFFER_TAKEN_TEXT } from "../domain/waitlist";

/**
 * What a payment that arrived is checked against: sittings and held move requests only. An unpaid
 * quote's hold never outranks money that has already been taken (money first); the later quote's own
 * accept is refused instead, before any money moves.
 */
export const FULFILMENT_KINDS: readonly BusyKind[] = ["sitting", "hold"];

const mysqlDate = (date: Date) =>
  date.toISOString().slice(0, 19).replace("T", " ");
const utcDate = (date: string) =>
  new Date(date.includes("T") ? date : date.replace(" ", "T") + "Z");

/** Why a payment that arrived could not be booked. */
export type UnfulfilledReason = "slot_taken" | "plan_closed";

export const SLOT_TAKEN_TEXT =
  "This time was taken just before your payment. Your deposit is being refunded in full.";
export const PLAN_CLOSED_TEXT =
  "This quote was closed just before your payment. Your deposit is being refunded in full.";
export const BOOKED_ELSEWHERE_TEXT = "This time has been booked by someone else";
/** A book-now payment that arrived after its hold was released (bookNowHolds.ts). */
export const BOOK_NOW_CLOSED_TEXT =
  "The held time ended just before your payment. Your deposit is being refunded in full.";

/** The client's words for a refund of an unbookable payment, by where the plan came from. */
function refundText(plan: { source?: string | null }, reason: UnfulfilledReason) {
  if (plan.source === "booknow")
    return reason === "slot_taken" ? BOOK_NOW_REFUNDED_TEXT : BOOK_NOW_CLOSED_TEXT;
  return reason === "slot_taken" ? SLOT_TAKEN_TEXT : PLAN_CLOSED_TEXT;
}

/** Stripe states in which a checkout can still be paid, and so can be cancelled. */
const LIVE_INTENT = [
  "requires_payment_method",
  "requires_confirmation",
  "requires_action",
];

/** A Stripe call whose failure is logged and passed over, so it can never undo a booking. */
async function fromStripe<T>(
  what: string,
  call: () => Promise<T>
): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    console.error(`[sessionPlans] ${what}`, error);
    return undefined;
  }
}

/**
 * Sets `status` (and any `extra` fields) on a quote's proposal message, keeping the rest of its
 * metadata. The thread and the Pay sheet read it: "taken" is a quote closed because another client's
 * deposit booked its time; "refunded" carries refundReason.
 */
async function markProposal(
  tx: any,
  messageId: number | null,
  status: string,
  extra: Record<string, unknown> = {}
) {
  if (!messageId) return;
  const message = await tx.query.messages.findFirst({
    where: eq(schema.messages.id, messageId),
  });
  let metadata: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(message?.metadata || "{}");
    if (parsed && typeof parsed === "object") metadata = parsed;
  } catch {
    /* an unreadable proposal still gets its status */
  }
  await tx
    .update(schema.messages)
    .set({ metadata: JSON.stringify({ ...metadata, ...extra, status }) })
    .where(eq(schema.messages.id, messageId));
}

/** The charge behind a paid deposit, read from Stripe (amount_refunded is only current there). */
async function chargeOf(payment: Stripe.PaymentIntent): Promise<Stripe.Charge> {
  let chargeId =
    typeof payment.latest_charge === "string"
      ? payment.latest_charge
      : payment.latest_charge?.id;
  if (!chargeId) {
    const fresh = await stripe.paymentIntents.retrieve(payment.id);
    chargeId =
      typeof fresh.latest_charge === "string"
        ? fresh.latest_charge
        : fresh.latest_charge?.id;
  }
  if (!chargeId) throw new Error("The paid deposit has no charge yet.");
  return stripe.charges.retrieve(chargeId);
}

/**
 * A payment succeeded for a quote that can no longer be booked (its time was taken, or the quote was
 * closed while the client paid). The money is recorded and returned in full: never kept with no
 * booking. Inside the caller's transaction, under the plan and artist locks:
 *   a) the deposit ledger row, exactly as a booked quote writes it, with no booking, so the refund
 *      Stripe reports later (charge.refunded) finds it and writes only its own refund row;
 *   b) the quote 'refunded', its proposal marked, its offer reservation released, and a waitlist entry
 *      it came from put back to waiting;
 *   c) a line in the thread and a push to the client and the artist;
 *   d) LAST, the Stripe refund, once only: a charge already refunded is left, and the fixed idempotency
 *      key makes a retry of the same call return the first refund. If the transaction later rolls back,
 *      the webhook's retry finds the charge refunded and refunds nothing more.
 */
export async function refundUnfulfillablePlan(
  tx: any,
  plan: any,
  payment: Stripe.PaymentIntent,
  reason: UnfulfilledReason,
  stripeConnectAccountId: string,
  /** The payment's charge, when the caller has just read it. */
  knownCharge?: Stripe.Charge
) {
  const recorded = await tx.query.paymentLedger.findFirst({
    where: and(
      eq(schema.paymentLedger.stripePaymentId, payment.id),
      eq(schema.paymentLedger.transactionType, "deposit")
    ),
  });
  if (!recorded)
    await tx.insert(schema.paymentLedger).values({
      bookingId: null,
      artistId: plan.artistId,
      clientId: plan.clientId,
      transactionType: "deposit",
      amountCents: plan.depositTotalCents,
      platformFeeCents: plan.platformFeeCents || 0,
      artistFeeCents: Number(payment.metadata?.artistFeeCents || 0),
      stripePaymentId: payment.id,
      stripeConnectAccountId,
      tier: payment.metadata?.tier || "free",
      paymentMethod: "card",
      metadata: JSON.stringify({
        unfulfilled: true,
        reason,
        sessionPlanId: plan.id,
      }),
    });
  await tx
    .update(schema.sessionPlans)
    .set({ status: "refunded" })
    .where(eq(schema.sessionPlans.id, plan.id));
  await markProposal(tx, plan.messageId ?? null, "refunded", {
    refundReason: reason,
  });
  await releasePlanOffer(tx, plan.id);
  // a last-minute slot offer never joined the waitlist: returnPlanEntry cancels it instead of
  // putting it back to waiting
  await returnPlanEntry(tx, plan.artistId, plan.id);

  // a book-now plan is told in its own words: there was no quote, only a time the client picked
  const text = refundText(plan, reason);
  const bookNow = plan.source === "booknow";
  if (plan.conversationId)
    await postSystemMessage(tx, {
      conversationId: plan.conversationId,
      senderId: plan.artistId,
      text,
      metadata: {
        type: "session_plan_refunded",
        sessionPlanId: plan.id,
        reason,
      },
    });
  const url = plan.conversationId ? `/chat/${plan.conversationId}` : "/bookings";
  await queuePush(tx, {
    toUserId: plan.clientId,
    fromUserId: plan.artistId,
    title:
      bookNow && reason === "slot_taken"
        ? "That time was taken"
        : "Your deposit is being refunded",
    body: text,
    url,
    data: { type: "session_plan_refunded", sessionPlanId: plan.id },
  });
  await alertSafely("deposit refund email", () =>
    emailUnbookedRefund(tx, {
      id: plan.id,
      artistId: plan.artistId,
      clientId: plan.clientId,
      reason,
    })
  );
  await queuePush(tx, {
    toUserId: plan.artistId,
    fromUserId: plan.clientId,
    title: "A deposit is being refunded",
    body:
      reason === "slot_taken"
        ? "Someone paid for a time that was already taken. Their deposit is being refunded in full."
        : "A client paid a quote that had been closed. Their deposit is being refunded in full.",
    url,
    data: { type: "session_plan_refunded", sessionPlanId: plan.id },
  });

  // d) the refund, after every check and write above
  const charge = knownCharge ?? (await chargeOf(payment));
  if ((charge.amount_refunded || 0) < charge.amount)
    await stripe.refunds.create(
      {
        charge: charge.id,
        reverse_transfer: true,
        refund_application_fee: true,
        metadata: { sessionPlanId: String(plan.id), reason },
      },
      { idempotencyKey: `plan-unfulfilled-refund:${payment.id}` }
    );
  return { alreadyProcessed: false, refunded: true as const };
}

/**
 * Whether a quote's checkout can be closed, read from Stripe; nothing is cancelled here. "paying" when
 * the client is already paying (their own webhook settles that payment, refunding it) or Stripe could
 * not be asked; else the intent still to cancel (null when there is none, or it is already cancelled).
 * The caller cancels it with cancelCheckouts once its transaction has committed, so a rollback never
 * leaves a quote pending in the database with its checkout cancelled at Stripe.
 */
async function checkoutToClose(
  planId: number,
  paymentIntentId: string | null
): Promise<"paying" | string | null> {
  if (!paymentIntentId) return null;
  const intent = await fromStripe(
    `Could not check the checkout of quote ${planId}`,
    () => stripe.paymentIntents.retrieve(paymentIntentId)
  );
  if (!intent || !["canceled", ...LIVE_INTENT].includes(intent.status))
    return "paying";
  return intent.status === "canceled" ? null : paymentIntentId;
}

/**
 * Cancels, at Stripe, the checkouts a committed transaction closed (releaseTakenTime's answer). Each
 * failure is logged and passed over: the quote is already closed in the database, so a payment that
 * still lands on it is refunded by its own webhook (refundUnfulfillablePlan, plan_closed).
 */
export async function cancelCheckouts(paymentIntentIds: readonly string[]) {
  for (const id of Array.from(new Set(paymentIntentIds)))
    await fromStripe(`Could not cancel the checkout ${id}`, () =>
      stripe.paymentIntents.cancel(id)
    );
}

/**
 * The deposit that booked `ranges` wins: every other pending quote of the artist over the same time
 * is closed. A checkout that can still be paid is returned, to be cancelled at Stripe once the booking
 * has committed (cancelCheckouts; a Stripe failure is logged and passed over, never undoing this
 * booking); a client already paying is left for their own webhook, which refunds them. Each closed quote is marked 'withdrawn' and its client told. Then the rest of
 * the booked quote's offer group, and any other live offer over the time, are let go: last-minute slot
 * offers close (closeTakenSlotOffers), waitlist offers go back to waiting.
 *
 * Another quote of the same client (an alternative or an older copy) is closed quietly: they booked
 * this time themselves, so nothing tells them someone else did.
 *
 * Quote rows are taken with SKIP LOCKED after the artist lock (the reverse of accept's order), so this
 * never waits on a client who is mid-accept: that accept then finds the new sitting and refuses. The
 * checkout such a quote already has is still cancelled, so a Pay sheet left open on it cannot charge
 * the card for a time that is gone.
 */
function closeLosers(
  tx: any,
  plan: any,
  ranges: { start: Date; end: Date }[],
  offerGroupId: string | null
): Promise<string[]> {
  return releaseTakenTime(
    tx,
    {
      artistId: plan.artistId,
      clientId: plan.clientId,
      excludePlanIds: [plan.id],
    },
    ranges,
    offerGroupId
  );
}

/**
 * A time is now taken (a deposit booked it, or a client moved their sitting into it with
 * waitlist.takeAsMove): every other pending quote over it is closed, and every live offer over it, or
 * of `offerGroupId`, is let go, as closeLosers describes. `winner.clientId` is the person who took the
 * time; their own other quotes close quietly. Inside the caller's transaction, holding the artist lock.
 * Exported for waitlist.takeAsMove, which has no quote of its own (excludePlanIds empty).
 *
 * Nothing is cancelled at Stripe here: the answer is the checkouts to cancel, which the caller passes
 * to cancelCheckouts after its transaction commits (a cancelled PaymentIntent cannot be undone).
 */
export async function releaseTakenTime(
  tx: any,
  winner: { artistId: string; clientId: string; excludePlanIds: number[] },
  ranges: { start: Date; end: Date }[],
  offerGroupId: string | null
): Promise<string[]> {
  const cancels: string[] = [];
  const losers = await overlappingPendingPlans(
    tx,
    winner.artistId,
    ranges,
    winner.excludePlanIds
  );
  for (const loser of losers) {
    const [locked] = await tx
      .select()
      .from(schema.sessionPlans)
      .where(eq(schema.sessionPlans.id, loser.id))
      .for("update", { skipLocked: true });
    if (!locked) {
      // held by a writer that will refuse on the new sitting before it could reuse the checkout
      const open = await checkoutToClose(loser.id, loser.stripeSessionId);
      if (open && open !== "paying") cancels.push(open);
      continue;
    }
    if (locked.status !== "pending") continue;
    const open = await checkoutToClose(
      locked.id,
      locked.stripeSessionId ?? null
    );
    if (open === "paying") continue;
    if (open) cancels.push(open);
    await tx
      .update(schema.sessionPlans)
      .set({ status: "withdrawn" })
      .where(
        and(
          eq(schema.sessionPlans.id, locked.id),
          eq(schema.sessionPlans.status, "pending")
        )
      );
    await releasePlanOffer(tx, locked.id);
    if (locked.clientId === winner.clientId) {
      // their own other quote for this time: closed, with no "someone else" anywhere
      await returnPlanEntry(tx, winner.artistId, locked.id);
      continue;
    }
    await markProposal(tx, locked.messageId ?? null, "taken");
    const entry = await returnPlanEntry(tx, winner.artistId, locked.id);
    if (entry) {
      // returnPlanEntry has already cancelled a slot offer's entry (closedOfferState)
      if (entry.source === "slot_offer")
        await tellSlotTaken(tx, entry, winner.artistId);
      else await tellTaken(tx, entry, winner.artistId);
      continue;
    }
    if (locked.conversationId)
      await postSystemMessage(tx, {
        conversationId: locked.conversationId,
        senderId: winner.artistId,
        text: BOOKED_ELSEWHERE_TEXT,
        metadata: { type: "session_plan_taken", sessionPlanId: locked.id },
      });
    await queuePush(tx, {
      toUserId: locked.clientId,
      fromUserId: winner.artistId,
      title: "This time has been booked",
      body: "Someone else booked this time first. Message your artist about another time.",
      url: locked.conversationId ? `/chat/${locked.conversationId}` : "/bookings",
      data: { type: "session_plan_taken", sessionPlanId: locked.id },
    });
  }
  await closeTakenSlotOffers(tx, winner.artistId, ranges, offerGroupId);
  await releaseTakenOffers(tx, winner.artistId, ranges, offerGroupId);
  return cancels;
}

/**
 * The artist's push for a book-now plan that was just confirmed: "New booking: Flash, Thu 4 Mar,
 * 10:00 am", on the artist's own clock. The service is read from the plan's message.
 */
async function tellArtistBooked(
  tx: any,
  plan: any,
  items: { startsAt: string }[],
  timeZone: string | null
) {
  let service = "";
  if (plan.messageId) {
    const message = await tx.query.messages.findFirst({
      where: eq(schema.messages.id, plan.messageId),
    });
    try {
      const meta = JSON.parse(message?.metadata || "{}");
      if (typeof meta?.serviceName === "string") service = meta.serviceName.trim();
    } catch {
      /* an unreadable message still tells the artist of the booking */
    }
  }
  const first = [...items].sort(
    (a, b) => +utcDate(a.startsAt) - +utcDate(b.startsAt)
  )[0];
  const when = first ? formatWhen(utcDate(first.startsAt), timeZone) : "";
  const body = `New booking: ${[service || "a sitting", when].filter(Boolean).join(", ")}`;
  await queuePush(tx, {
    toUserId: plan.artistId,
    fromUserId: plan.clientId,
    title: "New booking",
    body,
    url: plan.conversationId ? `/chat/${plan.conversationId}` : "/calendar",
    data: { type: "booknow_confirmed", sessionPlanId: plan.id },
  });
}

/* ---------------------------------------------------------------- last-minute slot offers */

const MINUTE = 60000;

/** Tells the person a last-minute slot offer was sent to that someone else took it (thread and push). */
export async function tellSlotTaken(
  tx: any,
  entry: {
    id: number;
    conversationId: number;
    clientId: string;
    offerGroupId?: string | null;
  },
  artistId: string
) {
  await postSystemMessage(tx, {
    conversationId: entry.conversationId,
    senderId: artistId,
    text: SLOT_OFFER_TAKEN_TEXT,
    metadata: {
      type: "waitlist_offer_taken",
      entryId: entry.id,
      offerGroupId: entry.offerGroupId ?? null,
      source: "slot_offer",
    },
  });
  await queuePush(tx, {
    toUserId: entry.clientId,
    fromUserId: artistId,
    title: "This time has been taken",
    body: "Someone else took this last-minute time first.",
    url: `/chat/${entry.conversationId}`,
    data: { type: "waitlist_offer_taken", entryId: entry.id },
  });
}

/**
 * Once a time is taken, every live last-minute slot offer of `offerGroupId`, or over the same time, is
 * cancelled (never sent back to a waitlist the person did not join) and its person told. The caller
 * holds the artist lock; entries are locked in id order, as every waitlist writer does. Runs before
 * releaseTakenOffers, which then finds only waitlist offers.
 */
export async function closeTakenSlotOffers(
  tx: any,
  artistId: string,
  ranges: readonly { start: Date; end: Date }[],
  offerGroupId: string | null
): Promise<number[]> {
  const candidates: any[] = await tx
    .select()
    .from(schema.waitlistEntries)
    .where(
      and(
        eq(schema.waitlistEntries.artistId, artistId),
        eq(schema.waitlistEntries.source, "slot_offer"),
        eq(schema.waitlistEntries.status, "offered")
      )
    );
  const hit = candidates.filter(entry => {
    if (offerGroupId && entry.offerGroupId === offerGroupId) return true;
    const start = readStamp(entry.startsAt);
    const minutes = Number(entry.durationMinutes);
    if (!start || !(minutes > 0)) return false;
    const end = +start + minutes * MINUTE;
    return ranges.some(r => +start < +r.end && end > +r.start);
  });
  if (!hit.length) return [];
  const locked: any[] = await tx
    .select()
    .from(schema.waitlistEntries)
    .where(
      inArray(
        schema.waitlistEntries.id,
        hit.map(e => e.id)
      )
    )
    .orderBy(asc(schema.waitlistEntries.id))
    .for("update");
  const closed: number[] = [];
  for (const entry of locked) {
    if (entry.status !== "offered" || entry.source !== "slot_offer") continue;
    const [result] = await tx
      .update(schema.waitlistEntries)
      .set({ status: "cancelled" })
      .where(
        and(
          eq(schema.waitlistEntries.id, entry.id),
          eq(schema.waitlistEntries.status, "offered")
        )
      );
    if (Number(result?.affectedRows ?? 1) < 1) continue;
    closed.push(entry.id);
    await tellSlotTaken(tx, entry, artistId);
  }
  return closed;
}

/**
 * Fulfil a stored PaymentIntent under a row lock; every internal write rolls back together. A payment
 * that succeeded is honoured even when the quote's hold has run out: expiry is never checked here.
 * A payment that succeeded for a time someone else has taken, or for a quote closed meanwhile, is
 * refunded in full instead (refundUnfulfillablePlan) and reported as { refunded: true }, so the
 * webhook settles. A payment that does not match the quote (amount, currency, recipient) still throws:
 * that needs a person.
 *
 * The other checkouts the booking closed are cancelled at Stripe only after the transaction commits.
 */
export async function fulfillSessionPlan(
  database: any,
  planId: number,
  payment: Stripe.PaymentIntent | null,
  zeroPaymentClientId?: string
) {
  let cancels: string[] = [];
  const outcome = await database.transaction(async (tx: any) => {
    const [plan] = await tx
      .select()
      .from(schema.sessionPlans)
      .where(eq(schema.sessionPlans.id, planId))
      .for("update");
    if (
      !plan ||
      (payment
        ? plan.stripeSessionId !== payment.id
        : plan.clientId !== zeroPaymentClientId ||
          !!plan.stripeSessionId ||
          plan.depositTotalCents !== 0 ||
          !!plan.platformFeeCents)
    )
      throw new Error("Payment does not match the stored session plan.");
    if (
      payment &&
      (payment.status !== "succeeded" ||
        payment.currency !== "aud" ||
        payment.amount_received !==
          plan.depositTotalCents + (plan.platformFeeCents || 0))
    )
      throw new Error("Payment amount or currency does not match the plan.");
    if (plan.status === "accepted") return { alreadyProcessed: true };
    // refunded here before: the charge is already being returned
    if (payment && plan.status === "refunded")
      return { alreadyProcessed: true, refunded: true };
    if (plan.status !== "pending" && !payment)
      throw new Error(
        "Paid plan needs reconciliation: it is no longer pending."
      );
    await tx
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.id, plan.artistId))
      .for("update");
    const proposalMessage = plan.messageId ? await tx.query.messages.findFirst({ where: eq(schema.messages.id, plan.messageId) }) : null;
    const items = await tx.query.sessionPlanItems.findMany({
      where: eq(schema.sessionPlanItems.sessionPlanId, plan.id),
    });
    if (!items.length) throw new Error("Session plan has no sessions.");
    const settings = await tx.query.artistSettings.findFirst({
      where: eq(schema.artistSettings.userId, plan.artistId),
    });
    // The proposal's own zone; one that saved none (older offers) is on the artist's clock.
    const bookingZone = planZone(proposalMessage?.metadata, settings?.timeZone);
    const destination =
      typeof payment?.transfer_data?.destination === "string"
        ? payment.transfer_data.destination
        : payment?.transfer_data?.destination?.id;
    if (
      payment &&
      (!settings?.stripeConnectAccountId ||
        destination !== settings.stripeConnectAccountId)
    )
      throw new Error("Payment recipient does not match the artist.");
    // withdrawn, lapsed or declined while the client paid: the money goes back
    if (plan.status !== "pending")
      return refundUnfulfillablePlan(
        tx,
        plan,
        payment!,
        "plan_closed",
        settings.stripeConnectAccountId
      );
    const offerGroupId = await offerGroupOfPlan(tx, plan.artistId, plan.id);
    const ranges = items.map((item: any) => itemRange(item));
    // every time is checked before anything is written or any offer credit is spent
    for (const range of ranges) {
      // sittings and held move requests; no quote's hold (its own or another client's) blocks a payment.
      // Read with FOR SHARE: the webhook's transaction may already have a snapshot from before it
      // waited for the artist lock, and a plain read would miss the sitting another deposit booked
      // meanwhile.
      const conflict = await firstBusyConflict(
        tx,
        plan.artistId,
        range.start,
        range.end,
        {
          kinds: FULFILMENT_KINDS,
          excludePlanIds: [plan.id],
          excludeOfferGroupId: offerGroupId,
          lock: true,
        }
      );
      if (!conflict) continue;
      if (!payment)
        throw new Error(
          "Paid plan needs reconciliation: a session time is no longer available."
        );
      return refundUnfulfillablePlan(
        tx,
        plan,
        payment,
        "slot_taken",
        settings.stripeConnectAccountId
      );
    }
    // Last check before any write: money already sent back is never booked. A refund made by an
    // earlier attempt whose transaction then rolled back leaves the plan pending; if the clash has
    // gone since, this retry must still not confirm a sitting whose deposit has been returned.
    if (payment) {
      const charge = await chargeOf(payment);
      if ((charge.amount_refunded || 0) > 0)
        return refundUnfulfillablePlan(
          tx,
          plan,
          payment,
          "slot_taken",
          settings.stripeConnectAccountId,
          charge
        );
    }
    const membership = await tx.query.studioMembers.findFirst({
      where: and(
        eq(schema.studioMembers.userId, plan.artistId),
        eq(schema.studioMembers.status, "active")
      ),
    });
    let projectName: string | null = plan.projectName || null;
    if (plan.messageId) {
      const message = await tx.query.messages.findFirst({
        where: eq(schema.messages.id, plan.messageId),
      });
      try {
        const metadata = JSON.parse(message?.metadata || "{}");
        if (!projectName && typeof metadata.projectName === "string")
          projectName = metadata.projectName.slice(0, 60);
      } catch {}
    }
    const offerQuote = await consumePlanOffer(
      tx,
      plan.id,
      !payment || payment.metadata?.ivoryOffers === "1"
    );
    if (!payment && !offerQuote)
      throw new Error("A zero-payment booking requires an authorised offer.");
    const now = mysqlDate(new Date());
    const appointmentIds: number[] = [];
    for (const item of items) {
      const creditCents =
        offerQuote?.items.find(i => i.id === item.id)?.creditCents || 0;
      const start = utcDate(item.startsAt);
      const end = new Date(+start + item.durationMinutes * 60000);
      const [created] = await tx.insert(schema.appointments).values({
        artistId: plan.artistId,
        studioId: membership?.studioId || null,
        clientId: plan.clientId,
        conversationId: plan.conversationId,
        title: `Session ${item.sessionIndex}`,
        projectName,
        startTime: mysqlDate(start),
        endTime: mysqlDate(end),
        timeZone: bookingZone,
        status: "confirmed",
        price: Math.round(item.estimateCents / 100),
        depositAmount: Math.round(item.depositCents / 100),
        depositPaid: 1,
        depositPaymentId: payment?.id || null,
        paymentMethod: payment ? "stripe" : null,
        paymentStatus:
          item.depositCents + creditCents >= item.estimateCents
            ? "fully_paid"
            : "deposit_paid",
        totalExpectedAmountCents: item.estimateCents,
        totalPaidAmountCents: item.depositCents + creditCents,
        remainingBalanceCents: Math.max(
          0,
          item.estimateCents - item.depositCents - creditCents
        ),
        sessionIndex: item.sessionIndex,
        sessionTotal: items.length,
        sessionPlanId: plan.id,
        createdAt: now,
        updatedAt: now,
      });
      appointmentIds.push(Number(created.insertId));
      await tx
        .update(schema.sessionPlanItems)
        .set({ appointmentId: created.insertId })
        .where(eq(schema.sessionPlanItems.id, item.id));
      await generateRequiredForms(created.insertId, tx);
    }
    if (payment)
      await tx.insert(schema.paymentLedger).values({
        artistId: plan.artistId,
        clientId: plan.clientId,
        transactionType: "deposit",
        amountCents: plan.depositTotalCents,
        platformFeeCents: plan.platformFeeCents || 0,
        artistFeeCents: Number(payment.metadata.artistFeeCents || 0),
        stripePaymentId: payment.id,
        stripeConnectAccountId: settings.stripeConnectAccountId,
        tier: payment.metadata.tier || "free",
        paymentMethod: "card",
      });
    if (plan.messageId) {
      const message = await tx.query.messages.findFirst({
        where: eq(schema.messages.id, plan.messageId),
      });
      const metadata = message?.metadata ? JSON.parse(message.metadata) : {};
      await tx
        .update(schema.messages)
        .set({ metadata: JSON.stringify({ ...metadata, status: "confirmed" }) })
        .where(eq(schema.messages.id, plan.messageId));
    }
    await tx
      .update(schema.sessionPlans)
      .set({ status: "accepted", acceptedAt: now })
      .where(eq(schema.sessionPlans.id, plan.id));
    // a client booked one of the artist's services without a quote: the artist hears of it at once
    if (plan.source === "booknow")
      await tellArtistBooked(tx, plan, items, settings?.timeZone ?? null);
    else
      await tellDepositPaid(tx, {
        artistId: plan.artistId,
        clientId: plan.clientId,
        conversationId: plan.conversationId ?? null,
        amountCents: payment ? plan.depositTotalCents : 0,
        sittings: items,
        timeZone: bookingZone,
        url: "/calendar",
        data: { sessionPlanId: plan.id },
      });
    await tellClientBooked(tx, {
      artistId: plan.artistId,
      clientId: plan.clientId,
      appointmentIds,
      depositCents: payment ? plan.depositTotalCents : 0,
    });
    cancels = await closeLosers(tx, plan, ranges, offerGroupId);
    return { alreadyProcessed: false };
  });
  await cancelCheckouts(cancels);
  return outcome;
}
