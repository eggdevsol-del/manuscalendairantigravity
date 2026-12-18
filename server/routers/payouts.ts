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
  type SQL,
} from "drizzle-orm";
import {
  paymentLedger,
  artistSettings,
  users,
  supplierOrders,
} from "../../drizzle/schema";
import { stripe } from "../services/stripe";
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

/**
 * Money a dispute took from the artist: only a lost dispute's closing row, which is written negative. The
 * opening row (positive, held) and a won close (zero) are not counted, so a lost dispute counts once and a
 * won one not at all.
 */
export function disputesLostCents(
  rows: readonly { transactionType: string; amountCents: number }[]
): number {
  return rows.reduce(
    (sum, r) =>
      r.transactionType === "dispute" && Number(r.amountCents) < 0
        ? sum - Number(r.amountCents)
        : sum,
    0
  );
}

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
};

/** One payment history row as every payments list reads it. Keep new fields here, in one place. */
export function ledgerEntryView(e: LedgerEntryRow) {
  return {
    id: e.id,
    type: e.transactionType,
    amountCents: e.amountCents,
    platformFeeCents: e.platformFeeCents,
    artistFeeCents: e.artistFeeCents,
    netCents: e.amountCents - e.artistFeeCents,
    payoutStatus: e.payoutStatus,
    paymentMethod: e.paymentMethod,
    createdAt: e.createdAt,
    stripePaymentId: e.stripePaymentId,
    clientName: e.clientName || null,
    // MySQL answers 1/0 (or "1"/"0" through some drivers)
    isSupplyPurchase: Number(e.isSupplyPurchase) === 1,
  };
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
  return {
    entries: page.map(ledgerEntryView),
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
    .input(z.object({ ledgerId: z.number().int().positive() }))
    .query(({ ctx, input }) =>
      previewArtistRefund(ctx.user.id, input.ledgerId)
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
            })
            .from(paymentLedger)
            .where(and(...conditions))
        : [];
      const result = days
        ? [
            {
              ...sumLedgerEarnings(ledgerRows),
              disputesCents: disputesLostCents(ledgerRows),
            },
          ]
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
              // as disputesLostCents: only a lost dispute's (negative) closing row
              disputesCents: sql<number>`COALESCE(SUM(
            CASE WHEN ${paymentLedger.transactionType} = 'dispute' AND ${paymentLedger.amountCents} < 0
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

      // Net = gross - artist fees - refunds
      const netCents = grossCents - artistFeeCents - refundsCents;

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
