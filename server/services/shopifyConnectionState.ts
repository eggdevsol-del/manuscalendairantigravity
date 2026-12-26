/**
 * Connecting, checking and disconnecting a supplier's Shopify store. Nothing here returns, logs or
 * throws a token or secret.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { merchants, notificationOutbox } from "../../drizzle/schema";
import { tellCatalogueProblem } from "./catalogueAlerts";
import { eventsRunElsewhere } from "./catalogueJobs";
import { getDb, withDatabaseTransaction } from "./core";
import { OUTBOX_MAX_ATTEMPTS } from "./outboxHandlers";
import { alreadyQueued } from "./queueEmail";
import { secretBoxAvailable } from "./secretBox";
import {
  forgetShopifyTokens,
  readSavedConnection,
  requestShopifyToken,
  sealShopifyCredentials,
  ShopifyConnectionError,
  withShopifyAccess,
  type ShopifyCredentials,
  type ShopifyRefusal,
} from "./shopifyAccess";
import { readShopifyShop, sanitizeShopDomain } from "./shopifyAdminApi";

const refused = (message: string) =>
  new TRPCError({ code: "BAD_REQUEST", message });

export const SHOPIFY_CONNECT_UNAVAILABLE =
  "Connecting Shopify is not available yet. You can still add your products another way.";
const PERMISSIONS =
  "Tattoi needs to read your products and stock. Add the read_products and read_inventory scopes to your app, release a new version, then approve the change in your Shopify admin.";
const REFUSED: Record<ShopifyRefusal, string> = {
  app_not_installed:
    "Your app is not installed on that store yet. In the Dev Dashboard open your app, choose Install app, pick your store, then try again.",
  shop_not_permitted:
    "That app and store belong to different Shopify organisations. Make the app from your own store’s admin, then try again.",
  application_cannot_be_found:
    "Shopify does not know that Client ID. Copy it again from your app’s Settings.",
  access_denied: PERMISSIONS,
};

/** A connection problem as a sentence for the supplier. */
export function shopifyProblemText(
  error: ShopifyConnectionError,
  kind: ShopifyCredentials["kind"] = "client"
): string {
  if (error.problem === "missing") return "Connect your Shopify store first.";
  if (error.problem === "locked")
    return "We cannot open your saved Shopify connection. Connect your store again.";
  if (error.problem === "unavailable")
    return "We could not reach that store on Shopify. Check the store domain, then try again.";
  if (error.refusal) return REFUSED[error.refusal];
  return kind === "client"
    ? "Shopify did not accept those details. Check the store domain, Client ID and Client secret."
    : "Shopify did not accept that token. Check the store domain and token, or connect with a Client ID and Client secret.";
}

/** "store.myshopify.com" from what people paste, including their admin address. */
export function shopDomainFrom(typed: string): string {
  const text = typed.trim();
  const admin =
    /^(?:https?:\/\/)?admin\.shopify\.com\/store\/([a-z0-9-]+)/i.exec(
      text
    )?.[1];
  const host = text.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  try {
    return sanitizeShopDomain(admin ?? host).toLowerCase();
  } catch {
    throw refused(
      "Use your store’s myshopify.com address. It is in your Shopify admin under Settings, then Domains."
    );
  }
}

export type ConnectInput = {
  shopUrl: string;
  /** An app made in the Dev Dashboard. */
  clientId?: string;
  clientSecret?: string;
  /** Or the permanent token of an app made in Shopify admin before 2026. */
  accessToken?: string;
};

function credentialsFrom(input: ConnectInput): ShopifyCredentials {
  const token = input.accessToken?.trim();
  const clientId = input.clientId?.trim();
  const clientSecret = input.clientSecret?.trim();
  if (token && (clientId || clientSecret))
    throw refused("Enter a Client ID and Client secret, or a token, not both.");
  if (token) {
    if (token.startsWith("shpss_"))
      throw refused(
        "That is a Client secret, not a token. Enter it with your Client ID."
      );
    return { kind: "token", token };
  }
  if (!clientId || !clientSecret)
    throw refused("Enter your app’s Client ID and Client secret.");
  if (clientSecret.startsWith("shpat_"))
    throw refused(
      "That is an access token, not a Client secret. Copy the Client secret from your app’s Settings."
    );
  return { kind: "client", clientId, clientSecret };
}

/**
 * Checks the details with Shopify, then saves them encrypted. One store can belong to one supplier.
 * Every refusal is a sentence the supplier can act on.
 */
export async function connectShopify(
  userId: string,
  input: ConnectInput
): Promise<{ success: true; domain: string; shopName: string }> {
  if (!secretBoxAvailable())
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: SHOPIFY_CONNECT_UNAVAILABLE,
    });
  const credentials = credentialsFrom(input);
  const domain = shopDomainFrom(input.shopUrl);
  const db = await getDb();
  if (!db) throw new Error("Database connection failed");
  const merchant = await db.query.merchants.findFirst({
    where: eq(merchants.userId, userId),
  });
  if (!merchant) throw new TRPCError({ code: "NOT_FOUND" });

  let shop: Awaited<ReturnType<typeof readShopifyShop>>;
  try {
    const token =
      credentials.kind === "token"
        ? credentials.token
        : (await requestShopifyToken(domain, credentials)).token;
    shop = await readShopifyShop({ domain, token });
  } catch (error) {
    if (error instanceof ShopifyConnectionError)
      throw refused(shopifyProblemText(error, credentials.kind));
    throw refused(
      "Shopify could not check this connection just now. Try again in a few minutes."
    );
  }
  const currency = merchant.country === "NZ" ? "NZD" : "AUD";
  if (shop.currencyCode !== currency)
    throw refused(
      `Your Shopify store sells in ${shop.currencyCode}, but your Tattoi store sells in ${currency}. They must match.`
    );

  await withDatabaseTransaction(async tx => {
    // Every row is locked in id order, so two suppliers connecting one store cannot both pass this check.
    const rows = await tx
      .select({
        id: merchants.id,
        shopifyDomain: merchants.shopifyDomain,
        shopifyShopId: merchants.shopifyShopId,
        connected: sql<number>`${merchants.shopifyToken} IS NOT NULL`,
      })
      .from(merchants)
      .orderBy(asc(merchants.id))
      .for("update");
    if (
      rows.some(
        row =>
          row.id !== merchant.id &&
          Number(row.connected) === 1 &&
          (row.shopifyShopId === shop.id ||
            row.shopifyDomain?.toLowerCase() === domain)
      )
    )
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "That Shopify store is already connected to another Tattoi account.",
      });
    await tx
      .update(merchants)
      .set({
        integrationType: "shopify",
        shopifyDomain: domain,
        shopifyToken: sealShopifyCredentials(merchant.id, credentials),
        shopifyShopId: shop.id,
      })
      .where(eq(merchants.id, merchant.id));
  });
  forgetShopifyTokens(merchant.id);
  return { success: true, domain, shopName: shop.name };
}

/** Forgets the connection and stops what was waiting to use it. Products and orders stay as they are. */
export async function disconnectShopify(userId: string) {
  const merchantId = await withDatabaseTransaction(async tx => {
    const [merchant] = await tx
      .select({ id: merchants.id })
      .from(merchants)
      .where(eq(merchants.userId, userId))
      .for("update");
    if (!merchant) throw new TRPCError({ code: "NOT_FOUND" });
    await tx
      .update(merchants)
      .set({
        integrationType: "native",
        shopifyDomain: null,
        shopifyToken: null,
        shopifyShopId: null,
      })
      .where(eq(merchants.id, merchant.id));
    await tx
      .update(notificationOutbox)
      .set({
        status: "failed",
        attemptCount: OUTBOX_MAX_ATTEMPTS,
        lastError: "Shopify was disconnected.",
      })
      .where(
        and(
          inArray(notificationOutbox.eventType, [
            "shopify_catalogue_sync",
            "shopify_stock_sync",
          ]),
          or(
            eq(notificationOutbox.status, "pending"),
            and(
              eq(notificationOutbox.status, "failed"),
              lt(notificationOutbox.attemptCount, OUTBOX_MAX_ATTEMPTS)
            )
          ),
          sql`JSON_EXTRACT(${notificationOutbox.payloadJson}, '$.merchantId') = ${merchant.id}`
        )
      );
    return merchant.id;
  });
  forgetShopifyTokens(merchantId);
  return { success: true as const };
}

const refusalKey = (connectionId: string) => `connection-${connectionId}`;
/** Whether the supplier was told that Shopify refused this very connection. */
const refusalTold = (db: any, merchantId: number, connectionId: string) =>
  alreadyQueued(
    db,
    "push_message",
    `catalogue-${merchantId}-${refusalKey(connectionId)}`,
    "$.data.dedupeKey"
  );

/**
 * Tells the supplier, once for each connecting, that Shopify no longer accepts it. Without
 * STORE_CREDENTIALS_KEY they could not reconnect, nor could the refusal be cleared, so it is only logged.
 */
export async function tellShopifyRefused(merchantId: number): Promise<boolean> {
  if (!secretBoxAvailable()) {
    console.error(
      `[Shopify] Shopify refused the connection for supplier ${merchantId}. They cannot reconnect until STORE_CREDENTIALS_KEY is set.`
    );
    return false;
  }
  return withDatabaseTransaction(async tx => {
    const [merchant] = await tx
      .select()
      .from(merchants)
      .where(eq(merchants.id, merchantId))
      .for("update");
    if (!merchant?.shopifyToken) return false;
    return tellCatalogueProblem(tx, {
      merchant,
      problem: "connection_rejected",
      dedupeKey: refusalKey(readSavedConnection(merchant).connectionId),
    });
  });
}

/** Shopify accepts it again: gives the connection a new name, so a later refusal is told too. */
export async function clearShopifyRefusal(merchantId: number): Promise<void> {
  if (!secretBoxAvailable()) return;
  await withDatabaseTransaction(async tx => {
    const [merchant] = await tx
      .select()
      .from(merchants)
      .where(eq(merchants.id, merchantId))
      .for("update");
    if (!merchant?.shopifyToken) return;
    const { connectionId, ...credentials } = readSavedConnection(merchant);
    if (!(await refusalTold(tx, merchantId, connectionId))) return;
    await tx
      .update(merchants)
      .set({
        shopifyToken: sealShopifyCredentials(
          merchantId,
          credentials as ShopifyCredentials
        ),
      })
      .where(eq(merchants.id, merchantId));
  });
}

export type ShopifyConnectionStatus = {
  /** False until the server can save credentials safely. */
  available: boolean;
  connected: boolean;
  domain: string | null;
  kind: "client" | "token" | null;
  /** Shopify refused the connection, or we cannot open it. */
  needsReconnect: boolean;
  /** The 15-minute stock check runs on this server. */
  stockChecks: boolean;
};

/** What is saved, without asking Shopify. */
export async function shopifyConnectionStatus(
  userId: string
): Promise<ShopifyConnectionStatus> {
  const db = await getDb();
  if (!db) throw new Error("Database connection failed");
  const available = secretBoxAvailable();
  const stockChecks = eventsRunElsewhere().includes("shopify_stock_sync");
  const merchant = await db.query.merchants.findFirst({
    where: eq(merchants.userId, userId),
  });
  if (!merchant?.shopifyDomain || !merchant.shopifyToken)
    return {
      available,
      connected: false,
      domain: null,
      kind: null,
      needsReconnect: false,
      stockChecks,
    };
  const found = {
    available,
    connected: true,
    domain: merchant.shopifyDomain,
    stockChecks,
  };
  try {
    const saved = readSavedConnection(merchant);
    return {
      ...found,
      kind: saved.kind,
      needsReconnect: await refusalTold(db, merchant.id, saved.connectionId),
    };
  } catch (error) {
    if (!(error instanceof ShopifyConnectionError)) throw error;
    return { ...found, kind: null, needsReconnect: true };
  }
}

/** Asks Shopify now whether the saved connection works. */
export async function checkShopifyConnection(
  userId: string
): Promise<{ working: boolean; message: string }> {
  const db = await getDb();
  if (!db) throw new Error("Database connection failed");
  const merchant = await db.query.merchants.findFirst({
    where: eq(merchants.userId, userId),
  });
  if (!merchant) throw new TRPCError({ code: "NOT_FOUND" });
  try {
    const shop = await withShopifyAccess(merchant, readShopifyShop);
    await clearShopifyRefusal(merchant.id);
    return {
      working: true,
      message: `Connected to ${shop.name}. Tattoi can read its products and stock.`,
    };
  } catch (error) {
    if (!(error instanceof ShopifyConnectionError)) throw error;
    return { working: false, message: shopifyProblemText(error) };
  }
}
