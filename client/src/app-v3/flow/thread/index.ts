/**
 * Messages and the thread, for the artist and the client.
 *
 *   <Composer />       quick words (they fill the box, never send), the photo button, a growing box
 *   <InfoSheet />      who, the way to the booking, the artist's tools, Report and Block
 *   <ReportForm />, <ReportSheet />   the reasons the Terms promise (shared/safety)
 *   <PlanCard />       a quote: the shared ProposalPreview while it is open, a calm list once booked
 *   Cards              request, photos, balance request, reschedule, legacy proposal, studio invite,
 *                      forms reminder, waitlist offer and moved booking, pills
 *   threadData         times, the pinned line, runs and day lines, the request summary, quick words
 *   kindOf, isWritten, isOwnMessage  what a message is and whose it is
 *
 * Every card reads the server's own figures; paying opens the existing checkout sheets
 * (pages/Checkout), which show "confirming" until the payment webhook has been.
 */
export {
  CardFrame,
  FormsReminderLine,
  InviteCard,
  LegacyBookingCard,
  MovedLine,
  PaymentRequestCard,
  PhotoMessage,
  PhotoSet,
  Pill,
  RequestCard,
  RescheduleCard,
  RescheduleDepositCard,
  WaitlistOfferCard,
} from "./Cards";
export { Composer, type ComposerProps } from "./Composer";
export { InfoSheet, type ArtistTools, type InfoSheetProps } from "./InfoSheet";
export {
  isOwnMessage,
  isWritten,
  kindOf,
  offerLineKind,
  type MessageKind,
  type OfferLineKind,
} from "./messageKind";
export { PlanCard } from "./PlanCard";
export { savedPlanMoney, type SavedPlan } from "./planMoney";
export {
  ReportForm,
  ReportSheet,
  resetSentReports,
  type ReportChoice,
  type ReportTarget,
} from "./ReportForm";
export * from "./threadData";
import "./thread.css";
