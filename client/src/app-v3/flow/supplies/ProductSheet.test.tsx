import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => null,
}));

import { ProductSheet } from "./ProductSheet";
import { SHEET_MAX, type SupplyProduct } from "./supplyData";

const film: SupplyProduct = {
  id: 7,
  title: "Second Skin Film",
  category: "Aftercare",
  imageUrl: null,
  variants: [
    { id: 71, name: "15 cm × 2 m", priceCents: 3200, stock: 3, exact: true },
    { id: 72, name: "15 cm × 10 m", priceCents: 8900, stock: 0, exact: true },
  ],
};
/** The same film from a store that shares only whether each option is available. */
const availableOnly: SupplyProduct = {
  ...film,
  variants: film.variants.map(v => ({
    ...v,
    stock: v.stock > 0 ? 1 : 0,
    exact: false,
  })),
};
const sheet = (
  inTray: Record<number, number> = {},
  product: SupplyProduct = film,
  passesOrders?: boolean
) => {
  const onSet = vi.fn();
  const onClose = vi.fn();
  render(
    <ProductSheet
      product={product}
      supplierName="Northside Supply"
      passesOrders={passesOrders}
      currency="AUD"
      inTray={id => inTray[id] || 0}
      onSet={onSet}
      onClose={onClose}
    />
  );
  return { onSet, onClose };
};

describe("ProductSheet", () => {
  it("holds an exact count to the supplier's stock, with the total as it moves", () => {
    const { onSet, onClose } = sheet();
    const bar = screen.getByRole("slider", { name: "Quantity" });
    expect(bar.getAttribute("aria-valuemax")).toBe("3");
    fireEvent.keyDown(bar, { key: "ArrowRight" });
    fireEvent.keyDown(bar, { key: "End" });
    // a keyboard change is committed once it pauses, or when focus moves on
    fireEvent.blur(bar);
    expect(screen.getByText("3 left at Northside Supply.")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Add 3 to your tray, A$96.00" })
    );
    expect(onSet).toHaveBeenCalledWith(film.variants[0], 3);
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps a sold-out option out of reach and offers to take a line out", () => {
    const { onSet } = sheet({ 71: 2 });
    expect(
      screen.getByRole("button", { name: /15 cm × 10 m.*Sold out/ })
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Keep 2 in your tray" })
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Take the 15 cm × 2 m out of your tray",
      })
    );
    expect(onSet).toHaveBeenCalledWith(film.variants[0], 0);
  });

  it("lets an option that is only marked available take more than one", () => {
    const { onSet } = sheet({}, availableOnly);
    const bar = screen.getByRole("slider", { name: "Quantity" });
    expect(bar.getAttribute("aria-valuemax")).toBe(String(SHEET_MAX));
    // Nobody is sent the order for a supplier without its own store, so nothing promises a check.
    expect(
      screen.getByText(
        "In stock at Northside Supply. Northside Supply doesn't share how many they hold, so check large quantities with them."
      )
    ).toBeTruthy();
    expect(screen.queryByText(/confirms? quantities/)).toBeNull();
    fireEvent.keyDown(bar, { key: "End" });
    fireEvent.blur(bar);
    fireEvent.click(
      screen.getByRole("button", {
        name: `Add ${SHEET_MAX} to your tray, A$${(32 * SHEET_MAX).toLocaleString("en-AU")}.00`,
      })
    );
    expect(onSet).toHaveBeenCalledWith(availableOnly.variants[0], SHEET_MAX);
  });

  it("says the supplier confirms quantities only when it runs its own store and is sent the order", () => {
    sheet({ 71: 4 }, availableOnly, true);
    expect(
      screen.getByText(
        "In stock at Northside Supply. Northside Supply confirms quantities when they receive the order. 4 in your tray now."
      )
    ).toBeTruthy();
  });

  it("keeps an available-only option sold out when the supplier has none", () => {
    sheet({}, { ...availableOnly, variants: [availableOnly.variants[1]] });
    expect(screen.getByRole("button", { name: "Sold out" })).toHaveProperty(
      "disabled",
      true
    );
  });
});
