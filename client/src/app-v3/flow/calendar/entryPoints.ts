/* Where Fill this day hands off to the Quote sheet, which lives in its own lane.

     provideQuoteOpener(openQuote)   open the Quote sheet for a request, with a day and start chosen

   Until one is provided, Fill this day keeps its own way: it saves the day for that client and opens
   the request, as it always has. A sitting opens through openSitting from flow/sitting. */

export interface QuoteArgs {
  /** The day on the artist's clock, "yyyy-MM-dd". */
  day: string;
  /** The free start chosen, epoch milliseconds. */
  start: number;
  /** The free time there, so a quote can keep its sittings inside it. */
  minutes: number;
  requestId?: number;
  conversationId?: number | null;
  clientId?: string | null;
}
/** Opens the Quote sheet with the time chosen. Return false to let the calendar fall back. */
export type QuoteOpener = (args: QuoteArgs) => boolean | void;

let quoteOpener: QuoteOpener | null = null;

/** Wire the Quote sheet in. Returns how to take it out again. */
export function provideQuoteOpener(fn: QuoteOpener): () => void {
  quoteOpener = fn;
  return () => {
    if (quoteOpener === fn) quoteOpener = null;
  };
}

/** True when the Quote sheet took it. */
export function onQuote(args: QuoteArgs): boolean {
  return !!quoteOpener && quoteOpener(args) !== false;
}

/** Whether a Quote sheet is wired in, so the words can say what a tap will do. */
export const hasQuoteOpener = () => !!quoteOpener;
