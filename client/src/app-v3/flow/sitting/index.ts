/**
 * The Sitting sheet, with Move and More stacked over it. One sheet for Calendar, Home and Booking:
 *
 *   openSitting({ appointmentId, conversationId?, startsAt?, row? })   from anywhere
 *   <SittingSheetHost />   mount once inside the artist's router (a second host draws nothing)
 *   <SittingContent sitting={...} inPage />   the same content inline, as Booking shows it
 *
 * What it reads: projects.summary (forms, the balance request, every status, payments) when the
 * sitting has a conversation, the calendar row of its day (photo, arrival, payment method) and the
 * artist's settings (hours, zone, plan). Every change goes through the server's own procedures:
 * Arrived, Finish, cash and Adjust on the Now card; appointments.reschedule on Move; cancelSession,
 * update (no-show) and payouts.refundTransaction on More. Cancel, no-show and Move are held for Undo
 * (useConfirmed); a refund is irreversible, so it is confirmed by a slide and sent once.
 */
export { openSitting, closeSitting, useOpenSitting } from "./sittingStore";
export {
  SittingBody,
  SittingContent,
  SittingSheetHost,
  type SittingContentProps,
} from "./SittingSheet";
export { MoveSheet, type MoveSheetProps } from "./MoveSheet";
export { TypedTime, type TypedTimeProps } from "./TypedTime";
export { MoreSheet, type MoreMode, type MoreSheetProps } from "./MoreSheet";
export {
  availableSessionActions,
  sittingActions,
  type SessionActionMode,
} from "./sessionRules";
export {
  balanceWords,
  depositPayment,
  fillHref,
  groupSlots,
  laterSittings,
  proposedStart,
  readSitting,
  readiness,
  sittingPhase,
  type SittingPhase,
  type SittingRef,
  type SittingView,
} from "./sittingData";
export { useSitting, type SittingData } from "./useSitting";
