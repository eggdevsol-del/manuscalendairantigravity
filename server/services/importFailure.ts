/** What went wrong with a catalogue import, by the words the import jobs throw with. */
const REASONS: [RegExp, string][] = [
  [
    /access token|connection is missing|permissions/i,
    "Shopify did not accept the saved connection. Check the token and its permissions, then try again.",
  ],
  [
    /2,500 products|import limit/i,
    "That store has too many products to import at once, so nothing was imported.",
  ],
  [
    /could not find public products/i,
    "We could not find public products at that address. If the store is password protected, turn that off and try again.",
  ],
  [
    /variable woocommerce/i,
    "This store’s products have options, which cannot be imported from its public address.",
  ],
  [
    /url|hostname|private network|myshopify\.com domain/i,
    "Use the store’s public web address.",
  ],
  [
    /timed out|timeout|request failed|could not connect|redirects|incomplete|catalogue (json|response)|pagination|exceeds 5 mb/i,
    "We could not read the store just now. Try again in a few minutes.",
  ],
  [
    /variant|product|currency precision/i,
    "Some products in that store could not be read, so nothing was imported.",
  ],
];

const UNKNOWN = "The import did not finish. Try again in a few minutes.";

/**
 * A failed import in words for the supplier. The job's own error can hold anything (a query, an
 * address, a provider's reply), so it is only read to choose a sentence and is never shown.
 */
export function importFailureText(error?: string | null): string {
  if (!error || /failed query|select |insert into|update .* set /i.test(error))
    return UNKNOWN;
  return REASONS.find(([words]) => words.test(error))?.[1] ?? UNKNOWN;
}
