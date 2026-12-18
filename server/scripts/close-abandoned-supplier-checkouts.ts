/**
 * close-abandoned-supplier-checkouts.ts
 * ─────────────────────────────────────
 * Run once after deploying server/migrations/20261222-supplier-checkout.sql and the supplier
 * checkout fixes. Supplier orders left 'pending' by checkouts nobody paid used to stay pending for
 * ever (and blocked account deletion). This closes the ones older than 24 hours, checking each
 * with Stripe first instead of a blind UPDATE, in case a paid webhook was missed:
 * - an open or expired session is expired (when open) and the order marked 'abandoned';
 * - an order that never reached Stripe (no session) is marked 'abandoned';
 * - a complete or paid session is never marked: it is listed for review, because its payment
 *   was taken but not recorded (resend the checkout.session.completed event from Stripe);
 * - an order Stripe can't answer for is left as it is and listed.
 * Each order is locked FOR UPDATE and re-checked first; every write is guarded on 'pending' and
 * the same session id, so a payment recorded meanwhile always wins. Running it again is safe.
 *
 * Dry run (default, changes nothing): pnpm tsx server/scripts/close-abandoned-supplier-checkouts.ts
 * Close the listed checkouts:         pnpm tsx server/scripts/close-abandoned-supplier-checkouts.ts --apply
 */

import "dotenv/config";
import { and, eq, lt } from "drizzle-orm";
import { getDb, withDatabaseTransaction } from "../services/core";
import { stripe } from "../services/stripe";
import { closeUnpaidSupplierCheckout } from "../routers/supplierOrders";
import * as schema from "../../drizzle/schema";

const OLDER_THAN_MS = 24 * 60 * 60 * 1000;

async function main() {
  const apply = process.argv.includes("--apply");
  const db = await getDb();
  if (!db) {
    console.error("Could not connect to database");
    process.exit(1);
  }

  const cutoff = new Date(Date.now() - OLDER_THAN_MS);
  const stale = await db
    .select({
      id: schema.supplierOrders.id,
      artistId: schema.supplierOrders.artistId,
      stripeCheckoutSessionId: schema.supplierOrders.stripeCheckoutSessionId,
      createdAt: schema.supplierOrders.createdAt,
    })
    .from(schema.supplierOrders)
    .where(
      and(
        eq(schema.supplierOrders.status, "pending"),
        lt(schema.supplierOrders.createdAt, cutoff)
      )
    );
  console.log(
    `Found ${stale.length} pending supplier order(s) older than 24 hours.${apply ? "" : " Dry run: nothing will change."}`
  );

  const review: string[] = [];
  let closed = 0;
  for (const candidate of stale) {
    if (!apply) {
      // Read-only: report what Stripe says without expiring or writing anything.
      const sessionId = candidate.stripeCheckoutSessionId;
      let state = "no session";
      if (sessionId) {
        try {
          const session = await stripe.checkout.sessions.retrieve(sessionId);
          state = `${session.status}/${session.payment_status}`;
        } catch (error) {
          state = `could not read (${(error as Error).message})`;
        }
      }
      console.log(`  order ${candidate.id} (${sessionId ?? "-"}): ${state}`);
      continue;
    }
    const outcome = await withDatabaseTransaction(async tx => {
      const [order] = await tx
        .select({
          id: schema.supplierOrders.id,
          status: schema.supplierOrders.status,
          stripeCheckoutSessionId:
            schema.supplierOrders.stripeCheckoutSessionId,
        })
        .from(schema.supplierOrders)
        .where(eq(schema.supplierOrders.id, candidate.id))
        .for("update");
      // Paid or closed since the list was read.
      if (!order || order.status !== "pending") return "settled" as const;
      return closeUnpaidSupplierCheckout(tx, order);
    });
    if (outcome === "abandoned") closed++;
    else if (outcome === "complete" || outcome === "unchecked")
      review.push(
        `  order ${candidate.id}, artist ${candidate.artistId}, session ${candidate.stripeCheckoutSessionId ?? "-"}: ${
          outcome === "complete"
            ? "paid on Stripe but not recorded; resend its checkout.session.completed event"
            : "Stripe could not confirm it; left pending"
        }`
      );
  }

  if (apply) console.log(`Closed ${closed} checkout(s) as 'abandoned'.`);
  if (review.length) {
    console.log(`${review.length} order(s) need review and were not changed:`);
    for (const line of review) console.log(line);
  }
  process.exit(0);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
