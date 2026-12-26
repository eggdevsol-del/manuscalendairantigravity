/**
 * Proof that a store belongs to the supplier. Tattoi copies products from a public address only when a
 * short code, made for that supplier and that store, is on its homepage or in its DNS.
 *
 * The code is worked out, never stored. Once it has been seen, the import job keeps a note of it
 * (StoreProof in its payload), and publishing reads that note.
 */
import { createHmac } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { isIP } from "node:net";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { merchants, notificationOutbox } from "../../drizzle/schema";
import { getAuthSecret } from "../_core/auth-secret";
import { ImportProblem } from "./importFailure";
import type { NotifyDb } from "./notify";
import {
  parseStoreUrl,
  publicStoreFetch,
  storeHost,
  STORE_USER_AGENT,
} from "./publicStoreFetch";

/** The words beside the tick, kept with the proof. Change the version when the words change. */
export const RIGHTS_VERSION = "2026-12";

export type StoreProof = {
  host: string;
  /** "earlier": shown to be theirs by a previous import. */
  method: "homepage" | "dns" | "shopify" | "earlier";
  at: string;
  /** Missing when an app from before the tick asked for the import. */
  rights?: { version: string; userId: string };
};

/** The store a typed address means: https, and one name with or without "www.". */
export function storeAddress(input: string): { host: string; origin: string } {
  let url: URL;
  try {
    url = parseStoreUrl(input);
  } catch {
    throw new ImportProblem("address");
  }
  if (isIP(url.hostname.replace(/^\[|\]$/g, "")))
    throw new ImportProblem("address");
  return {
    host: storeHost(url.hostname),
    origin: `https://${url.hostname.toLowerCase().replace(/\.$/, "")}`,
  };
}

/** The same every time for one supplier and one store, and useless to anyone else. */
export const storeProofCode = (merchantId: number, host: string) =>
  `tattoi-${createHmac("sha256", getAuthSecret())
    .update(`store-proof:v1:${merchantId}:${storeHost(host)}`)
    .digest("hex")
    .slice(0, 20)}`;

const has = (text: string, code: string) =>
  new RegExp(`(^|[^a-z0-9-])${code}($|[^a-z0-9-])`, "i").test(text);

async function inDns(host: string, code: string): Promise<boolean> {
  const names = [host, `www.${host}`, `_tattoi.${host}`];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const found = await Promise.race([
    Promise.all(
      names.map(name =>
        resolveTxt(name).then(
          records => records.some(parts => has(parts.join(""), code)),
          () => false
        )
      )
    ),
    new Promise<boolean[]>(resolve => {
      timer = setTimeout(() => resolve([]), 5000);
    }),
  ]).finally(() => clearTimeout(timer));
  return found.some(Boolean);
}

/** Looks for the code now. Null when it is nowhere; throws only when the store could not be read. */
export async function findStoreProof(
  merchantId: number,
  store: { host: string; origin: string }
): Promise<StoreProof | null> {
  const code = storeProofCode(merchantId, store.host);
  const at = new Date().toISOString();
  if (await inDns(store.host, code))
    return { host: store.host, method: "dns", at };
  const response = await publicStoreFetch(store.origin, {
    signal: AbortSignal.timeout(8000),
    headers: { "User-Agent": STORE_USER_AGENT, Accept: "text/html" },
  });
  if (response.status === 429 || response.status >= 500)
    throw new ImportProblem("unavailable");
  return response.ok && has(await response.text(), code)
    ? { host: store.host, method: "homepage", at }
    : null;
}

const PROOF_EVENTS = ["public_catalogue_import", "shopify_catalogue_sync"];
const proofHost = sql<string>`JSON_UNQUOTE(JSON_EXTRACT(${notificationOutbox.payloadJson}, '$.proof.host'))`;

/** Every store this supplier has shown to be theirs, a connected Shopify store included. */
export async function provenHosts(
  db: NotifyDb,
  merchant: Pick<
    typeof merchants.$inferSelect,
    "id" | "shopifyDomain" | "shopifyShopId"
  >
): Promise<Set<string>> {
  const rows = await db
    .select({ host: proofHost })
    .from(notificationOutbox)
    .where(
      and(
        inArray(notificationOutbox.eventType, PROOF_EVENTS),
        sql`JSON_EXTRACT(${notificationOutbox.payloadJson}, '$.merchantId') = ${merchant.id}`,
        sql`${proofHost} IS NOT NULL`
      )
    );
  const hosts = new Set(rows.map(row => storeHost(String(row.host))));
  // shopifyShopId is saved only after Shopify accepted the connection
  if (merchant.shopifyDomain && merchant.shopifyShopId)
    hosts.add(storeHost(merchant.shopifyDomain));
  return hosts;
}

/** Another supplier, still on Tattoi, has already shown this store to be theirs. */
export async function storeTaken(
  db: NotifyDb,
  merchantId: number,
  host: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: merchants.id })
    .from(notificationOutbox)
    .innerJoin(
      merchants,
      sql`${merchants.id} = JSON_EXTRACT(${notificationOutbox.payloadJson}, '$.merchantId')`
    )
    .where(
      and(
        inArray(notificationOutbox.eventType, PROOF_EVENTS),
        ne(merchants.id, merchantId),
        // closed accounts are left suspended; a new owner of the store may use it
        ne(merchants.status, "suspended"),
        eq(proofHost, storeHost(host))
      )
    )
    .limit(1);
  return !!row;
}

/** "store:<host>:<id>" taken apart. Null for products typed in or uploaded, which need no proof. */
export function productSource(
  externalId?: string | null
): { host: string; id: string } | null {
  const parts = /^store:(.+):([^:]+)$/.exec(externalId || "");
  return (
    parts && {
      host: storeHost(parts[1].replace(/^https?:\/\//, "")),
      id: parts[2],
    }
  );
}
