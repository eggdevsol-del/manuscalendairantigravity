import {
  dailyEarnings,
  sumLedgerEarnings,
  earningsPeriodStart,
} from "../services/dailyEarnings";
/**
 * Payouts Router — Artist Dashboard Queries
 *
 * Read-only queries on the payment_ledger for:
 * - Next payout indicator (Stripe Payouts API + ledger)
 * - Earnings breakdown (gross, platform fee, artist fee, net)
 * - Payout history (completed payouts with details)
 *
 * All queries are artist-scoped via ctx.user.id.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { artistProcedure, router } from "../_core/trpc";
import { getDb } from "../services/core";
import {
  eq,
  and,
  sql,
  gte,
  lt,
  desc,
  or,
  isNull,
  isNotNull,
  notInArray,
  inArray,
  type SQL,
} from "drizzle-orm";
import {
  paymentLedger,
  artistSettings,
  users,
  supplierOrders,
  sessionPlans,
  sessionPlanItems,
} from "../../drizzle/schema";
import { stripe } from "../services/stripe";
import { readAllocations } from "../domain/refunds";
import { isTakenBack, readDisputeMeta } from "../domain/disputes";
import {
  previewArtistRefund,
  requestArtistRefund,
} from "../services/artistRefund";

/* ---------------------------------------------------------------- shared rules */

/** Payments the artist took in hand. They never went through Tattoi, so they are not waiting for a payout. */
export const OFF_PLATFORM_METHODS = ["cash", "bank"];

/**
 * A row of the artist's own supply purchase (artist to supplier), not a sale: the store_order row and any
 * refund of it (charge.refunded writes the refund with the buyer's id and the purchase's payment intent).
 * Both carry the buying artist's id, so without this they read as takings, and leaving out only the
 * purchase would count its refund as money handed back to a client. Matched on the artist's supplier
 * orders by payment or checkout id, or, for the purchase itself, on the supplierOrderId the webhook writes
 * into metadata from now on. COALESCE keeps the expression true or false, never NULL, so NOT of it is safe.
 */
export const isSupplyPurchaseSql = sql<number>`((${paymentLedger.transactionType} IN ('store_order', 'refund') AND EXISTS (SELECT 1 FROM ${supplierOrders} WHERE ${supplierOrders.artistId} = ${paymentLedger.artistId} AND ${paymentLedger.stripePaymentId} IN (${supplierOrders.stripePaymentIntentId}, ${supplierOrders.stripeCheckoutSessionId}))) OR (${paymentLedger.transactionType} = 'store_order' AND COALESCE(${paymentLedger.metadata}, '') LIKE ${'%"supplierOrderId"%'}))`;

/** Money a lost dispute took back from the artist: isTakenBack (domain/disputes) in SQL. */
const takenBackSql = sql`${paymentLedger.transactionType} = 'dispute' AND ${paymentLedger.amountCents} < 0 AND COALESCE(${paymentLedger.payoutStatus}, '') <> 'held'`;

/**
 * The ledger rows that are this artist's takings through Tattoi: their own rows, not cash or a bank
 * transfer, and not their own supply purchases. Disputes and refunds are written with no payment method,
 * so the method filter is null-safe (a plain NOT IN drops NULL rows).
 */
export function artistIncome(artistId: string): SQL {
  return and(
    eq(paymentLedger.artistId, artistId),
    or(
      isNull(paymentLedger.paymentMethod),
      notInArray(paymentLedger.paymentMethod, OFF_PLATFORM_METHODS)
    ),
    sql`NOT ${isSupplyPurchaseSql}`
  )!;
}

/** The columns of one payment history row; ledgerEntryView turns them into what the client reads. */
const ledgerEntryColumns = {
  id: paymentLedger.id,
  transactionType: paymentLedger.transactionType,
  amountCents: paymentLedger.amountCents,
  platformFeeCents: paymentLedger.platformFeeCents,
  artistFeeCents: paymentLedger.artistFeeCents,
  payoutStatus: paymentLedger.payoutStatus,
  paymentMethod: paymentLedger.paymentMethod,
  createdAt: paymentLedger.createdAt,
  stripePaymentId: paymentLedger.stripePaymentId,
  clientName: users.name,
  isSupplyPurchase: isSupplyPurchaseSql,
  bookingId: paymentLedger.bookingId,
  clientId: paymentLedger.clientId,
  tier: paymentLedger.tier,
  metadata: paymentLedger.metadata,
  stripePayoutId: paymentLedger.stripePayoutId,
  payoutArrivalDate: paymentLedger.payoutArrivalDate,
  payoutPaidAt: paymentLedger.payoutPaidAt,
};

type LedgerEntryRow = {
  id: number;
  transactionType: string;
  amountCents: number;
  platformFeeCents: number;
  artistFeeCents: number;
  payoutStatus: string | null;
  paymentMethod: string | null;
  createdAt: string | null;
  stripePaymentId: string | null;
  clientName: string | null;
  isSupplyPurchase: unknown;
  bookingId?: number | null;
  clientId?: string | null;
  tier?: string | null;
  metadata?: string | null;
  stripePayoutId?: string | null;
  payoutArrivalDate?: string | null;
  payoutPaidAt?: string | null;
};

/** What payment history adds to a row from other rows: the payment a refund gave back, and the
 *  sittings a plan deposit (stored without a sitting) paid for. */
export type LedgerLinks = {
  originalLedgerId?: number | null;
  bookingIds?: number[];
  /** On a dispute's opening row: a later row says how it ended. */
  disputeClosed?: boolean;
};

/**
 * Where a dispute stands, from its ledger row:
 *   held       open: the artist's share waits on the bank, nothing is received or taken
 *   closed     the opening row of a dispute that has ended (its closing row says how): not listed
 *   won        the artist keeps the money, or has it back (also an enquiry the bank closed)
 *   lost       lost, with nothing taken from the artist
 *   taking     lost, and the artist's share is still to be taken back
 *   taken      lost, and the artist's share was taken back
 *   returning  won in the end, and what was taken is on its way back
 */
export type DisputeState =
  | "held"
  | "closed"
  | "won"
  | "lost"
  | "taking"
  | "taken"
  | "returning";
function disputeView(e: LedgerEntryRow, links: LedgerLinks) {
  if (e.transactionType !== "dispute") return null;
  const meta = readDisputeMeta(e.metadata);
  const taken = isTakenBack(e);
  let state: DisputeState;
  if (meta ? !meta.outcome : e.amountCents > 0)
    state = links.disputeClosed ? "closed" : "held";
  else if (meta ? meta.outcome !== "lost" : e.amountCents === 0)
    state = taken ? "returning" : "won";
  else if (taken) state = "taken";
  else
    state = meta?.recovery === "due" && e.amountCents < 0 ? "taking" : "lost";
  return {
    state,
    // the artist's share; a dispute lost before the artist bore it took nothing
    cents: state === "lost" || state === "won" ? 0 : Math.abs(e.amountCents),
    disputedCents: meta?.disputedCents ?? null,
  };
}

/** The ledger's metadata column as an object; anything that is not a JSON object reads as null. */
function readMetadata(
  text: string | null | undefined
): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A stored UTC DATETIME ("YYYY-MM-DD HH:MM:SS") as an ISO instant; anything unreadable is null. */
function utcIso(value: unknown): string | null {
  const text =
    value instanceof Date
      ? value.toISOString()
      : typeof value === "string" &&
          /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?Z?$/.test(value)
        ? `${value.replace(" ", "T").replace(/Z$/, "")}Z`
        : null;
  const date = text ? new Date(text) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** One payment history row as every payments list reads it. Keep new fields here, in one place. */
export function ledgerEntryView(e: LedgerEntryRow, links: LedgerLinks = {}) {
  const bookingId = e.bookingId ?? null;
  // a refund of a deposit paid for several sittings: what came off each sitting (refundReconciliation)
  const sittingRefunds =
    e.transactionType === "refund"
      ? (readAllocations(e.metadata) ?? []).filter(a => a.cents > 0)
      : [];
  return {
    id: e.id,
    type: e.transactionType,
    amountCents: e.amountCents,
    platformFeeCents: e.platformFeeCents,
    artistFeeCents: e.artistFeeCents,
    // what the row changes for the artist: a dispute changes nothing until money is taken back, so the
    // list adds up to earningsBreakdown's net
    netCents:
      e.transactionType === "dispute" && !isTakenBack(e)
        ? 0
        : e.amountCents - e.artistFeeCents,
    payoutStatus: e.payoutStatus,
    paymentMethod: e.paymentMethod,
    createdAt: e.createdAt,
    stripePaymentId: e.stripePaymentId,
    clientName: e.clientName || null,
    // MySQL answers 1/0 (or "1"/"0" through some drivers)
    isSupplyPurchase: Number(e.isSupplyPurchase) === 1,
    // what it was for: the sitting, or for a plan deposit every sitting it paid for
    bookingId,
    bookingIds: links.bookingIds?.length
      ? links.bookingIds
      : sittingRefunds.length
        ? [...new Set(sittingRefunds.map(a => a.appointmentId))].sort(
            (a, b) => a - b
          )
        : bookingId !== null
          ? [bookingId]
          : [],
    /** On a refund: the base amount it took off each sitting, when it was recorded per sitting. */
    sittingRefunds,
    clientId: e.clientId ?? null,
    tier: e.tier ?? null,
    // a dispute's holds why Stripe refused a recovery, which is Tattoi's business
    metadata: e.transactionType === "dispute" ? null : readMetadata(e.metadata),
    // the payment a refund gave back or a dispute is about, when it is on the ledger
    originalLedgerId:
      links.originalLedgerId ??
      (e.transactionType === "dispute"
        ? (readDisputeMeta(e.metadata)?.originalLedgerId ?? null)
        : null),
    dispute: disputeView(e, links),
    // the Stripe payout this card payment went out in (payoutReconcile.ts), exact or not at all:
    // arrival is Stripe's bank date at midnight UTC; paidAt is set once Stripe paid the payout
    stripePayoutId: e.stripePayoutId ?? null,
    payoutArrivalDate: e.stripePayoutId ? utcIso(e.payoutArrivalDate) : null,
    payoutPaidAt: e.stripePayoutId ? utcIso(e.payoutPaidAt) : null,
  };
}

/** The ledger rows a refund can give money back from. */
const REFUNDABLE_TYPES = [
  "deposit",
  "balance",
  "store_order",
  "voucher_sale",
] as const;

/**
 * Links each row of a page to the rows it belongs with, in small queries: a refund to the
 * payment it gave back (the refund row shares stripePaymentId with it), and a plan deposit, stored
 * without a sitting, to the sittings its plan made (sessionPlans.stripeSessionId is the payment). Only
 * when the page holds an opened dispute, a third query says whether it has closed.
 */
export async function ledgerLinks(
  db: Db,
  artistId: string,
  rows: readonly LedgerEntryRow[]
): Promise<Map<number, LedgerLinks>> {
  const links = new Map<number, LedgerLinks>();
  const refunded = [
    ...new Set(
      rows
        .filter(r => r.transactionType === "refund" && r.stripePaymentId)
        .map(r => r.stripePaymentId as string)
    ),
  ];
  const planPayments = [
    ...new Set(
      rows
        .filter(
          r =>
            r.transactionType === "deposit" &&
            (r.bookingId ?? null) === null &&
            r.stripePaymentId
        )
        .map(r => r.stripePaymentId as string)
    ),
  ];
  const openDisputes = rows.filter(
    r =>
      r.transactionType === "dispute" &&
      r.stripePaymentId &&
      !readDisputeMeta(r.metadata)?.outcome
  );
  const [originals, paidPlans, disputeRows] = await Promise.all([
    refunded.length
      ? db
          .select({
            id: paymentLedger.id,
            stripePaymentId: paymentLedger.stripePaymentId,
          })
          .from(paymentLedger)
          .where(
            and(
              eq(paymentLedger.artistId, artistId),
              inArray(paymentLedger.stripePaymentId, refunded),
              inArray(paymentLedger.transactionType, [...REFUNDABLE_TYPES])
            )
          )
      : Promise.resolve([] as { id: number; stripePaymentId: string | null }[]),
    planPayments.length
      ? db
          .select({
            id: sessionPlans.id,
            stripeSessionId: sessionPlans.stripeSessionId,
          })
          .from(sessionPlans)
          .where(
            and(
              eq(sessionPlans.artistId, artistId),
              inArray(sessionPlans.stripeSessionId, planPayments)
            )
          )
      : Promise.resolve([] as { id: number; stripeSessionId: string | null }[]),
    openDisputes.length
      ? db
          .select({ metadata: paymentLedger.metadata })
          .from(paymentLedger)
          .where(
            and(
              eq(paymentLedger.artistId, artistId),
              eq(paymentLedger.transactionType, "dispute"),
              inArray(paymentLedger.stripePaymentId, [
                ...new Set(openDisputes.map(r => r.stripePaymentId as string)),
              ])
            )
          )
      : Promise.resolve([] as { metadata: string | null }[]),
  ]);
  const closedDisputes = new Set(
    disputeRows
      .map(r => readDisputeMeta(r.metadata))
      .filter(meta => meta?.outcome)
      .map(meta => meta!.disputeId)
  );
  for (const r of openDisputes) {
    const meta = readDisputeMeta(r.metadata);
    if (meta && !meta.outcome && closedDisputes.has(meta.disputeId))
      links.set(r.id, { disputeClosed: true });
  }
  const planItems = paidPlans.length
    ? await db
        .select({
          sessionPlanId: sessionPlanItems.sessionPlanId,
          appointmentId: sessionPlanItems.appointmentId,
        })
        .from(sessionPlanItems)
        .where(
          and(
            inArray(
              sessionPlanItems.sessionPlanId,
              paidPlans.map(p => p.id)
            ),
            isNotNull(sessionPlanItems.appointmentId)
          )
        )
    : [];
  const paymentOfPlan = new Map(
    paidPlans.map(p => [p.id, p.stripeSessionId] as const)
  );
  const firstPayment = new Map<string, number>();
  for (const o of originals) {
    if (!o.stripePaymentId) continue;
    const known = firstPayment.get(o.stripePaymentId);
    if (known === undefined || o.id < known)
      firstPayment.set(o.stripePaymentId, o.id);
  }
  const sittings = new Map<string, number[]>();
  for (const item of planItems) {
    const payment = paymentOfPlan.get(item.sessionPlanId);
    if (!payment || item.appointmentId == null) continue;
    const list = sittings.get(payment) ?? [];
    if (!list.includes(item.appointmentId)) list.push(item.appointmentId);
    sittings.set(payment, list);
  }
  for (const r of rows) {
    if (!r.stripePaymentId) continue;
    if (r.transactionType === "refund") {
      const original = firstPayment.get(r.stripePaymentId);
      if (original !== undefined)
        links.set(r.id, { originalLedgerId: original });
    } else if (
      r.transactionType === "deposit" &&
      (r.bookingId ?? null) === null
    ) {
      const ids = sittings.get(r.stripePaymentId);
      if (ids?.length)
        links.set(r.id, { bookingIds: [...ids].sort((a, b) => a - b) });
    }
  }
  return links;
}
export type LedgerEntryView = ReturnType<typeof ledgerEntryView>;

/** The longest range one payment history request may ask for. */
export const LEDGER_SPAN_MAX_DAYS = 400;
const CURSOR_REFUSED = "Refresh payment history";
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/;

/** The ledger cursor: base64url of "createdAt|id" of the last row sent. */
export function encodeLedgerCursor(createdAt: string, id: number): string {
  // the driver sends "YYYY-MM-DD HH:MM:SS"; an ISO form is brought to it so the cursor always reads back
  const stamp = createdAt.replace("T", " ").replace(/(\.\d+)?Z$/, "");
  return Buffer.from(`${stamp}|${id}`, "utf8").toString("base64url");
}
export function decodeLedgerCursor(
  cursor: string
): { createdAt: string; id: number } | null {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(cursor)) return null;
  const [createdAt, id, extra] = Buffer.from(cursor, "base64url")
    .toString("utf8")
    .split("|");
  const n = Number(id);
  if (
    extra !== undefined ||
    !CURSOR_TIME.test(createdAt ?? "") ||
    !/^\d{1,10}$/.test(id ?? "") ||
    !Number.isSafeInteger(n) ||
    n < 1 ||
    n > 2147483647
  )
    return null;
  return { createdAt, id: n };
}

/** An ISO instant as the UTC "YYYY-MM-DD HH:MM:SS" the ledger stores (as earningsBreakdown compares). */
const utcStamp = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");

const isoInstant = z.string().datetime({ offset: true });

/** from inclusive, to exclusive, at most LEDGER_SPAN_MAX_DAYS apart. Refuses an empty or reversed range. */
function readRange(from?: string, to?: string) {
  const start = from ? new Date(from) : null;
  const end = to ? new Date(to) : null;
  if (start && end) {
    if (start.getTime() >= end.getTime())
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Choose a start date before the end date.",
      });
    if (end.getTime() - start.getTime() > LEDGER_SPAN_MAX_DAYS * 86400000)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `Choose a range of ${LEDGER_SPAN_MAX_DAYS} days or less.`,
      });
  }
  return { start, end };
}

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/**
 * One page of an artist's ledger, newest first by (createdAt, id), DB only. limit + 1 rows are read so
 * nextCursor is null exactly when nothing older is left in the range.
 */
export async function queryLedgerPage(
  db: Db,
  artistId: string,
  o: { start: Date | null; end: Date | null; cursor?: string; limit: number }
) {
  const conditions: SQL[] = [
    eq(paymentLedger.artistId, artistId),
    isNotNull(paymentLedger.createdAt),
  ];
  if (o.start) conditions.push(gte(paymentLedger.createdAt, utcStamp(o.start)));
  if (o.end) conditions.push(lt(paymentLedger.createdAt, utcStamp(o.end)));
  if (o.cursor) {
    const c = decodeLedgerCursor(o.cursor);
    if (!c)
      throw new TRPCError({ code: "BAD_REQUEST", message: CURSOR_REFUSED });
    conditions.push(
      or(
        lt(paymentLedger.createdAt, c.createdAt),
        and(
          eq(paymentLedger.createdAt, c.createdAt),
          lt(paymentLedger.id, c.id)
        )
      )!
    );
  }
  const rows = (await db
    .select(ledgerEntryColumns)
    .from(paymentLedger)
    .leftJoin(users, eq(paymentLedger.clientId, users.id))
    .where(and(...conditions))
    .orderBy(desc(paymentLedger.createdAt), desc(paymentLedger.id))
    .limit(o.limit + 1)) as LedgerEntryRow[];
  const page = rows.slice(0, o.limit);
  const last = page[page.length - 1];
  const links = await ledgerLinks(db, artistId, page);
  return {
    entries: page.map(row => ledgerEntryView(row, links.get(row.id))),
    nextCursor:
      rows.length > o.limit && last?.createdAt
        ? encodeLedgerCursor(last.createdAt, last.id)
        : null,
  };
}

/** A payout's bank or card from the expanded destination: no extra Stripe call per payout. */
function destinationLast4(destination: unknown): string | null {
  if (!destination || typeof destination !== "object") return null;
  const d = destination as { deleted?: boolean; last4?: unknown };
  return !d.deleted && typeof d.last4 === "string" ? d.last4 : null;
}

export const payoutsRouter = router({
  /**
   * Refund Transaction — Reverses a Stripe payment and logs it
   */
  refundPreview: artistProcedure
    .input(
      z.object({
        ledgerId: z.number().int().positive(),
        /** Also preview this sitting's share (Cancel and refund of one sitting of a bundled deposit). */
        appointmentId: z.number().int().positive().optional(),
      })
    )
    .query(({ ctx, input }) =>
      previewArtistRefund(ctx.user.id, input.ledgerId, {
        appointmentId: input.appointmentId,
      })
    ),
  refundTransaction: artistProcedure
    .input(
      z.object({
        ledgerId: z.number().int().positive(),
        expectedAmountCents: z.number().int().positive(),
      })
    )
    .mutation(({ ctx, input }) =>
      requestArtistRefund(
        ctx.user.id,
        input.ledgerId,
        input.expectedAmountCents
      )
    ),

  /**
   * Next Payout — Shows the artist's upcoming payout from Stripe.
   * Uses Stripe's Balance + Payouts API for the Connected Account.
   * Falls back to ledger aggregation if no Connect account.
   */
  nextPayout: artistProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database connection failed");

    const settings = await db.query.artistSettings.findFirst({
      where: eq(artistSettings.userId, ctx.user.id),
    });

    // If no Connect account, show ledger-based pending total
    if (!settings?.stripeConnectAccountId) {
      const result = await db
        .select({
          pendingCents: sql<number>`COALESCE(SUM(
            CASE WHEN ${paymentLedger.transactionType} IN ('deposit', 'balance', 'store_order')
            THEN ${paymentLedger.amountCents} - ${paymentLedger.artistFeeCents}
            WHEN ${paymentLedger.transactionType} = 'refund'
            THEN ${paymentLedger.amountCents} - ${paymentLedger.artistFeeCents}
            WHEN ${takenBackSql} THEN ${paymentLedger.amountCents}
            ELSE 0 END
          ), 0)`,
        })
        .from(paymentLedger)
        .where(
          and(
            // cash, bank transfers and the artist's own supply purchases are not waiting for a payout
            artistIncome(ctx.user.id),
            eq(paymentLedger.payoutStatus, "pending")
          )
        );

      return {
        connected: false,
        pendingAmountCents: Number(result[0]?.pendingCents || 0),
        nextPayoutAmountCents: null,
        nextPayoutArrivalDate: null,
        nextPayoutStatus: null,
        currency: "aud",
      };
    }

    // Connected — use Stripe Balance + Payouts API
    try {
      const [balance, payouts, account] = await Promise.all([
        stripe.balance.retrieve({
          stripeAccount: settings.stripeConnectAccountId,
        }),
        stripe.payouts.list(
          { limit: 1, status: "pending" },
          { stripeAccount: settings.stripeConnectAccountId }
        ),
        stripe.accounts.retrieve(settings.stripeConnectAccountId),
      ]);

      const currency =
        account.default_currency || (account.country === "NZ" ? "nzd" : "aud");
      const pendingBalance = balance.pending?.find(
        b => b.currency === currency
      );
      const availableBalance = balance.available?.find(
        b => b.currency === currency
      );
      const nextPayout = payouts.data[0] || null;

      return {
        connected: true,
        pendingAmountCents: pendingBalance?.amount || 0,
        availableAmountCents: availableBalance?.amount || 0,
        nextPayoutAmountCents: nextPayout?.amount || null,
        nextPayoutArrivalDate: nextPayout?.arrival_date
          ? new Date(nextPayout.arrival_date * 1000).toISOString()
          : null,
        nextPayoutStatus: nextPayout?.status || null,
        currency,
      };
    } catch (err: any) {
      console.error("[Payouts] Stripe balance fetch failed:", err.message);
      return {
        connected: true,
        error: "Unable to fetch payout info",
        pendingAmountCents: 0,
        nextPayoutAmountCents: null,
        nextPayoutArrivalDate: null,
        nextPayoutStatus: null,
        currency: "aud",
      };
    }
  }),

  /**
   * Earnings Breakdown — Aggregate from payment_ledger.
   * Returns gross, platform fee, artist fee, net for a given period.
   */
  earningsBreakdown: artistProcedure
    .input(
      z.object({
        period: z.enum(["7d", "30d", "90d", "all"]).default("30d"),
        timeZone: z
          .string()
          .default("UTC")
          .refine(zone => {
            try {
              new Intl.DateTimeFormat("en", { timeZone: zone });
              return true;
            } catch {
              return false;
            }
          }),
      })
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      // Calculate period start date
      const periodDays: Record<string, number | null> = {
        "7d": 7,
        "30d": 30,
        "90d": 90,
        all: null,
      };
      const days = periodDays[input.period];
      const startDate = days
        ? earningsPeriodStart(new Date(), days, input.timeZone)
            .toISOString()
            .slice(0, 19)
            .replace("T", " ")
        : null;

      // Takings through Tattoi only: cash and bank transfers never moved through the platform, and
      // supply purchases are spending. Null-safe, so refunds and disputes (no method) are counted.
      const conditions: SQL[] = [artistIncome(ctx.user.id)];
      if (startDate) {
        conditions.push(gte(paymentLedger.createdAt, startDate));
      }

      const ledgerRows = days
        ? await db
            .select({
              createdAt: paymentLedger.createdAt,
              transactionType: paymentLedger.transactionType,
              amountCents: paymentLedger.amountCents,
              artistFeeCents: paymentLedger.artistFeeCents,
              platformFeeCents: paymentLedger.platformFeeCents,
              payoutStatus: paymentLedger.payoutStatus,
            })
            .from(paymentLedger)
            .where(and(...conditions))
        : [];
      const result = days
        ? [sumLedgerEarnings(ledgerRows)]
        : await db
            .select({
              grossCents: sql<number>`COALESCE(SUM(
            CASE WHEN ${paymentLedger.transactionType} IN ('deposit', 'balance', 'store_order', 'voucher_sale')
            THEN ${paymentLedger.amountCents} ELSE 0 END
          ), 0)`,
              totalPlatformFeeCents: sql<number>`COALESCE(SUM(
            CASE WHEN ${paymentLedger.transactionType} IN ('deposit', 'balance', 'store_order', 'voucher_sale')
            THEN ${paymentLedger.platformFeeCents} ELSE 0 END
          ), 0)`,
              totalArtistFeeCents: sql<number>`COALESCE(SUM(
            CASE WHEN ${paymentLedger.transactionType} IN ('deposit', 'balance', 'store_order', 'voucher_sale', 'refund')
            THEN ${paymentLedger.artistFeeCents} ELSE 0 END
          ), 0)`,
              refundsCents: sql<number>`COALESCE(SUM(
            CASE WHEN ${paymentLedger.transactionType} = 'refund'
            THEN ABS(${paymentLedger.amountCents}) ELSE 0 END
          ), 0)`,
              disputesCents: sql<number>`COALESCE(SUM(
            CASE WHEN ${takenBackSql}
            THEN ABS(${paymentLedger.amountCents}) ELSE 0 END
          ), 0)`,
              transactionCount: sql<number>`COUNT(
            CASE WHEN ${paymentLedger.transactionType} IN ('deposit', 'balance', 'store_order', 'voucher_sale')
            THEN 1 END
          )`,
            })
            .from(paymentLedger)
            .where(and(...conditions));

      const row = result[0];
      const grossCents = Number(row?.grossCents || 0);
      const platformFeeCents = Number(row?.totalPlatformFeeCents || 0);
      const artistFeeCents = Number(row?.totalArtistFeeCents || 0);
      const refundsCents = Number(row?.refundsCents || 0);
      const disputesCents = Number(row?.disputesCents || 0);

      // Net = gross - artist fees - refunds - lost disputes taken back: the netCents of the payments list
      const netCents =
        grossCents - artistFeeCents - refundsCents - disputesCents;

      const daily = days
        ? dailyEarnings(
            ledgerRows,
            new Date(startDate!.replace(" ", "T") + "Z"),
            new Date(),
            input.timeZone
          )
        : [];
      return {
        period: input.period,
        daily,
        timeZone: input.timeZone,
        grossCents,
        platformFeeCents,
        artistFeeCents,
        refundsCents,
        disputesCents,
        netCents,
        transactionCount: Number(row?.transactionCount || 0),
      };
    }),

  /**
   * Payment history — one page of the ledger, DB only (no Stripe call). from is inclusive, to exclusive,
   * at most 400 days apart. Pass the returned nextCursor back to read the next, older page.
   */
  ledgerHistory: artistProcedure
    .input(
      z.object({
        from: isoInstant.optional(),
        to: isoInstant.optional(),
        cursor: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(100).default(50),
      })
    )
    .query(async ({ ctx, input }) => {
      const { start, end } = readRange(input.from, input.to);
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");
      return queryLedgerPage(db, ctx.user.id, {
        start,
        end,
        cursor: input.cursor,
        limit: input.limit,
      });
    }),

  /**
   * Payout History — Stripe payouts to the bank, with a page of ledger entries beside them.
   * hasMore and nextCursor describe the Stripe payouts only (with no Connect account, where there are no
   * payouts, hasMore says whether older entries are left). entriesNextCursor pages the entries; pass it
   * back as entriesCursor. from and to bound both lists.
   */
  payoutHistory: artistProcedure
    .input(
      z.object({
        limit: z.number().min(1).max(100).default(20),
        cursor: z.string().optional(), // Stripe payout ID for pagination
        entriesCursor: z.string().max(200).optional(),
        from: isoInstant.optional(),
        to: isoInstant.optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { start, end } = readRange(input.from, input.to);
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      const settings = await db.query.artistSettings.findFirst({
        where: eq(artistSettings.userId, ctx.user.id),
      });
      const ledgerPage = () =>
        queryLedgerPage(db, ctx.user.id, {
          start,
          end,
          cursor: input.entriesCursor,
          limit: input.limit,
        });

      // If no Connect account, return ledger-based history
      if (!settings?.stripeConnectAccountId) {
        const page = await ledgerPage();
        return {
          connected: false,
          payouts: [],
          entries: page.entries,
          hasMore: page.nextCursor !== null,
          entriesNextCursor: page.nextCursor,
        };
      }

      // Connected — use Stripe Payouts API + ledger entries for full transaction history
      try {
        const params: {
          limit: number;
          starting_after?: string;
          created?: { gte?: number; lt?: number };
          expand: string[];
        } = {
          limit: input.limit,
          // the bank or card comes with each payout: one Stripe call, not one per payout
          expand: ["data.destination"],
        };
        if (input.cursor) {
          params.starting_after = input.cursor;
        }
        if (start || end)
          params.created = {
            ...(start ? { gte: Math.ceil(start.getTime() / 1000) } : {}),
            ...(end ? { lt: Math.ceil(end.getTime() / 1000) } : {}),
          };

        const [payouts, page] = await Promise.all([
          stripe.payouts.list(params, {
            stripeAccount: settings.stripeConnectAccountId,
          }),
          ledgerPage(),
        ]);

        return {
          connected: true,
          payouts: payouts.data.map(p => ({
            id: p.id,
            amountCents: p.amount,
            currency: p.currency,
            status: p.status,
            arrivalDate: new Date(p.arrival_date * 1000).toISOString(),
            createdAt: new Date(p.created * 1000).toISOString(),
            method: p.type,
            description: p.description,
            bankLast4: destinationLast4(p.destination),
          })),
          entries: page.entries,
          hasMore: payouts.has_more,
          nextCursor: payouts.data.length
            ? payouts.data[payouts.data.length - 1].id
            : undefined,
          entriesNextCursor: page.nextCursor,
        };
      } catch (err: any) {
        if (err instanceof TRPCError) throw err;
        console.error("[Payouts] History fetch failed:", err.message);
        return {
          connected: true,
          error: "Unable to fetch payout history",
          payouts: [],
          entries: [],
          hasMore: false,
          entriesNextCursor: null,
        };
      }
    }),
});
