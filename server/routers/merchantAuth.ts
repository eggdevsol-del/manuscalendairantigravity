import { SUPPORT_EMAIL } from "../../shared/support";
import { fetchStorefrontImage } from "../services/storefrontImage";
import { withDatabaseTransaction } from "../services/core";
import { importStatus, queueCatalogueJob } from "../services/catalogueJobs";
import { hasShopifyConnection } from "../services/shopifyAccess";
import { connectShopify } from "../services/shopifyConnectionState";
import { requestStoreImport } from "../services/storeImportRequest";
import { productSource, provenHosts } from "../services/storeProof";
import { z } from "zod";
import { router, publicProcedure, merchantProcedure } from "../_core/trpc";
import { TRPCError } from "@trpc/server";
import { getDb } from "../db";
import * as schema from "../../drizzle/schema";
import { eq, and } from "drizzle-orm";
import { hashPassword, generateToken } from "../_core/auth-new";
import { getUserByEmail } from "../db";
import { randomBytes } from "crypto";
import { resolveCountry } from "../utils/resolveCountry";

export const merchantAuthRouter = router({
  /**
   * Detect country from IP address
   */
  detectCountry: publicProcedure.query(({ ctx }) => {
    // Railway puts real IP in x-forwarded-for, fallback to socket IP
    let ip = "";
    const forwardedFor = ctx.req.headers["x-forwarded-for"];

    if (typeof forwardedFor === "string") {
      ip = forwardedFor.split(",")[0].trim();
    } else if (Array.isArray(forwardedFor) && forwardedFor.length > 0) {
      ip = forwardedFor[0].split(",")[0].trim();
    } else if (ctx.req.socket?.remoteAddress) {
      ip = ctx.req.socket.remoteAddress;
    }

    const country = resolveCountry(ip);
    return { country };
  }),

  /**
   * Validate ABN soft check
   */
  validateAbn: publicProcedure
    .input(z.object({ abn: z.string().min(1) })) // Actual length validation would be .length(11) usually
    .query(async ({ input }) => {
      // Stub: in future, hit ABR API using process.env.ABR_API_KEY
      return {
        valid: /^\d{11}$/.test(input.abn.replace(/\s/g, "")),
        verified: false,
        businessName: null,
      };
    }),

  /**
   * Validate NZBN soft check
   */
  validateNzbn: publicProcedure
    .input(z.object({ nzbn: z.string().min(1) })) // Actual length validation would be .length(13) usually
    .query(async ({ input }) => {
      // Stub: in future, hit NZBN API
      return {
        valid: /^\d{13}$/.test(input.nzbn.replace(/\s/g, "")),
        verified: false,
        businessName: null,
      };
    }),

  /**
   * Get merchant profile
   */
  getMerchantProfile: merchantProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database connection failed");

    const merchant = await db.query.merchants.findFirst({
      where: eq(schema.merchants.userId, ctx.user.id),
    });

    if (!merchant) return null;
    return {
      id: merchant.id,
      userId: merchant.userId,
      businessName: merchant.businessName,
      country: merchant.country,
      abn: merchant.abn,
      nzbn: merchant.nzbn,
      contactName: merchant.contactName,
      phone: merchant.phone,
      address: merchant.address,
      integrationType: merchant.integrationType,
      shopifyDomain: merchant.shopifyDomain,
      status: merchant.status,
      verified: merchant.verified,
      claimed: merchant.claimed,
      lowStockThreshold: merchant.lowStockThreshold,
      shopifyConnected: hasShopifyConnection(merchant),
      /** Read only by older apps, to show a test screen that is gone. */
      shopifySimulatorEnabled: false,
    };
  }),

  /**
   * Opens or closes the store. It never publishes products: those are chosen one by one or together
   * (catalogue.updateProducts), each with a delivery price or free delivery.
   */
  setStorePublished: merchantProcedure
    .input(z.object({ published: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const activeProducts = and(
        eq(schema.products.artistId, ctx.user.id),
        eq(schema.products.ownerType, "merchant"),
        eq(schema.products.isActive, 1)
      );
      // The store's own picture, read before anything is locked.
      let picture: { logoUrl: string | null; websiteUrl: string } | null = null;
      if (input.published) {
        const db = await getDb();
        if (!db) throw new Error("Database connection failed");
        const listed = await db.query.products.findMany({
          where: activeProducts,
          columns: { externalId: true },
        });
        const source = listed.map(p => productSource(p.externalId)).find(Boolean);
        if (source) {
          const websiteUrl = `https://${source.host}`;
          picture = { websiteUrl, logoUrl: await fetchStorefrontImage(websiteUrl) };
        }
      }
      return withDatabaseTransaction(async db => {
        const [merchant] = await db
          .select()
          .from(schema.merchants)
          .where(eq(schema.merchants.userId, ctx.user.id))
          .for("update");
        if (!merchant) throw new TRPCError({ code: "NOT_FOUND" });
        if (merchant.status === "suspended")
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `This store is suspended. Email ${SUPPORT_EMAIL}.`,
          });
        if (input.published) {
          const listings = await db.query.suppliers.findMany({
            where: eq(schema.suppliers.merchantId, merchant.id),
          });
          if (listings.some(s => s.isActive === 0))
            throw new TRPCError({
              code: "FORBIDDEN",
              message: `This store has been taken down by Tattoi. Email ${SUPPORT_EMAIL}.`,
            });
          const active = await db.query.products.findMany({
            where: activeProducts,
            columns: { externalId: true },
          });
          if (!active.length)
            throw new TRPCError({
              code: "BAD_REQUEST",
              message:
                "Publish at least one product first. Open Products, choose what to sell and set its delivery price.",
            });
          // A store that has already opened on Tattoi is not asked again.
          if (!listings.length) {
            const proven = await provenHosts(db, merchant);
            const unproven = active
              .map(p => productSource(p.externalId)?.host)
              .find(host => host && !proven.has(host));
            if (unproven)
              throw new TRPCError({
                code: "PRECONDITION_FAILED",
                message: `Show that ${unproven} is your store first. Open Add your products and import it again.`,
              });
            await db.insert(schema.suppliers).values({
              logoUrl: picture?.logoUrl ?? null,
              websiteUrl: picture?.websiteUrl ?? null,
              merchantId: merchant.id,
              name: merchant.businessName,
              claimed: 1,
              isActive: 1,
              currency: merchant.country === "NZ" ? "NZD" : "AUD",
            });
          } else if (picture?.logoUrl)
            await db
              .update(schema.suppliers)
              .set(picture)
              .where(eq(schema.suppliers.merchantId, merchant.id));
        }
        await db
          .update(schema.merchants)
          .set({ status: input.published ? "active" : "pending" })
          .where(eq(schema.merchants.id, merchant.id));
        return { published: input.published };
      });
    }),

  updateProfile: merchantProcedure
    .input(
      z.object({
        businessName: z.string().trim().min(1).max(255),
        contactName: z.string().trim().max(255),
        phone: z.string().trim().max(50),
        address: z.string().trim().max(2000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
      await db
        .update(schema.merchants)
        .set(input)
        .where(eq(schema.merchants.userId, ctx.user.id));
      return { success: true };
    }),

  /**
   * Get merchant dashboard stats
   */
  getDashboardStats: merchantProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database connection failed");

    const merchant = await db.query.merchants.findFirst({
      where: eq(schema.merchants.userId, ctx.user.id),
    });

    if (!merchant) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Merchant not found" });
    }

    const orders = await db.query.orders.findMany({
      where: eq(schema.orders.artistId, ctx.user.id),
    });

    let revenueCents = 0;
    let pendingOrders = 0;

    for (const o of orders) {
      if (o.status === "paid" || o.status === "fulfilled") {
        revenueCents += o.totalAmountCents;
      }
      if (o.status === "paid") {
        pendingOrders++;
      }
    }

    const products = await db.query.products.findMany({
      with: { variants: true },
      where: and(
        eq(schema.products.artistId, ctx.user.id),
        eq(schema.products.ownerType, "merchant")
      ),
    });

    let lowStockItems = 0;
    const threshold = merchant.lowStockThreshold ?? 5;
    for (const p of products) {
      if (
        p.isActive &&
        (p.variants.length
          ? p.variants.reduce((sum, variant) => sum + variant.inventoryCount, 0)
          : p.inventoryCount) < threshold
      ) {
        lowStockItems++;
      }
    }

    return {
      revenueCents,
      pendingOrders,
      lowStockItems,
      totalOrders: orders.filter(order =>
        ["paid", "fulfilled"].includes(order.status)
      ).length,
    };
  }),

  /**
   * Register a new merchant from scratch
   */
  register: publicProcedure
    .input(
      z.object({
        email: z.string().trim().toLowerCase().email(),
        password: z.string().min(8),
        name: z.string().min(1),
        businessName: z.string().min(1),
        country: z.enum(["AU", "NZ"]),
        abn: z.string().optional(),
        nzbn: z.string().optional(),
        phone: z.string().optional(),
        address: z.string().optional(),
        /** Sent by older apps. Nothing is imported at sign-up: the supplier shows the store is theirs first. */
        websiteUrl: z.string().max(2048).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      // Check if user already exists
      const existingUser = await getUserByEmail(input.email);
      if (existingUser) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "User with this email already exists",
        });
      }

      // Hash password and generate user ID
      const hashedPassword = await hashPassword(input.password);
      const userId = `user_${randomBytes(16).toString("hex")}`;

      // Execute atomic transaction for user and merchant creation
      await db.transaction(async tx => {
        // 1. Create User
        await tx.insert(schema.users).values({
          id: userId,
          email: input.email,
          password: hashedPassword,
          name: input.name,
          phone: input.phone,
          address: input.address,
          role: "merchant",
        });

        // 2. Create Merchant
        await tx.insert(schema.merchants).values({
          country: input.country,
          userId: userId,
          businessName: input.businessName,
          abn: input.abn,
          nzbn: input.nzbn,
          contactName: input.name,
          phone: input.phone,
          address: input.address,
          status: "pending",
          verified: 0,
        });
      });

      // 3. Return JWT
      const token = generateToken({ id: userId, email: input.email });
      return { success: true, token, userId };
    }),

  /**
   * Claim an existing scraped storefront
   */
  claimStorefront: publicProcedure
    .input(
      z.object({
        supplierId: z.number(),
        email: z.string().trim().toLowerCase().email(),
        password: z.string().min(8),
        name: z.string().optional(),
        businessName: z.string().optional(),
        country: z.enum(["AU", "NZ"]).optional(),
        abn: z.string().optional(),
        nzbn: z.string().optional(),
        phone: z.string().optional(),
        address: z.string().optional(),
      })
    )
    .mutation(
      async (): Promise<{
        success: boolean;
        token: string;
        userId: string;
      }> => {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            `Email ${SUPPORT_EMAIL} to show that this store is yours.`,
        });
      }
    ),

  /**
   * Connect Stripe Express Account for Merchants
   */
  connectStripe: merchantProcedure.mutation(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database connection failed");

    // Get merchant to access country and existing stripe account ID
    const merchant = await db.query.merchants.findFirst({
      where: eq(schema.merchants.userId, ctx.user.id),
    });

    if (!merchant) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Merchant not found" });
    }

    const { stripe } = await import("../services/stripe");

    let accountId = merchant.stripeAccountId;

    if (!accountId) {
      const defaultCurrency = merchant.country === "NZ" ? "nzd" : "aud";

      // Create new Express account
      const account = await stripe.accounts.create({
        type: "express",
        email: ctx.user.email || undefined,
        country: merchant.country,
        default_currency: defaultCurrency,
      });

      accountId = account.id;

      // Save account ID to merchant
      await db
        .update(schema.merchants)
        .set({ stripeAccountId: accountId })
        .where(eq(schema.merchants.id, merchant.id));
    }

    // Generate onboarding link
    const baseUrl =
      process.env.VITE_APP_URL ||
      process.env.APP_URL ||
      "https://www.tattoi.app";
    const accountLink = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: `${baseUrl}/onboarding/merchant`,
      return_url: `${baseUrl}/onboarding/merchant`,
      type: "account_onboarding",
    });

    return { url: accountLink.url };
  }),

  /**
   * Polling query to check Stripe account verification status
   */
  getMerchantStripeStatus: merchantProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database connection failed");

    const merchant = await db.query.merchants.findFirst({
      where: eq(schema.merchants.userId, ctx.user.id),
    });

    if (!merchant) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Merchant not found" });
    }

    if (!merchant.stripeAccountId) {
      return { connected: false, chargesEnabled: false, payoutsEnabled: false };
    }

    const { stripe } = await import("../services/stripe");
    const account = await stripe.accounts.retrieve(merchant.stripeAccountId);

    return {
      connected: true,
      chargesEnabled: account.charges_enabled,
      payoutsEnabled: account.payouts_enabled,
    };
  }),

  /** The name older apps use for catalogue.importStore. */
  simulateShopifyImport: merchantProcedure
    .input(z.object({ storeUrl: z.string().trim().min(1).max(2048) }).strict())
    .mutation(({ ctx, input }) => requestStoreImport(ctx.user.id, input)),

  /** The latest catalogue import, or the one named. */
  getSyncStatus: merchantProcedure
    .input(z.object({ jobId: z.number().int().positive() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");
      const merchant = await db.query.merchants.findFirst({
        where: eq(schema.merchants.userId, ctx.user.id),
      });
      if (!merchant)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Merchant not found",
        });
      return importStatus(db, merchant.id, input?.jobId);
    }),

  /** The name older apps use for connecting Shopify with a permanent token. */
  saveShopifyCredentials: merchantProcedure
    .input(
      z.object({
        shopUrl: z.string().min(1).max(255),
        accessToken: z.string().min(1).max(255),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { success, domain } = await connectShopify(ctx.user.id, input);
      return { success, domain };
    }),

  /** Imports the connected Shopify store's catalogue again. */
  triggerShopifySync: merchantProcedure.mutation(({ ctx }) =>
    withDatabaseTransaction(async tx => {
      const [merchant] = await tx
        .select()
        .from(schema.merchants)
        .where(eq(schema.merchants.userId, ctx.user.id))
        .for("update");
      if (!merchant)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Merchant not found",
        });
      if (!hasShopifyConnection(merchant))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Connect your Shopify store first.",
        });
      const job = await queueCatalogueJob(tx, {
        eventType: "shopify_catalogue_sync",
        merchantId: merchant.id,
      });
      return { success: true, ...job };
    })
  ),
});
