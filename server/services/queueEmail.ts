/**
 * queueEmail: the one way to queue an email, beside queuePush in notify.ts. It writes ids only; the
 * words and the address are worked out when the email is sent (outboxHandlers.ts).
 *
 * Call it inside the transaction that made the change, holding a row lock on the thing it is about (the
 * order, the sitting): the dedupe check is a read, so the lock is what stops two callers both queueing.
 *
 * Say an email was sent to someone only when the answer is "queued".
 */
import { and, eq, sql } from "drizzle-orm";
import { notificationOutbox } from "../../drizzle/schema";
import { emailAvailable } from "./email";
import type { NotifyDb } from "./notify";
import {
  recipientAddress,
  type EmailIds,
  type EmailKind,
  type EmailRecipient,
  type QueuedEmail,
} from "./outboxHandlers";
import { messagingBlocked } from "./safety";

/** How long an email stays worth sending when the caller does not say. */
export const EMAIL_LIFETIME_MS = 24 * 60 * 60 * 1000;

export type QueueEmailInput = EmailRecipient & {
  kind: EmailKind;
  ids: EmailIds;
  /** Names the event, e.g. "order-12-paid". The same kind and key is queued once, ever. */
  dedupeKey: string;
  /** After this it is never sent. 24 hours from now, or from sendAfter, when left out. */
  sendBefore?: Date;
  /** Held until this time. */
  sendAfter?: Date;
  /** Give it when one person writes to another: a block between them stops the email. */
  fromUserId?: string;
};
export type QueueEmailResult =
  | "queued"
  /** Email is not set up here. Nothing is kept for later. */
  | "off"
  | "no_address"
  | "blocked"
  | "duplicate";

/** True when a row of this type already carries the key. `path` is a JSON path in its payload. */
export async function alreadyQueued(
  db: NotifyDb,
  eventType: string,
  dedupeKey: string,
  path: "$.dedupeKey" | "$.data.dedupeKey" = "$.dedupeKey"
): Promise<boolean> {
  const [row] = await db
    .select({ id: notificationOutbox.id })
    .from(notificationOutbox)
    .where(
      and(
        eq(notificationOutbox.eventType, eventType),
        sql`JSON_UNQUOTE(JSON_EXTRACT(${notificationOutbox.payloadJson}, ${path})) = ${dedupeKey}`
      )
    )
    .limit(1);
  return !!row;
}

export async function queueEmail(
  db: NotifyDb,
  input: QueueEmailInput
): Promise<QueueEmailResult> {
  if (!input.dedupeKey) throw new Error("An email needs a dedupe key.");
  if (!emailAvailable()) return "off";
  if (
    input.fromUserId &&
    input.toUserId &&
    (await messagingBlocked(db, input.fromUserId, input.toUserId))
  )
    return "blocked";
  if (!(await recipientAddress(db, input))) return "no_address";
  if (await alreadyQueued(db, input.kind, input.dedupeKey)) return "duplicate";
  const recipient: EmailRecipient = input.toSupport
    ? { toSupport: true }
    : input.toOrderId
      ? { toOrderId: input.toOrderId }
      : { toUserId: input.toUserId! };
  const sendBefore =
    input.sendBefore ??
    new Date((input.sendAfter?.getTime() ?? Date.now()) + EMAIL_LIFETIME_MS);
  const payload: QueuedEmail = {
    ...recipient,
    ids: input.ids,
    dedupeKey: input.dedupeKey,
    sendBefore: sendBefore.toISOString(),
  };
  await db.insert(notificationOutbox).values({
    eventType: input.kind,
    status: "pending",
    payloadJson: JSON.stringify(payload),
    ...(input.sendAfter
      ? {
          nextAttemptAt: input.sendAfter
            .toISOString()
            .slice(0, 19)
            .replace("T", " "),
        }
      : {}),
  });
  return "queued";
}
