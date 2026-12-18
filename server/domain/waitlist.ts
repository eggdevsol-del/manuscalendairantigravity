export function assertOfferAvailable(
  offer: { status: string; expiresAt: string | null; startsAt: string | null },
  now = new Date()
) {
  if (offer.status !== "offered")
    throw new Error("This offer is no longer available.");
  const utc = (value: string) =>
    new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  if (
    !offer.expiresAt ||
    !offer.startsAt ||
    !(+utc(offer.expiresAt) > +now) ||
    !(+utc(offer.startsAt) > +now)
  )
    throw new Error(
      "This offer has expired. Ask your artist about another time."
    );
}

/* Last-minute slot offers (waitlist.offerSlot): a time posted to a chosen audience at a reduced price.
   The people it goes to never joined the waitlist, so a slot offer that closes is cancelled. */

/** The most people one last-minute slot goes to. */
export const MAX_SLOT_PEOPLE = 50;

/** What someone whose slot offer was taken by another person is told. */
export const SLOT_TAKEN_TEXT = "Someone else took this last-minute time first";

/** What someone whose slot offer the artist took back is told. */
export const SLOT_WITHDRAWN_TEXT =
  "Your artist took this last-minute time back";

/** The refusals of waitlist.takeAsMove that the client reads. */
export const MOVE_WORDS = {
  differentLength: "This offer is for a different length; ask your artist",
  promotion: "Message your artist about this time",
  notLater:
    "This time is not earlier than your booking. Take it as a new booking instead.",
  notBooked: "Only a booked sitting can be moved to this time.",
  taken: "This time has since been booked. Ask your artist for another offer.",
  unchecked: "We could not check this time just now. Try again in a minute.",
} as const;

/** Stripe states in which another client's payment is going through, or has gone through. */
export const PAYING_STATES: ReadonlySet<string> = new Set([
  "processing",
  "succeeded",
  "requires_capture",
]);

/** True when an entry is a last-minute slot offer rather than someone on the waitlist. */
export const isSlotOffer = (entry: { source?: string | null }) =>
  entry.source === "slot_offer";
