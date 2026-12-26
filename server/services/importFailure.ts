/**
 * Why a catalogue import stopped, in words for the supplier. `retry` says the store may answer later;
 * everything else needs the supplier to do something, so the job does not try again by itself.
 */
export const IMPORT_PROBLEMS = {
  no_products: {
    text: "We could not find public products at that address. If the store is password protected, turn that off and try again. You can also connect Shopify or upload a file.",
    retry: false,
  },
  blocked: {
    text: "That store does not let Tattoi read its products. Connect Shopify or upload a file instead.",
    retry: false,
  },
  too_many: {
    text: "That store has more than 2,500 products, so nothing was imported. Upload a file with the ones you want to sell.",
    retry: false,
  },
  too_large: {
    text: "That store took too much to read, so nothing was imported. Connect Shopify or upload a file instead.",
    retry: false,
  },
  currency: {
    text: "That store’s prices are not in your Tattoi currency, so nothing was imported.",
    retry: false,
  },
  currency_unknown: {
    text: "We could not tell which currency that store uses, so nothing was imported. Connect Shopify or upload a file instead.",
    retry: false,
  },
  other_site: {
    text: "That address leads to a different website. Enter the address your customers see.",
    retry: false,
  },
  not_https: {
    text: "Use the store’s secure address, the one that starts with https.",
    retry: false,
  },
  address: { text: "Use the store’s public web address.", retry: false },
  not_proven: {
    text: "We could not find your code on that store. Add it, then import again.",
    retry: false,
  },
  taken: {
    text: "Another supplier on Tattoi already sells from that store. Contact support if it is yours.",
    retry: false,
  },
  none_readable: {
    text: "None of the products in that store could be read, so nothing was imported.",
    retry: false,
  },
  empty: {
    text: "That Shopify store has no active products yet. Make some active in Shopify, then import again.",
    retry: false,
  },
  stopped: {
    text: "The import stopped before it finished. Start it again.",
    retry: false,
  },
  unavailable: {
    text: "We could not read the store just now. Try again in a few minutes.",
    retry: true,
  },
} as const;
export type ImportProblemCode = keyof typeof IMPORT_PROBLEMS;

/** Its message holds only the code, so it is safe to store and log. */
export class ImportProblem extends Error {
  constructor(readonly code: ImportProblemCode) {
    super(`import:${code}`);
    this.name = "ImportProblem";
  }
}

/** Failures saved before the codes above, and the words Shopify connection errors use. */
const REASONS: [RegExp, string][] = [
  [
    /connection cannot be opened/i,
    "We cannot open your saved Shopify connection. Connect your store again.",
  ],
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
  const code = /^import:(\w+)$/.exec(error || "")?.[1];
  if (code && Object.hasOwn(IMPORT_PROBLEMS, code))
    return IMPORT_PROBLEMS[code as ImportProblemCode].text;
  if (!error || /failed query|select |insert into|update .* set /i.test(error))
    return UNKNOWN;
  return REASONS.find(([words]) => words.test(error))?.[1] ?? UNKNOWN;
}
