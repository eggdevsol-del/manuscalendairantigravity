import { describe, expect, it } from "vitest";
import { calculateTransactionFees } from "./fees";
import {
  BOOKING_FEE_MINIMUM,
  BOOKING_FEE_PERCENT,
  FREE_ARTIST_FEE_PERCENT,
  PRO_PRICE,
  STUDIO_PRICE,
  SUPPLIER_FEE_PERCENT,
  dollarsText,
  percentText,
} from "./feeWords";

describe("fee words", () => {
  it("say what is charged", () => {
    const sale = calculateTransactionFees(100_000, "free");
    expect(percentText(sale.platformFeeCents / 100_000)).toBe(
      BOOKING_FEE_PERCENT
    );
    expect(percentText(sale.artistFeeCents / 100_000)).toBe(
      FREE_ARTIST_FEE_PERCENT
    );
    expect(
      dollarsText(calculateTransactionFees(100, "free").platformFeeCents)
    ).toBe(BOOKING_FEE_MINIMUM);
  });
  it("read as people write them", () => {
    expect([
      BOOKING_FEE_PERCENT,
      BOOKING_FEE_MINIMUM,
      SUPPLIER_FEE_PERCENT,
      PRO_PRICE,
      STUDIO_PRICE,
      dollarsText(550),
    ]).toEqual(["3.4%", "$5", "2%", "$99", "$499", "$5.50"]);
  });
});
