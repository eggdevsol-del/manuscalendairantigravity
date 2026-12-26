/** Tells a supplier that their products stopped coming in: a failed import or a refused connection. */
import { eq } from "drizzle-orm";
import { merchants } from "../../drizzle/schema";
import { publicOrigin } from "../_core/publicOrigin";
import { queuePush, type NotifyDb } from "./notify";
import type { CatalogueEmailKind, EmailBuilders } from "./outboxHandlers";
import { alreadyQueued, queueEmail } from "./queueEmail";

export type CatalogueProblem = "import_failed" | "connection_rejected";

const WORDS: Record<
  CatalogueProblem,
  { title: string; body: string; path: string }
> = {
  import_failed: {
    title: "Your import did not finish",
    body: "Open your import in Tattoi to see what happened and try again.",
    path: "/merchant/import",
  },
  connection_rejected: {
    title: "Reconnect your Shopify store",
    body: "Shopify did not accept the saved connection. Tattoi cannot read your products or stock until you reconnect.",
    path: "/settings",
  },
};

/**
 * Queues one push and one email. `dedupeKey` names the event ("import-<job id>"), so repeats tell nobody
 * again. Call it with the merchant's row locked. False when it was already told.
 */
export async function tellCatalogueProblem(
  db: NotifyDb,
  input: {
    merchant: { id: number; userId: string };
    problem: CatalogueProblem;
    dedupeKey: string;
  }
): Promise<boolean> {
  const { merchant, problem } = input;
  const dedupeKey = `catalogue-${merchant.id}-${input.dedupeKey}`;
  // the push is always queued, so it is the record even while email is off
  if (await alreadyQueued(db, "push_message", dedupeKey, "$.data.dedupeKey"))
    return false;
  const words = WORDS[problem];
  await queuePush(db, {
    toUserId: merchant.userId,
    fromUserId: merchant.userId,
    title: words.title,
    body: words.body,
    url: words.path,
    data: { type: "catalogue_problem", problem, dedupeKey },
  });
  await queueEmail(db, {
    kind: "catalogue_problem_email",
    toUserId: merchant.userId,
    ids: { merchantId: merchant.id, problem },
    dedupeKey,
  });
  return true;
}

export const catalogueEmails: EmailBuilders<CatalogueEmailKind> = {
  catalogue_problem_email: async (db, ids) => {
    const words = WORDS[ids.problem as CatalogueProblem];
    const [merchant] = await db
      .select({ name: merchants.businessName })
      .from(merchants)
      .where(eq(merchants.id, Number(ids.merchantId)))
      .limit(1);
    if (!merchant || !words) return null;
    return {
      subject: words.title,
      body: `Hi ${merchant.name},\n\n${words.body}\n\n${publicOrigin()}${words.path}`,
    };
  },
};
