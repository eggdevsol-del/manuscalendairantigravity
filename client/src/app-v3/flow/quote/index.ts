/**
 * The Quote sheet: one calm sheet that is already filled in, replacing the five-step booking composer.
 *
 *   openQuote({ conversationId?, leadId?, day?, start?, offer? })   open it; QuoteSheetHost draws it
 *   QuoteSheetHost   mount once inside the router (more than one is harmless: one draws)
 *   ArtistQuoteHost  the artist routes' own host, so the sheet opens on every artist page
 *   QuoteForm        the sheet's content, for a screen that already has its own sheet
 *   ?sheet=quote&leadId=12   the same sheet by address, through the kit's SheetHost (ids only)
 *
 * It sends through sessionPlans.create with the inputs the composer sent, after the 8 second Undo
 * window (useConfirmed), and marks a request proposal_sent once the server took the quote. Every
 * suggested date is on the artist's working days and hours, clear of their breaks, in their zone.
 * A pending quote holds its dates, and lapses, only while the artist holds quoted dates
 * (artistSettings.quoteHoldHours); the sheet says which. openQuote({ conversationId, replacesPlanId })
 * updates a waiting quote: sending the new one takes the old one back in the same step.
 */
import { registerSheet } from "../Sheet";
import { QuoteRoutedSheet } from "./QuoteSheet";

export { QuoteForm, type QuoteFormProps } from "./QuoteForm";
export {
  ArtistQuoteHost,
  QuoteRoutedSheet,
  QuoteSheetHost,
} from "./QuoteSheet";
export {
  closeQuote,
  openQuote,
  type QuoteDraft,
  type QuoteOpen,
  type QuoteParams,
} from "./quoteStore";

registerSheet("quote", {
  component: QuoteRoutedSheet,
  title: "Quote",
  label: "Quote",
  tall: true,
  className: "tf-sheet--quote",
});
