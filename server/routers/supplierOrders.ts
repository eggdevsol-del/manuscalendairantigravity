import {
  oldestRelevantOrderAt,
  supplierRecommendations,
  type ReorderSitting,
} from "../domain/supplierRecommendations";
import {
  validateSupplierItem,
  resolveSupplierShipping,
  supplierShippingFacts,
  SupplierCheckoutError,
} from "../domain/supplierCheckout";
import { TRPCError } from "@trpc/server";
import { withDatabaseTransaction } from "../services/core";
import { effectivePaymentTier } from "../services/paymentEntitlements";
/**
 * Supplier Orders Router
 *
 * Handles the checkout flow for artists ordering from suppliers.
 * - createSupplierCheckout: validates cart → calculates fees → creates Stripe session
 * - confirmSupplierOrder: reports webhook-confirmed payment state
 * - getSupplierOrders: order history for the artist
 * - getShippingRates: returns applicable shipping rates for a supplier + country
 */

import { z } from "zod";
import { router, protectedProcedure, artistProcedure } from "../_core/trpc";
import {
  markSupplierOrderDelivered,
  sendOrderToSupplier,
  withSupplierEmailState,
} from "../services/supplierFulfilment";
import { getDb } from "../db";
import { eq, and, asc, desc, gte, inArray, isNull, lt } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { calculateTransactionFees, resolvePaymentTier } from "../domain/fees";
import {
  createSupplierCheckoutSession,
  getOrCreateStripeCustomer,
  stripe,
} from "../services/stripe";
import {
  getExchangeRate,
  convertCents,
  currencyForCountry,
} from "../services/exchangeRate";

export const supplierOrdersRouter = router({
  getReorderRecommendations: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database connection failed");
    const orders = await db.query.supplierOrders.findMany({
      where: eq(schema.supplierOrders.artistId, ctx.user.id),
      with: { supplier: true, items: true },
      orderBy: [desc(schema.supplierOrders.createdAt)],
    });
    const active = orders.filter(order => order.supplier?.isActive !== 0);
    const now = new Date();
    // lane b10-supplies-usual: due dates from chair hours, where the usual order says how many it
    // covers or two paid orders teach it. Without paid orders there is nothing to suggest.
    const from = oldestRelevantOrderAt(active, now);
    if (!from) return supplierRecommendations(active, now);
    const [usual, sittings] = await Promise.all([
      db
        .select({
          supplierId: schema.supplierUsualOrders.supplierId,
          coverHours: schema.supplierUsualOrders.coverHours,
        })
        .from(schema.supplierUsualOrders)
        .where(eq(schema.supplierUsualOrders.artistId, ctx.user.id)),
      loadChairSittings(db, ctx.user.id, from, now),
    ]);
    return supplierRecommendations(active, now, {
      coverHoursBySupplier: Object.fromEntries(
        usual.map(u => [u.supplierId, u.coverHours])
      ),
      sittings,
    });
  }),

  /**
   * The artist's usual order with one supplier, priced and stocked from today's catalogue. Items that
   * are out of stock (or whose supplier stopped selling) are flagged, not dropped. Empty until saved.
   */
  getUsualOrder: artistProcedure
    .input(z.object({ supplierId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");
      const [header, rows, supplier] = await Promise.all([
        db
          .select({ coverHours: schema.supplierUsualOrders.coverHours })
          .from(schema.supplierUsualOrders)
          .where(
            and(
              eq(schema.supplierUsualOrders.artistId, ctx.user.id),
              eq(schema.supplierUsualOrders.supplierId, input.supplierId)
            )
          ),
        db
          .select({
            variantId: schema.supplierUsualItems.variantId,
            quantity: schema.supplierUsualItems.quantity,
            productId: schema.supplierProducts.id,
            title: schema.supplierProducts.title,
            variantTitle: schema.supplierProductVariants.title,
            priceCents: schema.supplierProductVariants.priceCents,
            inventoryCount: schema.supplierProductVariants.inventoryCount,
            stockExact: schema.supplierProductVariants.stockExact,
          })
          .from(schema.supplierUsualItems)
          .innerJoin(
            schema.supplierProductVariants,
            eq(
              schema.supplierProductVariants.id,
              schema.supplierUsualItems.variantId
            )
          )
          .innerJoin(
            schema.supplierProducts,
            eq(
              schema.supplierProducts.id,
              schema.supplierProductVariants.supplierProductId
            )
          )
          .where(
            and(
              eq(schema.supplierUsualItems.artistId, ctx.user.id),
              eq(schema.supplierUsualItems.supplierId, input.supplierId),
              // an option since moved to another supplier's catalogue is not part of this order
              eq(schema.supplierProducts.supplierId, input.supplierId)
            )
          )
          .orderBy(asc(schema.supplierUsualItems.id)),
        db.query.suppliers.findFirst({
          where: eq(schema.suppliers.id, input.supplierId),
        }),
      ]);
      const selling = !!supplier && supplier.isActive !== 0;
      return {
        items: rows.map(row => ({
          variantId: row.variantId,
          productId: row.productId,
          title: row.title,
          variantTitle: row.variantTitle,
          priceCents: row.priceCents,
          quantity: row.quantity,
          available: selling && row.inventoryCount > 0,
          stockExact: row.stockExact === 1,
          // the exact count when stockExact, else 1 or 0 for available or not
          inventoryCount: row.inventoryCount,
        })),
        coverHours: header[0]?.coverHours ?? null,
      };
    }),

  /**
   * "Make this my usual": replaces the artist's whole usual order with one supplier. Only options from
   * that supplier's own catalogue are taken, and only while it sells. coverHours left out keeps the
   * saved figure; null clears it. Nothing is ordered or charged here.
   */
  setUsualOrder: artistProcedure
    .input(
      z.object({
        supplierId: z.number().int().positive(),
        items: z
          .array(
            z.object({
              variantId: z.number().int().positive(),
              quantity: z.number().int().min(1).max(10000),
            })
          )
          .max(100)
          .refine(
            items =>
              new Set(items.map(item => item.variantId)).size === items.length,
            "Combine duplicate variants into one line."
          ),
        coverHours: z.number().int().min(1).max(2000).nullable().optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(tx => saveUsualOrder(tx, ctx.user.id, input))
    ),
  /**
   * Get shipping rates for a supplier, filtered by artist's country.
   */
  getShippingRates: protectedProcedure
    .input(
      z.object({
        supplierId: z.number(),
        // The tray's subtotal in the supplier's currency; filters `eligible`.
        subtotalCents: z.number().int().min(0).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      // Get artist's country
      const settings = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, ctx.user.id),
      });
      const artistCountry = settings?.businessCountry || "AU";

      // Get shipping zones for this supplier
      const zones = await db.query.supplierShippingZones.findMany({
        where: eq(schema.supplierShippingZones.supplierId, input.supplierId),
        with: { rates: true },
      });

      const facts = asCheckoutRefusal(() =>
        supplierShippingFacts(zones, artistCountry, input.subtotalCents)
      );
      const shown = (rate: (typeof facts.rates)[number]) => ({
        name: rate.name,
        priceCents: rate.priceCents,
        currency: rate.currency || "AUD",
        minOrderSubtotalCents: rate.minOrderSubtotalCents ?? null,
        maxOrderSubtotalCents: rate.maxOrderSubtotalCents ?? null,
      });

      return {
        rates: facts.rates.map(shown),
        // No zones means the supplier charges nothing for delivery.
        hasZones: facts.hasZones,
        // False only when zones exist and none reaches the artist's country.
        shipsToCountry: facts.hasZones ? facts.shipsToCountry : true,
        // The rates that fit the given subtotal, cheapest first (the one checkout picks when none is named).
        eligible: facts.eligible
          .map(shown)
          .sort((a, b) => a.priceCents - b.priceCents),
        artistCountry,
        artistCurrency: currencyForCountry(artistCountry),
      };
    }),

  /**
   * Create a checkout session for a supplier order.
   */
  createSupplierCheckout: protectedProcedure
    .input(
      z.object({
        supplierId: z.number(),
        items: z
          .array(
            z.object({
              productId: z.number().int().positive(),
              variantId: z.number().int().positive(),
              quantity: z.number().int().min(1).max(10000),
            })
          )
          .min(1)
          .max(100)
          .refine(
            items =>
              new Set(items.map(item => item.variantId)).size === items.length,
            "Combine duplicate variants into one order line."
          ),
        shippingRateName: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      // 1. Get supplier info
      const supplier = await db.query.suppliers.findFirst({
        where: eq(schema.suppliers.id, input.supplierId),
      });
      if (!supplier || supplier.isActive === 0)
        throw new TRPCError({ code: "NOT_FOUND", message: SUPPLIER_GONE });

      if (supplier.merchantId) {
        const merchant = await db.query.merchants.findFirst({ where: eq(schema.merchants.id, supplier.merchantId) });
        if (merchant?.status !== "active") throw new TRPCError({ code: "NOT_FOUND", message: SUPPLIER_GONE });
      }

      const supplierCurrency = supplier.currency || "AUD";

      // 2. Get artist info
      const [artistSettings, artistUser] = await Promise.all([
        db.query.artistSettings.findFirst({
          where: eq(schema.artistSettings.userId, ctx.user.id),
        }),
        db.query.users.findFirst({
          where: eq(schema.users.id, ctx.user.id),
        }),
      ]);

      if (!artistSettings || !artistUser) throw new Error("Artist not found");

      const artistCountry = artistSettings.businessCountry || "AU";
      const artistCurrency = currencyForCountry(artistCountry);

      // 3. Validate all items and calculate subtotal (in supplier currency)
      const variantIds = input.items.map(i => i.variantId);
      const variants = await db.query.supplierProductVariants.findMany({
        where: inArray(schema.supplierProductVariants.id, variantIds),
        with: { product: true },
      });

      if (variants.length !== input.items.length) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "One or more items are no longer in this catalogue. Refresh your order.",
        });
      }

      let subtotalSupplierCents = 0;
      const enrichedItems: {
        supplierProductId: number;
        variantId: number;
        productTitle: string;
        variantTitle: string;
        quantity: number;
        priceCents: number;
        shopifyVariantId: string | null;
      }[] = [];

      for (const item of input.items) {
        const variant = variants.find(v => v.id === item.variantId);
        if (!variant)
          throw new TRPCError({
            code: "CONFLICT",
            message: "One or more items are no longer in this catalogue. Refresh your order.",
          });

        // One check for supplier, quantity, stock (exact or availability only) and price.
        asCheckoutRefusal(() =>
          validateSupplierItem(
            input.supplierId,
            item.productId,
            item.quantity,
            variant
          )
        );

        const lineTotalCents = variant.priceCents * item.quantity;
        subtotalSupplierCents += lineTotalCents;

        enrichedItems.push({
          supplierProductId: variant.product.id,
          variantId: variant.id,
          productTitle: variant.product.title,
          variantTitle: variant.title,
          quantity: item.quantity,
          priceCents: variant.priceCents,
          shopifyVariantId: variant.shopifyVariantId,
        });
      }

      // 4. Currency conversion: supplier → artist
      const exchangeRate = await getExchangeRate(
        supplierCurrency,
        artistCurrency
      );
      const subtotalArtistCents = Math.round(
        subtotalSupplierCents * exchangeRate
      );

      // 5. Calculate platform fee on the artist-currency subtotal
      const tier = await effectivePaymentTier(artistSettings);
      const fees = calculateTransactionFees(subtotalArtistCents, tier);

      // 6. Resolve shipping (in supplier currency → convert)
      const zones = await db.query.supplierShippingZones.findMany({
        where: eq(schema.supplierShippingZones.supplierId, input.supplierId),
        with: { rates: true },
      });
      const shipping = asCheckoutRefusal(() =>
        resolveSupplierShipping(
          zones,
          artistCountry,
          supplierCurrency,
          subtotalSupplierCents,
          input.shippingRateName,
          supplier.name
        )
      );
      const shippingSupplierCents = shipping.cents;

      const shippingArtistCents = Math.round(
        shippingSupplierCents * exchangeRate
      );

      // 7. Total in artist currency
      const totalCents =
        subtotalArtistCents + fees.platformFeeCents + shippingArtistCents;

      // 8. Get or create Stripe customer
      const stripeCustomerId = await getOrCreateStripeCustomer(
        ctx.user.id,
        artistUser.email || "",
        artistUser.name || ""
      );

      // 9-11. Under the artist's row lock: retire this artist's open checkout with this
      // supplier, store the order, open its Stripe session and store the session id. A
      // second tap waits here, then retires this one, so only one checkout stays payable. If an
      // old session's state can't be confirmed, retiring refuses and nothing new is created.
      const sessionResult = await withDatabaseTransaction(async tx => {
        await tx
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.id, ctx.user.id))
          .for("update");
        await retireOpenSupplierCheckouts(tx, ctx.user.id, input.supplierId);

        const [orderResult] = await tx.insert(schema.supplierOrders).values({
          artistId: ctx.user.id,
          supplierId: input.supplierId,
          subtotalCents: subtotalArtistCents,
          platformFeeCents: fees.platformFeeCents,
          shippingCents: shippingArtistCents,
          totalCents,
          currency: artistCurrency,
          status: "pending",
        });
        const orderId = orderResult.insertId;

        // Order items keep prices in the artist's currency for display.
        for (const item of enrichedItems) {
          const convertedPrice = Math.round(item.priceCents * exchangeRate);
          await tx.insert(schema.supplierOrderItems).values({
            orderId,
            supplierProductId: item.supplierProductId,
            variantId: item.variantId,
            productTitle: item.productTitle,
            variantTitle: item.variantTitle,
            quantity: item.quantity,
            priceCents: convertedPrice,
            shopifyVariantId: item.shopifyVariantId,
          });
        }

        const created = await createSupplierCheckoutSession({
          orderId,
          items: enrichedItems.map(item => ({
            productTitle: item.productTitle,
            variantTitle: item.variantTitle,
            priceCents: Math.round(item.priceCents * exchangeRate),
            quantity: item.quantity,
          })),
          supplierName: supplier.name,
          subtotalCents: subtotalArtistCents,
          platformFeeCents: fees.platformFeeCents,
          shippingCents: shippingArtistCents,
          shippingRateName: shipping.rateName,
          totalCents,
          currency: artistCurrency,
          stripeCustomerId,
          artistEmail: artistUser.email || "",
        });
        try {
          if (!created.clientSecret)
            throw new Error("Failed to create checkout session");
          await tx
            .update(schema.supplierOrders)
            .set({ stripeCheckoutSessionId: created.sessionId })
            .where(eq(schema.supplierOrders.id, orderId));
        } catch (error) {
          // The order rolls back, so its session must not stay payable.
          await stripe.checkout.sessions
            .expire(created.sessionId)
            .catch(expireError =>
              console.error(
                `[SupplierOrders] Could not expire unstored session ${created.sessionId}`,
                expireError
              )
            );
          throw error;
        }
        return { ...created, orderId };
      });

      return {
        clientSecret: sessionResult.clientSecret as string,
        orderId: sessionResult.orderId,
        subtotalCents: subtotalArtistCents,
        platformFeeCents: fees.platformFeeCents,
        shippingCents: shippingArtistCents,
        shippingRateName: shipping.rateName,
        totalCents,
        currency: artistCurrency,
        exchangeRate,
        supplierCurrency,
      };
    }),

  // Payment and fulfilment writes belong to the signed webhook transaction.
  getSupplierOrderStatus: protectedProcedure
    .input(z.object({ orderId: z.number().int().positive() }))
    .query(({ ctx, input }) =>
      readSupplierOrderStatus(ctx.user.id, input.orderId)
    ),
  confirmSupplierOrder: protectedProcedure
    .input(
      z.object({
        orderId: z.number().int().positive(),
        stripeSessionId: z.string().optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      readSupplierOrderStatus(ctx.user.id, input.orderId)
    ),

  /**
   * "Email this order to <supplier>": queues the supplier email for the artist's own paid order, once.
   * For suppliers without their own store; refused calmly when there is nothing to send.
   */
  sendOrderToSupplier: artistProcedure
    .input(z.object({ orderId: z.number().int().positive() }))
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(tx =>
        sendOrderToSupplier(tx, ctx.user.id, input.orderId)
      )
    ),

  /** "Arrived": the artist's own paid order reached them. Marking it again changes nothing. */
  markSupplierOrderDelivered: artistProcedure
    .input(z.object({ orderId: z.number().int().positive() }))
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(tx =>
        markSupplierOrderDelivered(tx, ctx.user.id, input.orderId)
      )
    ),

  /**
   * Get the artist's supplier order history.
   */
  getSupplierOrders: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database connection failed");

    const orders = await db.query.supplierOrders.findMany({
      where: eq(schema.supplierOrders.artistId, ctx.user.id),
      with: {
        supplier: true,
        items: true,
      },
      orderBy: [desc(schema.supplierOrders.createdAt)],
    });
    return withSupplierEmailState(db, orders);
  }),
});

async function readSupplierOrderStatus(artistId: string, orderId: number) {
  const db = await getDb();
  if (!db) throw new Error("Database connection failed");
  const order = await db.query.supplierOrders.findFirst({
    where: and(
      eq(schema.supplierOrders.id, orderId),
      eq(schema.supplierOrders.artistId, artistId)
    ),
  });
  if (!order) throw new Error("Order not found");
  return {
    success: order.status === "paid",
    status: order.status,
    shopifyDraftOrderId: order.shopifyDraftOrderId,
    shopifyDraftOrderName: order.shopifyDraftOrderName,
    // lane b9-supplier-fulfilment: where the order is after the hand-off
    fulfilmentStatus: order.fulfilmentStatus ?? null,
    supplierNotifiedAt: order.supplierNotifiedAt ?? null,
    trackingNumber: order.trackingNumber ?? null,
    trackingUrl: order.trackingUrl ?? null,
    trackingCompany: order.trackingCompany ?? null,
    shippedAt: order.shippedAt ?? null,
    estimatedDeliveryAt: order.estimatedDeliveryAt ?? null,
    deliveredAt: order.deliveredAt ?? null,
  };
}

const SUPPLIER_GONE = "This supplier is no longer available for new orders.";

/* lane b10-supplies-usual ------------------------------------------------------------------------ */
export const USUAL_NOT_IN_CATALOGUE =
  "Some of these items aren’t in this supplier’s catalogue any more. Refresh and try again.";

/** How far ahead booked sittings are read for a due date: further than any order is likely to last. */
const SITTINGS_AHEAD_MS = 60 * 86400000;

/** A stored UTC datetime as MySQL compares it: "YYYY-MM-DD HH:MM:SS". */
const sqlUtc = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
/** A stored appointment time (UTC, with or without a zone) as an instant. */
const instantOf = (value: string | Date) => {
  if (value instanceof Date) return value.getTime();
  const text = value.trim();
  return new Date(
    /([zZ]|[+-]\d\d:?\d\d)$/.test(text) ? text : `${text.replace(" ", "T")}Z`
  ).getTime();
};

/**
 * The artist's confirmed and completed sittings from `from` to 60 days ahead, with their length in
 * minutes, for chair-hour due dates. Cancelled, pending and no-show sittings are not read.
 */
export async function loadChairSittings(
  db: any,
  artistId: string,
  from: Date,
  now: Date
): Promise<ReorderSitting[]> {
  const rows: { startTime: string; endTime: string; status: string }[] =
    await db
      .select({
        startTime: schema.appointments.startTime,
        endTime: schema.appointments.endTime,
        status: schema.appointments.status,
      })
      .from(schema.appointments)
      .where(
        and(
          eq(schema.appointments.artistId, artistId),
          inArray(schema.appointments.status, ["confirmed", "completed"]),
          gte(schema.appointments.startTime, sqlUtc(from)),
          lt(
            schema.appointments.startTime,
            sqlUtc(new Date(now.getTime() + SITTINGS_AHEAD_MS))
          )
        )
      );
  return rows.flatMap(row => {
    const start = instantOf(row.startTime);
    const minutes = (instantOf(row.endTime) - start) / 60000;
    return Number.isFinite(start) && minutes > 0
      ? [{ start, minutes, status: row.status }]
      : [];
  });
}

/**
 * Replaces the artist's usual order with one supplier, inside the caller's transaction. The header row
 * is written first, so a second save for the same artist and supplier waits on its lock and the two
 * replacements never interleave. Refuses (before writing) a supplier that stopped selling, and any
 * option that is not in that supplier's own catalogue, checked with a join.
 */
export async function saveUsualOrder(
  tx: any,
  artistId: string,
  input: {
    supplierId: number;
    items: { variantId: number; quantity: number }[];
    coverHours?: number | null;
  }
) {
  const [supplier]: { id: number; isActive: number }[] = await tx
    .select({ id: schema.suppliers.id, isActive: schema.suppliers.isActive })
    .from(schema.suppliers)
    .where(eq(schema.suppliers.id, input.supplierId));
  if (!supplier || supplier.isActive === 0)
    throw new TRPCError({ code: "NOT_FOUND", message: SUPPLIER_GONE });

  const ids = input.items.map(item => item.variantId);
  if (ids.length) {
    const owned: { id: number }[] = await tx
      .select({ id: schema.supplierProductVariants.id })
      .from(schema.supplierProductVariants)
      .innerJoin(
        schema.supplierProducts,
        eq(
          schema.supplierProducts.id,
          schema.supplierProductVariants.supplierProductId
        )
      )
      .where(
        and(
          inArray(schema.supplierProductVariants.id, ids),
          eq(schema.supplierProducts.supplierId, input.supplierId)
        )
      );
    const found = new Set(owned.map(row => row.id));
    if (ids.some(id => !found.has(id)))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: USUAL_NOT_IN_CATALOGUE,
      });
  }

  const updatedAt = new Date();
  await tx
    .insert(schema.supplierUsualOrders)
    .values({
      artistId,
      supplierId: input.supplierId,
      coverHours: input.coverHours ?? null,
      updatedAt,
    })
    .onDuplicateKeyUpdate({
      set:
        input.coverHours === undefined
          ? { updatedAt }
          : { coverHours: input.coverHours, updatedAt },
    });
  await tx
    .delete(schema.supplierUsualItems)
    .where(
      and(
        eq(schema.supplierUsualItems.artistId, artistId),
        eq(schema.supplierUsualItems.supplierId, input.supplierId)
      )
    );
  if (input.items.length)
    await tx.insert(schema.supplierUsualItems).values(
      input.items.map(item => ({
        artistId,
        supplierId: input.supplierId,
        variantId: item.variantId,
        quantity: item.quantity,
      }))
    );
  return { saved: input.items.length };
}

/** Runs a catalogue or delivery check and turns its refusal into a calm TRPCError. */
function asCheckoutRefusal<T>(check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (error instanceof SupplierCheckoutError)
      throw new TRPCError({
        code: error.trpcCode,
        message: error.message,
        cause: error,
      });
    throw error;
  }
}

/**
 * A Stripe session lives at most 24 hours, so a pending order older than this cannot have one
 * still open. Older ones are left to server/scripts/close-abandoned-supplier-checkouts.ts.
 */
const RETIRE_WINDOW_MS = 25 * 60 * 60 * 1000;

export const CHECKOUT_STILL_CLOSING =
  "Your last checkout with this supplier is still closing. Try again in a moment.";

/**
 * Closes the artist's unpaid checkouts with one supplier before a new one opens, so only one
 * stays payable. Call inside a transaction that holds the artist's users row FOR UPDATE; that
 * lock serialises this artist's checkouts, so the candidates are read without a lock.
 * Each candidate is then locked on its own primary key just before it is closed, skipping a row
 * another transaction holds: that is a webhook settling it (paid or expired), which is what the
 * 'complete' outcome leaves alone anyway, and waiting on it would invert the webhook's lock order
 * (order row, then the artist's users row through the ledger's foreign key).
 * Under the lock the order is re-checked and its session read from Stripe: an open one is expired
 * and the order marked 'abandoned'; an expired one is marked 'abandoned'; a complete one is left
 * pending for its webhook to record as paid. When Stripe can't say (it can't be read, or refuses
 * to expire), the old session may still be payable, so this throws a calm CONFLICT and the
 * caller's transaction rolls back before a second payable checkout is created.
 * Returns the ids marked abandoned.
 */
export async function retireOpenSupplierCheckouts(
  tx: any,
  artistId: string,
  supplierId: number,
  now: Date = new Date()
): Promise<number[]> {
  const candidates: { id: number }[] = await tx
    .select({ id: schema.supplierOrders.id })
    .from(schema.supplierOrders)
    .where(
      and(
        eq(schema.supplierOrders.artistId, artistId),
        eq(schema.supplierOrders.supplierId, supplierId),
        eq(schema.supplierOrders.status, "pending"),
        gte(
          schema.supplierOrders.createdAt,
          new Date(now.getTime() - RETIRE_WINDOW_MS)
        )
      )
    );
  const retired: number[] = [];
  let unchecked = false;
  for (const candidate of candidates) {
    const [order]: {
      id: number;
      status: string | null;
      stripeCheckoutSessionId: string | null;
    }[] = await tx
      .select({
        id: schema.supplierOrders.id,
        status: schema.supplierOrders.status,
        stripeCheckoutSessionId: schema.supplierOrders.stripeCheckoutSessionId,
      })
      .from(schema.supplierOrders)
      .where(eq(schema.supplierOrders.id, candidate.id))
      .for("update", { skipLocked: true });
    // Held by a webhook right now, or paid or closed since the list was read.
    if (!order || order.status !== "pending") continue;
    const outcome = await closeUnpaidSupplierCheckout(tx, order);
    if (outcome === "abandoned") retired.push(order.id);
    else if (outcome === "unchecked") unchecked = true;
  }
  if (unchecked)
    throw new TRPCError({ code: "CONFLICT", message: CHECKOUT_STILL_CLOSING });
  return retired;
}

export type UnpaidCheckoutOutcome =
  | "abandoned"
  | "complete"
  | "unchecked";

/**
 * Closes one pending supplier order's checkout, after reading its session from Stripe. Call with
 * the order row locked FOR UPDATE inside a transaction, after re-checking it is still pending.
 * - open: the session is expired, then the order marked 'abandoned';
 * - expired, or no session at all: the order is marked 'abandoned' (nothing could be charged);
 * - complete or paid: left pending for the paid webhook, which records the payment ("complete");
 * - Stripe can't be read, or refuses to expire (it completed a moment ago, a payment is in
 *   progress, or Stripe is briefly unavailable): left as it is ("unchecked"), never guessed.
 * The write is guarded on 'pending' and the same session id, so a recorded payment always wins.
 */
export async function closeUnpaidSupplierCheckout(
  tx: any,
  order: { id: number; stripeCheckoutSessionId: string | null }
): Promise<UnpaidCheckoutOutcome> {
  const sessionId = order.stripeCheckoutSessionId;
  if (sessionId) {
    let session;
    try {
      session = await stripe.checkout.sessions.retrieve(sessionId);
    } catch (error) {
      console.error(
        `[SupplierOrders] Could not check session for order ${order.id}`,
        error
      );
      return "unchecked";
    }
    if (session.status === "complete" || session.payment_status === "paid")
      return "complete";
    if (session.status === "open") {
      try {
        await stripe.checkout.sessions.expire(sessionId);
      } catch (error) {
        // Completed a moment ago, a payment in progress, or Stripe briefly unavailable.
        console.error(
          `[SupplierOrders] Could not expire session for order ${order.id}`,
          error
        );
        return "unchecked";
      }
    }
  }
  await tx
    .update(schema.supplierOrders)
    .set({ status: "abandoned", updatedAt: new Date() })
    .where(
      and(
        eq(schema.supplierOrders.id, order.id),
        eq(schema.supplierOrders.status, "pending"),
        sessionId
          ? eq(schema.supplierOrders.stripeCheckoutSessionId, sessionId)
          : isNull(schema.supplierOrders.stripeCheckoutSessionId)
      )
    );
  return "abandoned";
}
