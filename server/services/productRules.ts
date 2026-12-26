/** Rules for a seller's product edits, shared by one edit, one option and many products at once. */
import { TRPCError } from "@trpc/server";

/**
 * The stock to save. `expected` is the count the seller's page had loaded. When they did not change it,
 * what is there now is kept, so saving a new title never undoes a sale. When they did, and it has moved
 * since, the edit is refused. App versions that do not send it save their count, as before.
 */
export function stockToSave(
  current: number,
  wanted: number,
  expected?: number
): number {
  if (expected === undefined || current === expected) return wanted;
  if (wanted === expected) return current;
  throw new TRPCError({
    code: "CONFLICT",
    message: "Stock changed while you were editing. Reload and try again.",
  });
}

export const DELIVERY_PRICE_NEEDED =
  "Set a delivery price, or choose free delivery, before this goes live.";

/**
 * A supplier's hidden product may go live only with every price set, and with a delivery price or a clear
 * choice of free delivery. One that is live already is never stopped, and artists' shops are not checked.
 */
export function assertCanGoLive(
  product: {
    ownerType: "artist" | "merchant";
    fulfillmentType: "pickup" | "delivery" | "both" | "digital";
    shippingCents: number;
    pricesCents: readonly number[];
  },
  confirmFreeDelivery = false
) {
  if (product.ownerType !== "merchant") return;
  if (product.pricesCents.some(price => price <= 0))
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Set a price for every option before this goes live.",
    });
  const delivers = ["delivery", "both"].includes(product.fulfillmentType);
  if (delivers && product.shippingCents <= 0 && !confirmFreeDelivery)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: DELIVERY_PRICE_NEEDED,
    });
}
