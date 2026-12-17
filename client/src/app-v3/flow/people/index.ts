/**
 * People: the client list as orbs in calm rows, the client card and Add someone.
 *
 *   readPeople(clients, sittings, now)   who is in which row, from conversations.getClients and the calendar
 *   <ClientCard clientId open onClose />  the card sheet: who, paid, next sitting, notes, Message, Book in
 *   <AddPersonSheet />, useAddPerson     add someone by name through conversations.createClient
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
