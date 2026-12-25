/**
 * The Pay sheet: one calm drawing for every client payment.
 *
 *   PlanPay       a quote's deposit (sessionPlans.getById, accept, decline, offers)
 *   BalancePay    a sitting's balance (funnel.getBalanceInfo, appointments.createBalancePaymentIntent,
 *                 or offers.balanceCheckout when offers are on)
 *   PayParts      the pieces both use, and the public token pages too (pages/PaymentLinks.tsx):
 *                 PayHead, PayFigure, PayLines, PaySittings, PayCard (Stripe's form), PayConfirming,
 *                 PayDone, PayGone, PayNotice, PayRefusal
 *   payWords      the rows, the bar, the dates and the server's refusals in words (pure)
 *
 * The sheets the screens open are SessionPlanCheckoutSheet and BalanceCheckoutSheet in
 * pages/Checkout.tsx. The client only sends ids and the offer it picked; every amount is the
 * server's. Slide to pay prepares the exact amount with the server, Stripe's own form takes the
 * card, and the sheet says Confirming until the server shows it paid (the webhook), never before.
 */
export { BalancePay, balanceCaption, type BalancePayProps } from "./BalancePay";
export { PlanPay, type PlanPayProps } from "./PlanPay";
export {
  BalanceOffers,
  PlanOffers,
  useOfferBalance,
  type OfferBalance,
  type OfferQuote,
} from "./OfferPick";
export {
  PayCard,
  PayColumn,
  PayConfirming,
  PayDone,
  PayFigure,
  PayGone,
  PayHead,
  PayLines,
  PayLoading,
  PayNotice,
  PayPolicy,
  PayRefusal,
  PaySittings,
  PayTerms,
  type PayNext,
} from "./PayParts";
export * from "./payWords";
export { POLL_MS, SLOW_MS, usePayRefresh, useSlow, useLeaving } from "./usePay";
