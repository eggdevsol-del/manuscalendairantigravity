import { trackingLink } from "@shared/carriers";

/** An order's carrier and tracking number, for a v3-facts list. Nothing when the seller gave neither. */
export function TrackingFact({
  carrier,
  trackingNumber,
}: {
  carrier?: string | null;
  trackingNumber?: string | null;
}) {
  if (!carrier && !trackingNumber) return null;
  const link = trackingLink(carrier, trackingNumber);
  return (
    <div>
      <dt>
        {trackingNumber
          ? `Tracking${carrier ? `, ${carrier}` : ""}`
          : "Carrier"}
      </dt>
      <dd>
        {link ? (
          <a href={link} target="_blank" rel="noopener noreferrer">
            {trackingNumber}
          </a>
        ) : (
          trackingNumber || carrier
        )}
      </dd>
    </div>
  );
}
