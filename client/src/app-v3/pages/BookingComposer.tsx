import type { ThreadOffer } from "../components/ConversationOffer";
import { QuoteForm } from "../flow/quote";

/**
 * The booking composer, for screens that still draw it inside a sheet of their own: the Quote sheet's
 * content, drawn in place. New entry points open the Quote sheet with openQuote() instead.
 *
 * `initialDate` is the exact start to use when it is free. Its day and whether it fits are judged on
 * the artist's clock, never the device's, so a start that is midnight here is still a start.
 * `onSuccess` runs once the server has taken the quote.
 */
export function BookingComposer({
  initialDate,
  conversationId,
  offer,
  onSuccess,
}: {
  initialDate?: Date;
  conversationId?: number;
  offer?: ThreadOffer;
  onSuccess: (id: number) => void;
}) {
  const at = initialDate ? initialDate.getTime() : NaN;
  return (
    <div className="tf-root">
      <QuoteForm
        mode="inline"
        conversationId={conversationId ?? null}
        offer={offer ?? null}
        start={Number.isFinite(at) ? at : null}
        onSent={onSuccess}
      />
    </div>
  );
}
