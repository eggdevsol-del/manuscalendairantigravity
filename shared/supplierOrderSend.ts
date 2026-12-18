/**
 * When an artist may still ask Tattoi to email a paid supply order to its supplier (lane
 * b9-supplier-fulfilment). Orders older than this were paid before Tattoi could pass them on, or long
 * enough ago that the artist has arranged them already, so a stray tap must never reach the supplier
 * as a second order. The server enforces it; the client mirrors it to hide the button.
 */
export const SUPPLIER_EMAIL_WINDOW_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

/** True while an order created at `createdAt` may still be emailed to its supplier. */
export function withinSupplierEmailWindow(
  createdAt: string | Date | null | undefined,
  now: number
): boolean {
  if (!createdAt) return false;
  const created = new Date(createdAt).getTime();
  // an unreadable date is treated as too old: never send on a guess
  return (
    Number.isFinite(created) &&
    created >= now - SUPPLIER_EMAIL_WINDOW_DAYS * DAY_MS
  );
}
