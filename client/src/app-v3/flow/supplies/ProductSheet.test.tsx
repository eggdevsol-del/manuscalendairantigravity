import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/practice/PracticeContext", () => ({
  usePractice: () => null,
}));

import { ProductSheet } from "./ProductSheet";
import type { StoreProduct } from "../../design/supplyStore";

const film: StoreProduct = {
  id: 7,
  title: "Second Skin Film",
  category: "Aftercare",
  imageUrl: null,
  variants: [
    { id: 71, name: "15 cm × 2 m", priceCents: 3200, stock: 3 },
    { id: 72, name: "15 cm × 10 m", priceCents: 8900, stock: 0 },
  ],
};
const sheet = (inTray: Record<number, number> = {}, counts = true) => {
  const onSet = vi.fn();
  const onClose = vi.fn();
  render(
    <ProductSheet
      product={film}
      supplierName="Northside Supply"
      currency="AUD"
      counts={counts}
      inTray={id => inTray[id] || 0}
      onSet={onSet}
      onClose={onClose}
    />
  );
  return { onSet, onClose };
};

describe("ProductSheet", () => {
  it("sets the quantity on a bar held to the supplier's stock, with the total as it moves", () => {
    const { onSet, onClose } = sheet();
    const bar = screen.getByRole("slider", { name: "Quantity" });
    expect(bar.getAttribute("aria-valuemax")).toBe("3");
    fireEvent.keyDown(bar, { key: "ArrowRight" });
    fireEvent.keyDown(bar, { key: "End" });
    // a keyboard change is committed once it pauses, or when focus moves on
    fireEvent.blur(bar);
    expect(screen.getByText("3 available from Northside Supply.")).toBeTruthy();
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

  it("says plainly when a supplier shares only availability, not a count", () => {
    sheet({}, false);
    expect(
      screen.getByText(/shows this as available but does not share how many/)
    ).toBeTruthy();
  });
});
