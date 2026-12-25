import { TRPCError } from "@trpc/server";
import {
  CONSUMER_RIGHTS_LINE,
  POLICY_CHANGED_MESSAGE,
  cancellationPolicyOf,
  type CancellationPolicy,
} from "../../shared/cancellationPolicy";
import { getPolicyByType } from "./policyService";
import { sysLogger } from "./systemLogService";

/** The artist's cancellation policy as their clients read it, or the standard one. */
export async function readCancellationPolicy(
  artistId: string,
  executor?: unknown
): Promise<CancellationPolicy> {
  return cancellationPolicyOf(
    await getPolicyByType(artistId, "cancellation", executor)
  );
}

/**
 * Checks the policy a client's pay screen says it showed against the artist's policy now, before any
 * checkout is made: different words are refused, so nobody pays under a policy they did not read. A
 * page opened before this existed sends nothing, and is let through without a record.
 */
export async function checkPolicyShown(
  artistId: string,
  shown: string | undefined,
  executor?: unknown
): Promise<string | null> {
  if (shown === undefined) return null;
  const { text } = await readCancellationPolicy(artistId, executor);
  if (text !== shown)
    throw new TRPCError({ code: "CONFLICT", message: POLICY_CHANGED_MESSAGE });
  return text;
}

/**
 * For a client reporting a payment they already made by bank transfer or cash: the policy they were
 * shown when it is still the artist's, else null. It never refuses, since the money has moved.
 */
export async function policyStillShown(
  artistId: string,
  shown: string | undefined
): Promise<string | null> {
  if (shown === undefined) return null;
  const { text } = await readCancellationPolicy(artistId);
  return text === shown ? text : null;
}

export type PolicyShownRoute =
  | "quote_deposit"
  | "book_now"
  | "deposit_link"
  | "deposit_reported"
  | "balance"
  | "balance_reported"
  | "payment_request";

/** The log category the shown policies are kept under. */
export const POLICY_SHOWN_CATEGORY = "payment:cancellation_policy";

/**
 * Keeps the exact words a client was shown when they started a payment, in the existing system log. The
 * log never fails a payment. Not called inside a transaction: it uses its own connection.
 */
export async function recordPolicyShown(input: {
  policy: string | null;
  route: PolicyShownRoute;
  artistId: string;
  clientId?: string | null;
  /** What was being paid: the quote, request, sitting or payment request. */
  refs: Record<string, number>;
}): Promise<void> {
  if (input.policy === null) return;
  await sysLogger.info(
    POLICY_SHOWN_CATEGORY,
    "Cancellation policy shown before payment",
    {
      route: input.route,
      artistId: input.artistId,
      ...input.refs,
      policy: input.policy,
      rights: CONSUMER_RIGHTS_LINE,
    },
    input.clientId ?? undefined
  );
}
