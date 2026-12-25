/* A plan's deposit checkout: the Stripe PaymentIntent a client pays a plan's deposit with.

   Extracted unchanged from sessionPlans.accept so book now (sessionPlans.createFromService) starts its
   checkout by exactly the same rules: payment readiness, the artist's plan tier and fees, the A$1
   minimum, reuse of the plan's own checkout (refusing one that succeeded, is processing or was
   cancelled), one PaymentIntent per plan by its idempotency key, the offers metadata, and the
   PaymentIntent stored on the plan. Every amount is read from the plan row; nothing comes from the
   client. Runs inside the caller's transaction, after the caller has taken its locks and made every
   other check. */
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import * as schema from "../../drizzle/schema";
import { calculateTransactionFees, resolvePaymentTier } from "../domain/fees";
import { artistCanAcceptPayments } from "./artistPaymentReadiness";
import { offersEnabled } from "./offerAvailability";
import { createDepositPaymentIntent } from "./paymentIntents";
import { effectivePaymentTier } from "./paymentEntitlements";
import { stripe } from "./stripe";

/** The plan fields a deposit checkout reads. */
export interface DepositPlan {
  id: number;
  artistId: string;
  depositTotalCents: number;
  platformFeeCents: number | null;
  stripeSessionId: string | null;
}

/** What the client's Pay sheet needs: Stripe's secret and the amounts the server set. */
export interface PlanDeposit {
  clientSecret: string;
  paymentIntentId: string;
  depositTotalCents: number;
  platformFeeCents: number;
  /** Deposit and booking fee: what the card is charged. */
  totalCents: number;
}

/**
 * Starts (or picks up again) the deposit checkout of `plan` for the client `clientUserId`, inside the
 * caller's transaction. Refuses with PRECONDITION_FAILED while the artist cannot take card payments,
 * BAD_REQUEST under the A$1 card minimum, and CONFLICT when the plan's own checkout already succeeded,
 * is processing or was cancelled. The PaymentIntent is created with the key
 * session-plan-{id}-deposit (with the offer checkout's version when one exists), so a retry returns the
 * same one, and its id is stored on the plan. `onCreated` hears a newly created PaymentIntent's id
 * before anything else is written, so a caller whose transaction then fails can cancel it.
 */
export async function startPlanDeposit(
  dbRef: any,
  plan: DepositPlan,
  clientUserId: string,
  options: { onCreated?: (paymentIntentId: string) => void } = {}
): Promise<PlanDeposit> {
  const artistSettings = await dbRef.query.artistSettings.findFirst({
    where: eq(schema.artistSettings.userId, plan.artistId),
  });

  // Get artist user for name
  const artist = await dbRef.query.users.findFirst({
    where: eq(schema.users.id, plan.artistId),
  });

  // Get client email
  const client = await dbRef.query.users.findFirst({
    where: eq(schema.users.id, clientUserId),
  });

  const artistName = artistSettings?.displayName || artist?.name || "Artist";
  const clientEmail = client?.email || "";
  const tier = await effectivePaymentTier(artistSettings);

  // Platform fee (already calculated at plan creation)
  const platformFeeCents = plan.platformFeeCents ?? 0;
  const artistFeeCents = calculateTransactionFees(
    plan.depositTotalCents,
    resolvePaymentTier(tier)
  ).artistFeeCents;
  const clientTotalCents = plan.depositTotalCents + platformFeeCents;

  if (
    !artistSettings?.stripeConnectAccountId ||
    !(await artistCanAcceptPayments(artistSettings))
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Your artist needs to finish payment setup before you can pay.",
    });

  // Generate a unique deposit token
  const depositToken = `sp_${plan.id}`;

  // Create Stripe PaymentIntent (custom checkout)
  if (plan.depositTotalCents < 100)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "A card deposit must be at least AUD $1. Ask your artist to update the quote.",
    });
  const existingPayment = plan.stripeSessionId
    ? await stripe.paymentIntents.retrieve(plan.stripeSessionId)
    : null;
  if (
    existingPayment?.status === "succeeded" ||
    existingPayment?.status === "processing"
  )
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "This payment is already processing. Check Bookings for confirmation; do not pay again.",
    });
  if (existingPayment?.status === "canceled")
    throw new TRPCError({
      code: "CONFLICT",
      message: "This checkout was cancelled. Ask your artist for a new quote.",
    });
  const checkoutVersion = offersEnabled()
    ? await dbRef.query.offerPlanCheckoutVersions.findFirst({
        where: eq(schema.offerPlanCheckoutVersions.planId, plan.id),
      })
    : null;
  const paymentResult = existingPayment?.client_secret
    ? {
        clientSecret: existingPayment.client_secret,
        paymentIntentId: existingPayment.id,
      }
    : await createDepositPaymentIntent({
        leadId: plan.id,
        sessionPlanId: plan.id,
        idempotencyKey: `session-plan-${plan.id}-deposit${checkoutVersion?.version ? "-v" + checkoutVersion.version : ""}`,
        depositAmountCents: plan.depositTotalCents,
        platformFeeCents,
        artistFeeCents,
        clientTotalCents,
        clientEmail,
        artistName,
        depositToken,
        stripeConnectAccountId: artistSettings?.stripeConnectAccountId,
        tier,
      });
  if (!existingPayment?.client_secret)
    options.onCreated?.(paymentResult.paymentIntentId);

  if (offersEnabled()) {
    const application = await dbRef.query.offerApplications.findFirst({
      where: and(
        eq(schema.offerApplications.planId, plan.id),
        eq(schema.offerApplications.status, "reserved")
      ),
    });
    if (application)
      await stripe.paymentIntents.update(paymentResult.paymentIntentId, {
        metadata: { ivoryOffers: "1" },
      });
  }

  // Store the Stripe PaymentIntent ID on the plan
  await dbRef
    .update(schema.sessionPlans)
    .set({ stripeSessionId: paymentResult.paymentIntentId })
    .where(eq(schema.sessionPlans.id, plan.id));

  return {
    clientSecret: paymentResult.clientSecret,
    paymentIntentId: paymentResult.paymentIntentId,
    depositTotalCents: plan.depositTotalCents,
    platformFeeCents,
    totalCents: clientTotalCents,
  };
}
