import { processOfferDeliveries } from "../services/offerDelivery";
import { startProjectNamingWorker } from "../services/projectNaming";
import {
  getDb,
  withDatabaseTransaction,
  withDatabaseSavepoint,
} from "../services/core";
import { notificationOutbox, users } from "../../drizzle/schema";
import {
  eq,
  lt,
  and,
  or,
  isNull,
  lte,
  asc,
  notInArray,
  getTableColumns,
  sql,
} from "drizzle-orm";
import { sendPushNotification } from "../services/pushService";
import { EmailSendError, emailAvailable, sendEmail } from "../services/email";
import { clearedPayload } from "../services/outboxCleanup";
import {
  EMAIL_EVENTS,
  EMAIL_OFF_WAIT_SECONDS,
  emailRefusal,
  isEmailEvent,
  OUTBOX_MAX_ATTEMPTS,
  OutboxNotSent,
  runOutboxHandler,
} from "../services/outboxHandlers";
import {
  eventsRunElsewhere,
  startCatalogueWorker,
} from "../services/catalogueJobs";
import {
  fulfilSupplierOrder,
  notifySupplierByEmail,
} from "../services/supplierFulfilment";
let running = false;
let timer: ReturnType<typeof setInterval> | undefined;
let disputeTimer: ReturnType<typeof setInterval> | undefined;
/** How often a dispute recovery that failed or was cut short is looked for. */
export const DISPUTE_CHECK_MS = 10 * 60 * 1000;
/**
 * The first attempt runs when the Stripe event arrives; this picks up what is due again. With nothing due
 * it is one indexed read. It never overlaps itself (settleDueDisputes), and two servers never take the
 * money twice: each dispute is settled under its ledger row's lock and checked again once locked.
 */
async function checkDisputes() {
  try {
    const { settleDueDisputes } = await import("../services/disputeRecovery");
    await settleDueDisputes();
  } catch (error) {
    console.error("[Disputes] Timed check failed", error instanceof Error ? error.message : "unknown");
  }
}
/** Event types that end in one push and write nothing. */
const PUSH_EVENTS = [
  "push_message",
  "message.created",
  "appointment.confirmed",
  "balance.requested",
  "additional.requested",
  "proposal.accepted",
];
/** Sends an email but also marks the order as told, so it needs the queue's transaction. */
const EMAILS_THAT_WRITE = ["supplier_order_email"];
const mysql = (date: Date) => date.toISOString().slice(0, 19).replace("T", " ");
export function startOutboxWorker() {
  startProjectNamingWorker();
  if (timer) return;
  startCatalogueWorker();
  timer = setInterval(() => { void processOutbox(); void processOfferDeliveries().catch(error=>console.error("[OfferDelivery] Worker failed", error instanceof Error?error.message:"unknown")); }, 5000);
  timer.unref();
  disputeTimer ??= setInterval(() => void checkDisputes(), DISPUTE_CHECK_MS);
  disputeTimer.unref();
}
export async function deliverOutboxItem(
  item: typeof notificationOutbox.$inferSelect,
  db: any
) {
  const payload = JSON.parse(item.payloadJson);
  if (item.eventType === "studio_cancel_pro_renewal") {
    const { artistSettings } = await import("../../drizzle/schema");
    const settings = await db.query.artistSettings.findFirst({
      where: eq(artistSettings.userId, payload.userId),
    });
    if (!settings?.stripeSubscriptionId) return;
    const { effectivePaymentTier } =
      await import("../services/paymentEntitlements");
    if ((await effectivePaymentTier(settings)) !== "top") return;
    const { stripe } = await import("../services/stripe");
    const subscription = await stripe.subscriptions.retrieve(
      settings.stripeSubscriptionId
    );
    if (
      ["active", "trialing", "past_due"].includes(subscription.status) &&
      !subscription.cancel_at_period_end
    )
      await stripe.subscriptions.update(
        subscription.id,
        { cancel_at_period_end: true },
        { idempotencyKey: `studio-stop-pro-renewal-${item.id}` }
      );
    return;
  }
  if (item.eventType === "shopify_supplier_order") {
    await fulfilSupplierOrder(db, payload.orderId);
    return;
  }
  if (item.eventType === "supplier_order_email") {
    // Once per order: the order row is locked and supplierNotifiedAt checked; the provider key is the order's.
    await notifySupplierByEmail(db, Number(payload.orderId));
    return;
  }
  if (item.eventType === "lead_claim_link") {
    // The payload names the row only; the link is rebuilt from it here, so a retry sends the same link.
    const { leadClaimLinks, leads, artistSettings } =
      await import("../../drizzle/schema");
    const { claimLinkAllowed, claimLinkEmail } =
      await import("../services/leadClaim");
    const link = await db.query.leadClaimLinks.findFirst({
      where: eq(leadClaimLinks.id, Number(payload.claimId)),
    });
    // gone (account deleted), used or expired: nothing to send, and the job is done
    if (
      !link ||
      link.usedAt ||
      new Date(`${link.expiresAt.replace(" ", "T")}Z`).getTime() <= Date.now()
    )
      return;
    // The daily limits, made exact here: requests written at the same moment can each pass the count at
    // write time, but only the first rows in 24 hours, by row order, are ever sent. An artist's replies
    // and quotes, and reminders about a quote, have their own limits, apart from the public form's three.
    if (!(await claimLinkAllowed(db, link))) return;
    const lead = await db.query.leads.findFirst({
      where: eq(leads.id, link.leadId),
    });
    const settings = lead
      ? await db.query.artistSettings.findFirst({
          where: eq(artistSettings.userId, lead.artistId),
        })
      : undefined;
    const artist = lead
      ? await db.query.users.findFirst({ where: eq(users.id, lead.artistId) })
      : undefined;
    const { formatInTimeZone } = await import("date-fns-tz");
    const { getBusinessTimezone } = await import("../../shared/utils/timezone");
    const zone = getBusinessTimezone(settings?.timeZone || undefined);
    const expiresLabel = formatInTimeZone(
      new Date(`${link.expiresAt.replace(" ", "T")}Z`),
      zone,
      "EEEE d MMMM, h:mm a zzz"
    );
    await sendEmail(
      claimLinkEmail(link, {
        artistName: settings?.businessName || artist?.name,
        expiresLabel,
        reason: payload.reason,
      }),
      `outbox-${item.id}`
    );
    return;
  }
  if (item.eventType === "payout_reconcile") {
    // links a Connect payout's card payments to it ("Lands Fri"); a Stripe error throws for retry
    const { reconcilePayout } = await import("../services/payoutReconcile");
    await reconcilePayout(db, payload.account, payload.payoutId);
    return;
  }
  if (
    ["balance.requested", "additional.requested", "proposal.accepted"].includes(
      item.eventType
    )
  ) {
    payload.targetUserId = payload.clientId;
    payload.title =
      item.eventType === "proposal.accepted"
        ? "Booking confirmed"
        : "Payment requested";
    payload.body =
      item.eventType === "proposal.accepted"
        ? "Review your booking and required forms in Tattoi."
        : "Your artist has sent a payment request. Review the details in your conversation.";
    payload.url = `/chat/${payload.conversationId}`;
  }
  if (!payload.url && payload.data?.conversationId)
    payload.url = `/chat/${payload.data.conversationId}`;
  if (PUSH_EVENTS.includes(item.eventType)) {
    if (!payload.targetUserId || !payload.body)
      throw new Error("Push payload is missing its recipient or body.");
    const result = await sendPushNotification(payload.targetUserId, {
      title: payload.title || "Tattoi",
      body: payload.body,
      url: payload.url,
      data: payload.data,
      dedupeKey: `outbox-${item.id}`,
    });
    // no device with alerts on, or refused for good: a retry cannot help, and it is not a fault
    if (result.notSentReason) throw new OutboxNotSent(result.notSentReason);
    if (!result.success) throw new Error("Push delivery did not succeed.");
  } else if (item.eventType === "email") {
    if (!payload.to) throw new OutboxNotSent("there is no email address");
    if (!payload.subject || !payload.body)
      throw new OutboxNotSent("the email is incomplete");
    await sendEmail(payload, `outbox-${item.id}`);
  } else if (!(await runOutboxHandler(db, item)))
    throw new Error(`Unsupported notification type: ${item.eventType}`);
}
type OutboxRow = typeof notificationOutbox.$inferSelect & {
  ageSeconds?: number | null;
};

/**
 * How long one server has to deliver a claimed row before another may take it. Longer than any email
 * (15 seconds) or push takes, so it only runs out when a server stopped half way.
 */
export const CLAIM_MS = 5 * 60 * 1000;

/**
 * Pushes and emails go out with no transaction open, so a slow service holds no lock or connection. The
 * row is claimed first: its next attempt is moved past CLAIM_MS and the try is counted, both saved before
 * anything is sent. If the server stops in between, the row comes back after CLAIM_MS and is sent with
 * the same key, which the email service treats as the same email.
 */
const sentOutsideTransaction = (eventType: string) =>
  PUSH_EVENTS.includes(eventType) ||
  (isEmailEvent(eventType) && !EMAILS_THAT_WRITE.includes(eventType));

/**
 * The tries to save after one more. An email is retried for as long as it is worth sending
 * (emailRefusal), so its count stops one short of the limit; at the limit a row is closed for good.
 */
const triesAfter = (item: OutboxRow) => {
  const tries = (item.attemptCount || 0) + 1;
  return isEmailEvent(item.eventType)
    ? Math.min(tries, OUTBOX_MAX_ATTEMPTS - 1)
    : tries;
};

const finished = (item: OutboxRow) => {
  const payloadJson = clearedPayload(item.eventType, item.payloadJson);
  return payloadJson === null ? {} : { payloadJson };
};

const sentState = (item: OutboxRow) => ({
  status: "sent" as const,
  lastError: null,
  updatedAt: mysql(new Date()),
  ...finished(item),
});

/** What is kept of an error. A database error can repeat the values it was given, addresses included. */
function storedError(error: unknown): string {
  if (error instanceof EmailSendError) return error.detail;
  if (!(error instanceof Error)) return "Delivery failed";
  return error.message
    .split(/\nparams:/)[0]
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, "[address]")
    .slice(0, 1000);
}

/** One minute past the next midnight UTC, when the email service's daily count has started again. */
const nextQuotaDay = (now: Date) =>
  new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 1)
  );

function failedState(item: OutboxRow, error: unknown) {
  const now = new Date();
  const refused = error instanceof OutboxNotSent;
  // closed: no attempts are left, so it is never picked up again
  const closed =
    refused || (error instanceof EmailSendError && error.kind === "permanent");
  const tries = closed ? OUTBOX_MAX_ATTEMPTS : triesAfter(item);
  let next = new Date(+now + Math.min(3600, 30 * 2 ** tries) * 1000);
  if (isEmailEvent(item.eventType)) {
    // soon at first, then less often the longer it has waited: one minute up to an hour
    const wait = Math.min(3600, Math.max(60, Number(item.ageSeconds ?? 0) / 2));
    next = new Date(+now + wait * 1000);
    if (error instanceof EmailSendError && error.kind === "quota")
      next = nextQuotaDay(now);
  }
  return {
    status: "failed" as const,
    attemptCount: tries,
    lastError: storedError(error),
    updatedAt: mysql(now),
    nextAttemptAt: mysql(next),
    // an email the service refused keeps its words for a day, for an admin (outboxCleanup.ts)
    ...(refused ? finished(item) : {}),
  };
}

/** Delivers a claimed row, then records what happened, unless the claim ran out and someone else has it. */
async function deliverClaimed(item: OutboxRow, claimedUntil: string) {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  let state: ReturnType<typeof sentState> | ReturnType<typeof failedState>;
  try {
    await deliverOutboxItem(item, db);
    state = { ...sentState(item) };
  } catch (error) {
    state = failedState(item, error);
  }
  await db
    .update(notificationOutbox)
    .set(state)
    .where(
      and(
        eq(notificationOutbox.id, item.id),
        eq(notificationOutbox.nextAttemptAt, claimedUntil)
      )
    );
}

/** By the database's clock, whatever time zone the connection reads createdAt in. */
const ageSeconds = sql<
  number | null
>`TIMESTAMPDIFF(SECOND, ${notificationOutbox.createdAt}, NOW())`;

export async function processOutbox() {
  if (running) return;
  running = true;
  try {
    for (let i = 0; i < 10; i++) {
      const taken = await withDatabaseTransaction(async db => {
        const now = mysql(new Date());
        const elsewhere = eventsRunElsewhere();
        const [item]: OutboxRow[] = await db
          .select({
            ...getTableColumns(notificationOutbox),
            ageSeconds,
          })
          .from(notificationOutbox)
          .where(
            and(
              or(
                eq(notificationOutbox.status, "pending"),
                eq(notificationOutbox.status, "failed")
              ),
              lt(notificationOutbox.attemptCount, OUTBOX_MAX_ATTEMPTS),
              elsewhere.length
                ? notInArray(notificationOutbox.eventType, [...elsewhere])
                : undefined,
              // email is off here: a new row may belong to a server that can send it
              emailAvailable()
                ? undefined
                : or(
                    notInArray(notificationOutbox.eventType, [...EMAIL_EVENTS]),
                    sql`${ageSeconds} >= ${EMAIL_OFF_WAIT_SECONDS}`
                  ),
              or(
                isNull(notificationOutbox.nextAttemptAt),
                lte(notificationOutbox.nextAttemptAt, now)
              )
            )
          )
          .orderBy(asc(notificationOutbox.id))
          .limit(1)
          .for("update", { skipLocked: true });
        if (!item) return null;
        const save = (values: object) =>
          db
            .update(notificationOutbox)
            .set(values)
            .where(eq(notificationOutbox.id, item.id));
        const refusal = isEmailEvent(item.eventType)
          ? emailRefusal(item)
          : null;
        if (refusal) {
          await save(failedState(item, refusal));
          return {};
        }
        if (sentOutsideTransaction(item.eventType)) {
          const claimedUntil = mysql(new Date(Date.now() + CLAIM_MS));
          await save({
            attemptCount: triesAfter(item),
            nextAttemptAt: claimedUntil,
            updatedAt: now,
          });
          return { claimed: item, claimedUntil };
        }
        try {
          await withDatabaseSavepoint(inner => deliverOutboxItem(item, inner));
          await save(sentState(item));
        } catch (error) {
          await save(failedState(item, error));
        }
        return {};
      });
      if (!taken) break;
      if ("claimed" in taken && taken.claimed)
        await deliverClaimed(taken.claimed, taken.claimedUntil);
    }
  } catch {
    console.error("[Outbox] Processing failed; queued items remain retryable.");
  } finally {
    running = false;
  }
}
