/** Largest quantity one order line may ask for (matches the checkout input cap). */
export const SUPPLIER_LINE_QUANTITY_CAP = 10000;

export type SupplierCheckoutErrorCode =
  | "wrong_supplier"
  | "bad_quantity"
  | "out_of_stock"
  | "not_enough_stock"
  | "no_price"
  | "not_shipping"
  | "rate_changed"
  | "shipping_setup";

/**
 * A refusal the artist can act on. The router turns it into a TRPCError
 * (BAD_REQUEST or CONFLICT) so the calm message reaches the screen instead of
 * the masked internal error.
 */
export class SupplierCheckoutError extends Error {
  constructor(
    readonly code: SupplierCheckoutErrorCode,
    message: string
  ) {
    super(message);
    this.name = "SupplierCheckoutError";
  }
  /** CONFLICT when the catalogue or delivery options moved under the artist; BAD_REQUEST otherwise. */
  get trpcCode(): "CONFLICT" | "BAD_REQUEST" {
    return this.code === "out_of_stock" ||
      this.code === "not_enough_stock" ||
      this.code === "rate_changed" ||
      this.code === "not_shipping"
      ? "CONFLICT"
      : "BAD_REQUEST";
  }
}

/**
 * Catalogue checks run before a supplier payment session is created.
 * An imported count is availability only unless the import gave an exact
 * inventory quantity (stockExact = 1).
 */
export function validateSupplierItem(
  supplierId: number,
  productId: number,
  quantity: number,
  variant: {
    inventoryCount: number;
    stockExact?: number | null;
    priceCents: number;
    product: { id: number; supplierId: number; title?: string };
  }
) {
  if (
    variant.product.id !== productId ||
    variant.product.supplierId !== supplierId
  )
    throw new SupplierCheckoutError(
      "wrong_supplier",
      "An item does not belong to this supplier. Refresh your order."
    );
  if (
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > SUPPLIER_LINE_QUANTITY_CAP
  )
    throw new SupplierCheckoutError(
      "bad_quantity",
      "An item has a quantity that can't be ordered. Review the quantity."
    );
  const name = variant.product.title ? `“${variant.product.title}”` : "An item";
  if (variant.inventoryCount <= 0)
    throw new SupplierCheckoutError(
      "out_of_stock",
      `${name} is out of stock. Remove it to continue.`
    );
  if (variant.stockExact === 1 && quantity > variant.inventoryCount)
    throw new SupplierCheckoutError(
      "not_enough_stock",
      `${name} has only ${variant.inventoryCount} left. Lower the quantity.`
    );
  if (!Number.isInteger(variant.priceCents) || variant.priceCents <= 0)
    throw new SupplierCheckoutError(
      "no_price",
      "An item has no valid sale price. Contact the supplier."
    );
}

export type SupplierShippingRate = {
  name: string;
  priceCents: number;
  currency?: string | null;
  minOrderSubtotalCents?: number | null;
  maxOrderSubtotalCents?: number | null;
};
export type SupplierShippingZone = {
  countryCodes: string | null;
  rates: SupplierShippingRate[];
};

/** Reads a zone's country list; unreadable configuration is a supplier problem, not the artist's. */
function zoneCountries(zone: SupplierShippingZone): unknown[] {
  let codes: unknown;
  try {
    codes = JSON.parse(zone.countryCodes || "[]");
  } catch {
    throw new SupplierCheckoutError(
      "shipping_setup",
      "This supplier's delivery options need attention. Contact the supplier."
    );
  }
  return Array.isArray(codes) ? codes : [];
}

/** True when the rate's order-size window includes the subtotal. */
export function rateFitsSubtotal(rate: SupplierShippingRate, subtotal: number) {
  return (
    (rate.minOrderSubtotalCents == null ||
      subtotal >= rate.minOrderSubtotalCents) &&
    (rate.maxOrderSubtotalCents == null ||
      subtotal <= rate.maxOrderSubtotalCents)
  );
}

/**
 * The shipping facts the tray needs: whether the supplier set up delivery at
 * all, whether it reaches the artist's country, and the rates that reach it
 * (optionally only those that fit the subtotal).
 */
export function supplierShippingFacts(
  zones: SupplierShippingZone[],
  country: string,
  subtotal?: number
) {
  const rates = zones.flatMap(zone => {
    const codes = zoneCountries(zone);
    return codes.includes(country) || codes.includes("*") ? zone.rates : [];
  });
  const shipsToCountry = zones.some(zone => {
    const codes = zoneCountries(zone);
    return codes.includes(country) || codes.includes("*");
  });
  return {
    hasZones: zones.length > 0,
    shipsToCountry,
    rates,
    eligible:
      subtotal == null
        ? rates
        : rates.filter(rate => rateFitsSubtotal(rate, subtotal)),
  };
}

const usableRate = (rate: SupplierShippingRate, currency: string) =>
  Number.isInteger(rate.priceCents) &&
  rate.priceCents >= 0 &&
  (rate.currency || currency).toUpperCase() === currency.toUpperCase();

/**
 * Works out the delivery charge, in the supplier's currency.
 * - No zones: delivery is free, whatever name was sent.
 * - Zones that miss the artist's country: the supplier doesn't ship there.
 * - No rate named: the cheapest eligible rate (the one the tray shows first).
 * - A named rate that no longer fits: the artist chooses again.
 */
export function resolveSupplierShipping(
  zones: SupplierShippingZone[],
  country: string,
  currency: string,
  subtotal: number,
  selected?: string,
  supplierName = "This supplier"
): { cents: number; rateName: string | null } {
  if (!zones.length) return { cents: 0, rateName: null };
  const facts = supplierShippingFacts(zones, country, subtotal);
  if (!facts.shipsToCountry)
    throw new SupplierCheckoutError(
      "not_shipping",
      `${supplierName} doesn't ship to ${country}.`
    );
  let rate: SupplierShippingRate | undefined;
  if (selected) {
    rate = facts.eligible.find(candidate => candidate.name === selected);
    if (!rate)
      throw new SupplierCheckoutError(
        "rate_changed",
        "That delivery option no longer applies. Choose another."
      );
  } else {
    // A rate in another currency is never picked silently; it would be refused below.
    rate = facts.eligible
      .filter(candidate => usableRate(candidate, currency))
      .sort((a, b) => a.priceCents - b.priceCents)[0];
    if (!rate)
      throw new SupplierCheckoutError(
        facts.eligible.length ? "shipping_setup" : "not_shipping",
        facts.eligible.length
          ? "This supplier's delivery options need attention. Contact the supplier."
          : `${supplierName} has no delivery option for this order to ${country}.`
      );
  }
  if (!usableRate(rate, currency))
    throw new SupplierCheckoutError(
      "shipping_setup",
      "This supplier's delivery options need attention. Contact the supplier."
    );
  return { cents: rate.priceCents, rateName: rate.name };
}
