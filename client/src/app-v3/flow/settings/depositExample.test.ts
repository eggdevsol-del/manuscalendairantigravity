import { describe, expect, it } from "vitest";
import { calculateBookingPaymentSplit } from "@shared/fees";
import { depositExample } from "./depositExample";

describe("depositExample", () => {
  it("is the prototype's worked example on Pro: A$206.80 to hold an A$800 sitting", () => {
    expect(depositExample(25, "pro")).toMatchObject({
      depositCents: 20000,
      feeCents: 680,
      feeLabel: "Booking fee, 3.4%",
      clientPaysCents: 20680,
      onDayCents: 60000,
      artistFeeCents: 0,
      artistKeepsCents: 20000,
    });
  });

  it("takes the Free plan's fee from what the artist keeps, and names it", () => {
    const free = depositExample(25, "free");
    expect(free.clientPaysCents).toBe(20680);
    expect(free.artistFeeCents).toBe(400);
    expect(free.artistFeeLabel).toBe("Tattoi fee on your plan, 2%");
    expect(free.artistKeepsCents).toBe(19600);
  });

  it("says so when the booking fee is the minimum", () => {
    const low = depositExample(10, "pro");
    expect(low.depositCents).toBe(8000);
    expect(low.feeCents).toBe(500);
    expect(low.feeLabel).toBe("Booking fee, A$5 minimum");
    expect(low.clientPaysCents).toBe(8500);
  });

  it("agrees with the shared split the server charges with, at every step", () => {
    for (let pct = 10; pct <= 50; pct += 5) {
      const shared = calculateBookingPaymentSplit(80000, pct, "pro", 1);
      const mine = depositExample(pct, "pro");
      expect(mine.clientPaysCents).toBe(shared.depositFees.clientTotalCents);
      expect(mine.onDayCents).toBe(shared.balancePerSittingCents);
      expect(mine.depositCents + mine.onDayCents).toBe(80000);
    }
  });
});
