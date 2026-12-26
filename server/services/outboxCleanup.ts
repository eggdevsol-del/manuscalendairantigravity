/**
 * Clears addresses and wording from finished email rows in the queue. What stays is what stops the same
 * thing being told twice: ids, dedupe keys and refund ids.
 *
 * The worker does this itself as each email finishes. This step clears rows finished before it did, and
 * emails the service refused, which keep their words for a day so an admin can send them again.
 */
import { and, asc, eq, inArray, lt, or, gte, sql } from "drizzle-orm";
import { notificationOutbox } from "../../drizzle/schema";
import { getDb } from "./core";
import { OUTBOX_MAX_ATTEMPTS } from "./outboxHandlers";
import type { SchedulerStep } from "./scheduler";

/** Rows that carry an address and wording. merchant_store_live is no longer written; old rows may exist. */
const WORDED_EVENTS = ["email", "merchant_store_live"];
const PERSONAL = ["to", "subject", "body", "html", "replyTo", "button"];

/** How many rows one run clears. */
export const CLEANUP_BATCH = 200;

/** The payload without its address and wording, or null when it holds none. */
export function clearedPayload(
  eventType: string,
  payloadJson: string
): string | null {
  if (!WORDED_EVENTS.includes(eventType)) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(payloadJson);
  } catch {
    return "{}";
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return "{}";
  const kept = Object.entries(payload).filter(
    ([key]) => !PERSONAL.includes(key)
  );
  return kept.length === Object.keys(payload).length
    ? null
    : JSON.stringify(Object.fromEntries(kept));
}

/** Clears one batch and says how many rows changed. */
export async function clearFinishedEmails(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const finished = or(
    eq(notificationOutbox.status, "sent"),
    and(
      eq(notificationOutbox.status, "failed"),
      gte(notificationOutbox.attemptCount, OUTBOX_MAX_ATTEMPTS)
    )
  );
  const rows = await db
    .select({
      id: notificationOutbox.id,
      eventType: notificationOutbox.eventType,
      payloadJson: notificationOutbox.payloadJson,
    })
    .from(notificationOutbox)
    .where(
      and(
        inArray(notificationOutbox.eventType, WORDED_EVENTS),
        finished,
        // compared by the database, on its own clock
        lt(notificationOutbox.createdAt, sql`(NOW() - INTERVAL 1 DAY)`),
        sql`${notificationOutbox.payloadJson} <> '{}'`,
        sql`(${notificationOutbox.payloadJson} LIKE '%"to":%' OR ${notificationOutbox.payloadJson} LIKE '%"body":%')`
      )
    )
    .orderBy(asc(notificationOutbox.id))
    .limit(CLEANUP_BATCH);
  let cleared = 0;
  for (const row of rows) {
    const payloadJson = clearedPayload(row.eventType, row.payloadJson);
    if (payloadJson === null) continue;
    // still finished: an admin may have put it back in the queue since it was read
    await db
      .update(notificationOutbox)
      .set({ payloadJson })
      .where(and(eq(notificationOutbox.id, row.id), finished));
    cleared++;
  }
  return cleared;
}

export const outboxCleanupStep: SchedulerStep = {
  name: "clear finished emails",
  everyMinutes: 60,
  run: () => clearFinishedEmails(),
};
