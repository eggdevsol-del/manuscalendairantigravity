import { firstBusyConflict, type BusyKind } from "./busyTime";
import { consumePlanOffer } from "./offerCheckout";
import { eq, and } from "drizzle-orm";
import type Stripe from "stripe";
import * as schema from "../../drizzle/schema";
import { generateRequiredForms } from "./appointmentService";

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

/**
 * Fulfil a stored PaymentIntent under a row lock; every internal write rolls back together. A payment
 * that succeeded is honoured even when the quote's hold has run out: expiry is never checked here.
 */
export async function fulfillSessionPlan(
  database: any,
  planId: number,
  payment: Stripe.PaymentIntent | null,
  zeroPaymentClientId?: string
) {
  return database.transaction(async (tx: any) => {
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
    if (plan.status !== "pending")
      throw new Error(
        "Paid plan needs reconciliation: it is no longer pending."
      );
    await tx
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.id, plan.artistId))
      .for("update");
    // Scheduling metadata is stored with the proposal, so confirmation preserves its zone.
    const proposalMessage = plan.messageId ? await tx.query.messages.findFirst({ where: eq(schema.messages.id, plan.messageId) }) : null;
    let bookingZone = "Australia/Brisbane"; // Legacy proposals predate scheduling metadata.
    if (proposalMessage?.metadata) {
      const zone = JSON.parse(proposalMessage.metadata).scheduling?.timeZone;
      if (zone) { new Intl.DateTimeFormat("en", { timeZone: zone }); bookingZone = zone; }
    }
    const items = await tx.query.sessionPlanItems.findMany({
      where: eq(schema.sessionPlanItems.sessionPlanId, plan.id),
    });
    if (!items.length) throw new Error("Session plan has no sessions.");
    const settings = await tx.query.artistSettings.findFirst({
      where: eq(schema.artistSettings.userId, plan.artistId),
    });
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
    for (const item of items) {
      const creditCents =
        offerQuote?.items.find(i => i.id === item.id)?.creditCents || 0;
      const start = utcDate(item.startsAt);
      const end = new Date(+start + item.durationMinutes * 60000);
      // sittings and held move requests; no quote's hold (its own or another client's) blocks a payment
      const conflict = await firstBusyConflict(tx, plan.artistId, start, end, {
        kinds: FULFILMENT_KINDS,
        excludePlanIds: [plan.id],
      });
      if (conflict)
        throw new Error(
          "Paid plan needs reconciliation: a session time is no longer available."
        );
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
    return { alreadyProcessed: false };
  });
}
