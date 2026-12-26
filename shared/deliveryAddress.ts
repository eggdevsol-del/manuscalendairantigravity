/**
 * The delivery name and address a checkout stored, as lines to read or copy onto a parcel. Null when
 * no street address was stored.
 */
export function deliveryLines(
  shippingAddress: string | null | undefined,
  shippingName?: string | null
): string[] | null {
  if (!shippingAddress) return null;
  let stored: Record<string, any>;
  try {
    stored = JSON.parse(shippingAddress);
  } catch {
    return null;
  }
  const a = (stored?.address || stored) as Record<string, any>;
  const clean = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.trim() : "";
  const line1 = clean(a?.line1 || a?.address1);
  if (!line1) return null;
  const town = [
    clean(a?.city),
    clean(a?.state || a?.province),
    clean(a?.postal_code || a?.zip),
  ]
    .filter(Boolean)
    .join(" ");
  return [
    clean(stored?.name) || clean(shippingName),
    line1,
    clean(a?.line2 || a?.address2),
    town,
    clean(a?.country),
  ].filter(Boolean);
}
