/**
 * The only way to a supplier's Shopify store. Everything that calls Shopify asks here for the domain
 * and token; nothing else reads merchants.shopifyToken.
 *
 * That column holds an encrypted record of either an older app's permanent token, or an app's client ID
 * and secret, which are swapped for a token that lasts 24 hours. Tokens saved before encryption still
 * work and are saved again encrypted the first time they are used.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { merchants } from "../../drizzle/schema";
import { getDb } from "./core";
import {
  isSealed,
  openSecret,
  sealSecret,
  secretBoxAvailable,
} from "./secretBox";
import { sanitizeShopDomain } from "./shopifyAdminApi";

export type ShopifyMerchant = Pick<
  typeof merchants.$inferSelect,
  "id" | "userId" | "shopifyDomain" | "shopifyToken"
>;
export type ShopifyAccess = {
  /** "store.myshopify.com", checked. */
  domain: string;
  /** For the X-Shopify-Access-Token header. Never log, store or return it. */
  token: string;
};
export type ShopifyCredentials =
  | { kind: "token"; token: string }
  | { kind: "client"; clientId: string; clientSecret: string };
/** `connectionId` names one connecting, so its failure is told once. It is not secret. */
type SavedConnection = ShopifyCredentials & { connectionId: string };

export type ShopifyConnectionProblem =
  /** Nothing saved. */
  | "missing"
  /** Shopify refused it. The supplier must reconnect. */
  | "rejected"
  /** Shopify did not answer. Try again later. */
  | "unavailable"
  /** Saved, but our key cannot open it. */
  | "locked";
/** Why Shopify refused, when it says. */
export type ShopifyRefusal =
  | "shop_not_permitted"
  | "application_cannot_be_found"
  | "app_not_installed"
  | "access_denied";
const PROBLEM_WORDS: Record<ShopifyConnectionProblem, string> = {
  missing: "Shopify connection is missing.",
  rejected: "Shopify did not accept the saved access token.",
  unavailable: "Shopify request failed. Try again later.",
  locked: "The saved Shopify connection cannot be opened.",
};
/** Holds no token and nothing Shopify said, so its message is safe to store and log. */
export class ShopifyConnectionError extends Error {
  constructor(
    readonly problem: ShopifyConnectionProblem,
    readonly refusal?: ShopifyRefusal
  ) {
    super(PROBLEM_WORDS[problem]);
    this.name = "ShopifyConnectionError";
  }
}

/** Something is saved. It does not say Shopify still accepts it. */
export const hasShopifyConnection = (
  merchant?: Pick<ShopifyMerchant, "shopifyDomain" | "shopifyToken"> | null
): boolean => !!merchant?.shopifyDomain && !!merchant.shopifyToken;

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const contextOf = (merchantId: number) => `shopify:${merchantId}`;

/** The text for merchants.shopifyToken. Throws when STORE_CREDENTIALS_KEY is not set. */
export const sealShopifyCredentials = (
  merchantId: number,
  credentials: ShopifyCredentials,
  connectionId: string = randomUUID()
): string =>
  sealSecret(
    JSON.stringify({ ...credentials, connectionId }),
    contextOf(merchantId)
  );

/** What is saved. Throws "missing" or "locked". */
export function readSavedConnection(
  merchant: Pick<ShopifyMerchant, "id" | "shopifyDomain" | "shopifyToken">
): SavedConnection {
  const saved = merchant.shopifyToken;
  if (!merchant.shopifyDomain || !saved)
    throw new ShopifyConnectionError("missing");
  if (!isSealed(saved))
    return {
      kind: "token",
      token: saved,
      connectionId: digest(saved).slice(0, 24),
    };
  try {
    return JSON.parse(openSecret(saved, contextOf(merchant.id)));
  } catch {
    throw new ShopifyConnectionError("locked");
  }
}

/** Saves a token from before encryption again, encrypted. Changes nothing if the row moved on. */
async function encryptOldToken(
  merchant: ShopifyMerchant,
  saved: SavedConnection
) {
  if (!secretBoxAvailable() || isSealed(merchant.shopifyToken!)) return;
  try {
    const db = await getDb();
    await db
      ?.update(merchants)
      .set({
        shopifyToken: sealShopifyCredentials(
          merchant.id,
          saved,
          saved.connectionId
        ),
      })
      .where(
        and(
          eq(merchants.id, merchant.id),
          eq(merchants.shopifyToken, merchant.shopifyToken!)
        )
      );
  } catch {
    // the database's own error can repeat the values, so it is not logged
    console.error("[Shopify] An older token could not be encrypted.");
  }
}

const REFUSALS: ShopifyRefusal[] = [
  "shop_not_permitted",
  "application_cannot_be_found",
  "app_not_installed",
];
/** Tokens are renewed this long before Shopify ends them. */
const RENEW_EARLY_MS = 5 * 60 * 1000;
const tokens = new Map<string, { token: string; until: number }>();
/** Any change of store, app or secret is a different entry. The key itself holds no secret. */
const cacheKey = (
  merchantId: number,
  domain: string,
  app: { clientId: string; clientSecret: string }
) =>
  `${merchantId}:${digest(JSON.stringify([domain, app.clientId, app.clientSecret]))}`;

/** Lets go of a supplier's tokens: they disconnected or connected another app. */
export function forgetShopifyTokens(merchantId: number) {
  for (const key of [...tokens.keys()])
    if (key.startsWith(`${merchantId}:`)) tokens.delete(key);
}

/**
 * Swaps an app's client ID and secret for a token (client credentials grant). The secret goes only to a
 * checked myshopify.com address and never follows a redirect.
 */
export async function requestShopifyToken(
  shopDomain: string,
  app: { clientId: string; clientSecret: string }
): Promise<{ token: string; expiresInMs: number }> {
  const domain = sanitizeShopDomain(shopDomain);
  let response: Response;
  let text: string;
  try {
    response = await fetch(`https://${domain}/admin/oauth/access_token`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: app.clientId,
        client_secret: app.clientSecret,
      }).toString(),
    });
    text = await response.text();
  } catch {
    throw new ShopifyConnectionError("unavailable");
  }
  if (!response.ok) {
    // Shopify's reply can repeat the client ID, so only the kind of refusal is kept
    const refusal = REFUSALS.find(code => text.includes(code));
    if (refusal) throw new ShopifyConnectionError("rejected", refusal);
    throw new ShopifyConnectionError(
      response.status === 429 || response.status >= 500
        ? "unavailable"
        : "rejected"
    );
  }
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    // handled below
  }
  if (typeof body?.access_token !== "string" || !body.access_token)
    throw new ShopifyConnectionError("unavailable");
  const seconds = Number(body.expires_in);
  return {
    token: body.access_token,
    expiresInMs: (Number.isFinite(seconds) ? Math.max(0, seconds) : 0) * 1000,
  };
}

/**
 * The domain and a token that should work now. `renew` skips any remembered token.
 * Throws ShopifyConnectionError.
 */
export async function getShopifyAccess(
  merchant: ShopifyMerchant,
  options: { renew?: boolean } = {}
): Promise<ShopifyAccess> {
  const saved = readSavedConnection(merchant);
  const domain = sanitizeShopDomain(merchant.shopifyDomain!);
  await encryptOldToken(merchant, saved);
  if (saved.kind === "token") return { domain, token: saved.token };
  const key = cacheKey(merchant.id, domain, saved);
  const known = tokens.get(key);
  if (known && !options.renew && known.until > Date.now())
    return { domain, token: known.token };
  tokens.delete(key);
  const { token, expiresInMs } = await requestShopifyToken(domain, saved);
  tokens.set(key, { token, until: Date.now() + expiresInMs - RENEW_EARLY_MS });
  return { domain, token };
}

/**
 * Runs `work` with access. When it throws ShopifyConnectionError("rejected"), which callers do on a 401,
 * a new token is fetched and `work` runs once more, so it must be safe to repeat.
 */
export async function withShopifyAccess<T>(
  merchant: ShopifyMerchant,
  work: (access: ShopifyAccess) => Promise<T>
): Promise<T> {
  const access = await getShopifyAccess(merchant);
  try {
    return await work(access);
  } catch (error) {
    if (
      !(error instanceof ShopifyConnectionError) ||
      error.problem !== "rejected"
    )
      throw error;
    const renewed = await getShopifyAccess(merchant, { renew: true });
    if (renewed.token === access.token) throw error;
    return work(renewed);
  }
}

/** Creating draft orders in a supplier's Shopify store. Off unless SHOPIFY_ORDER_HANDOFF is "true". */
export const shopifyOrderHandoffEnabled = (): boolean =>
  process.env.SHOPIFY_ORDER_HANDOFF === "true";
