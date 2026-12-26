/** What a store order's state is called, the same for the seller, the buyer and a guest with its link. */
export type OrderState = {
  status: string;
  /** Cancelled after it was paid. */
  refunded?: boolean;
  fulfillmentMethod?: string;
};

/** "Paid", "Sent", "Ready", "Refunded", "Closed" (never paid) or "Waiting for payment". */
export function orderLabel(order: OrderState): string {
  if (order.status === "cancelled")
    return order.refunded ? "Refunded" : "Closed";
  if (order.status === "fulfilled")
    return order.fulfillmentMethod === "delivery" ? "Sent" : "Ready";
  return order.status === "paid" ? "Paid" : "Waiting for payment";
}

/** "Delivery", "Pickup" or "Digital" */
export const methodLabel = (method: string): string =>
  ({ delivery: "Delivery", pickup: "Pickup", digital: "Digital" })[method] ??
  method;
