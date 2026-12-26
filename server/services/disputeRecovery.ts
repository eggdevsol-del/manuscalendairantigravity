/*
 * Payment disputes: who bears them, what the ledger says, and how the money moves.
 *
 * Every card payment to an artist is a Stripe destination charge: the client is charged on Tattoi's own
 * account, the whole charge is transferred to the artist's Connect account, and Tattoi's application fee
 * (the booking fee plus the plan fee) comes back out of it. The artist is left with charge less fee.
 * Stripe takes a disputed amount, and its dispute fee, from Tattoi's balance, never from the artist's.
 * The owner decided the artist bears a lost dispute, so once a dispute is LOST the artist's share of it is
 * taken back with a transfer reversal. Nothing is taken while a dispute is open. Tattoi keeps its
 * application fee and Stripe's own dispute fee is not passed on.
 *
 * On the ledger a dispute has at most two rows, both on the disputed charge:
 *   the opening row  amountCents is the artist's share (positive), payoutStatus "held". It is never
 *                    income, and it goes to "paid" once the dispute closes, so nothing is held any more;
 *   the closing row  metadata.outcome says how it ended. amountCents is what was really taken back
 *                    (negative), or 0. A lost dispute not yet taken back is "held": it is not counted.
 * So one rule holds everywhere (isTakenBack): a negative dispute row that is not "held" is money taken
 * from the artist. Disputes closed before this existed were written as negative "held" rows with no
 * metadata.recovery. No money was ever taken for them, they count for nothing, and nothing here touches
 * them.
 *
 * The webhook only writes the ledger and marks the closing row recovery "due" (metadata). The money moves
 * after the webhook has committed, in settleDueDisputes, which runs after every Stripe event and every ten
 * minutes in the outbox worker. A failure is kept on the row with its reason and tried again later, for as long as it takes. Before anything moves,
 * the dispute, the charge and every earlier movement for that dispute are read afresh from Stripe, and
 * only the difference to what should have been taken is moved. That is what makes a repeated, late or
 * out-of-order event, or a crash after Stripe answered, take the money once.
 */
import type Stripe from "stripe";
import { and, eq, inArray, like, or } from "drizzle-orm";
import {
  artistSettings,
  notificationOutbox,
  orders,
  paymentLedger,
  supplierOrders,
  users,
  type SelectPaymentLedger,
} from "../../drizzle/schema";
import {
  artistDisputeShare,
  isTakenBack,
  readDisputeMeta,
  scaled,
  type DisputeMeta,
  type DisputeOutcome,
} from "../domain/disputes";
import { getDb, withDatabaseTransaction } from "./core";
import { emailAvailable } from "./email";
import { queuePush } from "./notify";
import { alertSafely, audText, payerName } from "./paymentAlerts";
import { moneyText } from "./storeOrderAlerts";
// ./stripe loads this module too (the webhook): only read inside functions, so the cycle is safe
import { stripe } from "./stripe";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/**
 * A dispute that closed before this instant is never recovered, even if Stripe sends its event again: it
 * closed under the old rule, when nothing was taken from the artist.
 */
export const RECOVERY_STARTS = Date.UTC(2026, 11, 25) / 1000;

/** Stripe calls made while a ledger row is locked: short, so they end well inside MySQL's 50 s lock wait. */
const LOCKED = { timeout: 8000, maxNetworkRetries: 0 } as const;

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : value?.id;

/* ---------------------------------------------------------------- how much */

/**
 * What a lost dispute really cost: what Stripe withdrew less what it put back (Stripe puts part back when
 * the payment had been partly refunded). Its own fee is a separate field and is left out. Without the
 * list, the disputed amount.
 */
export function lostAmountCents(dispute: Stripe.Dispute): number {
  const moves = dispute.balance_transactions;
  if (!Array.isArray(moves)) return dispute.amount;
  const withdrawn = moves.reduce((sum, t) => sum - Math.min(0, t.amount), 0);
  const back = moves.reduce((sum, t) => sum + Math.max(0, t.amount), 0);
  const lost = Math.max(0, withdrawn - back);
  // moves in another currency say only which part was lost
  return moves.every(t => t.currency === dispute.currency)
    ? Math.min(dispute.amount, lost)
    : scaled(dispute.amount, lost, withdrawn);
}

/* ---------------------------------------------------------------- the ledger */

/**
 * The payment a dispute is about: the original ledger row, found by the payment intent (or the charge id
 * on older rows). Null when there is none, it has no artist, or it was the artist's own supply purchase,
 * which is spending, not takings.
 */
async function disputedPayment(
  db: Db,
  dispute: Stripe.Dispute,
  chargeId: string | undefined
): Promise<{ original: SelectPaymentLedger; ids: string[] } | null> {
  let paymentId = idOf(dispute.payment_intent);
  if (!paymentId && chargeId)
    paymentId = idOf((await stripe.charges.retrieve(chargeId)).payment_intent);
  const ids = [paymentId, chargeId].filter((id): id is string => !!id);
  if (!ids.length) return null;
  const original = await db.query.paymentLedger.findFirst({
    where: and(
      inArray(paymentLedger.stripePaymentId, ids),
      inArray(paymentLedger.transactionType, [
        "deposit",
        "balance",
        "store_order",
        "voucher_sale",
      ])
    ),
  });
  if (!original?.artistId) return null;
  if (original.transactionType === "store_order") {
    if ((original.metadata || "").includes('"supplierOrderId"')) return null;
    const supply = original.stripePaymentId
      ? await db.query.supplierOrders.findFirst({
          where: and(
            eq(supplierOrders.artistId, original.artistId),
            or(
              eq(
                supplierOrders.stripePaymentIntentId,
                original.stripePaymentId
              ),
              eq(
                supplierOrders.stripeCheckoutSessionId,
                original.stripePaymentId
              )
            )
          ),
        })
      : null;
    if (supply) return null;
  }
  return { original, ids };
}

const refundsOf = (db: Db, ids: string[]) =>
  db.query.paymentLedger.findMany({
    where: and(
      inArray(paymentLedger.stripePaymentId, ids),
      eq(paymentLedger.transactionType, "refund")
    ),
  });

/** The artist's share as the ledger knows it, for the words and the held row. Stripe's own figures decide
 *  what is really taken, except for a payment that never went to a Stripe account: Stripe has no fee on
 *  that one, so the ledger's fees decide. */
async function shareFromLedger(
  db: Db,
  payment: { original: SelectPaymentLedger; ids: string[] },
  lostCents: number,
  /** The charge as Stripe has it, where it has been read. */
  charge?: Pick<Stripe.Charge, "amount" | "amount_refunded">
) {
  const { original, ids } = payment;
  const refunds = await refundsOf(db, ids);
  const platformBack = refunds.reduce((sum, r) => sum - r.platformFeeCents, 0);
  return artistDisputeShare({
    chargeCents:
      charge?.amount ?? original.amountCents + (original.platformFeeCents || 0),
    feeCents: (original.platformFeeCents || 0) + (original.artistFeeCents || 0),
    feeRefundedCents: refunds.reduce(
      (sum, r) => sum - r.artistFeeCents,
      platformBack
    ),
    // a refund Stripe has made but the ledger does not have yet counts too
    reversedCents: Math.max(
      charge?.amount_refunded ?? 0,
      refunds.reduce((sum, r) => sum - r.amountCents, platformBack)
    ),
    lostCents,
  });
}

/** The dispute's own rows, locked: the money job locks the same rows while it moves money. */
async function rowsOf(db: Db, disputeId: string, stripePaymentId: string) {
  const rows = await db
    .select()
    .from(paymentLedger)
    .where(
      and(
        eq(paymentLedger.stripePaymentId, stripePaymentId),
        eq(paymentLedger.transactionType, "dispute")
      )
    )
    .for("update");
  const mine = rows
    .map(row => ({ row, meta: readDisputeMeta(row.metadata) }))
    .filter(r => r.meta?.disputeId === disputeId) as {
    row: SelectPaymentLedger;
    meta: DisputeMeta;
  }[];
  return {
    opened: mine.find(r => !r.meta.outcome),
    closed: mine.find(r => r.meta.outcome),
  };
}

const outcomeOf = (status: Stripe.Dispute.Status): DisputeOutcome =>
  status === "lost" ? "lost" : status === "won" ? "won" : "ended";

/**
 * A dispute event, written inside the webhook's transaction (which runs one event of a dispute at a time).
 * charge.dispute.created and .closed write the rows and tell the artist; the funds events only ask for the
 * money to be looked at again. A closing event that arrives first leaves nothing for a late opening one.
 */
export async function recordDispute(db: Db, event: Stripe.Event) {
  // Tattoi charges on its own account only: a dispute on a Connect account is the artist's other business
  if (event.account) return;
  const dispute = event.data.object as Stripe.Dispute;
  const chargeId = idOf(dispute.charge);
  const stripePaymentId = chargeId || dispute.id;
  const { opened, closed } = await rowsOf(db, dispute.id, stripePaymentId);

  if (
    event.type !== "charge.dispute.created" &&
    event.type !== "charge.dispute.closed"
  ) {
    if (closed?.meta.recovery)
      await markDue(db, closed.row.id, {
        ...closed.meta,
        status: dispute.status,
      });
    return;
  }

  const closing = event.type === "charge.dispute.closed";
  if (closing ? closed && !closed.meta.recovery : opened || closed) return;
  const payment = await disputedPayment(db, dispute, chargeId);
  const original = payment?.original;
  const base = {
    ...(original
      ? {
          artistId: original.artistId,
          clientId: original.clientId ?? null,
          bookingId: original.bookingId ?? null,
        }
      : {}),
    transactionType: "dispute" as const,
    platformFeeCents: 0,
    artistFeeCents: 0,
    stripePaymentId,
  };
  const meta: DisputeMeta = {
    disputeId: dispute.id,
    reason: dispute.reason,
    status: dispute.status,
    disputedCents: dispute.amount,
    ...(original ? { originalLedgerId: original.id } : {}),
  };

  if (!closing) {
    const share = payment
      ? await shareFromLedger(db, payment, dispute.amount)
      : dispute.amount;
    await db.insert(paymentLedger).values({
      ...base,
      amountCents: share,
      payoutStatus: "held",
      metadata: JSON.stringify(meta),
    });
    if (original)
      await tellArtist(db, original, "opened", dispute.amount, share);
    return;
  }

  const outcome = outcomeOf(dispute.status);
  if (closed) {
    if (
      closed.meta.outcome === outcome ||
      (event.created ?? 0) < (closed.meta.eventAt ?? 0)
    )
      return;
    const share =
      outcome === "lost" && payment
        ? await shareFromLedger(db, payment, lostAmountCents(dispute))
        : 0;
    await markDue(
      db,
      closed.row.id,
      {
        ...closed.meta,
        status: dispute.status,
        outcome,
        eventAt: event.created,
      },
      isTakenBack(closed.row) ? 0 : share
    );
    if (original)
      await tellArtist(
        db,
        original,
        outcome,
        dispute.amount,
        share,
        isTakenBack(closed.row)
      );
    return;
  }

  // the money is no longer held by an open dispute
  if (opened && original)
    await db
      .update(paymentLedger)
      .set({ payoutStatus: "paid" })
      .where(eq(paymentLedger.id, opened.row.id));
  const old = !!event.created && event.created < RECOVERY_STARTS;
  const lost = outcome === "lost";
  const share =
    lost && payment && !old
      ? await shareFromLedger(db, payment, lostAmountCents(dispute))
      : 0;
  await db.insert(paymentLedger).values({
    ...base,
    amountCents: original ? -share || 0 : lost ? -dispute.amount : 0,
    // a loss with no artist to bear it is Tattoi's own, never money taken back
    payoutStatus: lost && (!old || !original) ? "held" : "paid",
    metadata: JSON.stringify({
      ...meta,
      outcome,
      ...(original && !old
        ? { eventAt: event.created, recovery: lost ? "due" : "done" }
        : {}),
    }),
  });
  if (original && !old)
    await tellArtist(db, original, outcome, dispute.amount, share);
}

/** Asks for the money to be looked at again, now. */
async function markDue(
  db: Db,
  rowId: number,
  meta: DisputeMeta,
  /** Lost after it had been won: the share is shown as still to be taken. */
  toTakeCents = 0
) {
  await db
    .update(paymentLedger)
    .set({
      ...(toTakeCents
        ? { amountCents: -toTakeCents, payoutStatus: "held" as const }
        : {}),
      metadata: JSON.stringify({
        ...meta,
        recovery: "due",
        attempts: 0,
        nextAttemptAt: null,
      }),
    })
    .where(eq(paymentLedger.id, rowId));
}

/* ---------------------------------------------------------------- telling the artist */

/** One push and one email to the artist. Not a line in the conversation: the client reads that too. */
async function tellArtist(
  db: Db,
  original: SelectPaymentLedger,
  what: "opened" | DisputeOutcome,
  disputedCents: number,
  shareCents: number,
  wasTaken = false
) {
  const artistId = original.artistId!;
  await alertSafely(`dispute ${what}`, async () => {
    const [person] = await db
      .select({ email: users.email, role: users.role })
      .from(users)
      .where(eq(users.id, artistId))
      .limit(1);
    // the ledger row of a store sale names no buyer and no currency: its order does
    const [order] =
      original.transactionType === "store_order" && original.stripePaymentId
        ? await db
            .select({
              id: orders.id,
              buyerName: orders.buyerName,
              currency: orders.currency,
            })
            .from(orders)
            .where(eq(orders.stripePaymentIntentId, original.stripePaymentId))
            .limit(1)
        : [];
    const name = order
      ? order.buyerName?.trim() || "A buyer"
      : await payerName(db, original.clientId);
    const money = (cents: number) =>
      order ? moneyText(cents, order.currency) : audText(cents);
    const amount = money(disputedCents);
    const share = money(shareCents);
    // a supplier has no Money page: their sales are under Orders
    const supplier = person?.role === "merchant";
    const url = !supplier
      ? "/money"
      : order
        ? `/merchant/orders?order=${order.id}`
        : "/merchant/orders";
    // an older payment to an artist with no Stripe account stayed with Tattoi: no Stripe balance holds it
    const inStripe = !!original.stripeConnectAccountId;
    const refunded =
      (what === "won" || what === "ended") &&
      !wasTaken &&
      !!original.stripePaymentId &&
      (await refundsOf(db, [original.stripePaymentId])).length > 0;
    const kept = wasTaken
      ? inStripe
        ? "The money that was taken back is being returned to your Stripe balance."
        : "The money that was taken back counts towards your earnings again."
      : refunded
        ? "Nothing more is being taken from you."
        : "You keep the money.";
    const [title, body] = {
      opened: [
        "Payment disputed",
        `${name} has asked their bank for ${amount} back. ${share} of it is your share, and it shows as held until the bank decides. Nothing has been taken from you.`,
      ],
      lost: [
        "Dispute lost",
        `The bank sided with ${name} over ${amount}. ${
          shareCents
            ? inStripe
              ? `Your share, ${share}, is being taken back from your Stripe balance.`
              : `Your share, ${share}, is being taken off your earnings in Tattoi.`
            : "Nothing is being taken from you."
        }`,
      ],
      won: [
        "Dispute won",
        `The bank sided with you over the ${amount} that ${name} disputed. ${kept}`,
      ],
      ended: [
        "Dispute closed",
        `The bank closed its questions about the ${amount} from ${name}. ${kept}`,
      ],
    }[what];
    await queuePush(db, {
      toUserId: artistId,
      fromUserId: artistId,
      title,
      body,
      url,
      data: { type: `dispute_${what}`, ledgerId: original.id },
    });
    const [settings] = await db
      .select({ email: artistSettings.businessEmail })
      .from(artistSettings)
      .where(eq(artistSettings.userId, artistId))
      .limit(1);
    const to = settings?.email || person?.email;
    if (to && emailAvailable())
      await db.insert(notificationOutbox).values({
        eventType: "email",
        status: "pending",
        payloadJson: JSON.stringify({
          to,
          subject: title,
          body: `${body}\n\nSee it in Tattoi under ${supplier ? "Orders" : "Money"}.`,
        }),
      });
  });
}

/* ---------------------------------------------------------------- moving the money */

const OPEN: readonly Stripe.Dispute.Status[] = [
  "needs_response",
  "under_review",
  "warning_needs_response",
  "warning_under_review",
];

/** How long after a failed attempt the next one waits: 1, 2, 4, 8, 16, then every 24 hours. */
export const retryDelayMs = (attempts: number) =>
  Math.min(24, 2 ** Math.max(0, attempts - 1)) * 3600000;

/**
 * Brings what has been taken from the artist for one dispute to what should be. Reads the dispute, the
 * charge and every earlier movement for this dispute from Stripe, then makes at most one movement: a
 * reversal of the payment's transfer when too little has been taken, or a transfer back when too much has
 * (the dispute was won in the end, or Stripe reinstated part of it). Writes nothing here; throws when
 * Stripe refuses.
 */
async function moveDisputeMoney(
  db: Db,
  meta: DisputeMeta,
  chargeId: string
): Promise<{
  outcome: DisputeOutcome;
  takenCents: number;
  returned: boolean;
  neverSent: boolean;
}> {
  const [dispute, charge] = await Promise.all([
    stripe.disputes.retrieve(meta.disputeId, undefined, LOCKED),
    stripe.charges.retrieve(
      chargeId,
      { expand: ["transfer", "application_fee"] },
      LOCKED
    ),
  ]);
  if (OPEN.includes(dispute.status))
    throw new Error(`Stripe says the dispute is open (${dispute.status}).`);
  const outcome = outcomeOf(dispute.status);
  const lostCents = outcome === "lost" ? lostAmountCents(dispute) : 0;

  const feeCents = charge.application_fee_amount ?? 0;
  const fee = charge.application_fee;
  if (typeof fee === "string" || typeof charge.transfer === "string")
    throw new Error("Stripe did not send the payment's transfer and fee.");
  const share = (reversedCents: number) =>
    artistDisputeShare({
      chargeCents: charge.amount,
      feeCents,
      feeRefundedCents: fee
        ? scaled(feeCents, fee.amount_refunded, fee.amount)
        : 0,
      reversedCents,
      lostCents,
    });
  const transfer = charge.transfer;
  // The artist had no Stripe account, so the money never left Tattoi: it comes off what is still owed.
  // Stripe took no application fee on such a charge, so Tattoi's fees are read from the ledger.
  if (!transfer) {
    const original = meta.originalLedgerId
      ? await db.query.paymentLedger.findFirst({
          where: eq(paymentLedger.id, meta.originalLedgerId),
        })
      : undefined;
    if (!original)
      throw new Error("The disputed payment is not on the ledger.");
    const ids = [original.stripePaymentId, chargeId].filter(
      (id): id is string => !!id
    );
    const takenCents = await shareFromLedger(
      db,
      { original, ids },
      lostCents,
      charge
    );
    return {
      outcome,
      takenCents,
      returned: !takenCents && (!!meta.returned || (meta.takenCents ?? 0) > 0),
      neverSent: true,
    };
  }

  const destination = idOf(transfer.destination);
  if (!destination) throw new Error("The payment's transfer has no account.");
  const group = `dispute_${meta.disputeId}`;
  const [reversed, sentBack] = await Promise.all([
    (async () => {
      let sum = 0;
      for await (const r of stripe.transfers.listReversals(
        transfer.id,
        { limit: 100 },
        LOCKED
      ))
        if (r.metadata?.disputeId === meta.disputeId) sum += r.amount;
      return sum;
    })(),
    (async () => {
      let sum = 0;
      for await (const t of stripe.transfers.list(
        { transfer_group: group, destination, limit: 100 },
        LOCKED
      ))
        if (t.metadata?.disputeId === meta.disputeId)
          sum += t.amount - t.amount_reversed;
      return sum;
    })(),
  ]);

  // the transfer can be in another currency than the charge: sums are made in the charge's
  const reversedByOthers = transfer.amount_reversed - reversed;
  const target = scaled(
    share(
      transfer.amount === charge.amount
        ? reversedByOthers
        : Math.ceil((reversedByOthers * charge.amount) / transfer.amount)
    ),
    transfer.amount,
    charge.amount
  );
  const taken = reversed - sentBack;
  const difference = target - taken;
  // The key names the state it was worked out from, so a replay of this very step moves nothing twice. It
  // moves on after a recorded failure, because Stripe answers a repeated key with the same refusal.
  const options = {
    ...LOCKED,
    idempotencyKey: `dispute:${meta.disputeId}:${reversed}:${sentBack}:${difference}:${meta.attempts ?? 0}`,
  };
  const metadata = { disputeId: meta.disputeId };
  let now = taken;
  if (difference > 0) {
    const amount = Math.min(
      difference,
      transfer.amount - transfer.amount_reversed
    );
    if (amount <= 0)
      throw new Error("Nothing is left on the payment's transfer to reverse.");
    // refund_application_fee is left out: the amount is already the artist's share after Tattoi's fees
    await stripe.transfers.createReversal(
      transfer.id,
      { amount, description: "Lost payment dispute", metadata },
      options
    );
    now += amount;
  } else if (difference < 0) {
    await stripe.transfers.create(
      {
        amount: -difference,
        currency: transfer.currency,
        destination,
        transfer_group: group,
        description: "Payment dispute money returned",
        metadata,
      },
      options
    );
    now += difference;
  }
  return {
    outcome,
    takenCents: scaled(now, charge.amount, transfer.amount),
    returned: now === 0 && reversed > 0,
    neverSent: false,
  };
}

/**
 * Settles one closed dispute under its ledger row's lock. A refusal from Stripe (most often: the artist's
 * balance is too low) is written on the row and tried again later.
 */
export async function settleDispute(
  rowId: number,
  now: Date = new Date()
): Promise<"skipped" | "failed" | "settled"> {
  return withDatabaseTransaction(async db => {
    const [row] = await db
      .select()
      .from(paymentLedger)
      .where(eq(paymentLedger.id, rowId))
      .for("update");
    const meta = readDisputeMeta(row?.metadata);
    if (!row || !meta || !isDue(meta, now)) return "skipped" as const;
    let result: Awaited<ReturnType<typeof moveDisputeMoney>>;
    try {
      result = await moveDisputeMoney(db, meta, row.stripePaymentId!);
    } catch (error) {
      const attempts = (meta.attempts ?? 0) + 1;
      const reason = error instanceof Error ? error.message : "Unknown error";
      console.error(
        `[Disputes] ${meta.disputeId}: attempt ${attempts} did not settle it: ${reason}`
      );
      await db
        .update(paymentLedger)
        .set({
          metadata: JSON.stringify({
            ...meta,
            attempts,
            lastError: reason.slice(0, 500),
            nextAttemptAt: new Date(
              now.getTime() + retryDelayMs(attempts)
            ).toISOString(),
          }),
        })
        .where(eq(paymentLedger.id, rowId));
      return "failed" as const;
    }
    const { outcome, takenCents, returned, neverSent } = result;
    await db
      .update(paymentLedger)
      .set({
        amountCents: -takenCents || 0,
        // "pending" counts with what Tattoi still owes an artist with no Stripe account
        payoutStatus: neverSent && takenCents ? "pending" : "paid",
        metadata: JSON.stringify({
          ...meta,
          outcome,
          takenCents,
          returned,
          recovery: "done",
          nextAttemptAt: null,
          lastError: null,
        }),
      })
      .where(eq(paymentLedger.id, rowId));
    // Stripe changed its answer and only the funds event has come so far: say so once, here
    if (outcome !== meta.outcome && meta.originalLedgerId) {
      const original = await db.query.paymentLedger.findFirst({
        where: eq(paymentLedger.id, meta.originalLedgerId),
      });
      if (original?.artistId)
        await tellArtist(
          db,
          original,
          outcome,
          meta.disputedCents ?? 0,
          takenCents,
          returned
        );
    }
    return "settled" as const;
  });
}

const isDue = (meta: DisputeMeta, now: Date) =>
  meta.recovery === "due" &&
  (!meta.nextAttemptAt || Date.parse(meta.nextAttemptAt) <= now.getTime());

let running = false;
let again = false;
/**
 * Settles every closed dispute that is due. Runs after each Stripe event, never inside its transaction:
 * the event that closed a dispute starts the first attempt. The outbox worker's timer, or any later event,
 * picks up what failed or was cut short. Never throws.
 */
export async function settleDueDisputes(now?: Date): Promise<void> {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      const db = await getDb();
      if (!db) return;
      const at = now ?? new Date();
      const rows = await db
        .select({
          id: paymentLedger.id,
          metadata: paymentLedger.metadata,
        })
        .from(paymentLedger)
        .where(
          and(
            eq(paymentLedger.transactionType, "dispute"),
            like(paymentLedger.metadata, '%"recovery":"due"%')
          )
        );
      for (const row of rows) {
        const meta = readDisputeMeta(row.metadata);
        if (!meta || !isDue(meta, at)) continue;
        try {
          await settleDispute(row.id, at);
        } catch (error) {
          // the row is still due: the next run tries again and finds what Stripe already did
          console.error(`[Disputes] ${meta.disputeId} was not saved`, error);
        }
      }
    } while (again);
  } catch (error) {
    console.error("[Disputes] Could not look for disputes to settle", error);
  } finally {
    running = false;
  }
}
