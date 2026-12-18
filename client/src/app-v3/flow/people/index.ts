/**
 * People: the client list as orbs in calm rows, the client card and Add someone.
 *
 *   readPeople(clients, sittings, now)   who is in which row, from conversations.getClients and the calendar:
 *                                         the list adds when each person first wrote (addedAt, newest
 *                                         first among those not booked), their latest project's count
 *                                         (the ring and the unfinished-project due-back reason), a quote
 *                                         out (quoteSent), the waitlist (onWaitlist) and a date waiting on
 *                                         its deposit (hasPendingBooking; hasUpcoming is confirmed only)
 *   <ClientCard clientId open onClose />  the card sheet: who, paid, next sitting, notes, Message, Book in
 *   <AddPersonSheet />, useAddPerson     add someone by name through conversations.createClient
 *
 * A note's removal is held for Undo, which is its confirmation; one already deleted elsewhere
 * (NOT_FOUND) is let go without a word.
 *
 * Search reads names only: contact details may be held back by the server (profileAvailable), and a
 * held-back person's card shows neither their details nor a way to write new notes.
 */
export {
  AddPersonSheet,
  useAddPerson,
  type AddPersonSheetProps,
} from "./AddPersonSheet";
export { ClientCard, ClientCardBody, type ClientCardProps } from "./ClientCard";
export * from "./peopleData";
