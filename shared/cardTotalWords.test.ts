import { describe, expect, it } from "vitest";
import { PAYMENT_TIERS, calculateTransactionFees } from "./fees";
import {
  balanceDueWords,
  balanceReminderPush,
  cardTotal,
  cardTotalWords,
} from "./cardTotalWords";

describe("what a card payment comes to, in words", () => {
  it("is what the charge comes to on every plan", () => {
    for (const tier of Object.keys(
      PAYMENT_TIERS
    ) as (keyof typeof PAYMENT_TIERS)[])
      for (const cents of [100, 5000, 14705, 14706, 60000, 1234567]) {
        const charged = calculateTransactionFees(cents, tier);
        expect(cardTotal(cents)).toEqual({
          feeCents: charged.platformFeeCents,
          totalCents: charged.clientTotalCents,
        });
      }
  });

  it("names the total and the fee inside it", () => {
    expect(cardTotalWords(60000)).toBe(
      "A$620.40, including the A$20.40 booking fee"
    );
    // the A$5 minimum, and commas in thousands
    expect(cardTotalWords(5000)).toBe(
      "A$55.00, including the A$5.00 booking fee"
    );
    expect(cardTotalWords(150000)).toBe(
      "A$1,551.00, including the A$51.00 booking fee"
    );
    expect(cardTotalWords(0)).toBe("A$0.00");
  });

  it("states no booking fee when the balance is not paid by card", () => {
    expect(balanceDueWords(60000, false)).toBe("A$600.00 is due on the day.");
    expect(balanceReminderPush(60000, false)).not.toMatch(/fee|card/);
  });
});
