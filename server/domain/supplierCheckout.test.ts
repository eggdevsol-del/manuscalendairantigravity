// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  resolveSupplierShipping,
  SupplierCheckoutError,
  supplierShippingFacts,
  validateSupplierItem,
} from "./supplierCheckout";
const variant = {
  inventoryCount: 3,
  stockExact: 1,
  priceCents: 1000,
  product: { id: 5, supplierId: 2, title: "Cartridges" },
};
const zones = [
  {
    countryCodes: '["AU"]',
    rates: [
      { name: "Express", priceCents: 2500, currency: "AUD" },
      { name: "Standard", priceCents: 1200, currency: "AUD" },
      {
        name: "Free over $100",
        priceCents: 0,
        minOrderSubtotalCents: 10000,
        currency: "AUD",
      },
    ],
  },
];
/** The typed code a refusal carries, or "none". */
const codeOf = (run: () => unknown) => {
  try {
    run();
    return "none";
  } catch (error) {
    expect(error).toBeInstanceOf(SupplierCheckoutError);
    return (error as SupplierCheckoutError).code;
  }
};

describe("supplier item checks", () => {
  it("rejects a product from another supplier", () => {
    expect(() => validateSupplierItem(3, 5, 1, variant)).toThrow(
      "does not belong"
    );
    expect(codeOf(() => validateSupplierItem(3, 5, 1, variant))).toBe(
      "wrong_supplier"
    );
  });
  it("rejects a mismatched product ID", () =>
    expect(codeOf(() => validateSupplierItem(2, 6, 1, variant))).toBe(
      "wrong_supplier"
    ));
  it("rejects fractional, zero and over-cap quantities", () => {
    expect(codeOf(() => validateSupplierItem(2, 5, 0.5, variant))).toBe(
      "bad_quantity"
    );
    expect(codeOf(() => validateSupplierItem(2, 5, 0, variant))).toBe(
      "bad_quantity"
    );
    expect(
      codeOf(() =>
        validateSupplierItem(2, 5, 10001, { ...variant, stockExact: 0 })
      )
    ).toBe("bad_quantity");
  });
  it("caps an exact count at the stock left", () => {
    expect(codeOf(() => validateSupplierItem(2, 5, 3, variant))).toBe("none");
    expect(codeOf(() => validateSupplierItem(2, 5, 4, variant))).toBe(
      "not_enough_stock"
    );
    expect(() => validateSupplierItem(2, 5, 4, variant)).toThrow("only 3 left");
  });
  it("lets an availability-only variant take a large quantity", () => {
    const available = { ...variant, inventoryCount: 1, stockExact: 0 };
    expect(codeOf(() => validateSupplierItem(2, 5, 250, available))).toBe(
      "none"
    );
    expect(codeOf(() => validateSupplierItem(2, 5, 10000, available))).toBe(
      "none"
    );
    // Rows written before the flag existed read as availability only.
    const legacy = { ...variant, inventoryCount: 1, stockExact: undefined };
    expect(codeOf(() => validateSupplierItem(2, 5, 40, legacy))).toBe("none");
  });
  it("refuses an out-of-stock variant, exact or not", () => {
    for (const stockExact of [0, 1])
      expect(
        codeOf(() =>
          validateSupplierItem(2, 5, 1, {
            ...variant,
            inventoryCount: 0,
            stockExact,
          })
        )
      ).toBe("out_of_stock");
  });
  it("refuses an item with no sale price", () =>
    expect(
      codeOf(() => validateSupplierItem(2, 5, 1, { ...variant, priceCents: 0 }))
    ).toBe("no_price"));
  it("maps stock and delivery refusals to CONFLICT, bad input to BAD_REQUEST", () => {
    expect(new SupplierCheckoutError("out_of_stock", "x").trpcCode).toBe(
      "CONFLICT"
    );
    expect(new SupplierCheckoutError("rate_changed", "x").trpcCode).toBe(
      "CONFLICT"
    );
    expect(new SupplierCheckoutError("not_shipping", "x").trpcCode).toBe(
      "CONFLICT"
    );
    expect(new SupplierCheckoutError("wrong_supplier", "x").trpcCode).toBe(
      "BAD_REQUEST"
    );
  });
});

describe("supplier shipping", () => {
  it("charges the selected eligible shipping rate", () =>
    expect(
      resolveSupplierShipping(zones, "AU", "AUD", 3000, "Standard")
    ).toEqual({ cents: 1200, rateName: "Standard" }));
  it("charges nothing when the supplier has no zones, even with a rate name", () => {
    expect(resolveSupplierShipping([], "AU", "AUD", 3000)).toEqual({
      cents: 0,
      rateName: null,
    });
    expect(resolveSupplierShipping([], "NZ", "AUD", 3000, "Express")).toEqual({
      cents: 0,
      rateName: null,
    });
  });
  it("refuses with not_shipping when zones exist but none reaches the country", () => {
    expect(
      codeOf(() =>
        resolveSupplierShipping(zones, "NZ", "AUD", 13000, "Standard")
      )
    ).toBe("not_shipping");
    expect(() =>
      resolveSupplierShipping(zones, "NZ", "AUD", 3000, undefined, "Ink House")
    ).toThrow("Ink House doesn't ship to NZ.");
  });
  it("picks the cheapest eligible rate when none is named", () => {
    expect(resolveSupplierShipping(zones, "AU", "AUD", 3000)).toEqual({
      cents: 1200,
      rateName: "Standard",
    });
    expect(resolveSupplierShipping(zones, "AU", "AUD", 13000)).toEqual({
      cents: 0,
      rateName: "Free over $100",
    });
  });
  it("refuses a stale or unknown rate name with rate_changed", () => {
    expect(
      codeOf(() =>
        resolveSupplierShipping(zones, "AU", "AUD", 3000, "Free over $100")
      )
    ).toBe("rate_changed");
    expect(
      codeOf(() => resolveSupplierShipping(zones, "AU", "AUD", 3000, "Unknown"))
    ).toBe("rate_changed");
    expect(() =>
      resolveSupplierShipping(zones, "AU", "AUD", 3000, "Unknown")
    ).toThrow("That delivery option no longer applies. Choose another.");
  });
  it("still refuses mixing shipping currencies", () => {
    expect(
      codeOf(() =>
        resolveSupplierShipping(zones, "AU", "NZD", 3000, "Standard")
      )
    ).toBe("shipping_setup");
    // Never picks a rate in another currency on the artist's behalf.
    expect(
      codeOf(() => resolveSupplierShipping(zones, "AU", "NZD", 3000))
    ).toBe("shipping_setup");
  });
  it("treats unreadable zone countries as a supplier set-up problem", () =>
    expect(
      codeOf(() =>
        resolveSupplierShipping(
          [{ countryCodes: "{", rates: [] }],
          "AU",
          "AUD",
          3000
        )
      )
    ).toBe("shipping_setup"));
  it("reports the tray's facts", () => {
    expect(supplierShippingFacts([], "AU")).toMatchObject({
      hasZones: false,
      shipsToCountry: false,
      rates: [],
    });
    const nz = supplierShippingFacts(zones, "NZ");
    expect(nz).toMatchObject({ hasZones: true, shipsToCountry: false });
    const au = supplierShippingFacts(zones, "AU", 3000);
    expect(au.shipsToCountry).toBe(true);
    expect(au.rates).toHaveLength(3);
    expect(au.eligible.map(r => r.name)).toEqual(["Express", "Standard"]);
  });
});
