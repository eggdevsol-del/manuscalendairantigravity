import { describe, expect, it } from "vitest";
import {
  BOOK_NOW_KEY,
  bookableService,
  depositIsFixed,
  publicDepositPercent,
  publicServices,
  publicServicesJson,
  serviceBooksNow,
  showsAnyPrice,
} from "./publicServices";

const shown = (patch: Record<string, unknown> = {}) => ({
  name: "Flash",
  description: "From the sheet",
  duration: 120,
  price: 250,
  sittings: 1,
  showPrice: true,
  ...patch,
});

describe("publicServices", () => {
  it("keeps the old description-only shape when no price is shown", () => {
    expect(
      publicServices(
        JSON.stringify([
          { name: " Full day ", description: "Six hours", price: 1200 },
          { name: "Private", showInFunnel: false, showPrice: true, price: 9 },
          { name: "" },
          { description: "no name" },
          null,
          "Flash",
        ])
      )
    ).toEqual([{ name: "Full day", description: "Six hours" }]);
  });

  it("reads a parsed list as well as JSON text, and nothing from malformed settings", () => {
    expect(publicServices([{ name: "Flash" }])).toEqual([
      { name: "Flash", description: "" },
    ]);
    for (const input of [null, undefined, "broken", "{}", 12, ""])
      expect(publicServices(input)).toEqual([]);
  });

  it("shows the price, length and sittings only when showPrice is true", () => {
    expect(publicServices([shown()])).toEqual([
      {
        name: "Flash",
        description: "From the sheet",
        priceCents: 25000,
        durationMinutes: 120,
        sittings: 1,
      },
    ]);
    for (const flag of ["yes", "true", 1, {}, false, null, undefined])
      expect(publicServices([shown({ showPrice: flag })])).toEqual([
        { name: "Flash", description: "From the sheet" },
      ]);
  });

  it("rounds a dollar price to cents and reads prices saved as text", () => {
    expect(publicServices([shown({ price: 99.995 })])[0].priceCents).toBe(
      10000
    );
    expect(publicServices([shown({ price: "150" })])[0].priceCents).toBe(15000);
  });

  it("drops a price that is not a finite number above zero", () => {
    for (const price of [
      NaN,
      Infinity,
      -50,
      0,
      0.001,
      "",
      "abc",
      null,
      undefined,
      true,
      [150],
    ]) {
      const [row] = publicServices([shown({ price })]);
      expect(row).not.toHaveProperty("priceCents");
      expect(row.durationMinutes).toBe(120);
    }
  });

  it("keeps a length from 15 minutes to 24 hours, in whole minutes", () => {
    const length = (duration: unknown) =>
      publicServices([shown({ duration })])[0].durationMinutes;
    expect(length(15)).toBe(15);
    expect(length(1440)).toBe(1440);
    expect(length("90")).toBe(90);
    for (const bad of [14, 1441, 90.5, 0, -60, NaN, "long", null])
      expect(length(bad)).toBeUndefined();
  });

  it("keeps sittings from 1 to 52, whole only", () => {
    const sittings = (value: unknown) =>
      publicServices([shown({ sittings: value })])[0].sittings;
    expect(sittings(1)).toBe(1);
    expect(sittings(52)).toBe(52);
    for (const bad of [0, 53, 1.5, -1, NaN, "many", ""])
      expect(sittings(bad)).toBeUndefined();
  });

  it("reads a service saved before sittings existed as one sitting, as the Services card does", () => {
    const old = { name: "Flash", price: 300, duration: 120, showPrice: true };
    expect(publicServices([old])).toEqual([
      {
        name: "Flash",
        description: "",
        priceCents: 30000,
        durationMinutes: 120,
        sittings: 1,
      },
    ]);
    expect(publicServices([{ ...old, sittings: null }])[0].sittings).toBe(1);
    // the book-now switch the card shows on for it is honoured
    expect(publicServices([{ ...old, bookNowLive: true }])[0].bookNow).toBe(
      true
    );
    // still private until the price is shown
    expect(publicServices([{ ...old, showPrice: undefined }])[0]).toEqual({
      name: "Flash",
      description: "",
    });
  });

  it("offers book-now only for a shown, priced, timed single sitting", () => {
    const bookNow = (patch: Record<string, unknown>) =>
      publicServices([shown({ bookNowLive: true, ...patch })])[0].bookNow;
    expect(bookNow({})).toBe(true);
    expect(bookNow({ showPrice: undefined })).toBeUndefined();
    expect(bookNow({ showPrice: "true" })).toBeUndefined();
    expect(bookNow({ sittings: 2 })).toBeUndefined();
    expect(bookNow({ sittings: undefined })).toBe(true);
    expect(bookNow({ sittings: "two" })).toBeUndefined();
    expect(bookNow({ price: 0 })).toBeUndefined();
    expect(bookNow({ duration: undefined })).toBeUndefined();
    expect(bookNow({ bookNowLive: "true" })).toBeUndefined();
    expect(bookNow({ bookNowLive: 1 })).toBeUndefined();
    expect(publicServices([shown()])[0]).not.toHaveProperty("bookNow");
  });

  it("never honours the older bookNow key, saved while its caption said clients still get a quote", () => {
    const old = shown({ bookNow: true });
    expect(publicServices([old])[0]).not.toHaveProperty("bookNow");
    expect(bookableService([old], "Flash")).toBeNull();
    expect(serviceBooksNow(old)).toBe(false);
    expect(serviceBooksNow({ [BOOK_NOW_KEY]: true })).toBe(true);
    expect(BOOK_NOW_KEY).toBe("bookNowLive");
  });

  it("never sends fields the artist keeps to themselves", () => {
    const [row] = publicServices([
      shown({ notes: "cash only", cost: 40, showInFunnel: true }),
    ]);
    expect(Object.keys(row).sort()).toEqual(
      [
        "description",
        "durationMinutes",
        "name",
        "priceCents",
        "sittings",
      ].sort()
    );
  });
});

describe("publicServicesJson", () => {
  it("uses the stored key names, with money and time only where the price is shown", () => {
    expect(
      JSON.parse(
        publicServicesJson(
          JSON.stringify([
            shown({ price: "150.5" }),
            { name: "Sleeve", duration: 360, price: 1200, sittings: 4 },
            { name: "Hidden", showInFunnel: false },
          ])
        )
      )
    ).toEqual([
      {
        name: "Flash",
        description: "From the sheet",
        duration: 120,
        price: 150.5,
        sittings: 1,
      },
      { name: "Sleeve", description: "" },
    ]);
    expect(publicServicesJson("broken")).toBe("[]");
  });
});

describe("publicDepositPercent", () => {
  const settings = (
    services: unknown[],
    depositPercentage?: number | null
  ) => ({
    services: JSON.stringify(services),
    depositPercentage,
  });

  it("is null when no listed service shows a price", () => {
    expect(
      publicDepositPercent(
        settings([{ name: "Sleeve", price: 1200 }], 40),
        "pro"
      )
    ).toBeNull();
    expect(
      publicDepositPercent(
        settings([shown({ showInFunnel: false })], 40),
        "pro"
      )
    ).toBeNull();
    expect(
      publicDepositPercent(settings([shown({ price: 0 })], 40), "pro")
    ).toBeNull();
    expect(publicDepositPercent(null, "pro")).toBeNull();
    expect(showsAnyPrice(settings([shown()]).services)).toBe(true);
  });

  it("is the percentage checkout charges on the artist's plan", () => {
    expect(publicDepositPercent(settings([shown()], 40), "pro")).toBe(40);
    expect(publicDepositPercent(settings([shown()], 40), "top")).toBe(40);
    expect(publicDepositPercent(settings([shown()], null), "pro")).toBe(25);
    // Free is fixed: the artist's saved figure is not what checkout charges
    expect(publicDepositPercent(settings([shown()], 40), "free")).toBe(25);
  });
});

describe("depositIsFixed", () => {
  it("is true only on the plan where checkout always charges the same percentage", () => {
    expect(depositIsFixed("free")).toBe(true);
    expect(depositIsFixed("pro")).toBe(false);
    expect(depositIsFixed("top")).toBe(false);
  });
});

describe("bookableService", () => {
  const now = (patch: Record<string, unknown> = {}) =>
    shown({ bookNowLive: true, ...patch });
  const raw = (...rows: unknown[]) => JSON.stringify(rows);

  it("reads price and length from the artist's row for a one-sitting service on show", () => {
    expect(bookableService(raw(now()), " Flash ")).toEqual({
      name: "Flash",
      priceCents: 25000,
      minutes: 120,
    });
    // parsed rows and a service saved before sittings existed read the same
    expect(bookableService([now({ sittings: undefined })], "Flash")).toEqual({
      name: "Flash",
      priceCents: 25000,
      minutes: 120,
    });
  });

  it("is off unless book now and showPrice are both strictly true", () => {
    expect(bookableService(raw(shown()), "Flash")).toBeNull();
    expect(
      bookableService(raw(now({ bookNowLive: "true" })), "Flash")
    ).toBeNull();
    expect(bookableService(raw(now({ showPrice: false })), "Flash")).toBeNull();
    expect(bookableService(raw(now({ showPrice: 1 })), "Flash")).toBeNull();
  });

  it("refuses a hidden service, more than one sitting, and an unknown name", () => {
    expect(
      bookableService(raw(now({ showInFunnel: false })), "Flash")
    ).toBeNull();
    expect(bookableService(raw(now({ sittings: 2 })), "Flash")).toBeNull();
    expect(bookableService(raw(now({ sittings: 0 })), "Flash")).toBeNull();
    expect(bookableService(raw(now()), "Other")).toBeNull();
    expect(bookableService(raw(now()), "  ")).toBeNull();
    expect(bookableService("not json", "Flash")).toBeNull();
  });

  it("needs a price of at least A$1 and a whole length of 15 minutes to a day", () => {
    expect(bookableService(raw(now({ price: 0.99 })), "Flash")).toBeNull();
    expect(bookableService(raw(now({ price: 1 })), "Flash")?.priceCents).toBe(
      100
    );
    expect(bookableService(raw(now({ duration: 14 })), "Flash")).toBeNull();
    expect(bookableService(raw(now({ duration: 1441 })), "Flash")).toBeNull();
    expect(bookableService(raw(now({ duration: 90.5 })), "Flash")).toBeNull();
    expect(
      bookableService(raw(now({ duration: 1440 })), "Flash")?.minutes
    ).toBe(1440);
  });

  it("reads only the first listed service of a name, as the openings do", () => {
    expect(
      bookableService(
        raw(now({ bookNowLive: false }), now({ price: 10 })),
        "Flash"
      )
    ).toBeNull();
    expect(
      bookableService(
        raw(now({ showInFunnel: false, price: 10 }), now()),
        "Flash"
      )?.priceCents
    ).toBe(25000);
  });
});
