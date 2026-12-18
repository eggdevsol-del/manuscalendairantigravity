/*
 * Per-payment payout dates. When Stripe makes, changes, pays or fails a payout on an artist's Connect
 * account, the webhook queues a payout_reconcile job (stripe.ts) and the outbox worker runs
 * reconcilePayout. It reads the payout afresh from Stripe and links each card payment the payout
 * carries to it, so Money can say "Lands Fri" or "Paid out Fri" with Stripe's own date.
 *
 * Nothing is ever estimated. A ledger row is linked only on an exact PaymentIntent match, on the
 * artist's own deposit and balance rows taken through the same Connect account. Anything that does not
 * resolve stays unlinked and shows no date rather than a wrong one. A failed or cancelled payout clears
 * its links, whoever holds the Connect account now: Stripe returns the money to the balance as one
 * payout_failure (or payout_cancel) transaction, and the later payout that carries it carries the
 * failed payout's payments, so they are followed through and linked to it. Manual payouts have no
 * transaction list and are left alone.
 *
 * Stripe lists all of a payout's transactions only once its reconciliation_status is 'completed'. Until
 * then the job writes nothing; payout.reconciliation_completed (or any later payout event) queues it
 * again.
 *
 * Every Stripe error throws so the outbox retries with backoff. The job is idempotent: a rerun writes
 * the same values (payoutPaidAt keeps the first time Tattoi learnt the payout was paid). The one Stripe
 * read made under the artist's row lock is bounded (LOCKED_READ), so a slow Stripe never holds the
 * artist's own settings saves past MySQL's lock wait.
 */
import type Stripe from "stripe";
import { and, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { artistSettings, paymentLedger } from "../../drizzle/schema";
import { withDatabaseTransaction } from "./core";
import { stripe } from "./stripe";

/** The ledger rows a payout can carry: card payments to the artist for a sitting. */
export const PAYOUT_LINKED_TYPES = ["deposit", "balance"] as const;
/** The most PaymentIntent ids sent in one IN list. */
const IN_CHUNK = 500;
/**
 * How many failed payouts deep the job follows returned money: a payout carrying the failure of one
 * that itself carried an earlier failure, and so on. Past this the payments stay unlinked.
 */
const FAILED_PAYOUT_DEPTH = 3;
/**
 * The payout read made while the artist's artistSettings row is locked: short and with no SDK retries,
 * so it throws (and the outbox retries later) well inside InnoDB's 50 s lock wait.
 */
const LOCKED_READ = { timeout: 8000, maxNetworkRetries: 0 } as const;

export type PayoutReconcileOutcome =
  | { outcome: "no_artist" }
  | { outcome: "account_changed" }
  | { outcome: "cleared" }
  | { outcome: "manual" }
  | { outcome: "reconciling" }
  | { outcome: "linked"; paymentIntents: number };

/** The UTC "YYYY-MM-DD HH:MM:SS" a DATETIME column stores. */
const utcStamp = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
const idOf = (value: unknown): string | null =>
  typeof value === "string"
    ? value
    : value &&
        typeof value === "object" &&
        typeof (value as any).id === "string"
      ? (value as { id: string }).id
      : null;
const isGone = (status: string) => status === "failed" || status === "canceled";
/** Stripe lists every transaction of a payout only once it says so. */
const isReconciled = (payout: Stripe.Payout) =>
  payout.reconciliation_status === "completed";
/** Balance transactions that return a failed or cancelled payout's money; their source is that payout. */
const RETURNED_TYPES = new Set(["payout_failure", "payout_cancel"]);

type Db = {
  select: (...args: any[]) => any;
  update: (...args: any[]) => any;
};

/** The artist whose Connect account this is; null when none, or when more than one claims it. */
async function artistFor(db: Db, account: string): Promise<string | null> {
  const rows: { userId: string }[] = await db
    .select({ userId: artistSettings.userId })
    .from(artistSettings)
    .where(eq(artistSettings.stripeConnectAccountId, account))
    .limit(2);
  return rows.length === 1 ? rows[0].userId : null;
}

/**
 * The platform PaymentIntent behind each payment a payout carries. A payment on the connected
 * account (py_) came from a transfer (tr_) of a destination charge (ch_) on the platform; its
 * PaymentIntent is the one the ledger stores. Lookups are memoised for the run; a payment whose
 * chain breaks anywhere, or whose transfer went to a different account, is left out.
 *
 * When a payout fails or is cancelled, Stripe returns its money as one payout_failure or payout_cancel
 * transaction, and the next payout carries that instead of the original payments. Those are followed
 * to the failed payout's own transactions (up to FAILED_PAYOUT_DEPTH deep), and the failed payouts are
 * returned so the caller may move rows still linked to them.
 */
async function paymentIntentsOf(
  account: string,
  payoutId: string
): Promise<{ intents: Set<string>; failedPayouts: string[] }> {
  const transfers = new Map<string, string | null>();
  const charges = new Map<string, string | null>();
  const intents = new Set<string>();
  const seen = new Set<string>([payoutId]);
  const failedPayouts: string[] = [];

  const chargeIntent = async (chargeId: string) => {
    if (!charges.has(chargeId)) {
      const charge = await stripe.charges.retrieve(chargeId);
      charges.set(chargeId, idOf(charge.payment_intent));
    }
    return charges.get(chargeId) ?? null;
  };
  const transferIntent = async (transferId: string) => {
    if (!transfers.has(transferId)) {
      const transfer = await stripe.transfers.retrieve(transferId, {
        expand: ["source_transaction"],
      });
      let intent: string | null = null;
      if (idOf(transfer.destination) === account) {
        const source = transfer.source_transaction as
          | string
          | Stripe.Charge
          | null;
        if (source && typeof source === "object")
          intent =
            source.object === "charge"
              ? (idOf(source.payment_intent) ?? (await chargeIntent(source.id)))
              : null;
        else if (typeof source === "string" && source.startsWith("ch_"))
          intent = await chargeIntent(source);
      }
      transfers.set(transferId, intent);
    }
    return transfers.get(transferId) ?? null;
  };

  const walk = async (payout: string, depth: number): Promise<void> => {
    for await (const txn of stripe.balanceTransactions.list(
      { payout, limit: 100, expand: ["data.source"] },
      { stripeAccount: account }
    )) {
      if (RETURNED_TYPES.has(txn.type)) {
        // the money of a failed or cancelled payout, back in this one: its payments come with it
        const failed = idOf(txn.source);
        if (
          failed?.startsWith("po_") &&
          !seen.has(failed) &&
          depth < FAILED_PAYOUT_DEPTH
        ) {
          seen.add(failed);
          failedPayouts.push(failed);
          await walk(failed, depth + 1);
        }
        continue;
      }
      if (txn.type !== "payment") continue;
      let payment = txn.source as string | Stripe.Charge | null;
      if (typeof payment === "string")
        payment = await stripe.charges.retrieve(payment, undefined, {
          stripeAccount: account,
        });
      const transferId = payment ? idOf(payment.source_transfer) : null;
      if (!transferId) continue;
      const intent = await transferIntent(transferId);
      if (intent?.startsWith("pi_")) intents.add(intent);
    }
  };
  await walk(payoutId, 0);
  return { intents, failedPayouts };
}

/**
 * Clears every link to a payout that failed or was cancelled, by the payout itself rather than by
 * whoever holds the Connect account now: an artist who reconnected another account, or left, must not
 * keep a bank date for money that bounced. Payout ids are unique within an account. The artist rows
 * holding the account are locked first, so a link job for the same account cannot interleave.
 */
async function clearGonePayout(account: string, payoutId: string) {
  return withDatabaseTransaction(async tx => {
    await tx
      .select({ userId: artistSettings.userId })
      .from(artistSettings)
      .where(eq(artistSettings.stripeConnectAccountId, account))
      .for("update");
    await clearLinks(tx, account, payoutId);
    return { outcome: "cleared" } as const;
  });
}

async function clearLinks(db: Db, account: string, payoutId: string) {
  await db
    .update(paymentLedger)
    .set({ stripePayoutId: null, payoutArrivalDate: null, payoutPaidAt: null })
    .where(
      and(
        eq(paymentLedger.stripeConnectAccountId, account),
        eq(paymentLedger.stripePayoutId, payoutId)
      )
    );
}

/** Whether any ledger row on this account is linked to the payout (so a failure has links to clear). */
async function hasLinks(db: Db, account: string, payoutId: string) {
  const rows: unknown[] = await db
    .select({ id: paymentLedger.id })
    .from(paymentLedger)
    .where(
      and(
        eq(paymentLedger.stripeConnectAccountId, account),
        eq(paymentLedger.stripePayoutId, payoutId)
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Links the card payments of one payout on an artist's Connect account. `db` reads the artist; the
 * writes run in one transaction (the outbox job's own, when there is one) under the artist's
 * artistSettings row lock, after the payout is read again so that a failure processed meanwhile is
 * never overwritten by an older status.
 */
export async function reconcilePayout(
  db: Db,
  account: string,
  payoutId: string
): Promise<PayoutReconcileOutcome> {
  if (typeof account !== "string" || !account.startsWith("acct_"))
    throw new Error("Payout job has no Connect account.");
  if (typeof payoutId !== "string" || !payoutId.startsWith("po_"))
    throw new Error("Payout job has no payout.");
  const artistId = await artistFor(db, account);
  // an account no artist holds is read from Stripe only when rows still carry this payout's date
  if (!artistId && !(await hasLinks(db, account, payoutId)))
    return { outcome: "no_artist" };

  const first = await stripe.payouts.retrieve(payoutId, undefined, {
    stripeAccount: account,
  });
  if (isGone(first.status)) return clearGonePayout(account, payoutId);
  if (!artistId) return { outcome: "no_artist" };
  if (!first.automatic) return { outcome: "manual" };
  // until Stripe has reconciled the payout its transaction list may be partial: link nothing from it
  if (!isReconciled(first)) return { outcome: "reconciling" };
  const { intents, failedPayouts } = await paymentIntentsOf(account, payoutId);

  return withDatabaseTransaction(async tx => {
    const [locked] = (await tx
      .select({
        userId: artistSettings.userId,
        account: artistSettings.stripeConnectAccountId,
      })
      .from(artistSettings)
      .where(eq(artistSettings.userId, artistId))
      .for("update")) as { userId: string; account: string | null }[];
    // the artist reconnected another account, or left, while Stripe was read
    if (!locked || locked.account !== account)
      return { outcome: "account_changed" } as const;

    // read again under the lock: a payout can fail after it was paid, and the newest status wins
    const payout = await stripe.payouts.retrieve(payoutId, undefined, {
      stripeAccount: account,
      ...LOCKED_READ,
    });
    if (isGone(payout.status)) {
      await clearLinks(tx, account, payoutId);
      return { outcome: "cleared" } as const;
    }
    if (!payout.automatic) return { outcome: "manual" } as const;
    if (!isReconciled(payout)) return { outcome: "reconciling" } as const;

    const arrival = utcStamp(new Date(payout.arrival_date * 1000));
    const paidAt =
      payout.status === "paid"
        ? sql`COALESCE(${paymentLedger.payoutPaidAt}, ${utcStamp(new Date())})`
        : null;
    const ids = [...intents].sort();
    const mine = and(
      eq(paymentLedger.artistId, artistId),
      eq(paymentLedger.stripeConnectAccountId, account),
      inArray(paymentLedger.transactionType, [...PAYOUT_LINKED_TYPES])
    );
    // the payments of a failed payout this one carries may still be linked to it (its failure job may
    // not have run yet): release them first, so they take this payout's date and paid time afresh
    if (failedPayouts.length)
      for (let i = 0; i < ids.length; i += IN_CHUNK)
        await tx
          .update(paymentLedger)
          .set({
            stripePayoutId: null,
            payoutArrivalDate: null,
            payoutPaidAt: null,
          })
          .where(
            and(
              mine,
              inArray(
                paymentLedger.stripePaymentId,
                ids.slice(i, i + IN_CHUNK)
              ),
              inArray(paymentLedger.stripePayoutId, failedPayouts)
            )
          );
    // a row linked to this payout that the payout no longer carries is unlinked: links stay exact
    await tx
      .update(paymentLedger)
      .set({
        stripePayoutId: null,
        payoutArrivalDate: null,
        payoutPaidAt: null,
      })
      .where(
        and(
          eq(paymentLedger.artistId, artistId),
          eq(paymentLedger.stripePayoutId, payoutId),
          ids.length
            ? or(
                isNull(paymentLedger.stripePaymentId),
                notInArray(paymentLedger.stripePaymentId, ids)
              )
            : undefined
        )
      );
    for (let i = 0; i < ids.length; i += IN_CHUNK)
      await tx
        .update(paymentLedger)
        .set({
          stripePayoutId: payoutId,
          payoutArrivalDate: arrival,
          payoutPaidAt: paidAt,
        })
        .where(
          and(
            mine,
            inArray(paymentLedger.stripePaymentId, ids.slice(i, i + IN_CHUNK)),
            or(
              isNull(paymentLedger.stripePayoutId),
              eq(paymentLedger.stripePayoutId, payoutId)
            )
          )
        );
    return { outcome: "linked", paymentIntents: ids.length } as const;
  });
}
