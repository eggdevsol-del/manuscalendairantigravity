import { describe, expect, it } from "vitest";
import { calculateBookingPaymentSplit } from "@shared/fees";
import {
  lengthMax,
  patchService,
  readStoredServices,
  serviceProblem,
  serviceQuote,
  serviceView,
} from "./servicesEdit";

describe("servicesEdit", () => {
  it("patches one service and leaves every other field as it came", () => {
    const list = readStoredServices(
      JSON.stringify([
        { name: "Small", duration: 120, price: 400, photoId: 7 },
        { name: "Sleeve", duration: 300, price: 1200, sittings: 4 },
      ])
    )!;
    const next = patchService(list, 0, { price: 450 });
    expect(next[0]).toEqual({
      name: "Small",
      duration: 120,
      price: 450,
      photoId: 7,
    });
    expect(next[1]).toBe(list[1]);
  });

  it("reads prices as dollars and will not read a list that is not a list", () => {
    expect(serviceView({ name: "Small", price: 400 }).priceCents).toBe(40000);
    expect(serviceView({ showInFunnel: false }).shown).toBe(false);
    expect(readStoredServices('{"name":"x"}')).toBeNull();
    expect(readStoredServices("nope")).toBeNull();
    expect(readStoredServices(null)).toEqual([]);
  });

  it("keeps the checks the Working hours page always made", () => {
    const ok = { name: "Small", duration: 120, price: 0, sittings: 1 };
    expect(serviceProblem(ok)).toBeNull();
    expect(serviceProblem({ ...ok, name: " " })).not.toBeNull();
    expect(serviceProblem({ ...ok, duration: 1441 })).not.toBeNull();
    expect(serviceProblem({ ...ok, price: -1 })).not.toBeNull();
    expect(serviceProblem({ ...ok, sittings: 53 })).not.toBeNull();
  });

  it("works a quote out exactly as the shared fee rules charge it", () => {
    const quote = serviceQuote({
      priceCents: 80000,
      sittings: 2,
      tier: "free",
      pct: 25,
    });
    const split = calculateBookingPaymentSplit(80000, 25, "free", 2);
    expect(quote.totalCents).toBe(split.totalProjectCents);
    expect(quote.depositCents).toBe(split.totalDepositCents);
    expect(quote.feeCents).toBe(split.depositFees.platformFeeCents);
    expect(quote.payTodayCents).toBe(split.depositFees.clientTotalCents);
    expect(quote.receiveCents).toBe(split.depositFees.artistPayoutCents);
    expect(quote.onDayCents).toBe(split.balancePerSittingCents);
    expect(quote.artistFeeCents).toBeGreaterThan(0);
    const pro = serviceQuote({
      priceCents: 80000,
      sittings: 1,
      tier: "pro",
      pct: 30,
    });
    expect(pro.artistFeeCents).toBe(0);
    expect(pro.receiveCents).toBe(pro.depositCents);
  });

  it("sizes the length bar to hold the saved length", () => {
    expect(lengthMax(120)).toBe(480);
    expect(lengthMax(600)).toBe(720);
    expect(lengthMax(480)).toBe(720);
    expect(lengthMax(790)).toBe(840);
  });
});
