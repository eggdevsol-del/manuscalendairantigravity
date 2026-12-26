/**
 * What the outbox worker does with each event type that outboxProcessor.ts does not handle itself.
 *
 * Every kind here is an email whose words are built when it is sent. The queued row holds ids only,
 * never an address or any wording, so nothing personal waits in the queue and the email says what is
 * true at the moment it goes.
 *
 * To write an email, fill in its builder in the file named beside its kind below. Queue it with
 * queueEmail (queueEmail.ts). A builder returns null when there is nothing left to say, for example an
 * order that was refunded while the email waited.
 */
import { eq } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { emailAvailable, sendEmail } from "./email";
import type { EmailButton } from "./emailLayout";
import type { NotifyDb } from "./notify";

/** storeOrderAlerts.ts */
export const STORE_ORDER_EMAIL_KINDS = [
  "store_order_paid_email",
  "store_order_buyer_email",
  "store_order_sent_email",
  "store_order_refunded_email",
  "low_stock_email",
] as const;
/** catalogueAlerts.ts */
export const CATALOGUE_EMAIL_KINDS = ["catalogue_problem_email"] as const;
/** clientEmails.ts */
export const CLIENT_EMAIL_KINDS = [
  "quote_ready_email",
  "booking_confirmed_email",
  "sitting_moved_email",
  "sitting_cancelled_email",
  "payment_refunded_email",
  "extra_charge_email",
  "time_offered_email",
  "unread_messages_email",
  "safety_report_email",
] as const;
/** accountEmails.ts */
export const ACCOUNT_EMAIL_KINDS = ["password_reset_email"] as const;

export type StoreOrderEmailKind = (typeof STORE_ORDER_EMAIL_KINDS)[number];
export type CatalogueEmailKind = (typeof CATALOGUE_EMAIL_KINDS)[number];
export type ClientEmailKind = (typeof CLIENT_EMAIL_KINDS)[number];
export type AccountEmailKind = (typeof ACCOUNT_EMAIL_KINDS)[number];
export type EmailKind =
  | StoreOrderEmailKind
  | CatalogueEmailKind
  | ClientEmailKind
  | AccountEmailKind;

/** Row ids and short codes the builder needs. Never an address, a name, a link token or any wording. */
export type EmailIds = Record<string, string | number>;

export type BuiltEmail = {
  subject: string;
  /** Plain text. The web version is made from it, with everything escaped (emailLayout.ts). */
  body: string;
  /** The one thing to do next, shown as a button. Without it, a line that is only a link to Tattoi is. */
  button?: EmailButton;
  /** Only when it must not go to the person or order the row names, e.g. an artist's business email. */
  to?: string;
  replyTo?: string;
};
/**
 * Only reads: it runs outside any transaction, just before the email goes, and may run again on a retry.
 */
export type EmailBuilder = (
  db: NotifyDb,
  ids: EmailIds
) => Promise<BuiltEmail | null>;
export type EmailBuilders<K extends EmailKind> = Record<K, EmailBuilder>;

/** Who an email goes to. The address is looked up when it is sent. */
export type EmailRecipient =
  | { toUserId: string; toOrderId?: undefined; toSupport?: undefined }
  /** The buyer of a store order: the address given at checkout, else their account's. */
  | { toOrderId: number; toUserId?: undefined; toSupport?: undefined }
  /** Tattoi's own support address. */
  | { toSupport: true; toUserId?: undefined; toOrderId?: undefined };

/** payloadJson of a row written by queueEmail. */
export type QueuedEmail = EmailRecipient & {
  ids: EmailIds;
  dedupeKey: string;
  /** ISO time. After it the email is never sent. */
  sendBefore: string;
};

/**
 * The job is finished without sending and must never be tried again. The worker closes the row as
 * failed with no attempts left, and lastError says "Not sent: <reason>". The reason is stored, so it
 * must hold nothing personal.
 */
export class OutboxNotSent extends Error {
  constructor(reason: string) {
    super(`${NOT_SENT_PREFIX}${reason}`);
    this.name = "OutboxNotSent";
  }
}
export const NOT_SENT_PREFIX = "Not sent: ";
/** Tries a row gets. A row at this count is never picked up again. */
export const OUTBOX_MAX_ATTEMPTS = 5;

/** A builder for an email nobody has written yet: the row closes unsent instead of claiming success. */
export const unwrittenEmail: EmailBuilder = async () => {
  throw new OutboxNotSent("this email is not written yet");
};

const loaders: Record<EmailKind, () => Promise<EmailBuilder>> = {
  ...from(
    STORE_ORDER_EMAIL_KINDS,
    async () => (await import("./storeOrderAlerts")).storeOrderEmails
  ),
  ...from(
    CATALOGUE_EMAIL_KINDS,
    async () => (await import("./catalogueAlerts")).catalogueEmails
  ),
  ...from(
    CLIENT_EMAIL_KINDS,
    async () => (await import("./clientEmails")).clientEmails
  ),
  ...from(
    ACCOUNT_EMAIL_KINDS,
    async () => (await import("./accountEmails")).accountEmails
  ),
};
function from<K extends EmailKind>(
  kinds: readonly K[],
  load: () => Promise<EmailBuilders<K>>
) {
  return Object.fromEntries(
    kinds.map(kind => [kind, async () => (await load())[kind]])
  ) as Record<K, () => Promise<EmailBuilder>>;
}

export const isEmailKind = (eventType: string): eventType is EmailKind =>
  Object.hasOwn(loaders, eventType);

/** Event types that send an email from outboxProcessor.ts itself. */
const WORKER_EMAIL_EVENTS: ReadonlySet<string> = new Set([
  "email",
  "lead_claim_link",
  "supplier_order_email",
]);
/** True for every event type that ends in an email, whoever handles it. */
export const isEmailEvent = (eventType: string): boolean =>
  WORKER_EMAIL_EVENTS.has(eventType) || isEmailKind(eventType);
/** Every event type isEmailEvent is true for. */
export const EMAIL_EVENTS: readonly string[] = [
  ...WORKER_EMAIL_EVENTS,
  ...Object.keys(loaders),
];

/** A real address, or null. A deleted account's placeholder is not one. */
export function usableAddress(value?: string | null): string | null {
  const email = value?.trim();
  return email?.includes("@") && !/\.invalid$/i.test(email) ? email : null;
}

/** The address the recipient has now, or null. */
export async function recipientAddress(
  db: NotifyDb,
  to: EmailRecipient
): Promise<string | null> {
  if (to.toSupport) return (await import("../../shared/support")).SUPPORT_EMAIL;
  let userId = to.toUserId;
  if (to.toOrderId) {
    const [order] = await db
      .select({
        buyerEmail: schema.orders.buyerEmail,
        clientId: schema.orders.clientId,
      })
      .from(schema.orders)
      .where(eq(schema.orders.id, to.toOrderId))
      .limit(1);
    const given = usableAddress(order?.buyerEmail);
    if (given) return given;
    userId = order?.clientId ?? undefined;
  }
  if (!userId) return null;
  const [user] = await db
    .select({ email: schema.users.email })
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  return usableAddress(user?.email);
}

/**
 * How long a server with email off leaves a new email row alone before closing it. While a deploy that
 * switches email on runs, the old server still reads the queue: the row may be the new server's, which can
 * send it. Longer than two servers ever run side by side. Nothing queues an email while email is off.
 */
export const EMAIL_OFF_WAIT_SECONDS = 15 * 60;

/** How long an email whose row does not say (sendBefore) is worth sending, from when it was queued. */
export const EMAIL_MAX_AGE_SECONDS = 24 * 60 * 60;

/**
 * Why an email row must never be sent, or null while it may be. Asked each time the row is picked up, so
 * nothing queued while email was off, and no old row, goes out when email is switched on.
 */
export function emailRefusal(item: {
  eventType: string;
  payloadJson: string;
  /** Seconds since the row was queued, by the database's clock. Not known counts as too old. */
  ageSeconds?: number | null;
}): OutboxNotSent | null {
  if (!emailAvailable()) return new OutboxNotSent("email is off");
  if (!isEmailKind(item.eventType))
    return item.ageSeconds != null &&
      Number(item.ageSeconds) < EMAIL_MAX_AGE_SECONDS
      ? null
      : new OutboxNotSent("it is too old to send");
  let sendBefore: string | undefined;
  try {
    sendBefore = (JSON.parse(item.payloadJson) as QueuedEmail).sendBefore;
  } catch {
    /* counts as past */
  }
  // a missing or unreadable time counts as past
  return new Date(sendBefore ?? NaN).getTime() > Date.now()
    ? null
    : new OutboxNotSent("it is too late to be useful");
}

/**
 * Runs a registered event. False when the type is not registered here, so the worker can refuse it.
 * Throws OutboxNotSent to close the row for good; anything else is a failure to retry.
 */
export async function runOutboxHandler(
  db: NotifyDb,
  item: { id: number; eventType: string; payloadJson: string }
): Promise<boolean> {
  if (!isEmailKind(item.eventType)) return false;
  const payload = JSON.parse(item.payloadJson) as QueuedEmail;
  const refused = emailRefusal(item);
  if (refused) throw refused;
  const build = await loaders[item.eventType]();
  const email = await build(db, payload.ids);
  if (!email) return true;
  const to = usableAddress(email.to) ?? (await recipientAddress(db, payload));
  if (!to) throw new OutboxNotSent("there is no email address");
  const message = {
    to,
    subject: email.subject,
    body: email.body,
    ...(email.button ? { button: email.button } : {}),
    ...(email.replyTo ? { replyTo: email.replyTo } : {}),
  };
  await sendEmail(message, `outbox-${item.id}-${item.eventType}`);
  return true;
}
