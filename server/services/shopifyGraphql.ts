/** One read from Shopify's Admin GraphQL API, waiting when Shopify says to slow down. */
import { ShopifyConnectionError, type ShopifyAccess } from "./shopifyAccess";

export const SHOPIFY_API_VERSION = "2026-07";
const MAX_WAITS = 8;

/** The query asks for more in one go than Shopify allows. Ask for a smaller page. */
export class ShopifyQueryTooLargeError extends Error {
  constructor() {
    super("Shopify request failed (too large).");
    this.name = "ShopifyQueryTooLargeError";
  }
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const between = (low: number, value: number, high: number) =>
  Math.min(high, Math.max(low, value));

/** How long until Shopify has room for a query of this size again. */
function throttleWait(cost: any): number {
  const need = Number(cost?.requestedQueryCost);
  const have = Number(cost?.throttleStatus?.currentlyAvailable);
  const rate = Number(cost?.throttleStatus?.restoreRate);
  if (!(rate > 0) || !Number.isFinite(need - have)) return 2000;
  return between(1000, ((need - have) / rate) * 1000, 30000);
}

/**
 * Reads only: it may send the query again. Throws ShopifyConnectionError ("rejected" when Shopify refuses
 * the token or a permission is missing). No error repeats what Shopify said.
 */
export async function shopifyGraphql(
  access: ShopifyAccess,
  query: string,
  variables: Record<string, unknown> = {},
  options: { waits?: number } = {}
): Promise<any> {
  const waits = options.waits ?? MAX_WAITS;
  for (let waited = 0; ; waited++) {
    let response: Response;
    let body: any;
    try {
      response = await fetch(
        `https://${access.domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`,
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(20000),
          headers: {
            "X-Shopify-Access-Token": access.token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ query, variables }),
        }
      );
      body = response.ok ? await response.json() : null;
    } catch {
      throw new ShopifyConnectionError("unavailable");
    }
    if ([401, 403, 404].includes(response.status))
      throw new ShopifyConnectionError("rejected");
    const codes: unknown[] = Array.isArray(body?.errors)
      ? body.errors.map((e: any) => e?.extensions?.code)
      : [];
    if (response.status === 429 || codes.includes("THROTTLED")) {
      if (waited >= waits) throw new ShopifyConnectionError("unavailable");
      const retryAfter = Number(response.headers.get("Retry-After")) * 1000;
      await pause(
        retryAfter > 0
          ? between(1000, retryAfter, 60000)
          : throttleWait(body?.extensions?.cost)
      );
      continue;
    }
    if (!response.ok) throw new ShopifyConnectionError("unavailable");
    if (codes.includes("ACCESS_DENIED"))
      throw new ShopifyConnectionError("rejected", "access_denied");
    if (codes.includes("MAX_COST_EXCEEDED"))
      throw new ShopifyQueryTooLargeError();
    if (body?.errors || !body?.data)
      throw new Error("Shopify request failed (unexpected answer).");
    return body.data;
  }
}
