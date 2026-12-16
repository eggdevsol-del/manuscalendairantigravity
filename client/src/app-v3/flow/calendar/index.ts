/**
 * Tattoi Flow: the Calendar lane.
 *
 *   CalendarPick   the calendar in pick mode as a sheet, for Move and Quote: only times the scheduling
 *                  rules allow glow. <CalendarPick open minutes excludeAppointmentId who onPick onClose />
 *   FillSheet      Fill this day: offer a free time to one person on the waitlist, quote a request for
 *                  it, or book someone directly
 *   onQuote, provideQuoteOpener   the Quote sheet's way in from Fill this day (a sitting opens
 *                                 through openSitting from flow/sitting)
 *   riverDays      the river as pure data: days, free time, offers, pick-mode starts
 */
export { CalendarPick, type CalendarPickProps } from "./CalendarPick";
export { FillSheet, type FillSheetProps } from "./FillSheet";
export {
  hasQuoteOpener,
  onQuote,
  provideQuoteOpener,
  type QuoteArgs,
  type QuoteOpener,
} from "./entryPoints";
export * as riverDays from "./riverDays";
