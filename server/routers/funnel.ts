import { artistCanAcceptPayments } from "../services/artistPaymentReadiness";
import { offersEnabled } from "../services/offerAvailability";
import { startOfferBalance, cancelOfferBalance } from "../services/offerBalance";
import { paymentRequestLapsed } from "../services/paymentRequestClose";
import { paymentRequestTokenMatches } from "../services/paymentRequestToken";
import { withDatabaseTransaction } from "../services/core";
import { getAuthSecret } from "../_core/auth-secret";
import { effectivePaymentTier } from "../services/paymentEntitlements";
import { assertTakingRequests } from "../services/bookingRequestsOpen";
import { checkRequestPhotos } from "../services/requestPhotos";
import { emailAvailable } from "../services/email";
import { issueClaimLink } from "../services/leadClaim";
import { tellPaymentReported } from "../services/paymentAlerts";
import {
  checkPolicyShown,
  policyStillShown,
  readCancellationPolicy,
  recordPolicyShown,
} from "../services/cancellationPolicy";
import { POLICY_SHOWN_MAX } from "../../shared/cancellationPolicy";
import {
  currentOpening,
  openingStillFree,
  openingsOn,
} from "../services/publicOpenings";
import { requireWithinArtistHours } from "../services/businessHoursGuard";
import { OPENING_GONE } from "../../shared/publicOpenings";
import { requestType } from "../../shared/requestDetails";
import { getBusinessTimezone } from "../../shared/utils/timezone";
import { formatInTimeZone } from "date-fns-tz";
import type { SlugStatus } from "../../shared/publicSlug";
import {
  claimSlug,
  findArtistBySlug,
  retryOnDeadlock,
  slugStatus,
} from "../services/publicSlug";
/**
 * Funnel Router
 *
 * Handles public funnel endpoints and lead management.
 * Some endpoints are public (no auth required), others require authentication.
 */

import { z } from "zod";
import {
  router,
  publicProcedure,
  protectedProcedure,
  artistProcedure,
} from "../_core/trpc";
import { getDb } from "../db";
import * as schema from "../../drizzle/schema";
import { eq, and, desc, inArray, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  deriveTagLabels,
  calculatePriorityScore,
  getPriorityTier,
  estimateLeadValue,
} from "../services/tagDerivationEngine";

/** The cancellation policy the pay screen showed, sent back when the client starts to pay. */
const policyShown = z.string().max(POLICY_SHOWN_MAX).optional();

/**
 * A public request's picked time, checked against the artist's openings outside any transaction (the
 * read may wait on their connected calendar). The artist it was checked for and the service's length,
 * or null when there is no picked time, the artist shows no openings, or the time is not one of them.
 */
async function pickedOpening(input: {
  artistSlug: string;
  requestedStart?: string;
  requestedService?: string;
}): Promise<{ artistId: string; minutes: number } | null> {
  if (input.requestedStart === undefined || !input.requestedService)
    return null;
  const database = await getDb();
  if (!database) return null;
  // an old link name reaches the artist who moved away from it, as the submit below does
  const settings = (await findArtistBySlug(database, input.artistSlug))
    ?.settings;
  // a paused page or openings switched off: refused in the transaction, without reading the diary
  if (!settings || !openingsOn(settings)) return null;
  const opening = await currentOpening(
    database,
    settings,
    input.requestedService,
    new Date(input.requestedStart)
  );
  return opening
    ? { artistId: settings.userId, minutes: opening.minutes }
    : null;
}

/** A stored database time ("YYYY-MM-DD HH:MM:SS", UTC) as an ISO instant ending in Z. */
function isoInstant(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  if (/([zZ]|[+-]\d\d:?\d\d)$/.test(text)) return text;
  return `${text.replace(" ", "T")}Z`;
}

/** The fee lines a client may see: what they pay and the booking fee. The artist's own fee and
 *  payout stay with the artist. */
function publicFees<
  T extends {
    baseAmountCents: number;
    platformFeeCents: number;
    clientTotalCents: number;
  },
>(fees: T) {
  return {
    baseAmountCents: fees.baseAmountCents,
    platformFeeCents: fees.platformFeeCents,
    clientTotalCents: fees.clientTotalCents,
  };
}

/** The fee lines of an offer checkout (startOfferBalance's quote) a client may see: what they pay,
 *  the booking fee and what an offer or credit took off. The quote also carries the artist's fee,
 *  payout, tier and Stripe account, which never leave the server. */
function publicOfferFees(quote: {
  baseAmountCents?: number;
  cashCents: number;
  platformFeeCents: number;
  totalCents: number;
  discountCents?: number;
  creditCents?: number;
}) {
  return {
    baseAmountCents: quote.baseAmountCents ?? quote.cashCents,
    platformFeeCents: quote.platformFeeCents,
    clientTotalCents: quote.totalCents,
    discountCents: quote.discountCents ?? 0,
    creditCents: quote.creditCents ?? 0,
  };
}

// Helper to format date for MySQL
function formatDateForMySQL(date: Date): string {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

type Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;

// A proposal can be paid for until it is confirmed, declined or revoked.
const PAYABLE_PROPOSAL_STATUSES = [
  "pending",
  "accepted",
  "remittance_uploaded",
];

/**
 * The deposit an artist's proposal asks for. The sittings the server created
 * when the proposal was sent are the base; the artist's own figure can only
 * raise it (sittings hold whole dollars, so their sum can fall short).
 */
async function proposalDeposit(
  db: Database,
  conversation: { id: number; artistId: string },
  message: { metadata: string | null }
) {
  let meta: Record<string, any> = {};
  try {
    const parsed = JSON.parse(message.metadata || "{}");
    if (parsed && typeof parsed === "object") meta = parsed;
  } catch {
    /* ignore parse errors */
  }
  const listedIds: number[] = Array.isArray(meta.appointmentIds)
    ? meta.appointmentIds.filter((id: unknown) => Number.isInteger(id))
    : [];
  const sittings = listedIds.length
    ? (
        await db.query.appointments.findMany({
          where: and(
            inArray(schema.appointments.id, listedIds),
            eq(schema.appointments.conversationId, conversation.id),
            eq(schema.appointments.artistId, conversation.artistId)
          ),
        })
      ).filter(sitting => sitting.status !== "cancelled")
    : [];
  const sittingsCents = sittings.reduce(
    (sum, sitting) =>
      sum + Math.round(Number(sitting.depositAmount || 0) * 100),
    0
  );
  // metadata.depositAmount is stored in DOLLARS by handleConfirmBooking
  const stated = Number(meta.depositAmount);
  const statedCents =
    Number.isFinite(stated) && stated > 0 ? Math.round(stated * 100) : 0;
  const status = typeof meta.status === "string" ? meta.status : "";
  return {
    status,
    // A proposal whose sittings have all been cancelled is no longer open.
    payable:
      PAYABLE_PROPOSAL_STATUSES.includes(status) &&
      (listedIds.length === 0 || sittings.length > 0),
    sittingIds: sittings.map(sitting => sitting.id),
    cents: Math.max(sittingsCents, statedCents),
  };
}

function pendingSittings(db: Database, conversationId: number) {
  return db.query.appointments.findMany({
    where: and(
      eq(schema.appointments.conversationId, conversationId),
      eq(schema.appointments.status, "pending")
    ),
  });
}

/**
 * A paid deposit confirms every pending sitting in the conversation and marks
 * the given proposal confirmed, so the amount on the lead must cover both. The
 * token only names the lead; this is what ties the charge to what it confirms.
 */
async function assertDepositCoversBooking(
  db: Database,
  lead: { conversationId: number | null; depositAmount: number | null },
  messageId?: number
): Promise<number[]> {
  const mismatch = new Error(
    "Payment message does not belong to this booking."
  );
  if (!lead.conversationId) {
    if (messageId) throw mismatch;
    return [];
  }
  let proposalSittingIds: number[] | null = null;
  const conversation = await db.query.conversations.findFirst({
    where: eq(schema.conversations.id, lead.conversationId),
  });
  if (!conversation) throw mismatch;
  const outOfDate = new TRPCError({
    code: "CONFLICT",
    message:
      "This deposit link is out of date. Open the quote in your chat to pay.",
  });
  const paying = lead.depositAmount || 0;
  if (messageId) {
    const message = await db.query.messages.findFirst({
      where: eq(schema.messages.id, messageId),
    });
    if (
      !message ||
      message.conversationId !== conversation.id ||
      message.senderId !== conversation.artistId ||
      message.messageType !== "appointment_request"
    )
      throw mismatch;
    const proposal = await proposalDeposit(db, conversation, message);
    // An already confirmed proposal stays confirmed (a rescheduled sitting's
    // deposit); a declined or revoked one must not be brought back by paying.
    if (
      proposal.status !== "confirmed" &&
      (!proposal.payable || paying < proposal.cents)
    )
      throw outOfDate;
    proposalSittingIds = proposal.sittingIds;
  }
  const pending = await pendingSittings(db, conversation.id);
  const owedCents = pending.reduce(
    (sum, sitting) =>
      sum + Math.round(Number(sitting.depositAmount || 0) * 100),
    0
  );
  if (paying < owedCents) throw outOfDate;
  // The sittings this payment is priced on; the webhook confirms only these.
  return proposalSittingIds ?? pending.map(sitting => sitting.id);
}

export const funnelRouter = router({
  /**
   * Check if a slug is available
   * PUBLIC - no auth required
   */
  checkSlugAvailability: publicProcedure
    .input(z.object({ slug: z.string().max(200) }))
    .query(async ({ ctx, input }): Promise<SlugStatus> => {
      const db = await getDb();
      // No database is an outage, not a "taken" name: the page says it couldn't check.
      if (!db)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Database connection failed",
        });
      // Public, so a signed-in artist's own name reads "own" and anyone else's reads "taken".
      return slugStatus(db, input.slug, ctx.user?.id);
    }),

  /**
   * Get deposit info for client payment page
   * PUBLIC - no auth required (uses HMAC-signed token)
   */
  getDepositInfo: publicProcedure
    .input(z.object({ token: z.string() }))
    .query(async ({ input }) => {
      const { verifyDepositToken } = await import("../services/depositToken");
      const result = verifyDepositToken(input.token);
      if (!result.valid) {
        return null;
      }

      const db = await getDb();
      if (!db) return null;

      // Get lead with deposit info
      const lead = await db.query.leads.findFirst({
        where: eq(schema.leads.id, result.leadId),
      });

      if (!lead || !lead.depositAmount) {
        return null;
      }

      // Get artist info
      const artistSettingsRow = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, lead.artistId),
      });

      const artist = await db.query.users.findFirst({
        where: eq(schema.users.id, lead.artistId),
      });

      // Get payment method settings
      const paymentSettings = await db
        .select()
        .from(schema.paymentMethodSettings)
        .where(eq(schema.paymentMethodSettings.artistId, lead.artistId))
        .limit(1);

      const pms = paymentSettings[0];

      // Compute fee breakdown server-side (SSOT — fee engine is the authority)
      const { calculateTransactionFees, resolvePaymentTier } =
        await import("../domain/fees");
      const tier = await effectivePaymentTier(artistSettingsRow);
      const fees = calculateTransactionFees(lead.depositAmount, tier);

      return {
        proposalId: lead.id,
        cancellationPolicy: await readCancellationPolicy(lead.artistId),
        artistName:
          artistSettingsRow?.businessName ||
          artistSettingsRow?.displayName ||
          artist?.name ||
          "Artist",
        artistImage: artist?.avatar || undefined,
        businessCountry: artistSettingsRow?.businessCountry || "AU",
        clientName: lead.clientName || "Client",
        clientEmail: lead.clientEmail || "",
        projectType: requestType(lead.projectType) || undefined,
        selectedDate: lead.acceptedDate || "TBC",
        selectedTime: "TBC",
        depositAmount: lead.depositAmount,
        clientTotalCents: fees.clientTotalCents,
        platformFeeCents: fees.platformFeeCents,
        status: lead.depositVerifiedAt ? "deposit_verified" : lead.status,
        paymentMethods: {
          stripe: pms?.stripeEnabled === 1,
          paypal: false,
          bank: pms?.bankEnabled === 1,
          cash: pms?.cashEnabled === 1,
        },
        bankDetails:
          pms?.bankEnabled === 1 && artistSettingsRow
            ? {
                bankName: "Artist Bank", // Placeholder — could add to artistSettings
                accountName:
                  artistSettingsRow.businessName ||
                  artist?.name ||
                  "Account Holder",
                bsb: artistSettingsRow.bsb || "",
                accountNumber: artistSettingsRow.accountNumber || "",
              }
            : undefined,
      };
    }),

  /**
   * Create a Stripe Checkout Session for deposit payment
   * PUBLIC - no auth required (uses HMAC-signed token)
   */
  createDepositCheckout: publicProcedure
    .input(
      z.object({
        token: z.string(),
        messageId: z.number().optional(),
        returnUrl: z.string().optional(),
        policyShown,
      })
    )
    .mutation(async ({ input }) => {
      const { verifyDepositToken } = await import("../services/depositToken");
      const result = verifyDepositToken(input.token);
      if (!result.valid) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Invalid or expired deposit link",
        });
      }

      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      const lead = await db.query.leads.findFirst({
        where: eq(schema.leads.id, result.leadId),
      });

      if (!lead || !lead.depositAmount) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message:
            "This deposit could not be found. Ask your artist for a new link.",
        });
      }

      if (lead.depositVerifiedAt) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This deposit has already been paid.",
        });
      }

      const policy = await checkPolicyShown(lead.artistId, input.policyShown);

      // Get artist settings for Connect routing and tier (SSOT)
      const artistSettingsRow = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, lead.artistId),
      });
      const artist = await db.query.users.findFirst({
        where: eq(schema.users.id, lead.artistId),
      });

      // Fee calculation — per-transaction (§4.2), integer cents (§4.3)
      const {
        calculateTransactionFees,
        resolvePaymentTier,
        resolveDepositPercentage,
        roundCents,
      } = await import("../domain/fees");
      const tier = await effectivePaymentTier(artistSettingsRow);

      // ── Deposit % Enforcement (v2.3 §3) ──────────────────────
      // Free tier is locked at 25%. If the lead.depositAmount was
      // set lower (e.g., client-manipulated), reject it.
      const enforcedDepositPercent = resolveDepositPercentage(
        tier,
        artistSettingsRow?.depositPercentage ?? null
      );
      // Calculate what the minimum deposit SHOULD be based on tier rules
      // We need the day rate to validate. Get it from artist settings or lead total.
      const dayRateCents = (lead as any).totalAmountCents || lead.depositAmount;
      if (dayRateCents) {
        const minDepositCents = roundCents(
          dayRateCents * (enforcedDepositPercent / 100)
        );
        if (lead.depositAmount < minDepositCents) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              `This deposit ($${(lead.depositAmount / 100).toFixed(2)}) is below the minimum ` +
              `of $${(minDepositCents / 100).toFixed(2)}. Nothing was charged. Ask your artist for a new link.`,
          });
        }
      }

      const fees = calculateTransactionFees(lead.depositAmount, tier);

      const { createDepositPaymentIntent } =
        await import("../services/paymentIntents");

      if (
        !artistSettingsRow?.stripeConnectAccountId ||
        !(await artistCanAcceptPayments(artistSettingsRow))
      )
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Your artist needs to finish payment setup.",
        });
      if (lead.depositVerifiedAt)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This deposit has already been paid.",
        });
      const sittingIds = await assertDepositCoversBooking(
        db,
        lead,
        input.messageId
      );
      const { checkoutSittingKey } =
        await import("../services/proposalConfirmation");
      const checkoutResult = await createDepositPaymentIntent({
        leadId: lead.id,
        depositAmountCents: fees.baseAmountCents,
        platformFeeCents: fees.platformFeeCents,
        artistFeeCents: fees.artistFeeCents,
        clientTotalCents: fees.clientTotalCents,
        clientEmail: lead.clientEmail || "",
        artistName:
          artistSettingsRow?.businessName ||
          artistSettingsRow?.displayName ||
          artist?.name ||
          "Artist",
        depositToken: input.token,
        messageId: input.messageId,
        stripeConnectAccountId: artistSettingsRow?.stripeConnectAccountId,
        tier,
        appointmentIds: sittingIds,
        idempotencyKey: `lead-${lead.id}-deposit-${fees.clientTotalCents}-${checkoutSittingKey(sittingIds)}`,
      });
      await recordPolicyShown({
        policy,
        route: "deposit_link",
        artistId: lead.artistId,
        clientId: lead.clientId,
        refs: { leadId: lead.id },
      });

      return {
        url: null as string | null,
        clientSecret: checkoutResult.clientSecret,
        fees,
      };
    }),

  getBalanceInfo: publicProcedure
    .input(z.object({ bookingId: z.number(), token: z.string().optional() }))
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) return null;

      const booking = await db.query.appointments.findFirst({
        where: eq(schema.appointments.id, input.bookingId),
      });

      // a no-show keeps what was paid; there is nothing more to pay on it
      if (
        !booking ||
        booking.status === "cancelled" ||
        booking.status === "no-show"
      ) {
        return null;
      }

      // If token provided, verify it
      if (input.token) {
        const { verifyBalanceToken } = await import("../services/depositToken");
        const result = verifyBalanceToken(input.token);
        if (!result.valid || result.bookingId !== input.bookingId) return null;
      } else {
        // If no token, verify they are the client
        if (!ctx.user || ctx.user.id !== booking.clientId) {
          return null;
        }
      }

      const artistSettingsRow = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, booking.artistId),
      });

      const artist = await db.query.users.findFirst({
        where: eq(schema.users.id, booking.artistId),
      });

      const client = await db.query.users.findFirst({
        where: eq(schema.users.id, booking.clientId),
      });

      const paymentSettings = await db
        .select()
        .from(schema.paymentMethodSettings)
        .where(eq(schema.paymentMethodSettings.artistId, booking.artistId))
        .limit(1);

      const pms = paymentSettings[0];

      const { calculateTransactionFees, resolvePaymentTier } =
        await import("../domain/fees");
      const tier = await effectivePaymentTier(artistSettingsRow);
      const fees = calculateTransactionFees(
        booking.remainingBalanceCents || 0,
        tier
      );

      return {
        bookingId: booking.id,
        cancellationPolicy: await readCancellationPolicy(booking.artistId),
        // the sitting's clock, or the artist's for an older sitting that saved none
        sessionTimeZone: getBusinessTimezone(
          booking.timeZone || artistSettingsRow?.timeZone
        ),
        artistName:
          artistSettingsRow?.businessName ||
          artistSettingsRow?.displayName ||
          artist?.name ||
          "Artist",
        artistImage: artist?.avatar || undefined,
        businessCountry: artistSettingsRow?.businessCountry || "AU",
        clientName: client?.name || "Client",
        clientEmail: client?.email || "",
        projectType: booking.title || undefined,
        selectedDate: booking.startTime
          ? new Date(booking.startTime).toISOString()
          : "TBC",
        selectedTime: booking.startTime
          ? new Date(booking.startTime).toISOString()
          : "TBC",
        remainingBalanceCents: booking.remainingBalanceCents || 0,
        status: booking.paymentStatus,
        clientTotalCents: fees.clientTotalCents,
        platformFeeCents: fees.platformFeeCents,
        paymentMethods: {
          stripe: pms?.stripeEnabled === 1,
          paypal: false,
          bank: pms?.bankEnabled === 1,
          cash: pms?.cashEnabled === 1,
        },
        bankDetails:
          pms?.bankEnabled === 1 && artistSettingsRow
            ? {
                bankName: "Artist Bank",
                accountName:
                  artistSettingsRow.businessName ||
                  artist?.name ||
                  "Account Holder",
                bsb: artistSettingsRow.bsb || "",
                accountNumber: artistSettingsRow.accountNumber || "",
              }
            : undefined,
      };
    }),

  /**
   * Create a Stripe Checkout Session for balance payment.
   * PUBLIC — uses booking ID + token for auth.
   *
   * Validates: balance ≤ remaining (§4.5).
   * Supports morning-of auto-link and manual payment.
   */
  createBalanceCheckout: publicProcedure
    .input(
      z.object({
        bookingId: z.number(),
        balanceToken: z.string().optional(),
        returnUrl: z.string().optional(),
        policyShown,
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      // Get the booking
      const booking = await db.query.appointments.findFirst({
        where: eq(schema.appointments.id, input.bookingId),
      });
      // A missing booking, a link that does not match and a booking that is not the caller's are
      // refused alike, so nobody can learn which booking ids exist.
      const unavailable = () =>
        new TRPCError({
          code: "NOT_FOUND",
          message:
            "This payment link isn't available. Ask your artist for a new link.",
        });
      if (!booking) throw unavailable();

      // Verify token or auth
      if (input.balanceToken) {
        const { verifyBalanceToken } = await import("../services/depositToken");
        const tokenResult = verifyBalanceToken(input.balanceToken);
        if (!tokenResult.valid || tokenResult.bookingId !== input.bookingId) {
          throw unavailable();
        }
      } else {
        if (!ctx.user || ctx.user.id !== booking.clientId) {
          throw unavailable();
        }
      }

      const policy = await checkPolicyShown(
        booking.artistId,
        input.policyShown
      );
      const notePolicy = () =>
        recordPolicyShown({
          policy,
          route: "balance",
          artistId: booking.artistId,
          clientId: booking.clientId,
          refs: { bookingId: booking.id },
        });

      if (offersEnabled()) {
        const result = await withDatabaseTransaction(tx => startOfferBalance(tx, booking.id, booking.clientId, null));
        await notePolicy();
        return {url:null as string|null,clientSecret:result.clientSecret as string,fees:{...result,clientTotalCents:result.totalCents},remainingBalanceCents:result.cashCents,paymentMethods:{stripe:true,bank:false,cash:false}};
      }

      // Validate booking is in correct state
      if (booking.paymentStatus === "fully_paid") {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This booking has already been fully paid.",
        });
      }
      if (booking.paymentStatus === "refunded") {
        throw new TRPCError({
          code: "CONFLICT",
          message: "This booking has been refunded.",
        });
      }

      // Self-healing: backfill remainingBalanceCents for legacy appointments
      let remaining = booking.remainingBalanceCents;
      if (remaining === null || remaining === undefined) {
        // Legacy appointment — derive from price and deposit
        const expected =
          booking.totalExpectedAmountCents ||
          (booking.price ? booking.price * 100 : 0);
        const paid =
          booking.totalPaidAmountCents ||
          (booking.depositPaid ? (booking.depositAmount || 0) * 100 : 0);
        remaining = Math.max(0, expected - paid);

        // Persist the backfill so future calls don't need to recompute
        if (remaining > 0) {
          await db
            .update(schema.appointments)
            .set({
              remainingBalanceCents: remaining,
              totalExpectedAmountCents: expected || undefined,
              totalPaidAmountCents: paid || undefined,
              paymentStatus: booking.depositPaid
                ? ("deposit_paid" as any)
                : booking.paymentStatus,
            })
            .where(eq(schema.appointments.id, booking.id));
        }
      } else {
        remaining = remaining || 0;
      }

      if (remaining <= 0) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "No balance is left to pay on this booking.",
        });
      }

      // Get artist settings for tier + Connect
      const artistSettingsRow = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, booking.artistId),
      });
      const artist = await db.query.users.findFirst({
        where: eq(schema.users.id, booking.artistId),
      });
      const client = await db.query.users.findFirst({
        where: eq(schema.users.id, booking.clientId),
      });

      // Fee calculation — per-transaction on balance amount (§4.2)
      const {
        calculateTransactionFees,
        resolvePaymentTier,
        getAllowedPaymentMethods,
      } = await import("../domain/fees");

      const tier = await effectivePaymentTier(artistSettingsRow);
      const fees = calculateTransactionFees(remaining, tier);

      // Payment methods enforced at backend (card-only)
      const paymentMethods = getAllowedPaymentMethods(tier, false);

      const { createBalancePaymentIntent } =
        await import("../services/paymentIntents");

      if (
        !artistSettingsRow?.stripeConnectAccountId ||
        !(await artistCanAcceptPayments(artistSettingsRow))
      )
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Your artist needs to finish payment setup.",
        });
      // Made under the sitting's lock so it cannot cross with cash being recorded.
      const { openBalanceIntent } =
        await import("../services/paymentRequestClose");
      const checkoutResult = await openBalanceIntent(
        booking.id,
        remaining,
        fees.clientTotalCents,
        idempotencyKey =>
          createBalancePaymentIntent({
            bookingId: booking.id,
            balanceAmountCents: remaining,
            platformFeeCents: fees.platformFeeCents,
            artistFeeCents: fees.artistFeeCents,
            clientTotalCents: fees.clientTotalCents,
            clientEmail: client?.email || "",
            artistName:
              artistSettingsRow?.businessName ||
              artistSettingsRow?.displayName ||
              artist?.name ||
              "Artist",
            stripeConnectAccountId: artistSettingsRow?.stripeConnectAccountId,
            tier,
            balanceToken: input.balanceToken,
            idempotencyKey,
          })
      );
      if (!checkoutResult)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This balance has just changed. Refresh before paying.",
        });
      await notePolicy();

      return {
        url: null as string | null,
        clientSecret: checkoutResult.clientSecret,
        fees,
        remainingBalanceCents: remaining,
        paymentMethods,
      };
    }),

  /**
   * Confirm deposit payment (for non-Stripe methods: bank/cash)
   * PUBLIC - no auth required (uses HMAC-signed token)
   */
  confirmBalance: publicProcedure
    .input(
      z.object({
        bookingId: z.number().int().positive(),
        token: z.string().optional(),
        paymentMethod: z.enum(["bank", "cash"]),
        policyShown,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const database = await getDb();
      if (!database) throw new Error("Database connection failed");
      const booking = await database.query.appointments.findFirst({
        where: eq(schema.appointments.id, input.bookingId),
      });
      // Who may ask is checked first, and a missing booking is refused the same way, so a caller
      // without the link learns nothing about whether a booking exists or what it owes.
      const { verifyBalanceToken } = await import("../services/depositToken");
      const token = input.token ? verifyBalanceToken(input.token) : null;
      if (
        !booking ||
        (ctx.user?.id !== booking.clientId &&
          !(token?.valid && token.bookingId === booking.id))
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Invalid or expired balance link",
        });
      if (
        booking.status === "cancelled" ||
        booking.status === "no-show" ||
        (booking.remainingBalanceCents || 0) <= 0
      )
        throw new TRPCError({
          code: "CONFLICT",
          message: "This booking is not awaiting payment.",
        });
      const [settings] = await database
        .select()
        .from(schema.paymentMethodSettings)
        .where(eq(schema.paymentMethodSettings.artistId, booking.artistId));
      if (
        (input.paymentMethod === "bank"
          ? settings?.bankEnabled
          : settings?.cashEnabled) !== 1
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This payment method is not offered by your artist.",
        });
      const reported = await database.transaction(async tx => {
        const [locked] = await tx
          .select()
          .from(schema.appointments)
          .where(eq(schema.appointments.id, booking.id))
          .for("update");
        await cancelOfferBalance(tx,booking.id);
        const claim = JSON.stringify({
          type: "balance_claim",
          method: input.paymentMethod,
          status: "pending_verification",
        });
        if (locked.paymentProof === claim) return { success: true };
        await tx
          .update(schema.appointments)
          .set({ paymentProof: claim })
          .where(eq(schema.appointments.id, booking.id));
        await tellPaymentReported(tx, {
          kind: "balance",
          artistId: booking.artistId,
          clientId: booking.clientId,
          conversationId: booking.conversationId ?? null,
          amountCents: locked.remainingBalanceCents || 0,
          method: input.paymentMethod,
          url: booking.conversationId
            ? `/projects/${booking.conversationId}?session=${booking.id}`
            : "/calendar",
          data: { appointmentId: booking.id },
        });
        return { success: true };
      });
      await recordPolicyShown({
        policy: await policyStillShown(booking.artistId, input.policyShown),
        route: "balance_reported",
        artistId: booking.artistId,
        clientId: booking.clientId,
        refs: { bookingId: booking.id },
      });
      return reported;
    }),

  confirmDeposit: publicProcedure
    .input(
      z.object({
        token: z.string(),
        paymentMethod: z.enum(["bank", "cash"]),
        proofUrl: z.string().optional(),
        policyShown,
      })
    )
    .mutation(async ({ input }) => {
      const { verifyDepositToken } = await import("../services/depositToken");
      const result = verifyDepositToken(input.token);
      if (!result.valid) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Invalid or expired deposit link",
        });
      }

      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      const lead = await db.query.leads.findFirst({
        where: eq(schema.leads.id, result.leadId),
      });
      if (!lead || lead.depositVerifiedAt)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This deposit is no longer awaiting payment.",
        });
      const [settings] = await db
        .select()
        .from(schema.paymentMethodSettings)
        .where(eq(schema.paymentMethodSettings.artistId, lead.artistId));
      if (
        (input.paymentMethod === "bank"
          ? settings?.bankEnabled
          : settings?.cashEnabled) !== 1
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This payment method is not offered by your artist.",
        });
      const method =
        input.paymentMethod === "bank" ? "bank_transfer" : "cash";
      const reported = await db.transaction(async tx => {
        // Judged on the locked request, so a double tap or a payment landing now is told once.
        const [locked] = await tx
          .select()
          .from(schema.leads)
          .where(eq(schema.leads.id, result.leadId))
          .for("update");
        if (!locked || locked.depositVerifiedAt)
          throw new TRPCError({
            code: "CONFLICT",
            message: "This deposit is no longer awaiting payment.",
          });
        const repeated =
          locked.status === "deposit_pending" &&
          locked.depositMethod === method &&
          !!locked.depositClaimedAt;
        const now = formatDateForMySQL(new Date());
        // Marked as waiting: the artist checks their account, or takes the cash, and confirms it.
        if (!repeated || input.proofUrl)
          await tx
            .update(schema.leads)
            .set({
              depositMethod: method,
              depositClaimedAt: now,
              ...(input.paymentMethod === "bank"
                ? { depositProof: input.proofUrl || null }
                : {}),
              status: "deposit_pending",
              updatedAt: now,
            })
            .where(eq(schema.leads.id, locked.id));
        if (!repeated)
          await tellPaymentReported(tx, {
            kind: "deposit",
            artistId: locked.artistId,
            clientId: locked.clientId,
            clientName: locked.clientName,
            conversationId: locked.conversationId,
            amountCents: locked.depositAmount || 0,
            method: input.paymentMethod,
            url: `/lead/${locked.id}`,
            data: { leadId: locked.id },
          });
        return { success: true };
      });
      await recordPolicyShown({
        policy: await policyStillShown(lead.artistId, input.policyShown),
        route: "deposit_reported",
        artistId: lead.artistId,
        clientId: lead.clientId,
        refs: { leadId: lead.id },
      });
      return reported;
    }),

  /**
   * Generate a secure deposit link for a lead
   * PROTECTED - only artists can generate deposit links
   */
  generateDepositLink: protectedProcedure
    .input(
      z.object({
        leadId: z.number(),
        depositAmount: z.number().min(100), // Minimum $1.00 in cents
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      // Verify lead belongs to this artist
      const lead = await db.query.leads.findFirst({
        where: and(
          eq(schema.leads.id, input.leadId),
          eq(schema.leads.artistId, ctx.user.id)
        ),
      });

      if (!lead) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This request could not be found.",
        });
      }

      // Update deposit amount on lead
      const now = formatDateForMySQL(new Date());
      await db
        .update(schema.leads)
        .set({
          depositAmount: input.depositAmount,
          depositRequestedAt: now,
          status: "deposit_requested" as any,
          updatedAt: now,
        })
        .where(eq(schema.leads.id, input.leadId));

      // Generate secure token
      const { createDepositToken } = await import("../services/depositToken");
      const token = createDepositToken(input.leadId);

      const baseUrl =
        process.env.APP_URL ||
        process.env.VITE_APP_URL ||
        "https://www.tattoi.app";
      const depositUrl = `${baseUrl}/deposit/${token}`;

      return { url: depositUrl, token };
    }),

  /**
   * Get deposit link for the current client
   * PROTECTED - clients can get their own deposit link
   */
  getClientDepositLink: protectedProcedure
    .input(
      z.object({
        conversationId: z.number(),
        messageId: z.number().optional(),
        appointmentId: z.number().optional(), // For rescheduled appointments — reads per-sitting deposit
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      // Get the conversation
      const conversation = await db.query.conversations.findFirst({
        where: eq(schema.conversations.id, input.conversationId),
      });

      // Missing and not the caller's are refused alike, so conversation ids cannot be probed.
      if (!conversation || conversation.clientId !== ctx.user.id)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This conversation could not be found.",
        });

      // Both ids come from the client, so each must belong to this
      // conversation before any deposit figure is read from it.
      const proposalMsg = input.messageId
        ? await db.query.messages.findFirst({
            where: eq(schema.messages.id, input.messageId),
          })
        : undefined;
      if (
        input.messageId &&
        (!proposalMsg ||
          proposalMsg.conversationId !== conversation.id ||
          proposalMsg.senderId !== conversation.artistId ||
          proposalMsg.messageType !== "appointment_request")
      ) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Not authorized" });
      }
      const proposal = proposalMsg
        ? await proposalDeposit(db, conversation, proposalMsg)
        : null;
      const sitting = input.appointmentId
        ? await db.query.appointments.findFirst({
            where: eq(schema.appointments.id, input.appointmentId),
          })
        : undefined;
      if (
        input.appointmentId &&
        (!sitting ||
          sitting.artistId !== conversation.artistId ||
          sitting.clientId !== ctx.user.id ||
          sitting.conversationId !== conversation.id)
      ) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Not authorized" });
      }

      // An open proposal is always paid in full; the sitting id sent with it
      // never changes the amount. A single sitting is charged on its own only
      // when the artist moved it and it is waiting for a new deposit.
      const payingProposal = proposal?.payable ? proposal : null;
      if (!payingProposal && proposalMsg && !sitting)
        throw new TRPCError({
          code: "CONFLICT",
          message: "This quote is no longer awaiting a deposit.",
        });
      if (!payingProposal && sitting) {
        const awaitingDeposit =
          sitting.status === "pending" &&
          !sitting.depositPaid &&
          sitting.paymentStatus === "pending_deposit" &&
          Number(sitting.depositAmount) > 0 &&
          (!proposal || proposal.sittingIds.includes(sitting.id)) &&
          !!(await db.query.appointmentLogs.findFirst({
            where: and(
              eq(schema.appointmentLogs.appointmentId, sitting.id),
              eq(schema.appointmentLogs.action, "rescheduled"),
              eq(schema.appointmentLogs.performedBy, conversation.artistId)
            ),
          }));
        if (!awaitingDeposit)
          throw new TRPCError({
            code: "CONFLICT",
            message: "This sitting is not awaiting a deposit.",
          });
      }

      // Paying confirms every pending sitting in the conversation, so none
      // may be left outside what this deposit is priced on.
      const coveredIds = payingProposal
        ? payingProposal.sittingIds
        : sitting
          ? [sitting.id]
          : [];
      const uncovered = (await pendingSittings(db, conversation.id)).some(
        row => !coveredIds.includes(row.id)
      );
      if (uncovered)
        throw new TRPCError({
          code: "CONFLICT",
          message:
            proposalMsg || sitting
              ? "You have other dates on hold with this artist. Ask them to withdraw the quotes you are not taking, then pay again."
              : "Open the quote you are paying for, then try again.",
        });

      // Get the lead from the conversation
      let lead = undefined;

      if (conversation.leadId) {
        const existingLead = await db.query.leads.findFirst({
          where: eq(schema.leads.id, conversation.leadId),
        });
        // Only reuse the lead if a deposit hasn't already been paid on it.
        // If a deposit was paid, this is a new project proposal in the same chat.
        if (existingLead && !existingLead.depositVerifiedAt) {
          lead = existingLead;
        }
      }

      // If no lead exists for this conversation, create one on the fly
      if (!lead) {
        const clientUser = await db.query.users.findFirst({
          where: eq(schema.users.id, conversation.clientId!),
        });

        if (!clientUser) throw new Error("Client user not found");

        const [insertResult] = await db.insert(schema.leads).values({
          artistId: conversation.artistId,
          clientId: clientUser.id,
          clientName: clientUser.name || "Unknown Client",
          clientEmail: clientUser.email || `client-${clientUser.id}@calendair`,
          clientFirstName: clientUser.name?.split(" ")[0],
          clientLastName: clientUser.name?.split(" ").slice(1).join(" "),
          source: "direct_message",
          status: "deposit_requested",
          conversationId: conversation.id,
        });

        const newLeadId = insertResult.insertId;

        // Update the conversation to link the new lead
        await db
          .update(schema.conversations)
          .set({ leadId: newLeadId })
          .where(eq(schema.conversations.id, conversation.id));

        const getNewLead = await db.query.leads.findFirst({
          where: eq(schema.leads.id, newLeadId),
        });

        if (!getNewLead) throw new Error("Failed to create lead");
        lead = getNewLead;
      }

      // Derive deposit amount from: open proposal → rescheduled sitting → percentage engine → flat fallback
      {
        let depositCents: number | null = null;

        if (payingProposal) {
          depositCents = payingProposal.cents || null;
        } else if (sitting) {
          // appointmentService allocates per-sitting deposit in dollars
          depositCents = Math.round(Number(sitting.depositAmount) * 100);
        }

        // Priority 2: Percentage-based calculation from fee engine
        if (!depositCents && !lead.depositAmount) {
          const artistSettingsRow = await db.query.artistSettings.findFirst({
            where: eq(schema.artistSettings.userId, lead.artistId),
          });
          const { resolvePaymentTier, resolveDepositPercentage, roundCents } =
            await import("../domain/fees");
          const tier = await effectivePaymentTier(artistSettingsRow);
          const depositPercent = resolveDepositPercentage(
            tier,
            artistSettingsRow?.depositPercentage ?? null
          );

          // If we have a total project cost from the lead, use percentage
          const totalCents = (lead as any).totalAmountCents;
          if (totalCents && totalCents > 0) {
            depositCents = roundCents(totalCents * (depositPercent / 100));
          } else if (artistSettingsRow?.depositAmount) {
            // Last resort: legacy flat-rate from artist settings (converted to cents)
            depositCents = Math.round(
              (artistSettingsRow.depositAmount as number) * 100
            );
          }
        }

        // Update lead if we derived a new deposit amount
        if (
          depositCents &&
          depositCents > 0 &&
          depositCents !== lead.depositAmount
        ) {
          const now = formatDateForMySQL(new Date());
          await db
            .update(schema.leads)
            .set({
              depositAmount: depositCents,
              depositRequestedAt: now,
              updatedAt: now,
            })
            .where(eq(schema.leads.id, lead.id));
          // Update local reference so token generation uses correct value
          (lead as any).depositAmount = depositCents;
        }
      }

      // Generate token
      const { createDepositToken } = await import("../services/depositToken");
      const token = createDepositToken(lead.id);
      const baseUrl =
        process.env.APP_URL ||
        process.env.VITE_APP_URL ||
        "https://www.tattoi.app";

      let depositUrl = `${baseUrl}/deposit/${token}`;
      if (input.messageId) {
        depositUrl += `?messageId=${input.messageId}`;
      }

      return { url: depositUrl };
    }),

  /**
   * Get artist profile for public funnel display
   * PUBLIC - no auth required
   */
  getArtistBySlug: publicProcedure
    .input(z.object({ slug: z.string() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return null;

      // Find artist settings by slug; a name the artist moved away from still finds them
      const found = await findArtistBySlug(db, input.slug);
      const settings = found?.settings;

      if (!settings || !settings.funnelEnabled) {
        return null;
      }

      // Get artist user info
      const artist = await db.query.users.findFirst({
        where: eq(schema.users.id, settings.userId),
      });

      if (!artist) {
        return null;
      }

      // Check for active products and seminars
      const activeProducts = await db.query.products.findMany({
        where: and(
          eq(schema.products.artistId, artist.id),
          eq(schema.products.ownerType, "artist"),
          eq(schema.products.isActive, 1)
        ),
        columns: { id: true },
        limit: 1,
      });

      const activeSeminars = await db.query.seminars.findMany({
        where: and(
          eq(schema.seminars.artistId, artist.id),
          eq(schema.seminars.isActive, 1)
        ),
        columns: { id: true },
        limit: 1,
      });

      return {
        id: artist.id,
        displayName:
          settings.businessName ||
          settings.displayName ||
          artist.name ||
          "Artist",
        profileImage: artist.avatar || null,
        bio: artist.bio || settings.funnelWelcomeMessage || "Tattoo Artist",
        city: settings.showCity ? artist.city || null : null,
        instagramUsername: artist.instagramUsername || null,
        facebookName: artist.facebookName || null,
        slug: settings.publicSlug,
        ...(found?.movedTo ? { movedTo: found.movedTo } : {}),
        hasProducts: activeProducts.length > 0,
        hasSeminars: activeSeminars.length > 0,
        funnelTheme: settings.funnelTheme || "light",
        funnelBannerUrl: settings.funnelBannerUrl || null,
        styleOptions: settings.styleOptions
          ? JSON.parse(settings.styleOptions)
          : [],
        placementOptions: settings.placementOptions
          ? JSON.parse(settings.placementOptions)
          : [],
        budgetRanges: settings.budgetRanges
          ? JSON.parse(settings.budgetRanges)
          : [],
      };
    }),

  /**
   * Get leads for artist dashboard
   * PROTECTED - requires authentication
   */
  getLead: artistProcedure
    .input(z.object({ leadId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database unavailable.");
      const lead = await db.query.leads.findFirst({
        where: and(
          eq(schema.leads.id, input.leadId),
          eq(schema.leads.artistId, ctx.user.id)
        ),
      });
      if (!lead)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This request could not be found.",
        });
      const list = (value: string | null): string[] => {
        try {
          const parsed: unknown = JSON.parse(value || "[]");
          return Array.isArray(parsed)
            ? parsed.filter((item): item is string => typeof item === "string")
            : [];
        } catch {
          return [];
        }
      };
      return {
        ...lead,
        projectType: requestType(lead.projectType),
        stylePreferences: list(lead.stylePreferences),
        referenceImages: list(lead.referenceImages),
        bodyPlacementImages: list(lead.bodyPlacementImages),
        preferredMonths: list(lead.preferredMonths),
      };
    }),
  getLeads: protectedProcedure
    .input(
      z.object({
        status: z
          .enum([
            "new",
            "contacted",
            "qualified",
            "proposal_sent",
            "converted",
            "lost",
            "archived",
          ])
          .optional(),
        limit: z.number().min(1).max(100).default(50),
        offset: z.number().min(0).default(0),
      })
    )
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return { leads: [], total: 0 };

      const { user } = ctx;

      let query = db.query.leads.findMany({
        where: input.status
          ? and(
              eq(schema.leads.artistId, user.id),
              eq(schema.leads.status, input.status as any)
            )
          : eq(schema.leads.artistId, user.id),
        orderBy: [desc(schema.leads.createdAt)],
        limit: input.limit,
        offset: input.offset,
      });

      const leadsResult = await query;

      // Parse JSON fields
      // Parse JSON fields safely and ensure all fields are included
      const parsedLeads = leadsResult.map(lead => {
        const leadObj = lead as any;
        return {
          ...leadObj,
          projectType: requestType(lead.projectType),
          derivedTags: lead.derivedTags
            ? JSON.parse(lead.derivedTags as string)
            : [],
          stylePreferences: lead.stylePreferences
            ? JSON.parse(lead.stylePreferences as string)
            : [],
          referenceImages: lead.referenceImages
            ? JSON.parse(lead.referenceImages as string)
            : [],
          preferredMonths: lead.preferredMonths
            ? JSON.parse(lead.preferredMonths as string)
            : [],
          bodyPlacementImages: lead.bodyPlacementImages
            ? JSON.parse(lead.bodyPlacementImages as string)
            : [],
        };
      });

      return {
        leads: parsedLeads,
        total: parsedLeads.length,
      };
    }),

  /**
   * Update lead status
   * PROTECTED - requires authentication
   */
  updateLeadStatus: protectedProcedure
    .input(
      z.object({
        leadId: z.number(),
        status: z.enum([
          "new",
          "contacted",
          "qualified",
          "proposal_sent",
          "converted",
          "lost",
          "archived",
        ]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database connection failed");

      const { user } = ctx;
      const now = formatDateForMySQL(new Date());

      // Verify lead belongs to artist
      const lead = await db.query.leads.findFirst({
        where: and(
          eq(schema.leads.id, input.leadId),
          eq(schema.leads.artistId, user.id)
        ),
      });

      if (!lead) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This request could not be found.",
        });
      }

      // Update status
      await db
        .update(schema.leads)
        .set({
          status: input.status as any,
          updatedAt: now,
        })
        .where(eq(schema.leads.id, input.leadId));

      return { success: true };
    }),

  /**
   * Update artist funnel settings
   * PROTECTED - requires authentication
   */
  updateFunnelSettings: protectedProcedure
    .input(
      z.object({
        publicSlug: z.string().min(3).max(50).optional(),
        funnelEnabled: z.boolean().optional(),
        funnelTheme: z.string().max(10).optional(),
        funnelBannerUrl: z.string().nullable().optional(),
        styleOptions: z.array(z.string()).optional(),
        placementOptions: z.array(z.string()).optional(),
        budgetRanges: z
          .array(
            z.object({
              label: z.string(),
              min: z.number(),
              max: z.number().nullable(),
            })
          )
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { user } = ctx;
      // One transaction: the link name is claimed under the artist's settings row lock (format,
      // reserved words and other artists checked only when it changes), then the rest is written.
      // Run again once if InnoDB picks it as a deadlock victim: everything in it was rolled back.
      await retryOnDeadlock(() => withDatabaseTransaction(async db => {
        const now = formatDateForMySQL(new Date());
        if (input.publicSlug !== undefined)
          await claimSlug(user.id, input.publicSlug);

        // Get or create artist settings
        const settings = await db.query.artistSettings.findFirst({
          where: eq(schema.artistSettings.userId, user.id),
        });

        const updateData: any = {
          updatedAt: now,
        };

        if (input.funnelEnabled !== undefined) {
          updateData.funnelEnabled = input.funnelEnabled;
        }
        if (input.funnelTheme !== undefined) {
          updateData.funnelTheme = input.funnelTheme;
        }
        if (input.funnelBannerUrl !== undefined) {
          updateData.funnelBannerUrl = input.funnelBannerUrl;
        }
        if (input.styleOptions !== undefined) {
          updateData.styleOptions = JSON.stringify(input.styleOptions);
        }
        if (input.placementOptions !== undefined) {
          updateData.placementOptions = JSON.stringify(input.placementOptions);
        }
        if (input.budgetRanges !== undefined) {
          updateData.budgetRanges = JSON.stringify(input.budgetRanges);
        }

        if (settings) {
          await db
            .update(schema.artistSettings)
            .set(updateData)
            .where(eq(schema.artistSettings.userId, user.id));
        } else {
          // Insert new artistSettings with required fields
          await db.insert(schema.artistSettings).values({
            userId: user.id,
            workSchedule: JSON.stringify([]), // Required field - empty default
            services: JSON.stringify([]), // Required field - empty default
            publicSlug: null,
            funnelEnabled: updateData.funnelEnabled ?? 0,
            funnelTheme: updateData.funnelTheme || "light",
            funnelBannerUrl: updateData.funnelBannerUrl || null,
            styleOptions: updateData.styleOptions || null,
            placementOptions: updateData.placementOptions || null,
            budgetRanges: updateData.budgetRanges || null,
            createdAt: now,
            updatedAt: now,
          });
        }
      }));

      return { success: true };
    }),

  /**
   * Get artist funnel settings
   * PROTECTED - requires authentication
   */
  getFunnelSettings: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return null;

    const { user } = ctx;

    const settings = await db.query.artistSettings.findFirst({
      where: eq(schema.artistSettings.userId, user.id),
    });

    if (!settings) {
      return {
        publicSlug: null,
        funnelEnabled: false,
        funnelTheme: "light",
        funnelBannerUrl: null,
        styleOptions: [],
        placementOptions: [],
        budgetRanges: [],
      };
    }

    return {
      publicSlug: settings.publicSlug,
      funnelEnabled: settings.funnelEnabled,
      funnelTheme: settings.funnelTheme || "light",
      funnelBannerUrl: settings.funnelBannerUrl || null,
      styleOptions: settings.styleOptions
        ? JSON.parse(settings.styleOptions)
        : [],
      placementOptions: settings.placementOptions
        ? JSON.parse(settings.placementOptions)
        : [],
      budgetRanges: settings.budgetRanges
        ? JSON.parse(settings.budgetRanges)
        : [],
    };
  }),

  /**
   * Upload an image without auth (for public booking form)
   * PUBLIC - rate limited at route level
   */
  uploadPublicImage: publicProcedure
    .input(
      z.object({
        // a 10 MB photo is about 13.4 million characters of base64; saveRequestImage checks the bytes
        base64: z.string().max(14_000_000),
        // kept for older callers and ignored: the stored name and folder come from the photo itself
        filename: z.string().max(255),
        folder: z.string().max(50).default("consultations"),
      })
    )
    .mutation(async ({ input }) => {
      const { MediaService, MediaUploadError } =
        await import("../services/media.service");
      try {
        const url = await MediaService.saveRequestImage(input.base64);
        return { url, success: true };
      } catch (error) {
        if (error instanceof MediaUploadError)
          throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        throw error;
      }
    }),

  /**
   * Submit a public booking form (link in bio / Instagram flow)
   * PUBLIC - no auth required
   *
   * Creates: lead + consultation + conversation + LLM summary message
   * Returns a leadToken (signed JWT) for claiming during auth
   */
  submitPublicBooking: publicProcedure
    .input(
      z.object({
        artistSlug: z.string(),
        requestId: z.string().uuid().optional(),
        // Personal info
        firstName: z.string().trim().min(1).max(100),
        lastName: z.string().trim().min(1).max(100),
        // Optional: a request without a number is still a request. An empty field reads as none.
        phone: z
          .string()
          .trim()
          .transform(value => value.replace(/[()\s.-]/g, ""))
          .pipe(
            z
              .string()
              .max(20, "Enter a phone number of at most 20 characters.")
              .transform(value => value || null)
          )
          .optional(),
        email: z.string().trim().email().max(320),
        // Both are enforced in the handler so every caller gets the plain message.
        birthdate: z.string().optional(),
        acceptedTerms: z.boolean().optional(),
        gender: z.enum(["male", "female", "other"]).optional(),
        // Booking details
        description: z.string().min(10),
        styles: z.array(z.string()).min(1),
        placement: z.string().optional(),
        size: z.string().optional(),
        timeframe: z.string().optional(),
        // at most 10 photos across both lists, each ours or the artist's own work (checkRequestPhotos)
        referenceUrls: z.array(z.string().max(2048)).max(10).optional(),
        placementUrls: z.array(z.string().max(2048)).max(10).optional(),
        // A preferred time from the artist's public openings, for one of their services. Checked
        // against the openings again here; it holds nothing and takes no money.
        requestedStart: z.string().datetime({ offset: true }).optional(),
        requestedService: z.string().trim().min(1).max(255).optional(),
      })
    )
    .mutation(async ({ input }) => {
      // A picked time is checked against the page's openings before the transaction: that read may
      // wait on the artist's connected calendar, which must never hold the artist's lock (every
      // booking and payment write takes it) or a pooled connection. Refused only after the replay
      // branch below, so a retry of a request already sent still gets its answer.
      const picked = await pickedOpening(input);
      // 1. Look up artist by slug. A name an artist moved away from still reaches that artist (and
      // only them: no one else can take it), so a form opened from an old link is not lost. Read
      // before the transaction, so the artist's lock is its first statement: InnoDB fixes a
      // transaction's snapshot at its first plain read, so every plain read after the lock (the
      // retry lookup, the diary) sees what the request we waited for committed.
      const pool = await getDb();
      const found = pool
        ? await findArtistBySlug(pool, input.artistSlug)
        : null;
      return withDatabaseTransaction(async db => {
        const { calendarDateInTimeZone, isAdult, UNDERAGE_MESSAGE } =
          await import("../../shared/age");
        const { TRPCError } = await import("@trpc/server");
        if (input.acceptedTerms !== true)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Please agree to the Terms of Service and Privacy Policy to send your request.",
          });
        const birthdate = input.birthdate?.trim();
        const jwt = (await import("jsonwebtoken")).default;
        const JWT_SECRET = getAuthSecret();

        const notFound = () =>
          new TRPCError({
            code: "NOT_FOUND",
            message: "This booking page could not be found.",
          });
        const named = found?.settings;
        if (!named) throw notFound();
        // "Today" is the date at the artist's studio, not the server's.
        if (!isAdult(birthdate, calendarDateInTimeZone(named.timeZone)))
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: UNDERAGE_MESSAGE,
          });
        const artistId = named.userId;
        // The transaction's first statement (see above).
        const [artist] = await db
          .select({ id: schema.users.id, role: schema.users.role })
          .from(schema.users)
          .where(eq(schema.users.id, artistId))
          .limit(1)
          .for("update");
        if (!artist || !["artist", "admin"].includes(artist.role))
          throw new TRPCError({
            code: "CONFLICT",
            message: "This artist is not available for booking requests.",
          });
        // the artist's settings as they are now, under the lock (paused page, hours, time zone)
        const settings = await db.query.artistSettings.findFirst({
          where: eq(schema.artistSettings.userId, artistId),
        });
        if (!settings) throw notFound();
        const sourceDetails = `/book/${input.artistSlug}${input.requestId ? `#${input.requestId}` : ""}`;
        if (input.requestId) {
          // A plain read after the artist's lock, so it sees the original of a retry that waited
          // behind it (and no lock on the artist's leads, which a claim of one of them takes).
          const previous = await db.query.leads.findFirst({
            where: and(
              eq(schema.leads.artistId, artistId),
              eq(schema.leads.sourceDetails, sourceDetails),
              eq(schema.leads.clientEmail, input.email.toLowerCase())
            ),
          });
          // A retry answers with the request already sent, and sends no second email. It never reads
          // whether the address has an account: the answer is the same for every email.
          if (previous?.conversationId && previous.consultationId) {
            return {
              success: true,
              leadId: previous.id,
              conversationId: previous.conversationId,
              leadToken: jwt.sign(
                {
                  leadId: previous.id,
                  email: input.email.toLowerCase(),
                  conversationId: previous.conversationId,
                },
                JWT_SECRET,
                { expiresIn: "7d" }
              ),
              emailAvailable: emailAvailable(),
            };
          }
        }

        // A paused booking page takes no new request; a retry of one already sent was answered above.
        assertTakingRequests(settings);

        // A picked time must have been one of the artist's openings for that service, still be free
        // in the database under the artist's lock (no connected calendar here), and sit inside their hours.
        let requestedStart: Date | null = null;
        if (input.requestedStart !== undefined) {
          const start = new Date(input.requestedStart);
          const opening =
            picked && picked.artistId === artistId && input.requestedService
              ? await openingStillFree(
                  db,
                  settings,
                  input.requestedService,
                  start
                )
              : null;
          if (!opening || opening.minutes !== picked?.minutes)
            throw new TRPCError({ code: "CONFLICT", message: OPENING_GONE });
          requireWithinArtistHours(settings, [
            { start, end: new Date(+start + opening.minutes * 60000) },
          ]);
          requestedStart = start;
        }

        // 2. At most 10 photos, each uploaded here or the artist's own work; duplicates dropped.
        const photos = await checkRequestPhotos(
          db,
          artistId,
          input.referenceUrls ?? [],
          input.placementUrls ?? []
        );

        const now = new Date();
        const nowFormatted = formatDateForMySQL(now);
        const fullName = `${input.firstName} ${input.lastName}`;

        // 3. Build lead data
        const flatData = {
          name: fullName,
          email: input.email.toLowerCase(),
          ...(input.phone ? { phone: input.phone } : {}),
          projectType: "Tattoo Consultation",
          projectDescription: input.description,
          stylePreferences: input.styles,
          placement: input.placement,
          estimatedSize: input.size,
          preferredTimeframe: input.timeframe,
          urgency: "flexible" as const,
        };

        const derivedTags = deriveTagLabels(flatData);
        const priorityScore = calculatePriorityScore({
          ...flatData,
          createdAt: now,
        });
        const priorityTier = getPriorityTier(priorityScore);
        const estimatedValue = estimateLeadValue(flatData);

        // 4. Create lead
        const [newLead] = await db.insert(schema.leads).values({
          artistId,
          source: "funnel",
          sourceDetails,
          status: "new",
          // Typing an email proves nothing: the lead, consultation and conversation stay
          // unlinked until the emailed link, Google or the account's own password claims them.
          clientId: null,
          clientName: fullName,
          clientFirstName: input.firstName,
          clientLastName: input.lastName,
          clientEmail: input.email.toLowerCase(),
          clientPhone: input.phone ?? null,
          clientBirthdate: birthdate || null,
          clientGender: input.gender || null,
          projectType: "Tattoo Consultation",
          projectDescription: input.description,
          stylePreferences: JSON.stringify(input.styles),
          referenceImages: photos.referenceUrls.length
            ? JSON.stringify(photos.referenceUrls)
            : null,
          bodyPlacementImages: photos.placementUrls.length
            ? JSON.stringify(photos.placementUrls)
            : null,
          placement: input.placement || null,
          estimatedSize: input.size || null,
          preferredTimeframe: input.timeframe || null,
          urgency: "flexible",
          derivedTags: JSON.stringify(derivedTags),
          priorityScore,
          priorityTier,
          estimatedValue,
          requestedStartsAt: requestedStart
            ? formatDateForMySQL(requestedStart)
            : null,
          createdAt: nowFormatted,
          updatedAt: nowFormatted,
        });

        const leadId = newLead.insertId;

        // 5. Create consultation
        const [consultation] = await db.insert(schema.consultations).values({
          artistId,
          clientId: null,
          leadId,
          subject: `Booking request from ${fullName}`,
          description: input.description,
          status: "pending",
          createdAt: nowFormatted,
          updatedAt: nowFormatted,
        });

        // 6. Create conversation
        const [conversation] = await db.insert(schema.conversations).values({
          artistId,
          clientId: null,
          leadId,
          pinnedConsultationId: consultation.insertId,
          createdAt: nowFormatted,
        });

        const conversationId = conversation.insertId;

        // Update lead with conversation and consultation IDs
        await db
          .update(schema.leads)
          .set({
            conversationId,
            consultationId: consultation.insertId,
          })
          .where(eq(schema.leads.id, leadId));

        await db
          .update(schema.consultations)
          .set({ conversationId })
          .where(eq(schema.consultations.id, consultation.insertId));
        // The preferred time goes with the description, above the fact lines the thread reads
        // from the end (readRequestSummary), on the artist's own clock.
        const preferredLine = requestedStart
          ? `\nPreferred time: ${input.requestedService}, ${formatInTimeZone(
              requestedStart,
              getBusinessTimezone(settings.timeZone || undefined),
              "EEE d MMM, h:mm a"
            )} (not held)`
          : "";
        const summaryText = `New booking request from ${fullName}\n\n${input.description}${preferredLine}\nStyle: ${input.styles.join(", ")}\nPlacement: ${input.placement || "To discuss"}\nSize: ${input.size || "To discuss"}\nTimeframe: ${input.timeframe || "Flexible"}`;
        // The prose stays for older apps; the metadata is what the thread reads now. Written with the
        // artist's id (no client user exists yet); a claim moves it to the client (linkLeadToUser).
        await db.insert(schema.messages).values({
          conversationId,
          senderId: artistId,
          messageType: "system",
          content: summaryText,
          metadata: JSON.stringify({
            type: "booking_request",
            leadId,
            consultationId: consultation.insertId,
            size: input.size || null,
            timeframe: input.timeframe || null,
            styles: input.styles,
            placement: input.placement || null,
            photoCount:
              photos.referenceUrls.length + photos.placementUrls.length,
            from: "client",
          }),
          createdAt: nowFormatted,
        });
        for (const [type, images, label] of [
          ["reference_grid", photos.referenceUrls, "Reference Images"],
          ["placement_grid", photos.placementUrls, "Placement Photos"],
        ] as const) {
          if (images?.length)
            await db.insert(schema.messages).values({
              conversationId,
              senderId: artistId,
              messageType: "system",
              content: JSON.stringify({ type, images, label }),
              createdAt: nowFormatted,
            });
        }
        await db.insert(schema.notificationOutbox).values({
          eventType: "push_message",
          status: "pending",
          payloadJson: JSON.stringify({
            targetUserId: artistId,
            title: "New booking request",
            body: "You have a new booking request",
            data: { conversationId, url: `/chat/${conversationId}` },
          }),
        });

        // The typed address gets one emailed link to follow the request (at most 3 a day per address).
        // Only the row id goes in the outbox; the link is rebuilt from the row when it is sent.
        await issueClaimLink(db, {
          leadId,
          email: input.email.toLowerCase(),
          now,
        });

        // 11. Sign a lead token. It proves this submission only (Google claim, or the password of an
        // existing client account); it is not a sign-in credential.
        const leadToken = jwt.sign(
          { leadId, email: input.email.toLowerCase(), conversationId },
          JWT_SECRET,
          { expiresIn: "7d" }
        );

        return {
          success: true,
          leadId,
          conversationId,
          leadToken,
          // about this server only: never whether this address was emailed or has an account
          emailAvailable: emailAvailable(),
        };
      });
    }),

  // ═══════════════════════════════════════════════════════════
  //  PAYMENT REQUEST ENDPOINTS — Artist-initiated Stripe charge
  // ═══════════════════════════════════════════════════════════

  /**
   * Get payment request info for the client's /pay/:token page.
   * PUBLIC — auth is via HMAC-signed token.
   */
  getPaymentRequestInfo: publicProcedure
    .input(z.object({ token: z.string() }))
    .query(async ({ input }) => {
      const { verifyPaymentRequestToken } =
        await import("../services/paymentRequestToken");
      const result = verifyPaymentRequestToken(input.token);

      if (!result.valid) {
        return { error: result.expired ? "expired" : "invalid" };
      }

      const db = await getDb();
      if (!db) return { error: "server_error" };

      const request = await db.query.paymentRequests.findFirst({
        where: eq(schema.paymentRequests.id, result.requestId!),
      });

      if (!request) return { error: "not_found" };
      if (request.status === "paid") return { error: "already_paid" };
      // Send again replaces the link: an older one, still correctly signed, reads as expired.
      if (!paymentRequestTokenMatches(input.token, request.token))
        return { error: "expired" };
      if (request.status === "cancelled") return { error: "cancelled" };
      // A pending link past its 48 hours reads as lapsed before the hourly close marks it.
      if (request.status === "expired" || paymentRequestLapsed(request))
        return { error: "expired" };

      // Fetch appointment, artist, client details
      const appointment = await db.query.appointments.findFirst({
        where: eq(schema.appointments.id, request.appointmentId),
      });
      if (!appointment) return { error: "not_found" };

      const artist = await db.query.users.findFirst({
        where: eq(schema.users.id, request.artistId),
      });

      const artistSettings = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, request.artistId),
      });

      const client = await db.query.users.findFirst({
        where: eq(schema.users.id, request.clientId),
      });

      const { calculateTransactionFees } = await import("../domain/fees");
      const fees = publicFees(
        calculateTransactionFees(
          request.amountCents,
          await effectivePaymentTier(artistSettings)
        )
      );
      return {
        fees,
        cancellationPolicy: await readCancellationPolicy(request.artistId),
        requestId: request.id,
        appointmentId: appointment.id,
        amountCents: request.amountCents,
        status: request.status,
        artistName:
          artistSettings?.businessName ||
          artistSettings?.displayName ||
          artist?.name ||
          "Your Artist",
        artistImage: artist?.avatar || undefined,
        clientName: client?.name || "Client",
        sessionDate: isoInstant(appointment.startTime),
        sessionStartsAt: isoInstant(appointment.startTime),
        sessionTimeZone: appointment.timeZone,
        serviceName: appointment.serviceName || appointment.title || "Session",
        totalPriceCents:
          appointment.totalExpectedAmountCents ||
          (appointment.price ? appointment.price * 100 : 0),
        paidSoFarCents: appointment.totalPaidAmountCents || 0,
      };
    }),

  /**
   * Create Stripe Checkout for a payment request.
   * PUBLIC — auth is via HMAC-signed token.
   */
  createPaymentRequestCheckout: publicProcedure
    .input(z.object({ token: z.string(), policyShown }))
    .mutation(async ({ input }) => {
      const { verifyPaymentRequestToken } =
        await import("../services/paymentRequestToken");
      const tokenResult = verifyPaymentRequestToken(input.token);
      if (!tokenResult.valid || !tokenResult.requestId) {
        return { error: "invalid_token" };
      }

      const db = await getDb();
      if (!db) return { error: "server_error" };

      const request = await db.query.paymentRequests.findFirst({
        where: eq(schema.paymentRequests.id, tokenResult.requestId),
      });
      if (request?.status === "paid") return { error: "already_paid" };
      // Send again replaces the link: an older one, still correctly signed, can no longer be paid.
      if (request && !paymentRequestTokenMatches(input.token, request.token))
        return { error: "expired" };
      if (!request || request.status !== "pending") {
        return { error: "invalid_request" };
      }
      if (paymentRequestLapsed(request)) return { error: "expired" };
      let policy: string | null;
      try {
        policy = await checkPolicyShown(request.artistId, input.policyShown);
      } catch (error) {
        if (error instanceof TRPCError && error.code === "CONFLICT")
          return { error: "policy_changed" };
        throw error;
      }
      const notePolicy = () =>
        recordPolicyShown({
          policy,
          route: "payment_request",
          artistId: request.artistId,
          clientId: request.clientId,
          refs: { requestId: request.id, bookingId: request.appointmentId },
        });

      if (offersEnabled()) {
        const result = await withDatabaseTransaction(async tx => {
          // Read the link again under the sitting's lock (sitting, then request), so a Send again
          // that lands meanwhile is seen and the old link never opens a checkout.
          await tx
            .select({ id: schema.appointments.id })
            .from(schema.appointments)
            .where(eq(schema.appointments.id, request.appointmentId))
            .for("update");
          const [fresh] = await tx
            .select()
            .from(schema.paymentRequests)
            .where(eq(schema.paymentRequests.id, request.id))
            .for("update");
          if (
            !fresh ||
            fresh.status !== "pending" ||
            !paymentRequestTokenMatches(input.token, fresh.token)
          )
            return null;
          return startOfferBalance(tx, request.appointmentId, request.clientId, null, request.id);
        });
        if (!result) return { error: "expired" };
        await notePolicy();
        return {clientSecret:result.clientSecret as string,url:null as string|null,fees:publicOfferFees(result)};
      }

      // Fetch appointment + artist settings for fee calculation
      const appointment = await db.query.appointments.findFirst({
        where: eq(schema.appointments.id, request.appointmentId),
      });
      if (!appointment) return { error: "not_found" };

      const client = await db.query.users.findFirst({
        where: eq(schema.users.id, request.clientId),
      });

      const artistSettings = await db.query.artistSettings.findFirst({
        where: eq(schema.artistSettings.userId, request.artistId),
      });

      const artist = await db.query.users.findFirst({
        where: eq(schema.users.id, request.artistId),
      });

      // Calculate fees
      const { calculateTransactionFees, resolvePaymentTier } =
        await import("../domain/fees");
      const tier = await effectivePaymentTier(artistSettings);
      const fees = calculateTransactionFees(request.amountCents, tier);

      if (
        appointment.status === "cancelled" ||
        appointment.status === "no-show" ||
        request.amountCents >
          Math.max(
            0,
            (appointment.totalExpectedAmountCents ??
              (appointment.price || 0) * 100) -
              (appointment.totalPaidAmountCents || 0)
          )
      )
        return { error: "booking_changed" };
      if (
        !artistSettings?.stripeConnectAccountId ||
        !(await artistCanAcceptPayments(artistSettings))
      )
        return { error: "artist_payment_setup_required" };
      if (request.stripeCheckoutSessionId) {
        const { stripe } = await import("../services/stripe");
        if (!request.stripeCheckoutSessionId.startsWith("cs_"))
          return { error: "existing_payment_needs_review" };
        const existing = await stripe.checkout.sessions.retrieve(
          request.stripeCheckoutSessionId
        );
        if (existing.status === "complete")
          return { error: "payment_confirming" };
        if (
          existing.status === "open" &&
          existing.amount_total === fees.clientTotalCents
        ) {
          await notePolicy();
          return {
            clientSecret: existing.client_secret,
            url: existing.url,
            fees: publicFees(fees),
          };
        }
        if (existing.status === "open")
          await stripe.checkout.sessions.expire(existing.id);
      }
      // Create Stripe Checkout Session
      const { createPaymentRequestCheckoutSession } =
        await import("../services/stripe");

      const artistName =
        artistSettings?.businessName ||
        artistSettings?.displayName ||
        artist?.name ||
        "Artist";

      const session = await createPaymentRequestCheckoutSession({
        requestId: request.id,
        appointmentId: request.appointmentId,
        amountCents: request.amountCents,
        platformFeeCents: fees.platformFeeCents,
        artistFeeCents: fees.artistFeeCents,
        clientTotalCents: fees.clientTotalCents,
        clientEmail: client?.email || "",
        artistName,
        stripeConnectAccountId:
          artistSettings?.stripeConnectAccountId || undefined,
        tier,
        token: input.token,
        previousSessionId: request.stripeCheckoutSessionId || undefined,
        sendCount: request.sendCount ?? 1,
        linkExpiresAt: request.expiresAt,
      });

      // Cash may have been recorded while the session was being made. Under the sitting's lock,
      // keep the session only if the link is still open and still owed; otherwise expire it
      // before the client ever receives it.
      const kept = await withDatabaseTransaction(async tx => {
        const [sitting] = await tx
          .select()
          .from(schema.appointments)
          .where(eq(schema.appointments.id, request.appointmentId))
          .for("update");
        const [fresh] = await tx
          .select()
          .from(schema.paymentRequests)
          .where(eq(schema.paymentRequests.id, request.id))
          .for("update");
        if (
          !sitting ||
          !fresh ||
          fresh.status !== "pending" ||
          // the link was sent again while this session was being made: the old link is dead
          !paymentRequestTokenMatches(input.token, fresh.token) ||
          // a session made across the 48 hour mark is expired, never handed out
          paymentRequestLapsed(fresh) ||
          sitting.status === "cancelled" ||
          sitting.status === "no-show" ||
          fresh.amountCents >
            Math.max(
              0,
              (sitting.totalExpectedAmountCents ?? (sitting.price || 0) * 100) -
                (sitting.totalPaidAmountCents || 0)
            )
        )
          return false;
        if (
          fresh.stripeCheckoutSessionId &&
          fresh.stripeCheckoutSessionId !== session.sessionId &&
          fresh.stripeCheckoutSessionId !== request.stripeCheckoutSessionId
        )
          // another tab stored its own session meanwhile; that one stays the only payable one
          return fresh.stripeCheckoutSessionId as string;
        if (session.sessionId)
          await tx
            .update(schema.paymentRequests)
            .set({ stripeCheckoutSessionId: session.sessionId })
            .where(eq(schema.paymentRequests.id, request.id));
        return true;
      });
      if (typeof kept === "string") {
        const { stripe } = await import("../services/stripe");
        if (session.sessionId)
          await stripe.checkout.sessions
            .expire(session.sessionId)
            .catch(() => {});
        const other = await stripe.checkout.sessions.retrieve(kept);
        if (other.status === "complete") return { error: "payment_confirming" };
        if (other.status !== "open") return { error: "booking_changed" };
        await notePolicy();
        return {
          fees: publicFees(fees),
          clientSecret: other.client_secret,
          url: other.url,
        };
      }
      if (!kept) {
        if (session.sessionId) {
          const { stripe } = await import("../services/stripe");
          await stripe.checkout.sessions
            .expire(session.sessionId)
            .catch(() => {});
        }
        return { error: "booking_changed" };
      }
      await notePolicy();

      return {
        fees: publicFees(fees),
        clientSecret: session.clientSecret,
        url: session.url,
      };
    }),

  /**
   * The /pay page says it was opened, after it has drawn, so the artist sees "Seen". Not a side
   * effect of getPaymentRequestInfo: link previews and mail scanners fetch links but run no script.
   * Only the current link of a pending request counts, once, and never the artist's own visit.
   * PUBLIC — auth is via the HMAC-signed token. Always answers { ok: true }, so nothing is revealed.
   */
  markPaymentRequestSeen: publicProcedure
    .input(z.object({ token: z.string().max(255) }))
    .mutation(async ({ input, ctx }) => {
      const { verifyPaymentRequestToken } =
        await import("../services/paymentRequestToken");
      const result = verifyPaymentRequestToken(input.token);
      if (!result.valid || !result.requestId) return { ok: true as const };
      const db = await getDb();
      if (!db) return { ok: true as const };
      const request = await db.query.paymentRequests.findFirst({
        where: eq(schema.paymentRequests.id, result.requestId),
      });
      if (
        !request ||
        request.status !== "pending" ||
        request.seenAt ||
        !paymentRequestTokenMatches(input.token, request.token) ||
        (ctx.user?.id && ctx.user.id === request.artistId)
      )
        return { ok: true as const };
      await db
        .update(schema.paymentRequests)
        .set({ seenAt: formatDateForMySQL(new Date()) })
        .where(
          and(
            eq(schema.paymentRequests.id, request.id),
            eq(schema.paymentRequests.token, request.token),
            eq(schema.paymentRequests.status, "pending"),
            isNull(schema.paymentRequests.seenAt)
          )
        );
      return { ok: true as const };
    }),
});
