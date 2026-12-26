/** Carriers a seller can pick when they send an order, and the page that follows a parcel. */
export type Carrier = {
  name: string;
  /** The tracking page, given the encoded number. Left out where we are not sure of the address. */
  track?: (number: string) => string;
};

export const CARRIERS: readonly Carrier[] = [
  {
    name: "Australia Post",
    track: n => `https://auspost.com.au/mypost/track/#/details/${n}`,
  },
  { name: "StarTrack" },
  {
    name: "Sendle",
    track: n => `https://track.sendle.com/tracking?ref=${n}`,
  },
  { name: "CouriersPlease" },
  { name: "Aramex" },
  { name: "Team Global Express" },
  {
    name: "NZ Post",
    track: n => `https://www.nzpost.co.nz/tools/tracking?trackid=${n}`,
  },
  { name: "NZ Couriers" },
  { name: "DHL" },
  {
    name: "FedEx",
    track: n => `https://www.fedex.com/fedextrack/?trknbr=${n}`,
  },
];

/** The carrier's page for this parcel, or null: the number is then shown without a link. */
export function trackingLink(
  carrier?: string | null,
  trackingNumber?: string | null
): string | null {
  const number = trackingNumber?.trim();
  const name = carrier?.trim().toLowerCase();
  if (!number || !name) return null;
  const found = CARRIERS.find(c => c.name.toLowerCase() === name);
  return found?.track?.(encodeURIComponent(number)) ?? null;
}
