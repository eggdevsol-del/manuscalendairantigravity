import { describe, expect, it } from "vitest";
import { calculateBookingPaymentSplit } from "@shared/fees";
import {
  bookNowBlock,
  bookNowPatch,
  bookNowWords,
  SITTINGS_MAX,
  lengthMax,
  listProblem,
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

describe("servicesEdit: the server's checks", () => {
  it("reads book-now as off unless it was turned on", () => {
    expect(serviceView({ name: "Flash" }).bookNow).toBe(false);
    expect(serviceView({ name: "Flash", bookNowLive: true }).bookNow).toBe(
      true
    );
    expect(serviceView({ name: "Flash", bookNowLive: "true" }).bookNow).toBe(
      false
    );
    // the older switch, saved while clients still sent a request, is never read as on
    expect(serviceView({ name: "Flash", bookNow: true }).bookNow).toBe(false);
    expect(bookNowPatch(true)).toEqual({ bookNowLive: true });
    expect(bookNowPatch(false)).toEqual({ bookNowLive: false });
  });

  it("reads the price as hidden unless it was turned on, as the server does", () => {
    expect(serviceView({ name: "Flash" }).priceShown).toBe(false);
    expect(serviceView({ name: "Flash", showPrice: true }).priceShown).toBe(
      true
    );
    for (const flag of ["true", "yes", 1, false, null])
      expect(serviceView({ name: "Flash", showPrice: flag }).priceShown).toBe(
        false
      );
  });

  it("turns the price on for one service and leaves every other field as it came", () => {
    const list = readStoredServices(
      JSON.stringify([
        { name: "Flash", duration: 60, price: 150, bookNow: true, note: "x" },
        { name: "Sleeve", duration: 360, price: 1200 },
      ])
    )!;
    const next = patchService(list, 0, { showPrice: true });
    expect(next).toEqual([
      {
        name: "Flash",
        duration: 60,
        price: 150,
        bookNow: true,
        note: "x",
        showPrice: true,
      },
      { name: "Sleeve", duration: 360, price: 1200 },
    ]);
    expect(listProblem(JSON.stringify(list), next)).toBe(null);
  });

  it("allows as many sittings as the server", () => {
    expect(SITTINGS_MAX).toBe(52);
  });

  it("says what the server would refuse, and only what the change brings in", () => {
    const stored = JSON.stringify([
      { name: "Custom", duration: 0, price: 0 },
      { name: "Flash", duration: 60, price: 150 },
    ]);
    const list = readStoredServices(stored)!;
    expect(listProblem(stored, patchService(list, 1, { price: 175 }))).toBe(
      null
    );
    expect(listProblem(stored, patchService(list, 1, bookNowPatch(true)))).toBe(
      null
    );
    expect(listProblem(stored, patchService(list, 1, { price: -1 }))).toBe(
      "Enter a price of A$0 or more for Flash."
    );
    expect(listProblem(stored, list)).toBe(null);
  });
});

describe("booking a service now", () => {
  it("needs card payments, the price shown, one sitting and openings on, in that order", () => {
    expect(bookNowBlock({}, false, false)).toBe("payments");
    expect(bookNowBlock({ showPrice: true }, true, false)).toBe("payments");
    expect(bookNowBlock({}, true, true)).toBe("price");
    expect(bookNowBlock({ showPrice: "true" }, true, true)).toBe("price");
    expect(bookNowBlock({ showPrice: true, sittings: 2 }, true, true)).toBe(
      "sittings"
    );
    expect(bookNowBlock({ showPrice: true, sittings: 3 }, false, true)).toBe(
      "sittings"
    );
    expect(bookNowBlock({ showPrice: true }, false, true)).toBe("openings");
    expect(bookNowBlock({ showPrice: true }, true, true)).toBeNull();
    expect(
      bookNowBlock({ showPrice: true, sittings: 1 }, true, true)
    ).toBeNull();
  });

  it("says what clients get, or what is missing first", () => {
    expect(bookNowWords(false, null)).toBe(
      "Off: clients send a request and you reply with a quote."
    );
    expect(bookNowWords(true, null)).toMatch(/held for 15 minutes/);
    expect(bookNowWords(false, "price")).toBe(
      "Show the price on your page first."
    );
    expect(bookNowWords(true, "openings")).toMatch(/^Off for clients/);
    expect(bookNowWords(false, "payments")).toMatch(/^Set up Bank and payouts/);
    expect(bookNowWords(true, "payments")).toMatch(/^Hidden from clients/);
  });
});
