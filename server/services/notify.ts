/**
 * notify: the one way a server write tells someone something. Every lane imports these three helpers
 * instead of writing outbox rows and system messages by hand. The signatures are a contract: add
 * optional fields if a later need arises, never change or remove what is here.
 *
 *   queuePush(db, { toUserId, fromUserId, title, body, url, data? }) -> Promise<boolean>
 *     Queues one push notification in notification_outbox (eventType "push_message", status "pending"),
 *     with the payload the outbox worker sends: { targetUserId, title, body, url, data? }. The worker
 *     delivers it and retries it; nothing is sent from inside the caller's transaction.
 *     Returns false and queues nothing when either person has blocked the other (safety.messagingBlocked).
 *     The block is checked on the same handle, so it is read inside the caller's transaction.
 *
 *   postSystemMessage(db, { conversationId, senderId, text, metadata }) -> Promise<number>
 *     Writes one system line into a conversation (messageType "system", metadata as JSON, the same shape
 *     messages.requestBalance writes), moves the conversation's lastMessageAt, and returns the message id.
 *     `metadata.type` names the line for the thread ("forms_reminder", ...). It is not a notification:
 *     call queuePush as well when the other person should hear about it.
 *
 *   formatWhen(date, timeZone, style = "dayTime") -> string
 *     A time as people read it, on the clock of the zone given: "Tue 22 Dec", "10:00 am" or
 *     "Tue 22 Dec, 10:00 am". Pass the sitting's zone for a sitting, else the artist's saved zone; an
 *     unknown zone falls back to the business default. Database times without an offset are UTC.
 *
 * Both writers take a database or transaction handle and write through it, so a caller that queues
 * inside withDatabaseTransaction has its push and message rolled back with everything else.
 */
import { eq, sql } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import type { MySql2Database } from "drizzle-orm/mysql2";
import * as schema from "../../drizzle/schema";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { messagingBlocked } from "./safety";

/** A database handle or a transaction from withDatabaseTransaction. */
export type NotifyDb = MySql2Database<typeof schema>;

export interface PushInput {
  /** Who receives it. */
  toUserId: string;
  /** Who it comes from; a block between the two people stops it. */
  fromUserId: string;
  title: string;
  body: string;
  /** The in-app path the notification opens, e.g. "/chat/12". */
  url: string;
  /** Extra fields for the app; kept as given. */
  data?: Record<string, unknown>;
}

export interface SystemMessageInput {
  conversationId: number;
  /** The person the line is written as: the artist for an artist's action. */
  senderId: string;
  /** The words shown in the thread, to both people. */
  text: string;
  /** Stored as JSON; `type` says what the line is. */
  metadata: { type: string } & Record<string, unknown>;
}

export type WhenStyle = "day" | "time" | "dayTime";

/** Queues one push for the outbox worker. False, and nothing queued, when the two people are blocked. */
export async function queuePush(
  db: NotifyDb,
  input: PushInput
): Promise<boolean> {
  const title = input.title.trim();
  const body = input.body.trim();
  if (!input.toUserId || !body)
    throw new Error("A push needs a recipient and a body.");
  if (await messagingBlocked(db, input.fromUserId, input.toUserId))
    return false;
  await db.insert(schema.notificationOutbox).values({
    eventType: "push_message",
    status: "pending",
    payloadJson: JSON.stringify({
      targetUserId: input.toUserId,
      title: title || "Tattoi",
      body,
      url: input.url,
      ...(input.data ? { data: input.data } : {}),
    }),
  });
  return true;
}

/** Writes one system line into a conversation and returns its id. */
export async function postSystemMessage(
  db: NotifyDb,
  input: SystemMessageInput
): Promise<number> {
  const text = input.text.trim();
  if (!text) throw new Error("A system message needs words.");
  const [result] = await db.insert(schema.messages).values({
    conversationId: input.conversationId,
    senderId: input.senderId,
    content: text,
    messageType: "system",
    metadata: JSON.stringify(input.metadata),
  });
  const id = Number((result as { insertId?: number | string }).insertId);
  if (!id) throw new Error("The system message was not saved.");
  await db
    .update(schema.conversations)
    .set({ lastMessageAt: sql`NOW()` })
    .where(eq(schema.conversations.id, input.conversationId));
  return id;
}

/** A Date, an epoch in ms, an ISO string, or a database time ("YYYY-MM-DD HH:MM:SS", UTC). */
export function toInstant(value: Date | string | number): Date {
  if (value instanceof Date) return value;
  if (typeof value === "number") return new Date(value);
  const text = value.trim();
  const hasZone = /([zZ]|[+-]\d\d:?\d\d)$/.test(text);
  return new Date(hasZone ? text : `${text.replace(" ", "T")}Z`);
}

const PATTERNS: Record<WhenStyle, string> = {
  day: "EEE d MMM",
  time: "h:mm a",
  dayTime: "EEE d MMM, h:mm a",
};

/** "Tue 22 Dec", "10:00 am" or "Tue 22 Dec, 10:00 am", on the clock of `timeZone`. */
export function formatWhen(
  date: Date | string | number,
  timeZone: string | null | undefined,
  style: WhenStyle = "dayTime"
): string {
  const at = toInstant(date);
  if (Number.isNaN(at.getTime()))
    throw new Error("That time could not be read.");
  return formatInTimeZone(at, getBusinessTimezone(timeZone), PATTERNS[style])
    .replace(/\bAM\b/, "am")
    .replace(/\bPM\b/, "pm");
}
