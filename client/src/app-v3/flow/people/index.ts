/**
 * People: the client list as orbs in calm rows, the client card and Add someone.
 *
 *   readPeople(clients, sittings, now, zone)   who is in which row, from conversations.getClients and the calendar:
 *                                         the list adds when each person first wrote (addedAt, newest
 *                                         first among those not booked), their latest project's count
 *                                         (the ring and the unfinished-project due-back reason), a quote
 *                                         out (quoteSent), the waitlist (onWaitlist) and a date waiting on
 *                                         its deposit (hasPendingBooking; hasUpcoming is confirmed only)
 *   <ClientCard clientId open onClose />  the card sheet: who, paid, next sitting, tags, notes, Message,
 *                                         Book in; tags turn on and off through clientProfile.setClientTag
 *   <AddPersonSheet />, useAddPerson     add someone by name through conversations.createClient, with
 *                                         checkDuplicates: a likely twin among the artist's own people
 *                                         shows "Already in your list" (Open card, or Add anyway with
 *                                         allowDuplicate). After an add the Undo pill takes them back
 *                                         through conversations.removeClient; someone with messages,
 *                                         bookings or payments stays (CONFLICT) with a calm word.
 *
 * A note's removal is held for Undo, which is its confirmation; one already deleted elsewhere
 * (NOT_FOUND) is let go without a word.
 *
 * Tags are the artist's own and can be health facts; the server never sends them to clients.
 *
 * Search reads names and the artist's tags: contact details may be held back by the server
 * (profileAvailable), and a held-back person's card shows neither their details nor a way to write
 * new notes or tags.
 */
export {
  AddPersonSheet,
  offerUndoAdd,
  onPersonRemoved,
  resetPersonRemoval,
  useAddPerson,
  type AddPersonSheetProps,
  type DuplicateFound,
} from "./AddPersonSheet";
export { ClientCard, ClientCardBody, type ClientCardProps } from "./ClientCard";
export * from "./peopleData";
