import { effectivePaymentTier } from "../services/paymentEntitlements";
import { z } from "zod";
import { isValidTimezone } from "../../shared/utils/timezone";
import { TRPCError } from "@trpc/server";
import { PAYMENT_TIERS } from "../../shared/fees";
import {
  DEPOSIT_RANGE_WORDS,
  standardDepositAllowed,
} from "../../shared/depositRange";
import { artistProcedure, protectedProcedure, router } from "../_core/trpc";
import * as db from "../db";
import { parseExternalCalendar } from "../services/icalParser";
import { getDb } from "../services/core";
import * as schema from "../../drizzle/schema";
import { eq, and, or, like, inArray } from "drizzle-orm";
import { geocodeAddress } from "../services/geocode";
import { claimSlug, retryOnDeadlock } from "../services/publicSlug";
import {
  hasBookingRelationship,
  shareStudio,
} from "../services/userService";
import {
  publicDepositPercent,
  publicServicesJson,
  showsAnyPrice,
} from "../../shared/publicServices";
import {
  SettingsIssuesError,
  newSettingsIssues,
  servicesIssues,
  settingsRefusalMessage,
  workScheduleIssues,
} from "../../shared/settingsSchemas";
import {
  WALLPAPER_IDS,
  isWallpaperId,
  sharedWallpaper,
} from "../../shared/wallpapers";

export const artistSettingsRouter = router({
  get: artistProcedure.query(async ({ ctx }) => {
    const settings = await db.getArtistSettings(ctx.user.id);
    const paymentTier = await effectivePaymentTier(settings);
    const expressEnabled = process.env.STRIPE_CUSTOM_ENABLED !== "false";

    // Return default settings if none exist
    return settings
      ? {
          ...settings,
          subscriptionTier:
            paymentTier === "free"
              ? ("basic" as const)
              : paymentTier === "top"
                ? ("elite" as const)
                : ("pro" as const),
          expressOnboardingEnabled: expressEnabled,
        }
      : {
          id: 0,
          userId: ctx.user.id,
          businessName: null,
          displayName: null,
          showEmail: 1,
          showPhone: 1,
          showCity: 1,
          showWebsite: 0,
          showStudioAddress: 0,
          websiteUrl: null,
          businessAddress: null,
          businessEmail: null,
          bsb: null,
          accountNumber: null,
          businessCountry: "AU", // Safe fallback
          timeZone: "Australia/Brisbane",
          depositAmount: null,
          depositPercentage: 25,
          rescheduleNoticePeriodHours: 72,
          autoSendDepositInfo: false,
          sendAutomatedReminders: true,
          workSchedule: JSON.stringify({}),
          services: JSON.stringify([]),
          publicSlug: null,
          funnelEnabled: false,
          funnelWelcomeMessage: null,
          styleOptions: null,
          placementOptions: null,
          budgetRanges: null,
          licenceNumber: null,
          consentTemplate: null,
          medicalTemplate: null,
          form9Template: null,
          travelDates: JSON.stringify([]),
          googleCalendarToken: null,
          appleCalendarUrl: null,
          subscriptionTier: "basic" as const,
          stripeCustomerId: null,
          stripeSubscriptionId: null,
          subscriptionStatus: "active" as const,
          stripeConnectAccountId: null,
          stripeConnectOnboardingComplete: 0,
          stripeConnectPayoutsEnabled: 0,
          stripeConnectAccountType: "standard" as const,
          stripeConnectDetailsSubmitted: 0,
          expressOnboardingEnabled: expressEnabled,
          notificationMode: "manual" as const,
          googlePlaceId: null,
          quietHoursEnabled: 0,
          quietHoursStart: 21,
          quietHoursEnd: 7,
          quoteHoldHours: null,
          remindQuote: 0,
          publicOpenings: 0,
          remindForms: 0,
          remindAftercare: 0,
          reminderHour: 7,
          emailSupplierOrders: 0,
          wallpaper: null,
          shareWallpaper: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
  }),
  /**
   * An artist's settings as someone else may see them. What is sent depends on who asks:
   * - the artist, or an active member of the same studio: the full booking shape (artist tools such as
   *   QuickBookingSheet and EditBookingModal read raw services);
   * - a client the artist has dealt with (booked a sitting for, or written to: see
   *   hasBookingRelationship; a thread the client opened is not enough): the same, except services are
   *   only the listed ones, with price, length and sittings only where the artist shows the price;
   * - anyone else: the names, the public services, the studio address only if the artist shows it,
   *   and the deposit percentage only beside a shown price. No travel dates or deposit amount.
   * The wallpaper is the artist's own choice for them and their studio, and for anyone else only when
   * the artist shares it (null otherwise). Bank details are never sent.
   */
  getPublicByArtistId: protectedProcedure
    .input(z.object({ artistId: z.string() }))
    .query(async ({ ctx, input }) => {
      const settings = await db.getArtistSettings(input.artistId);
      if (!settings) return null;
      const full = {
        businessName: settings.businessName,
        displayName: settings.displayName,
        businessAddress: settings.businessAddress,
        depositAmount: settings.depositAmount,
        depositPercentage: settings.depositPercentage ?? 25,
        rescheduleNoticePeriodHours: settings.rescheduleNoticePeriodHours ?? 72,
        services: settings.services,
        businessCountry: settings.businessCountry,
        autoSendDepositInfo: settings.autoSendDepositInfo,
        travelDates: settings.travelDates,
        wallpaper: isWallpaperId(settings.wallpaper)
          ? settings.wallpaper
          : null,
      };
      const viewer = ctx.user.id;
      if (viewer === input.artistId) return full;

      // Unknown means a stranger: a failed lookup never widens what is sent.
      const database = await getDb();
      const [colleague, client] = database
        ? await Promise.all([
            shareStudio(database, viewer, input.artistId),
            hasBookingRelationship(database, input.artistId, viewer),
          ])
        : [false, false];
      if (colleague) return full;
      const wallpaper = sharedWallpaper(settings);
      if (client)
        return {
          ...full,
          services: publicServicesJson(settings.services),
          wallpaper,
        };

      const depositPercentage = showsAnyPrice(settings.services)
        ? publicDepositPercent(settings, await effectivePaymentTier(settings))
        : null;
      // The other keys are absent (typed so callers read them as maybe missing).
      type Shown =
        | "businessName"
        | "displayName"
        | "businessAddress"
        | "depositPercentage"
        | "services"
        | "wallpaper";
      const stranger: {
        [K in Exclude<keyof typeof full, Shown>]?: undefined;
      } & Pick<typeof full, Exclude<Shown, "depositPercentage">> & {
          depositPercentage: number | null;
        } = {
        businessName: settings.businessName,
        displayName: settings.displayName,
        businessAddress:
          settings.showStudioAddress === 1 ? settings.businessAddress : null,
        depositPercentage,
        services: publicServicesJson(settings.services),
        wallpaper,
      };
      return stranger;
    }),
  testExternalCalendarUrl: artistProcedure
    .input(z.object({ url: z.string().url() }))
    .mutation(async ({ input }) => {
      try {
        const events = await parseExternalCalendar(input.url);
        return {
          success: true,
          eventCount: events.length,
          message: "Calendar connected successfully!",
        };
      } catch {
        // Never echo fetch details: they describe what the server can reach.
        return {
          success: false,
          message:
            "We couldn't read a calendar at that address. Check the link and try again.",
        };
      }
    }),
  upsert: artistProcedure
    .input(
      z.object({
        businessName: z.string().optional(),
        displayName: z.string().optional(),
        businessAddress: z.string().optional(),
        businessEmail: z.string().optional(),
        bsb: z.string().optional(),
        accountNumber: z.string().optional(),
        businessCountry: z.string().length(2).optional(),
        timeZone: z
          .string()
          .max(64)
          .refine(isValidTimezone, "Choose a valid time zone.")
          .optional(),
        depositAmount: z.number().finite().min(0).max(100000).optional(),
        /** 10% to 50%, or the percentage already saved (checked below, with the saved row). */
        depositPercentage: z.number().int().min(0).max(100).optional(),
        autoSendDepositInfo: z.boolean().optional(),
        sendAutomatedReminders: z.boolean().optional(),
        workSchedule: z.string().optional(),
        services: z.string().optional(),
        publicSlug: z.string().optional(),
        funnelEnabled: z.boolean().optional(),
        licenceNumber: z.string().optional(),
        googleCalendarToken: z.string().optional(),
        appleCalendarUrl: z.string().optional(),
        travelDates: z.string().optional(),
        keywords: z.string().optional(),
        showEmail: z.number().optional(),
        showPhone: z.number().optional(),
        showCity: z.number().optional(),
        showWebsite: z.number().optional(),
        /** 1 shows the studio name and address on the public page (off by default). */
        showStudioAddress: z.number().int().min(0).max(1).optional(),
        websiteUrl: z.string().optional(),
        rescheduleNoticePeriodHours: z.number().optional(),
        notificationMode: z.enum(["manual", "automatic"]).optional(),
        googlePlaceId: z.string().optional(),
        quietHoursEnabled: z.number().optional(),
        quietHoursStart: z.number().optional(),
        quietHoursEnd: z.number().optional(),
        /** Hold quoted dates for this many hours; null stops holding (nothing lapses). */
        quoteHoldHours: z
          .union([z.literal(24), z.literal(48), z.literal(72)])
          .nullable()
          .optional(),
        /** Nudge the client half-way through a held quote. */
        remindQuote: z.boolean().optional(),
        /** Show the next openings and pick-a-time on the public page (off by default). */
        publicOpenings: z.boolean().optional(),
        /** Remind clients with unsigned forms the day before their sitting (off by default). */
        remindForms: z.boolean().optional(),
        /** Send the client a check-in as each aftercare phase begins (off by default). */
        remindAftercare: z.boolean().optional(),
        /** The local hour, on each sitting's clock, the morning reminders go out from (default 7). */
        reminderHour: z
          .number()
          .int("Choose a whole hour.")
          .min(0, "Choose an hour from 0 to 23.")
          .max(23, "Choose an hour from 0 to 23.")
          .optional(),
        /** 1 emails each paid supply order to a supplier without a store (off by default). */
        emailSupplierOrders: z.number().int().min(0).max(1).optional(),
        /** The artist's wallpaper on all their devices; null clears it, so each device keeps its own. */
        wallpaper: z.enum(WALLPAPER_IDS).nullable().optional(),
        /** Show the wallpaper to the artist's clients (off by default). */
        shareWallpaper: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // The saved row, read once and only when a check needs it.
      let stored: Promise<Awaited<ReturnType<typeof db.getArtistSettings>>>;
      const storedRow = () => (stored ??= db.getArtistSettings(ctx.user.id));
      // Working hours and services are checked only when they change, and only for problems the
      // change brings in: a value saved before these checks never blocks a save.
      const checks = [
        ["workSchedule", workScheduleIssues],
        ["services", servicesIssues],
      ] as const;
      for (const [field, issuesOf] of checks) {
        const next = input[field];
        if (next === undefined) continue;
        const before = (await storedRow())?.[field] ?? null;
        if (next === before) continue;
        const added = newSettingsIssues(issuesOf(next), issuesOf(before));
        if (added.length)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: settingsRefusalMessage(added),
            cause: new SettingsIssuesError(added),
          });
      }
      // Only plans with a customisable deposit may change it; Free stays at its fixed percentage.
      if (input.depositPercentage !== undefined) {
        const tier = await effectivePaymentTier(await storedRow());
        if (!PAYMENT_TIERS[tier].depositCustomisable)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `Your plan uses a fixed ${PAYMENT_TIERS[tier].defaultDepositPercent}% deposit. Upgrade to Pro to choose your own.`,
          });
        if (
          !standardDepositAllowed(
            input.depositPercentage,
            (await storedRow())?.depositPercentage
          )
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: DEPOSIT_RANGE_WORDS,
          });
      }
      // Auto-geocode businessAddress → lat/lng using OpenStreetMap Nominatim
      let geoUpdate: { lat?: string; lng?: string } = {};
      if (input.businessAddress) {
        const existing = await storedRow();
        const addressChanged =
          input.businessAddress !== existing?.businessAddress;

        if (addressChanged || !existing?.lat || !existing?.lng) {
          const coords = await geocodeAddress(input.businessAddress);
          if (coords) {
            geoUpdate = { lat: coords.lat, lng: coords.lng };
          }
        }
      }

      // The link name goes through its own checks under the artist's row lock (unchanged: nothing
      // happens); it is never written by the general save below. A blank name changes nothing.
      const { publicSlug, ...fields } = input;
      if (publicSlug !== undefined && publicSlug.trim())
        await retryOnDeadlock(() => claimSlug(ctx.user.id, publicSlug));

      return db.upsertArtistSettings({
        userId: ctx.user.id,
        ...fields,
        ...geoUpdate,
        autoSendDepositInfo:
          input.autoSendDepositInfo !== undefined
            ? input.autoSendDepositInfo
              ? 1
              : 0
            : undefined,
        sendAutomatedReminders:
          input.sendAutomatedReminders !== undefined
            ? input.sendAutomatedReminders
              ? 1
              : 0
            : undefined,
        funnelEnabled:
          input.funnelEnabled !== undefined
            ? input.funnelEnabled
              ? 1
              : 0
            : undefined,
        remindQuote:
          input.remindQuote !== undefined
            ? input.remindQuote
              ? 1
              : 0
            : undefined,
        publicOpenings:
          input.publicOpenings !== undefined
            ? input.publicOpenings
              ? 1
              : 0
            : undefined,
        remindForms:
          input.remindForms !== undefined
            ? input.remindForms
              ? 1
              : 0
            : undefined,
        remindAftercare:
          input.remindAftercare !== undefined
            ? input.remindAftercare
              ? 1
              : 0
            : undefined,
        shareWallpaper:
          input.shareWallpaper !== undefined
            ? input.shareWallpaper
              ? 1
              : 0
            : undefined,
        googleCalendarToken: input.googleCalendarToken,
        appleCalendarUrl: input.appleCalendarUrl,
        travelDates: input.travelDates,
        keywords: input.keywords,
      } as any);
    }),

  /**
   * Match artist's clients whose city/country match a travel destination.
   * Returns client profiles for the "Notify Clients" per-trip feature.
   */
  matchClientsByLocation: artistProcedure
    .input(
      z.object({
        city: z.string().min(1),
        country: z.string().min(1),
      })
    )
    .query(async ({ ctx, input }) => {
      const artistId = ctx.user.id;
      const database = (await getDb())!;

      // Step 1: Find all distinct client IDs for this artist via conversations
      const convos = await database
        .select({ clientId: schema.conversations.clientId })
        .from(schema.conversations)
        .where(eq(schema.conversations.artistId, artistId));

      const clientIds = Array.from(
        new Set(convos.map((c: any) => c.clientId).filter(Boolean) as string[])
      );

      if (clientIds.length === 0) return { clients: [], total: 0 };

      // Step 2: Find users whose city or country matches the trip destination
      const cityPattern = `%${input.city}%`;
      const countryPattern = `%${input.country}%`;

      const matchedClients = await database
        .select({
          id: schema.users.id,
          name: schema.users.name,
          email: schema.users.email,
          phone: schema.users.phone,
          city: schema.users.city,
          country: schema.users.country,
        })
        .from(schema.users)
        .where(
          and(
            inArray(schema.users.id, clientIds),
            or(
              like(schema.users.city, cityPattern),
              like(schema.users.country, countryPattern)
            )
          )
        );

      return {
        clients: matchedClients,
        total: matchedClients.length,
      };
    }),

  // ── Stripe Connect Management ──────────────────────────────

  /**
   * Create a Stripe Connect account and return onboarding info.
   * Feature-flagged account creation; onboarding is embedded for each account type.
   * Idempotent: if account already exists, returns existing state.
   */
  getStripeOnboardingConfig: artistProcedure.query(async () => {
    const key =
      process.env.VITE_STRIPE_PUBLISHABLE_KEY ||
      process.env.STRIPE_PUBLISHABLE_KEY ||
      "";
    return {
      publishableKey: /^pk_(test|live)_/.test(key.trim()) ? key.trim() : null,
      embeddedEnabled: true,
    };
  }),

  connectStripe: artistProcedure
    .input(z.object({ embedded: z.boolean().optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const existing = await db.getArtistSettings(ctx.user.id);
      const {
        isCustomEnabled,
        createConnectAccount,
        createCustomConnectAccount,
        createAccountLink,
        getAccountStatus,
      } = await import("../services/stripeConnect");

      // Reuse existing accounts. Embedded onboarding does not require replacing
      // Standard/Express accounts or changing their liability/controller settings.
      if (existing?.stripeConnectAccountId) {
        const status = await getAccountStatus(existing.stripeConnectAccountId);
        return {
          alreadyConnected: status.onboardingComplete,
          url:
            input?.embedded ||
            status.onboardingComplete ||
            existing.stripeConnectAccountType === "custom"
              ? null
              : await createAccountLink(
                  existing.stripeConnectAccountId,
                  ctx.user.id
                ),
          accountId: existing.stripeConnectAccountId,
          accountType: existing.stripeConnectAccountType || "standard",
          status,
        };
      }

      // ── Create new account ──
      if (isCustomEnabled()) {
        // Custom: embedded in-app onboarding (no popup)
        const accountId = await createCustomConnectAccount(
          ctx.user.id,
          ctx.user.email || "",
          existing?.businessCountry || "AU",
          existing?.businessName || undefined
        );
        return {
          alreadyConnected: false,
          url: null,
          accountId,
          accountType: "custom" as const,
          status: null,
        };
      }

      // Standard: redirect to Stripe
      const accountId = await createConnectAccount(
        ctx.user.id,
        ctx.user.email || "",
        existing?.businessName || undefined
      );
      const url = input?.embedded
        ? null
        : await createAccountLink(accountId, ctx.user.id);
      return {
        alreadyConnected: false,
        url,
        accountId,
        accountType: "standard" as const,
        status: null,
      };
    }),

  /**
   * Create a Stripe AccountSession for embedded Connect onboarding.
   * Returns { clientSecret } — used by @stripe/connect-js on the frontend.
   *
   * This is a MUTATION (not a query) to prevent TanStack Query caching.
   * Uses the authenticated artist’s existing connected account.
   */
  createStripeAccountSession: artistProcedure.mutation(async ({ ctx }) => {
    const settings = await db.getArtistSettings(ctx.user.id);

    if (!settings?.stripeConnectAccountId) {
      throw new Error("No Stripe Connect account found. Create one first.");
    }

    const { createAccountSession } = await import("../services/stripeConnect");
    const clientSecret = await createAccountSession(
      settings.stripeConnectAccountId
    );

    return { clientSecret };
  }),

  /**
   * Get the current Stripe Connect status for this artist.
   */
  getStripeConnectStatus: artistProcedure.query(async ({ ctx }) => {
    const settings = await db.getArtistSettings(ctx.user.id);

    if (!settings?.stripeConnectAccountId) {
      return {
        statusAvailable: true,
        currentlyDue: [] as string[],
        pendingVerification: false,
        connected: false,
        accountId: null,
        accountType: "standard" as const,
        chargesEnabled: false,
        payoutsEnabled: false,
        onboardingComplete: false,
      };
    }

    const { getArtistPaymentStatus } =
      await import("../services/artistPaymentReadiness");
    const status = await getArtistPaymentStatus(
      settings.stripeConnectAccountId
    );

    return {
      connected: true,
      accountType: (settings.stripeConnectAccountType || "standard") as
        | "standard"
        | "express"
        | "custom",
      ...status,
    };
  }),

  refreshStripeConnectStatus: artistProcedure.mutation(async ({ ctx }) => {
    const settings = await db.getArtistSettings(ctx.user.id);
    if (!settings?.stripeConnectAccountId) return;
    const { getArtistPaymentStatus } =
      await import("../services/artistPaymentReadiness");
    await getArtistPaymentStatus(settings.stripeConnectAccountId, true);
  }),

  /**
   * Disconnect Stripe Connect from this artist.
   */
  disconnectStripe: artistProcedure.mutation(async ({ ctx }) => {
    const { disconnectAccount } = await import("../services/stripeConnect");
    await disconnectAccount(ctx.user.id);
    return { success: true };
  }),

  /**
   * Get a Stripe Account Link URL for redirect-based onboarding.
   * Fallback for environments where the embedded iframe doesn't render
   * (e.g., Android PWA standalone webview).
   */
  getStripeAccountLink: artistProcedure.mutation(async ({ ctx }) => {
    const settings = await db.getArtistSettings(ctx.user.id);

    if (!settings?.stripeConnectAccountId) {
      throw new Error("No Stripe Connect account found. Create one first.");
    }

    const { createAccountLink } = await import("../services/stripeConnect");
    const url = await createAccountLink(
      settings.stripeConnectAccountId,
      ctx.user.id
    );

    return { url };
  }),

  /**
   * Submit native onboarding form data to Stripe.
   */
  submitStripeOnboarding: artistProcedure
    .input(
      z.object({
        firstName: z.string().min(1),
        lastName: z.string().min(1),
        email: z.string().email(),
        phone: z.string().min(8),
        dobDay: z.number().min(1).max(31),
        dobMonth: z.number().min(1).max(12),
        dobYear: z.number().min(1900).max(2010),
        country: z.enum(["AU", "NZ"]).default("AU"),
        addressLine1: z.string().min(1),
        addressCity: z.string().min(1),
        addressState: z.string().min(1),
        addressPostalCode: z.string().min(4),
        bankBsb: z.string().min(6).max(7),
        bankAccountNumber: z.string().min(5).max(10),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const settings = await db.getArtistSettings(ctx.user.id);
      if (!settings?.stripeConnectAccountId) {
        throw new Error("No Stripe Connect account found. Create one first.");
      }

      const { submitOnboardingData, syncAccountStatusToDb } =
        await import("../services/stripeConnect");

      const result = await submitOnboardingData(
        settings.stripeConnectAccountId,
        { ...input, publicSlug: settings.publicSlug || undefined },
        ctx.req.ip || "127.0.0.1"
      );

      await syncAccountStatusToDb(settings.stripeConnectAccountId);
      return result;
    }),

  /**
   * Upload ID verification document (base64-encoded).
   */
  uploadStripeDocument: artistProcedure
    .input(
      z.object({
        fileBase64: z.string(),
        fileName: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const settings = await db.getArtistSettings(ctx.user.id);
      if (!settings?.stripeConnectAccountId) {
        throw new Error("No Stripe Connect account found.");
      }

      const { uploadIdentityDocument, syncAccountStatusToDb } =
        await import("../services/stripeConnect");

      const fileBuffer = Buffer.from(input.fileBase64, "base64");
      const isTestMode = process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_");

      const result = await uploadIdentityDocument(
        settings.stripeConnectAccountId,
        fileBuffer,
        input.fileName,
        isTestMode ?? false
      );

      await syncAccountStatusToDb(settings.stripeConnectAccountId);
      return result;
    }),

  /**
   * Get payout schedule, bank info, and balance.
   */
  getPayoutSchedule: artistProcedure.query(async ({ ctx }) => {
    const settings = await db.getArtistSettings(ctx.user.id);
    if (!settings?.stripeConnectAccountId) return null;

    const { getPayoutSchedule } = await import("../services/stripeConnect");
    return getPayoutSchedule(settings.stripeConnectAccountId);
  }),

  /**
   * Update payout schedule (daily, weekly, monthly).
   */
  updatePayoutSchedule: artistProcedure
    .input(
      z
        .object({
          interval: z.enum(["daily", "weekly", "monthly", "manual"]),
          weeklyAnchor: z
            .enum([
              "monday",
              "tuesday",
              "wednesday",
              "thursday",
              "friday",
              "saturday",
              "sunday",
            ])
            .optional(),
          monthlyAnchor: z.number().int().min(1).max(31).optional(),
        })
        .refine(input => input.interval !== "weekly" || !!input.weeklyAnchor, {
          message: "Choose a weekly payout day.",
        })
        .refine(
          input => input.interval !== "monthly" || !!input.monthlyAnchor,
          { message: "Choose a monthly payout day." }
        )
    )
    .mutation(async ({ ctx, input }) => {
      const settings = await db.getArtistSettings(ctx.user.id);
      if (!settings?.stripeConnectAccountId) {
        throw new Error("No Stripe Connect account found.");
      }

      const { updatePayoutSchedule } =
        await import("../services/stripeConnect");
      await updatePayoutSchedule(
        settings.stripeConnectAccountId,
        input.interval,
        input.weeklyAnchor,
        input.monthlyAnchor
      );

      return { success: true };
    }),
});
