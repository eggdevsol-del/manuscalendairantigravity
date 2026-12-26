import { artistCanAcceptPayments } from "../services/artistPaymentReadiness";
import { effectivePaymentTier } from "../services/paymentEntitlements";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { router, publicProcedure, protectedProcedure } from "../_core/trpc";
import { getDb } from "../db";
import { withDatabaseTransaction } from "../services/core";
import { findArtistBySlug } from "../services/publicSlug";
import {
  changeOrderInventory,
  releaseExpiredStoreOrder,
} from "../services/storeInventory";
import { eq, asc, desc, and, inArray } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { calculateTransactionFees, resolvePaymentTier } from "../domain/fees";
import { createStorefrontCheckoutSession, stripe } from "../services/stripe";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { trackingLink } from "../../shared/carriers";
import { assertCanGoLive, stockToSave } from "../services/productRules";
import { assertImportsReady } from "../services/catalogueEdits";
import { storeSellerOf } from "../services/storeOrderAlerts";
import {
  dispatchStoreOrder,
  paidOrders,
  previewStoreRefund,
  refundStoreOrder,
  wasRefunded,
} from "../services/storeOrders";

/**
 * The zone each event's date is said in: its artist's saved one. The date itself is an instant, so this
 * only says which clock to read it on.
 */
async function eventZones(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  events: ({ artistId?: string | null } | null | undefined)[]
) {
  const ids = [
    ...new Set(events.map(e => e?.artistId).filter((id): id is string => !!id)),
  ];
  const rows = ids.length
    ? await db.query.artistSettings.findMany({
        where: inArray(schema.artistSettings.userId, ids),
        columns: { userId: true, timeZone: true },
      })
    : [];
  return (artistId?: string | null) =>
    getBusinessTimezone(rows.find(r => r.userId === artistId)?.timeZone);
}

export const storefrontRouter = router({
  /**
   * Fetch all active products for the logged-in artist
   */
  getProducts: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database connection failed");

    return db.query.products.findMany({
      where: and(
        eq(schema.products.artistId, ctx.user.id),
        eq(
          schema.products.ownerType,
          ctx.user.role === "merchant" ? "merchant" : "artist"
        )
      ),
      with: { variants: true },
      orderBy: [desc(schema.products.createdAt)],
    });
  }),

  /**
   * Fetch all active seminars for the logged-in artist
   */
  getSeminars: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database connection failed");

    const seminars = await db.query.seminars.findMany({
      where: and(
        eq(schema.seminars.artistId, ctx.user.id),
        eq(schema.seminars.isActive, 1)
      ),
      orderBy: [desc(schema.seminars.createdAt)],
    });
    const zoneOf = await eventZones(db, seminars);
    return seminars.map(s => ({ ...s, timeZone: zoneOf(s.artistId) }));
  }),

  /**
   * Add a product by hand. A supplier's starts hidden, so nothing goes live until they publish it.
   */
  createProduct: protectedProcedure
    .input(
      z.object({
        title: z.string().min(1, "Title is required"),
        description: z.string(),
        priceCents: z.number().int().positive(),
        shippingCents: z.number().int().min(0).optional(),
        inventoryCount: z.number().int().min(0),
        fulfillmentType: z.enum(["pickup", "delivery", "both", "digital"]),
        imageUrl: z.string().url().optional(),
        isActive: z.boolean().optional(),
        /** Options, each with its own price and stock; the product's own are then worked out from them. */
        variants: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(255),
              priceCents: z.number().int().positive(),
              inventoryCount: z.number().int().min(0).max(1000000),
              sku: z.string().trim().max(100).optional(),
            })
          )
          .max(250)
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!["artist", "admin", "merchant"].includes(ctx.user.role))
        throw new TRPCError({ code: "FORBIDDEN" });
      const supplier = ctx.user.role === "merchant";
      const options = input.variants ?? [];
      return withDatabaseTransaction(async db => {
        const [result] = await db.insert(schema.products).values({
          artistId: ctx.user.id,
          ownerType: supplier ? "merchant" : "artist",
          title: input.title,
          description: input.description,
          priceCents: options.length
            ? Math.min(...options.map(o => o.priceCents))
            : input.priceCents,
          hasVariants: options.length ? 1 : 0,
          shippingCents: input.shippingCents || 0,
          inventoryCount: options.length
            ? options.reduce((sum, o) => sum + o.inventoryCount, 0)
            : input.inventoryCount,
          fulfillmentType: input.fulfillmentType,
          imageUrl: input.imageUrl,
          // a supplier looks it over and publishes it themselves, as with imported products
          isActive: supplier || input.isActive === false ? 0 : 1,
        });
        if (options.length)
          await db.insert(schema.productVariants).values(
            options.map((option, index) => ({
              productId: result.insertId,
              name: option.name,
              priceCents: option.priceCents,
              inventoryCount: option.inventoryCount,
              sku: option.sku || null,
              sortOrder: index,
            }))
          );
        return { success: true, id: result.insertId };
      });
    }),

  /** One change to many of the seller's own products. All of them change, or none do. */
  bulkUpdateProducts: protectedProcedure
    .input(
      z.object({
        ids: z.array(z.number().int().positive()).min(1).max(500),
        publish: z.boolean().optional(),
        /** For each option, on products sold in options. */
        inventoryCount: z.number().int().min(0).max(1000000).optional(),
        fulfillmentType: z
          .enum(["pickup", "delivery", "both", "digital"])
          .optional(),
        /** Delivery price per item. */
        shippingCents: z.number().int().min(0).max(10000000).optional(),
        /** Hidden products with no delivery price may go live with free delivery. */
        confirmFreeDelivery: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        const ids = [...new Set(input.ids)].sort((a, b) => a - b);
        const { products, productVariants, stockAdjustments } = schema;
        const found = await db
          .select()
          .from(products)
          .where(
            and(inArray(products.id, ids), eq(products.artistId, ctx.user.id))
          )
          .orderBy(asc(products.id))
          .for("update");
        if (found.length !== ids.length)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Some of these products are gone. Reload and try again.",
          });
        const options = await db
          .select()
          .from(productVariants)
          .where(inArray(productVariants.productId, ids))
          .orderBy(asc(productVariants.id))
          .for("update");
        if (input.publish) {
          await assertImportsReady(
            db,
            ctx.user.id,
            found.filter(p => p.ownerType === "merchant" && !p.isActive),
            () => !!input.inventoryCount
          );
          for (const product of found) {
            if (product.isActive) continue;
            const own = options.filter(o => o.productId === product.id);
            assertCanGoLive(
              {
                ownerType: product.ownerType,
                fulfillmentType:
                  input.fulfillmentType ?? product.fulfillmentType,
                shippingCents: input.shippingCents ?? product.shippingCents,
                pricesCents: own.length
                  ? own.map(o => o.priceCents)
                  : [product.priceCents],
              },
              input.confirmFreeDelivery
            );
          }
        }
        const change = {
          ...(input.publish !== undefined
            ? { isActive: input.publish ? 1 : 0 }
            : {}),
          ...(input.fulfillmentType
            ? { fulfillmentType: input.fulfillmentType }
            : {}),
          ...(input.shippingCents !== undefined
            ? { shippingCents: input.shippingCents }
            : {}),
        };
        if (Object.keys(change).length)
          await db
            .update(products)
            .set({ ...change, updatedAt: new Date() })
            .where(inArray(products.id, ids));
        const stock = input.inventoryCount;
        if (stock !== undefined) {
          const plain = found.filter(
            p => !options.some(o => o.productId === p.id)
          );
          if (options.length)
            await db
              .update(productVariants)
              .set({ inventoryCount: stock })
              .where(inArray(productVariants.productId, ids));
          // products with the same number of options share a total, so they are saved together
          const totals = new Map<number, number[]>();
          for (const product of found) {
            const own = options.filter(o => o.productId === product.id).length;
            const total = stock * (own || 1);
            totals.set(total, [...(totals.get(total) ?? []), product.id]);
          }
          for (const [total, same] of totals)
            await db
              .update(products)
              .set({ inventoryCount: total, updatedAt: new Date() })
              .where(inArray(products.id, same));
          const moved = [
            ...options.map(o => ({
              productId: o.productId,
              variantId: o.id as number | null,
              adjustment: stock - o.inventoryCount,
            })),
            ...plain.map(p => ({
              productId: p.id,
              variantId: null,
              adjustment: stock - p.inventoryCount,
            })),
          ].filter(row => row.adjustment !== 0);
          for (let i = 0; i < moved.length; i += 500)
            await db.insert(stockAdjustments).values(
              moved.slice(i, i + 500).map(row => ({
                ...row,
                reason: "Bulk catalogue edit",
                referenceType: "manual" as const,
                adjustedBy: ctx.user.id,
              }))
            );
        }
        return { success: true, updated: ids.length };
      })
    ),

  /**
   * Update an existing product
   */
  updateProduct: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        title: z.string().min(1, "Title is required"),
        description: z.string(),
        priceCents: z.number().int().positive(),
        shippingCents: z.number().int().min(0).optional(),
        inventoryCount: z.number().int().min(0),
        fulfillmentType: z.enum(["pickup", "delivery", "both", "digital"]),
        imageUrl: z.string().url().nullable().optional(),
        isActive: z.boolean().optional(),
        variants: z
          .array(
            z.object({
              id: z.number().int().positive(),
              priceCents: z.number().int().positive(),
              inventoryCount: z.number().int().min(0).max(1000000),
              expectedStock: z.number().int().optional(),
            })
          )
          .max(250)
          .optional(),
        /** The count the page had loaded. See stockToSave. */
        expectedStock: z.number().int().optional(),
        /** A supplier's hidden product with no delivery price may go live with free delivery. */
        confirmFreeDelivery: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        if (!db) throw new Error("Database connection failed");

        // Verify ownership
        const existingProduct = await db.query.products.findFirst({
          where: eq(schema.products.id, input.id),
        });

        if (!existingProduct || existingProduct.artistId !== ctx.user.id) {
          throw new Error("Product not found or unauthorized");
        }

        const [locked] = await db
          .select()
          .from(schema.products)
          .where(eq(schema.products.id, input.id))
          .for("update");
        const current = locked ?? existingProduct;
        const existing = await db
          .select()
          .from(schema.productVariants)
          .where(eq(schema.productVariants.productId, input.id))
          .for("update");
        // every option as it will be: those left out of the edit stay as they are
        const options = existing.map(old => {
          const edit = input.variants?.find(v => v.id === old.id);
          return edit
            ? {
                priceCents: edit.priceCents,
                inventoryCount: stockToSave(
                  old.inventoryCount,
                  edit.inventoryCount,
                  edit.expectedStock
                ),
              }
            : old;
        });
        const priceCents = input.variants?.length
          ? Math.min(...options.map(o => o.priceCents))
          : input.priceCents;
        if (input.isActive && !current.isActive) {
          if (current.ownerType === "merchant")
            await assertImportsReady(db, ctx.user.id, [current], () =>
              // the form shows every option's count, so one with stock means they were looked at
              options.length
                ? options.some(o => o.inventoryCount > 0)
                : input.inventoryCount > 0
            );
          assertCanGoLive(
            {
              ownerType: current.ownerType,
              fulfillmentType: input.fulfillmentType,
              shippingCents: input.shippingCents || 0,
              pricesCents: options.length
                ? options.map(o => o.priceCents)
                : [priceCents],
            },
            input.confirmFreeDelivery
          );
        }
        if (input.variants?.length) {
          if (
            new Set(input.variants.map(v => v.id)).size !==
              input.variants.length ||
            input.variants.some(v => !existing.some(old => old.id === v.id))
          )
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Product options changed. Reload and try again.",
            });
          for (const variant of input.variants) {
            const at = existing.findIndex(v => v.id === variant.id);
            const old = existing[at];
            const { inventoryCount } = options[at];
            await db
              .update(schema.productVariants)
              .set({ priceCents: variant.priceCents, inventoryCount })
              .where(eq(schema.productVariants.id, variant.id));
            if (old.inventoryCount !== inventoryCount)
              await db.insert(schema.stockAdjustments).values({
                productId: input.id,
                variantId: variant.id,
                adjustment: inventoryCount - old.inventoryCount,
                reason: "Manual catalogue edit",
                referenceType: "manual",
                adjustedBy: ctx.user.id,
              });
          }
        }
        await db
          .update(schema.products)
          .set({
            title: input.title,
            description: input.description,
            priceCents,
            shippingCents: input.shippingCents || 0,
            inventoryCount: input.variants?.length
              ? options.reduce((sum, o) => sum + o.inventoryCount, 0)
              : stockToSave(
                  current.inventoryCount,
                  input.inventoryCount,
                  input.expectedStock
                ),
            fulfillmentType: input.fulfillmentType,
            ...(input.imageUrl !== undefined
              ? { imageUrl: input.imageUrl }
              : {}),
            ...(input.isActive !== undefined
              ? { isActive: input.isActive ? 1 : 0 }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(schema.products.id, input.id));

        return { success: true };
      })
    ),

  updateVariant: protectedProcedure
    .input(
      z.object({
        productId: z.number().int().positive(),
        variantId: z.number().int().positive(),
        priceCents: z.number().int().positive(),
        inventoryCount: z.number().int().min(0).max(1000000),
        /** The count the page had loaded. See stockToSave. */
        expectedStock: z.number().int().optional(),
      })
    )
    .mutation(async ({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        const [product] = await db
          .select()
          .from(schema.products)
          .where(
            and(
              eq(schema.products.id, input.productId),
              eq(schema.products.artistId, ctx.user.id)
            )
          )
          .for("update");
        if (!product) throw new TRPCError({ code: "NOT_FOUND" });
        const [variant] = await db
          .select()
          .from(schema.productVariants)
          .where(
            and(
              eq(schema.productVariants.id, input.variantId),
              eq(schema.productVariants.productId, input.productId)
            )
          )
          .for("update");
        if (!variant) throw new TRPCError({ code: "NOT_FOUND" });
        const inventoryCount = stockToSave(
          variant.inventoryCount,
          input.inventoryCount,
          input.expectedStock
        );
        await db
          .update(schema.productVariants)
          .set({
            priceCents: input.priceCents,
            inventoryCount,
          })
          .where(eq(schema.productVariants.id, variant.id));
        await db.insert(schema.stockAdjustments).values({
          productId: product.id,
          variantId: variant.id,
          adjustment: inventoryCount - variant.inventoryCount,
          reason: "Manual variant inventory edit",
          referenceType: "manual",
          adjustedBy: ctx.user.id,
        });
        return { success: true };
      })
    ),

  /**
   * Public endpoint to fetch an artist's storefront (products + seminars)
   * Used by PublicStorefront.tsx
   */
  getArtistStorefront: publicProcedure
    .input(z.object({ slug: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;

      const merchantMatch = /^supplier-(\d+)$/.exec(input.slug);
      if (merchantMatch) {
        const merchant = await db.query.merchants.findFirst({
          where: eq(schema.merchants.id, Number(merchantMatch[1])),
        });
        if (!merchant || merchant.status !== "active") return null;
        const hidden = await db.query.suppliers.findFirst({
          where: and(
            eq(schema.suppliers.merchantId, merchant.id),
            eq(schema.suppliers.isActive, 0)
          ),
        });
        if (hidden) return null;
        const products = await db.query.products.findMany({
          where: and(
            eq(schema.products.artistId, merchant.userId),
            eq(schema.products.ownerType, "merchant"),
            eq(schema.products.isActive, 1)
          ),
          with: { variants: true },
        });
        return {
          artistId: merchant.userId,
          artistName: merchant.businessName,
          products,
          seminars: [],
          currency: merchant.country === "NZ" ? "NZD" : "AUD",
        };
      }
      // 1. Find artist by slug; a link name the artist moved away from still reaches them
      const settings = (await findArtistBySlug(db as any, input.slug))
        ?.settings;

      if (!settings) return null;

      const artistId = settings.userId;

      // 2. Fetch products and seminars
      const products = await db.query.products.findMany({
        where: and(
          eq(schema.products.artistId, artistId),
          eq(schema.products.ownerType, "artist"),
          eq(schema.products.isActive, 1)
        ),
        with: { variants: true },
      });

      const seminars = await db.query.seminars.findMany({
        where: and(
          eq(schema.seminars.artistId, artistId),
          eq(schema.seminars.isActive, 1)
        ),
      });

      const artist = await db.query.users.findFirst({
        where: eq(schema.users.id, artistId),
      });

      return {
        artistId,
        artistName:
          settings.businessName ||
          settings.displayName ||
          artist?.name ||
          "Artist",
        products,
        seminars: seminars.map(event => ({
          ...event,
          locationUrl: event.type === "virtual" ? null : event.locationUrl,
        })),
      };
    }),

  /**
   * Protected endpoint to fetch an artist's storefront by their ID
   * Used by ClientArtistCard.tsx for the embedded shop view
   */
  getStorefrontByArtistId: protectedProcedure
    .input(z.object({ artistId: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;

      // Verify the artist exists
      const settings = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, input.artistId),
      });

      if (!settings) return null;

      // Fetch active products
      const products = await db.query.products.findMany({
        where: and(
          eq(schema.products.artistId, input.artistId),
          eq(schema.products.ownerType, "artist"),
          eq(schema.products.isActive, 1)
        ),
        with: { variants: true },
      });

      // Fetch active seminars
      const seminars = await db.query.seminars.findMany({
        where: and(
          eq(schema.seminars.artistId, input.artistId),
          eq(schema.seminars.isActive, 1)
        ),
      });

      const artist = await db.query.users.findFirst({
        where: eq(schema.users.id, input.artistId),
      });

      return {
        artistId: input.artistId,
        artistName:
          settings.businessName ||
          settings.displayName ||
          artist?.name ||
          "Artist",
        artistSlug: settings.publicSlug || "",
        products,
        seminars: seminars.map(event => ({
          ...event,
          locationUrl: event.type === "virtual" ? null : event.locationUrl,
        })),
      };
    }),

  /**
   * Create a Stripe checkout session for a product
   */
  createStorefrontCheckout: publicProcedure
    .input(
      z.object({
        items: z
          .array(
            z.object({
              productId: z.number().int().positive(),
              variantId: z.number().int().positive().optional(),
              quantity: z.number().int().min(1).max(100),
            })
          )
          .min(1)
          .max(100),
        fulfillmentMethod: z.enum(["pickup", "delivery", "digital"]),
      })
    )
    .mutation(async ({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        const identities = input.items.map(
          item => `${item.productId}:${item.variantId || 0}`
        );
        if (new Set(identities).size !== identities.length)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Combine duplicate cart items before checkout.",
          });
        const productIds = [
          ...new Set(input.items.map(item => item.productId)),
        ];
        const catalogue = await db.query.products.findMany({
          where: (table, { inArray }) => inArray(table.id, productIds),
          with: { variants: true },
        });
        if (catalogue.length !== productIds.length)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "A product is no longer available.",
          });
        const sellerId = catalogue[0].artistId;
        let subtotal = 0,
          shipping = 0;
        const enriched = input.items.map(item => {
          const product = catalogue.find(row => row.id === item.productId)!;
          const variant = item.variantId
            ? product.variants.find(row => row.id === item.variantId)
            : undefined;
          if (product.artistId !== sellerId || !product.isActive)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Choose available products from one store.",
            });
          if (
            (item.variantId && !variant) ||
            (!item.variantId && product.variants.length)
          )
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Choose an available product option.",
            });
          if (
            product.fulfillmentType !== input.fulfillmentMethod &&
            !(
              product.fulfillmentType === "both" &&
              ["pickup", "delivery"].includes(input.fulfillmentMethod)
            )
          )
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Choose a delivery method supported by every item.",
            });
          const price = variant?.priceCents ?? product.priceCents;
          if (price <= 0)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "This product is not available for checkout.",
            });
          subtotal += price * item.quantity;
          if (input.fulfillmentMethod === "delivery")
            shipping += (product.shippingCents || 0) * item.quantity;
          return {
            ...item,
            productName: variant
              ? `${product.title} — ${variant.name}`
              : product.title,
            priceCents: price,
          };
        });
        const seller = await storeSeller(db, sellerId);
        const fees = calculateTransactionFees(subtotal + shipping, seller.tier);
        const [insert] = await db.insert(schema.orders).values({
          artistId: sellerId,
          clientId: ctx.user?.id,
          currency: seller.currency,
          totalAmountCents: subtotal + shipping,
          platformFeeCents: fees.platformFeeCents,
          artistFeeCents: fees.artistFeeCents,
          shippingCostCents: shipping,
          status: "pending",
          fulfillmentMethod: input.fulfillmentMethod,
        });
        const orderId = insert.insertId;
        await db.insert(schema.orderItems).values(
          enriched.map(item => ({
            orderId,
            productId: item.productId,
            variantId: item.variantId,
            productName: item.productName,
            quantity: item.quantity,
            priceAtPurchaseCents: item.priceCents,
          }))
        );
        await changeOrderInventory(db, orderId, -1);
        const session = await createStorefrontCheckoutSession({
          orderId,
          items: enriched,
          artistName: seller.name,
          clientTotalCents: subtotal + shipping + fees.platformFeeCents,
          platformFeeCents: fees.platformFeeCents,
          artistFeeCents: fees.artistFeeCents,
          shippingCostCents: shipping,
          fulfillmentMethod: input.fulfillmentMethod,
          stripeConnectAccountId: seller.accountId,
          slug: seller.slug,
          currency: seller.currency,
          stockReserved: true,
          deliveryCountries: seller.deliveryCountries,
        });
        await db
          .update(schema.orders)
          .set({ stripeCheckoutSessionId: session.sessionId })
          .where(eq(schema.orders.id, orderId));
        return {
          ...session,
          orderId,
          totalCents: fees.clientTotalCents,
          subtotalCents: subtotal,
          shippingCents: shipping,
          platformFeeCents: fees.platformFeeCents,
          currency: seller.currency,
        };
      })
    ),

  cancelStoreCheckout: publicProcedure
    .input(
      z.object({
        orderId: z.number().int().positive(),
        sessionId: z.string().startsWith("cs_").max(255),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const order = await db.query.orders.findFirst({
        where: and(
          eq(schema.orders.id, input.orderId),
          eq(schema.orders.stripeCheckoutSessionId, input.sessionId)
        ),
      });
      if (!order) throw new TRPCError({ code: "NOT_FOUND" });
      if (order.status !== "pending")
        return { cancelled: order.status === "cancelled" };
      let session = await stripe.checkout.sessions.retrieve(input.sessionId);
      if (session.status === "open")
        session = await stripe.checkout.sessions.expire(input.sessionId);
      if (session.status !== "expired") return { cancelled: false };
      if (session.metadata?.stockReserved === "1")
        await withDatabaseTransaction(tx =>
          releaseExpiredStoreOrder(tx, input.orderId, input.sessionId)
        );
      return { cancelled: true };
    }),

  getPurchases: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    const found = await db.query.orders.findMany({
      where: and(
        eq(schema.orders.clientId, ctx.user.id),
        paidOrders()
      ),
      orderBy: desc(schema.orders.createdAt),
      limit: 100,
      with: { items: { with: { product: true, seminar: true } } },
    });
    const zoneOf = await eventZones(
      db,
      found.flatMap(order => order.items.map(item => item.seminar))
    );
    const sellers = new Map<string, string>();
    for (const order of found)
      if (!sellers.has(order.artistId))
        sellers.set(
          order.artistId,
          (await storeSellerOf(db, order.artistId)).name
        );
    return found.map(order => ({
      id: order.id,
      status: order.status,
      refunded: wasRefunded(order),
      sellerName: sellers.get(order.artistId) ?? null,
      shippingCostCents: order.shippingCostCents,
      dispatchedAt: order.dispatchedAt,
      currency: order.currency,
      totalAmountCents: order.totalAmountCents,
      platformFeeCents: order.platformFeeCents,
      fulfillmentMethod: order.fulfillmentMethod,
      trackingNumber: order.trackingNumber,
      carrier: order.carrier,
      createdAt: order.createdAt,
      items: order.items.map(item => ({
        id: item.id,
        name:
          item.productName ||
          item.product?.title ||
          item.seminar?.title ||
          "Item",
        quantity: item.quantity,
        priceCents: item.priceAtPurchaseCents,
        eventAccess:
          ["paid", "fulfilled"].includes(order.status) && item.seminar
            ? {
                title: item.seminar.title,
                date: item.seminar.date,
                timeZone: zoneOf(item.seminar.artistId),
                locationUrl: item.seminar.locationUrl,
                type: item.seminar.type,
              }
            : null,
      })),
    }));
  }),

  getOrderStatus: publicProcedure
    .input(
      z.object({
        orderId: z.number().int().positive(),
        sessionId: z.string().startsWith("cs_").max(255),
      })
    )
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      const order = await db.query.orders.findFirst({
        where: and(
          eq(schema.orders.id, input.orderId),
          eq(schema.orders.stripeCheckoutSessionId, input.sessionId)
        ),
      });
      if (!order)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Order confirmation is not available for this checkout.",
        });
      const paid = ["paid", "fulfilled"].includes(order.status);
      const items = await db.query.orderItems.findMany({
        where: eq(schema.orderItems.orderId, order.id),
        with: { seminar: true },
      });
      const zoneOf = await eventZones(
        db,
        items.map(item => item.seminar)
      );
      return {
        // anyone holding the link reads this: never add the buyer's name, address, email or phone
        refunded: wasRefunded(order),
        sellerName: (await storeSellerOf(db, order.artistId)).name,
        createdAt: order.createdAt,
        fulfillmentMethod: order.fulfillmentMethod,
        shippingCostCents: order.shippingCostCents,
        dispatchedAt: order.dispatchedAt,
        carrier: order.carrier,
        trackingNumber: order.trackingNumber,
        trackingUrl: trackingLink(order.carrier, order.trackingNumber),
        items: items.map(item => ({
          id: item.id,
          name: item.productName || item.seminar?.title || "Item",
          quantity: item.quantity,
          priceCents: item.priceAtPurchaseCents,
        })),
        eventAccess: items.flatMap(item =>
          paid && item.seminar
            ? [
                {
                  title: item.seminar.title,
                  date: item.seminar.date,
                  timeZone: zoneOf(item.seminar.artistId),
                  locationUrl: item.seminar.locationUrl,
                  type: item.seminar.type,
                },
              ]
            : []
        ),
        id: order.id,
        status: order.status,
        currency: order.currency,
        totalAmountCents: order.totalAmountCents,
        platformFeeCents: order.platformFeeCents,
      };
    }),

  /**
   * Create a new seminar
   */
  createSeminar: protectedProcedure
    .input(
      z.object({
        title: z.string().min(1),
        description: z.string(),
        type: z.enum(["in_person", "virtual"]),
        date: z.string(), // ISO date string
        locationUrl: z.string().optional(),
        capacity: z.number().int().min(1),
        priceCents: z.number().int().positive(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      if (!["artist", "admin"].includes(ctx.user.role))
        throw new TRPCError({ code: "FORBIDDEN" });
      if (
        new Date(input.date) <= new Date() ||
        !Number.isFinite(new Date(input.date).getTime())
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose a future event date.",
        });
      const [result] = await db.insert(schema.seminars).values({
        artistId: ctx.user.id,
        title: input.title,
        description: input.description,
        type: input.type,
        date: new Date(input.date),
        locationUrl: input.locationUrl,
        capacity: input.capacity,
        priceCents: input.priceCents,
        isActive: 1,
      });

      return { success: true, id: result.insertId };
    }),

  /**
   * Fetch orders for the logged-in artist (for fulfillment dashboard)
   */
  getOrders: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database connection failed");

    const orders = await db.query.orders.findMany({
      where: and(
        eq(schema.orders.artistId, ctx.user.id),
        paidOrders()
      ),
      orderBy: [desc(schema.orders.createdAt)],
    });

    // Fetch order items for each order
    const ordersWithItems = await Promise.all(
      orders.map(async order => {
        const items = await db.query.orderItems.findMany({
          where: eq(schema.orderItems.orderId, order.id),
          with: { product: true },
        });
        return { ...order, refunded: wasRefunded(order), items };
      })
    );

    return ordersWithItems;
  }),

  /**
   * Mark an order as sent. Kept for app versions that do not know dispatchOrder.
   */
  updateOrderStatus: protectedProcedure
    .input(
      z.object({
        orderId: z.number(),
        status: z.enum(["fulfilled", "cancelled"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.status === "cancelled")
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Refund this order to cancel it.",
        });
      return withDatabaseTransaction(db =>
        dispatchStoreOrder(db, ctx.user.id, { orderId: input.orderId })
      );
    }),

  /** Mark the seller's own order as sent, with or without tracking, or correct its tracking after. */
  dispatchOrder: protectedProcedure
    .input(
      z.object({
        orderId: z.number().int().positive(),
        carrier: z.string().trim().max(100).optional(),
        trackingNumber: z.string().trim().max(255).optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      withDatabaseTransaction(db => dispatchStoreOrder(db, ctx.user.id, input))
    ),

  /** What refunding the whole of the seller's own order would give the buyer and cost the seller. */
  refundPreview: protectedProcedure
    .input(z.object({ orderId: z.number().int().positive() }))
    .query(({ ctx, input }) => previewStoreRefund(ctx.user.id, input.orderId)),

  /** Refund the whole of the seller's own order. Refused when the amount moved since it was shown. */
  refundOrder: protectedProcedure
    .input(
      z.object({
        orderId: z.number().int().positive(),
        expectedAmountCents: z.number().int().positive(),
      })
    )
    .mutation(({ ctx, input }) =>
      refundStoreOrder(ctx.user.id, input.orderId, input.expectedAmountCents)
    ),

  /**
   * Public endpoint to get seminars for artist hub
   */
  getPublicSeminars: publicProcedure
    .input(z.object({ slug: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];

      // a link name the artist moved away from still reaches them
      const settings = (await findArtistBySlug(db as any, input.slug))
        ?.settings;

      if (!settings) return [];

      const now = new Date();
      const seminars = await db.query.seminars.findMany({
        where: and(
          eq(schema.seminars.artistId, settings.userId),
          eq(schema.seminars.isActive, 1)
        ),
        orderBy: [schema.seminars.date],
      });

      // Filter to upcoming only
      return seminars
        .filter(s => new Date(s.date) > now)
        .map(s => ({
          ...s,
          timeZone: getBusinessTimezone(settings.timeZone),
          locationUrl: s.type === "virtual" ? null : s.locationUrl,
        }));
    }),

  /**
   * Create a Stripe checkout session for a seminar registration
   */
  createSeminarCheckout: publicProcedure
    .input(z.object({ seminarId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) =>
      withDatabaseTransaction(async db => {
        const seminar = await db.query.seminars.findFirst({
          where: eq(schema.seminars.id, input.seminarId),
        });
        if (
          !seminar ||
          !seminar.isActive ||
          new Date(seminar.date) <= new Date()
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This event is no longer available.",
          });
        const seller = await storeSeller(db, seminar.artistId);
        const fees = calculateTransactionFees(seminar.priceCents, seller.tier);
        const method = seminar.type === "virtual" ? "digital" : "pickup";
        const [insert] = await db.insert(schema.orders).values({
          artistId: seminar.artistId,
          clientId: ctx.user?.id,
          currency: seller.currency,
          totalAmountCents: seminar.priceCents,
          platformFeeCents: fees.platformFeeCents,
          artistFeeCents: fees.artistFeeCents,
          status: "pending",
          fulfillmentMethod: method,
        });
        const orderId = insert.insertId;
        await db.insert(schema.orderItems).values({
          orderId,
          seminarId: seminar.id,
          productName: seminar.title,
          quantity: 1,
          priceAtPurchaseCents: seminar.priceCents,
        });
        await changeOrderInventory(db, orderId, -1);
        const session = await createStorefrontCheckoutSession({
          orderId,
          items: [
            {
              productId: seminar.id,
              productName: seminar.title,
              priceCents: seminar.priceCents,
              quantity: 1,
            },
          ],
          artistName: seller.name,
          clientTotalCents: seminar.priceCents + fees.platformFeeCents,
          platformFeeCents: fees.platformFeeCents,
          artistFeeCents: fees.artistFeeCents,
          shippingCostCents: 0,
          fulfillmentMethod: method,
          stripeConnectAccountId: seller.accountId,
          slug: seller.slug,
          currency: seller.currency,
          stockReserved: true,
          returnPath: `/events/${seller.slug}`,
        });
        await db
          .update(schema.orders)
          .set({ stripeCheckoutSessionId: session.sessionId })
          .where(eq(schema.orders.id, orderId));
        return {
          ...session,
          orderId,
          totalCents: seminar.priceCents + fees.platformFeeCents,
        };
      })
    ),
});

async function storeSeller(
  db: NonNullable<Awaited<ReturnType<typeof getDb>>>,
  sellerId: string
) {
  const user = await db.query.users.findFirst({
    where: eq(schema.users.id, sellerId),
  });
  if (user?.role === "merchant") {
    const merchant = await db.query.merchants.findFirst({
      where: eq(schema.merchants.userId, sellerId),
    });
    if (!merchant?.stripeAccountId || merchant.status !== "active")
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "This store is not ready to accept payments.",
      });
    const hidden = await db.query.suppliers.findFirst({
      where: and(
        eq(schema.suppliers.merchantId, merchant.id),
        eq(schema.suppliers.isActive, 0)
      ),
    });
    if (hidden)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "This supplier is no longer available for new orders.",
      });
    // published says nothing about payments: Stripe can pause an account at any time
    let account;
    try {
      account = await stripe.accounts.retrieve(merchant.stripeAccountId);
    } catch {
      throw new TRPCError({
        code: "SERVICE_UNAVAILABLE",
        message: "We couldn’t check this store’s payments. Please try again.",
      });
    }
    if (!account.charges_enabled)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "This store is not ready to accept payments.",
      });
    return {
      deliveryCountries: ["AU", "NZ"] as ("AU" | "NZ")[],
      accountId: merchant.stripeAccountId,
      name: merchant.businessName,
      slug: `supplier-${merchant.id}`,
      currency: merchant.country === "NZ" ? "nzd" : "aud",
      tier: "free" as const,
    };
  }
  const settings = await db.query.artistSettings.findFirst({
    where: eq(schema.artistSettings.userId, sellerId),
  });
  if (
    !settings?.stripeConnectAccountId ||
    !(await artistCanAcceptPayments(settings))
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "This artist has not finished payment setup.",
    });
  return {
    deliveryCountries: undefined,
    accountId: settings.stripeConnectAccountId,
    name: settings.displayName || user?.name || "Artist",
    slug: settings.publicSlug || "shop",
    currency: "aud",
    tier: await effectivePaymentTier(settings),
  };
}
