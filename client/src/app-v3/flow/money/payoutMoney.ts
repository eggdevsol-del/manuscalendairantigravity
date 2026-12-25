/* Money at the bank. Takings are always in Australian dollars; what Stripe holds and pays out is in the
   currency of the artist's bank account, so a New Zealand artist's payout is written "NZ$". */
import { money } from "@/features/workspace/bookingPresentation";

/** Cents of a payout with its currency's own letters: "NZ$1,240.50". */
export const payoutMoney = (cents: number, currency?: string | null) =>
  money(cents, currency || "AUD");

/** The same without cents that are nothing: "NZ$1,240", "A$1,240". */
export const payoutShort = (cents: number, currency?: string | null) =>
  payoutMoney(cents, currency).replace(/\.00$/, "");
