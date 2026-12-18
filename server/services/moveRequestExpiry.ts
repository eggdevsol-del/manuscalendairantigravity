/* Move requests that ran out.

   A pending reschedule request (an artist's proposal or a client's ask) holds its time until expiresAt.
   resolveReschedule and reschedules.get already read a pending request past expiresAt as expired; this
   step writes it down, so the thread says so and busy time is not left reading a stale row.

   expireMoveRequests (scheduler, every 5 minutes): each pending request whose expiresAt has passed is
   claimed with a conditional UPDATE (status still 'pending'), so two servers, a restart or an answer
   racing the step never close one twice, and one system message says the sitting stays as it is.
   Registered in scheduler.ts STEPS as expireMoveRequestsStep. */
import { and, asc, eq, lt } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { getDb, withDatabaseTransaction } from "./core";
import { postSystemMessage } from "./notify";
import type { SchedulerStep } from "./scheduler";

/** How many run-out requests one run closes. The next tick picks up the rest. */
export const MOVE_EXPIRY_BATCH = 50;

/** A Date as the database's UTC "YYYY-MM-DD HH:mm:ss". */
const stamp = (date: Date) => date.toISOString().slice(0, 19).replace("T", " ");

/** The words both people read when a request runs out without an answer. */
export const EXPIRED_TEXT =
  "The move request ran out without an answer, so the sitting stays as it is.";

/** Closes pending move requests whose time to answer has passed. */
export async function expireMoveRequests(now: Date = new Date()) {
  const result = { expired: 0, failed: 0 };
  const database = await getDb();
  if (!database) return result;
  // expiresAt <= now, to the second: datetimes are whole seconds, so "< now + 1 s" is the same test
  const cutoff = stamp(new Date(+now + 1000));
  const due: {
    id: number;
    conversationId: number;
    artistId: string;
    clientId: string;
    initiator: string | null;
  }[] = await database
    .select({
      id: s.rescheduleRequests.id,
      conversationId: s.rescheduleRequests.conversationId,
      artistId: s.rescheduleRequests.artistId,
      clientId: s.rescheduleRequests.clientId,
      initiator: s.rescheduleRequests.initiator,
    })
    .from(s.rescheduleRequests)
    .where(
      and(
        eq(s.rescheduleRequests.status, "pending"),
        lt(s.rescheduleRequests.expiresAt, cutoff)
      )
    )
    .orderBy(asc(s.rescheduleRequests.expiresAt))
    .limit(MOVE_EXPIRY_BATCH);
  for (const row of due) {
    try {
      const closed = await withDatabaseTransaction(async tx => {
        const [claim] = await tx
          .update(s.rescheduleRequests)
          .set({ status: "expired", resolvedAt: stamp(now) })
          .where(
            and(
              eq(s.rescheduleRequests.id, row.id),
              eq(s.rescheduleRequests.status, "pending"),
              lt(s.rescheduleRequests.expiresAt, cutoff)
            )
          );
        if (Number((claim as { affectedRows?: number })?.affectedRows) !== 1)
          return false;
        await postSystemMessage(tx, {
          conversationId: row.conversationId,
          // written as the person who asked: it is their request that ran out
          senderId: row.initiator === "client" ? row.clientId : row.artistId,
          text: EXPIRED_TEXT,
          metadata: {
            type: "reschedule_update",
            requestId: row.id,
            status: "expired",
          },
        });
        return true;
      });
      if (closed) result.expired++;
    } catch (error) {
      result.failed++;
      console.error(
        `[moves] Could not close move request ${row.id}; trying again next run`,
        error
      );
    }
  }
  return result;
}

/** For scheduler.ts STEPS. */
export const expireMoveRequestsStep: SchedulerStep = {
  name: "expire move requests",
  everyMinutes: 5,
  run: now => expireMoveRequests(now),
};
