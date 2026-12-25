import { TRPCError } from "@trpc/server";
import { OFFERS_OFF } from "../../shared/offerRules";
// To switch offers on: apply migrations 0028, 0029 and 0030, then set IVORY_OFFERS_ENABLED=true.
export const offersEnabled = () => process.env.IVORY_OFFERS_ENABLED === "true";
export function requireOffersEnabled() {
  if (!offersEnabled())
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: OFFERS_OFF,
    });
}
