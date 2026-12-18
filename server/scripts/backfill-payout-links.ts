/*
 * One-off: queue the payout_reconcile job for every connected artist's Stripe payouts from the last
 * 90 days, so card payments taken before per-payment payout dates shipped show "Paid out Fri" too.
 * The outbox worker does the linking (server/services/payoutReconcile.ts), with retries; this script
 * only reads Stripe's payout list and queues jobs, spaced SPACING_SECONDS apart so the worker keeps
 * delivering emails and pushes in between.
 *
 * Run after the migration 20261219-ledger-payout-link.sql is applied:
 *   npx tsx server/scripts/backfill-payout-links.ts            (dry run: counts only)
 *   npx tsx server/scripts/backfill-payout-links.ts --apply    (queues the jobs)
 * Running it again queues nothing for a payout whose job the worker will still run or retry; a payout
 * whose job ran out of retries is queued again, and a finished job run again writes the same values.
 */
import { and, eq, inArray, isNotNull, lt } from "drizzle-orm";
import { artistSettings, notificationOutbox } from "../../drizzle/schema";
import { getDb } from "../services/core";
import { stripe } from "../services/stripe";

const DAYS = 90;
/** Seconds between queued jobs, so the backfill never holds up the outbox's emails and pushes. */
const SPACING_SECONDS = 20;
/** The outbox worker gives up on a job after this many attempts (outboxProcessor.ts). */
const MAX_ATTEMPTS = 5;
const mysqlStamp = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");

async function run() {
  const apply = process.argv.includes("--apply");
  const db = await getDb();
  if (!db) throw new Error("Database connection failed");
  const since = Math.floor(Date.now() / 1000) - DAYS * 86400;

  const artists = await db
    .select({
      userId: artistSettings.userId,
      account: artistSettings.stripeConnectAccountId,
    })
    .from(artistSettings)
    .where(isNotNull(artistSettings.stripeConnectAccountId));

  const waiting = new Set(
    (
      await db
        .select({ payloadJson: notificationOutbox.payloadJson })
        .from(notificationOutbox)
        .where(
          and(
            eq(notificationOutbox.eventType, "payout_reconcile"),
            inArray(notificationOutbox.status, ["pending", "failed"]),
            // a job that ran out of retries is never picked up again: it is queued afresh
            lt(notificationOutbox.attemptCount, MAX_ATTEMPTS)
          )
        )
    ).map(r => r.payloadJson)
  );

  let queued = 0;
  let skipped = 0;
  let failedAccounts = 0;
  for (const artist of artists) {
    const account = artist.account;
    if (!account?.startsWith("acct_")) continue;
    try {
      for await (const payout of stripe.payouts.list(
        { created: { gte: since }, limit: 100 },
        { stripeAccount: account }
      )) {
        // manual payouts are never linked; failed and cancelled ones hold no links to fill
        if (!payout.automatic) continue;
        if (payout.status === "failed" || payout.status === "canceled")
          continue;
        const payloadJson = JSON.stringify({ account, payoutId: payout.id });
        if (waiting.has(payloadJson)) {
          skipped++;
          continue;
        }
        waiting.add(payloadJson);
        queued++;
        if (apply)
          await db.insert(notificationOutbox).values({
            eventType: "payout_reconcile",
            payloadJson,
            status: "pending",
            nextAttemptAt: mysqlStamp(
              new Date(Date.now() + queued * SPACING_SECONDS * 1000)
            ),
          });
      }
    } catch (error) {
      // an account Tattoi can no longer read (disconnected, closed) is reported and passed over
      failedAccounts++;
      console.error(
        `[PayoutBackfill] Could not list payouts for artist ${artist.userId}:`,
        error instanceof Error ? error.message : "unknown error"
      );
    }
  }

  console.log(
    `[PayoutBackfill] ${apply ? "Queued" : "Would queue"} ${queued} payout jobs for ${artists.length} connected artists; ${skipped} already waiting; ${failedAccounts} accounts could not be read.${apply ? "" : " Run again with --apply to queue them."}`
  );
}

run()
  .then(() => process.exit(0))
  .catch(error => {
    console.error(
      "[PayoutBackfill] Failed:",
      error instanceof Error ? error.message : error
    );
    process.exit(1);
  });
