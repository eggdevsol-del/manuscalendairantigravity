import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { calculateTransactionFees } from "@shared/fees";
import { UsualCard } from "./cards";
import { TrayCard } from "./TrayCard";
import {
  COVER_HOURS,
  ORDER_STEPS,
  rhythmLine,
  trayIsUsual,
  usableRhythm,
  usualReorder,
  type Rhythm,
  type TrayLine,
  type UsualItem,
  addAtLeast,
  canEmailOrder,
  canMarkArrived,
  trackingHref,
  awaitingPayment,
  deliveryText,
  feeLabel,
  fitToStock,
  keptQuantities,
  orderAgainLines,
  orderInFlight,
  orderState,
  LINE_CAP,
  plural,
  stockCap,
  stockText,
  suppliesFigure,
  supplyCosts,
  trayLines,
  type Rate,
  type SupplyOrder,
  type SupplyProduct,
} from "./supplyData";

const DAY = 86400000;
const now = Date.UTC(2027, 1, 10, 0);
const products: SupplyProduct[] = [
  {
    id: 1,
    title: "Dynamic Black",
    category: "Ink",
    imageUrl: null,
    variants: [
      { id: 11, name: "240 ml", priceCents: 3800, stock: 4, exact: true },
      { id: 12, name: "30 ml", priceCents: 1200, stock: 0, exact: true },
    ],
  },
  {
    id: 2,
    title: "Round Liner 3RL",
    category: "Needles",
    imageUrl: null,
    variants: [
      {
        id: 21,
        name: "Default Title",
        priceCents: 4200,
        stock: 30,
        exact: true,
      },
    ],
  },
];
/** The same shelves from a store that shares only whether each option is available. */
const availableOnly: SupplyProduct[] = products.map(p => ({
  ...p,
  variants: p.variants.map(v => ({
    ...v,
    stock: v.stock > 0 ? 1 : 0,
    exact: false,
  })),
}));
const rates: Rate[] = [
  {
    name: "Standard",
    priceCents: 1500,
    minOrderSubtotalCents: null,
    maxOrderSubtotalCents: 24999,
  },
  {
    name: "Express",
    priceCents: 2500,
    minOrderSubtotalCents: null,
    maxOrderSubtotalCents: null,
  },
  {
    name: "Free",
    priceCents: 0,
    minOrderSubtotalCents: 25000,
    maxOrderSubtotalCents: null,
  },
];
const order = (over: Partial<SupplyOrder> = {}): SupplyOrder => ({
  id: 12,
  supplierId: 1,
  status: "paid",
  createdAt: new Date(now - 3 * DAY).toISOString(),
  subtotalCents: 8000,
  shippingCents: 1500,
  platformFeeCents: 500,
  totalCents: 10000,
  currency: "AUD",
  supplier: { name: "Northside Supply" },
  items: [
    {
      supplierProductId: 1,
      variantId: 11,
      productTitle: "Dynamic Black",
      variantTitle: "240 ml",
      quantity: 6,
      priceCents: 3800,
    },
    {
      supplierProductId: 9,
      variantId: 99,
      productTitle: "Gone",
      variantTitle: null,
      quantity: 1,
      priceCents: 100,
    },
  ],
  ...over,
});

describe("the tray", () => {
  it("prices lines from today's catalogue and holds quantities to stock", () => {
    const lines = trayLines(products, { 11: 9, 21: 2 });
    expect(lines.map(l => [l.variantId, l.quantity, l.option])).toEqual([
      [11, 4, "240 ml"],
      [21, 2, ""],
    ]);
  });
  it("brings a saved tray down to stock and drops what is gone", () => {
    expect(fitToStock(products, { 11: 9, 12: 1, 404: 2, 21: 3 })).toEqual({
      next: { 11: 4, 21: 3 },
      changed: true,
    });
    expect(fitToStock(products, { 21: 3 }).changed).toBe(false);
  });
  it("never limits an option that is only marked available, but drops a sold-out one", () => {
    const lines = trayLines(availableOnly, { 11: 9, 21: 40 });
    expect(lines.map(l => [l.variantId, l.quantity, l.stockText])).toEqual([
      [11, 9, "In stock"],
      [21, 40, "In stock"],
    ]);
    expect(lines.every(l => !l.exact && l.stock === LINE_CAP)).toBe(true);
    expect(fitToStock(availableOnly, { 11: 9, 12: 1, 21: 40 })).toEqual({
      next: { 11: 9, 21: 40 },
      changed: true,
    });
    expect(fitToStock(availableOnly, { 11: 9 }).changed).toBe(false);
  });
  it("says how many are left only where the count is exact", () => {
    expect(stockText({ stock: 4, exact: true })).toBe("4 left");
    expect(stockText({ stock: 1, exact: false })).toBe("In stock");
    expect(stockText({ stock: 0, exact: false })).toBe("Sold out");
    expect(stockCap({ stock: 4, exact: true })).toBe(4);
    expect(stockCap({ stock: 1 })).toBe(LINE_CAP);
    expect(stockCap({ stock: 0 })).toBe(0);
    expect(trayLines(products, { 11: 2 })[0].stockText).toBe("4 left");
  });
  it("keeps only real lines with something in them", () => {
    expect(keptQuantities({ 11: 2, 21: 0, 0: 3, 5: 1.5 } as any)).toEqual({
      11: 2,
    });
  });
});

describe("costs", () => {
  it("charges the platform fee exactly as shared/fees works it out", () => {
    const costs = supplyCosts({
      subtotalCents: 20800,
      rates,
      supplierCurrency: "AUD",
      artistCurrency: "AUD",
    });
    expect(costs.rate?.name).toBe("Standard");
    expect(costs.shippingCents).toBe(1500);
    expect(costs.feeCents).toBe(
      calculateTransactionFees(20800, "free").platformFeeCents
    );
    expect(costs.totalCents).toBe(20800 + 1500 + costs.feeCents!);
    // the minimum fee applies to small orders
    expect(
      supplyCosts({ subtotalCents: 1000, rates, supplierCurrency: "AUD" })
        .feeCents
    ).toBe(500);
  });
  it("keeps the picked rate and moves to free delivery past the threshold", () => {
    expect(
      supplyCosts({
        subtotalCents: 20800,
        rates,
        chosen: "Express",
        supplierCurrency: "AUD",
      }).shippingCents
    ).toBe(2500);
    const free = supplyCosts({
      subtotalCents: 26000,
      rates,
      supplierCurrency: "AUD",
    });
    expect(free.shippingCents).toBe(0);
    expect(free.free).toMatchObject({ short: 0 });
  });
  it("leaves the fee and total to checkout when prices are converted", () => {
    const costs = supplyCosts({
      subtotalCents: 20800,
      rates,
      supplierCurrency: "NZD",
      artistCurrency: "AUD",
    });
    expect(costs.converted).toBe(true);
    expect(costs.feeCents).toBeNull();
    expect(costs.totalCents).toBeNull();
  });
  it("shows no free-delivery progress where free delivery has no threshold", () => {
    const always: Rate[] = [
      {
        name: "Free",
        priceCents: 0,
        minOrderSubtotalCents: null,
        maxOrderSubtotalCents: null,
      },
    ];
    for (const subtotal of [0, 1000]) {
      const costs = supplyCosts({
        subtotalCents: subtotal,
        rates: always,
        supplierCurrency: "AUD",
      });
      expect(costs.free).toBeNull();
      expect(deliveryText(costs.free, subtotal, "AUD")).toBe("");
      expect(costs.shippingCents).toBe(0);
    }
  });
  it("says nothing about free delivery where the supplier has no threshold", () => {
    const costs = supplyCosts({
      subtotalCents: 1000,
      rates: rates.slice(0, 2),
      supplierCurrency: "AUD",
    });
    expect(costs.free).toBeNull();
    expect(deliveryText(costs.free, 1000, "AUD")).toBe("");
    expect(deliveryText({ min: 25000, short: 4200 }, 20800, "AUD")).toBe(
      "A$42 more for free delivery"
    );
    expect(deliveryText({ min: 25000, short: 0 }, 26000, "AUD")).toBe(
      "Free delivery on this order"
    );
  });
  it("charges no delivery when the supplier set up no zones", () => {
    const costs = supplyCosts({
      subtotalCents: 3800,
      rates: [],
      supplierCurrency: "AUD",
      artistCurrency: "AUD",
      hasZones: false,
      shipsToCountry: false,
    });
    expect(costs).toMatchObject({
      shippingCents: 0,
      rate: null,
      notShipping: false,
      free: null,
    });
    expect(costs.totalCents).toBe(3800 + (costs.feeCents ?? 0));
  });
  it("leaves shipping unknown, and says so, when the supplier doesn't ship here", () => {
    const costs = supplyCosts({
      subtotalCents: 3800,
      rates: [],
      supplierCurrency: "AUD",
      hasZones: true,
      shipsToCountry: false,
    });
    expect(costs).toMatchObject({
      notShipping: true,
      shippingCents: null,
      totalCents: null,
    });
  });
  it("keeps today's reading while the zone flags are unknown", () => {
    const costs = supplyCosts({
      subtotalCents: 3800,
      rates,
      supplierCurrency: "AUD",
    });
    expect(costs).toMatchObject({ notShipping: false, shippingCents: 1500 });
    expect(costs.rate?.name).toBe("Standard");
  });
  it("names the fee rate and minimum from shared/fees", () => {
    expect(feeLabel()).toBe("Booking fee, 3.4% (min A$5)");
  });
});

describe("orders", () => {
  it("shows only the states the server records", () => {
    // every checkout is a pending order and nothing marks a closed one failed
    const pending = orderState(order({ status: "pending" }));
    expect(pending).toMatchObject({
      label: "Checkout not finished",
      tone: undefined,
      step: null,
      steps: null,
    });
    expect(pending.detail).toBe(
      "If you paid, this changes to Paid within a few minutes. If you closed checkout, nothing was charged."
    );
    expect(pending.detail).not.toMatch(/don.t pay again|confirming/i);
    // a supplier with a Tattoi account is emailed the order, and the artist is told if it may have failed
    const store = { name: "Northside Supply", merchantId: 7 };
    expect(
      orderState(order({ supplier: store, supplierEmail: "waiting" }))
    ).toMatchObject({
      label: "Paid",
      step: 2,
      steps: ORDER_STEPS,
      detail:
        "Payment is recorded and we are emailing Northside Supply this order. If it does not change to With supplier today, contact them yourself.",
    });
    expect(
      orderState(
        order({ supplier: store, supplierNotifiedAt: "2027-02-08T01:00:00Z" })
      ).detail
    ).toBe(
      "Northside Supply was emailed this order. Tap Arrived when it reaches you."
    );
    const sent = orderState(
      order({
        supplier: store,
        shopifyDraftOrderId: "1",
        shopifyDraftOrderName: "#D1",
      })
    );
    expect(sent).toMatchObject({ label: "With supplier", step: 3 });
    expect(sent.detail).toContain("Northside Supply has the order as #D1");
    expect(orderState(order({ status: "failed" })).detail).toBe(
      "Nothing was charged for this order."
    );
    // a checkout left unpaid closes on the server
    const closed = orderState(order({ status: "abandoned" }));
    expect(closed).toMatchObject({
      label: "Checkout closed · Nothing was charged",
      tone: undefined,
      step: null,
      steps: null,
    });
    expect(closed.detail).toMatch(/nothing was charged/);
    for (const s of ["pending", "paid", "failed", "refunded", "abandoned"])
      expect(orderState(order({ status: s })).label).not.toMatch(
        /deliver|arriv|ship/i
      );
  });
  it("asks the artist to tell a supplier Tattoi has not sent the order to", () => {
    const paid = orderState(
      order({ supplier: { name: "Northside Supply", merchantId: null } })
    );
    expect(paid).toEqual({
      label: "Paid",
      tone: "paid",
      step: 2,
      steps: ORDER_STEPS,
      detail:
        "Payment is recorded. Tell Northside Supply yourself: Tattoi has not sent them this order.",
    });
    expect(paid.detail).not.toMatch(/passing|support/i);
    // a supplier with a Tattoi account too, when no email to them is on its way
    for (const supplierEmail of ["off", null, undefined] as const)
      expect(
        orderState(
          order({
            supplier: { name: "Northside Supply", merchantId: 7 },
            supplierEmail,
          })
        )
      ).toEqual(paid);
  });
  it("steps through ordered, paid, with supplier, shipped and delivered", () => {
    expect(ORDER_STEPS).toEqual([
      "Ordered",
      "Paid",
      "With supplier",
      "Shipped",
      "Delivered",
    ]);
    const email = {
      name: "Northside Supply",
      merchantId: null,
      contactEmail: "orders@northside.test",
    };
    const emailed = orderState(
      order({
        supplier: email,
        supplierNotifiedAt: "2027-02-08T01:00:00Z",
        fulfilmentStatus: "with_supplier",
      })
    );
    expect(emailed).toMatchObject({ label: "With supplier", step: 3 });
    expect(emailed.detail).toBe(
      "Northside Supply was emailed this order. Tap Arrived when it reaches you."
    );
    const shipped = orderState(
      order({
        supplier: { name: "Northside Supply", merchantId: 7 },
        shopifyDraftOrderId: "1",
        fulfilmentStatus: "shipped",
        trackingNumber: "AP123",
        trackingCompany: "Australia Post",
      })
    );
    expect(shipped).toMatchObject({ label: "Shipped", step: 4 });
    expect(shipped.detail).toBe(
      "Northside Supply sent this order with Australia Post. Tracking number AP123."
    );
    const delivered = orderState(
      order({
        fulfilmentStatus: "delivered",
        deliveredAt: "2027-02-09T12:00:00Z",
      })
    );
    expect(delivered).toMatchObject({ label: "Delivered", step: 5 });
    expect(delivered.detail).toBe("Arrived 9 February.");
  });
  it("says when an order arrives only when the supplier gave a date", () => {
    const base = {
      supplier: { name: "Northside Supply", merchantId: 7 },
      shopifyDraftOrderId: "1",
      fulfilmentStatus: "shipped",
    };
    expect(orderState(order(base)).label).toBe("Shipped");
    expect(orderState(order(base)).detail).not.toMatch(/arriv/i);
    const dated = orderState(
      order({ ...base, estimatedDeliveryAt: "2027-02-14T12:00:00Z" })
    );
    expect(dated.label).toBe("Shipped · arrives 14 February");
    expect(dated.detail).toContain("arrive 14 February");
    expect(
      orderState(order({ ...base, estimatedDeliveryAt: "not a date" })).label
    ).toBe("Shipped");
  });
  it("offers Arrived and the supplier email only where they apply", () => {
    const email = {
      name: "Northside Supply",
      merchantId: null,
      contactEmail: "orders@northside.test",
    };
    expect(canEmailOrder(order({ supplier: email }), now)).toBe(true);
    expect(
      canEmailOrder(
        order({ supplier: email, supplierNotifiedAt: "2027-02-08T01:00:00Z" }),
        now
      )
    ).toBe(false);
    expect(
      canEmailOrder(order({ supplier: { ...email, contactEmail: null } }), now)
    ).toBe(false);
    expect(
      canEmailOrder(order({ supplier: { ...email, merchantId: 7 } }), now)
    ).toBe(true);
    expect(
      canEmailOrder(order({ supplier: email, status: "pending" }), now)
    ).toBe(false);
    // already queued, or Tattoi cannot send email
    for (const supplierEmail of ["waiting", "off"] as const)
      expect(canEmailOrder(order({ supplier: email, supplierEmail }), now)).toBe(
        false
      );
    // marked arrived: the supplier would send the goods again
    expect(
      canEmailOrder(
        order({ supplier: email, fulfilmentStatus: "delivered" }),
        now
      )
    ).toBe(false);
    // only recent orders, as the server allows: never one paid before Tattoi could pass it on
    expect(
      canEmailOrder(
        order({ supplier: email, createdAt: new Date(now - 14 * DAY) }),
        now
      )
    ).toBe(true);
    expect(
      canEmailOrder(
        order({ supplier: email, createdAt: new Date(now - 14 * DAY - 1) }),
        now
      )
    ).toBe(false);
    expect(
      canEmailOrder(
        order({ supplier: email, createdAt: "2026-03-02T00:00:00Z" }),
        now
      )
    ).toBe(false);
    expect(canMarkArrived(order())).toBe(true);
    expect(canMarkArrived(order({ fulfilmentStatus: "delivered" }))).toBe(
      false
    );
    expect(canMarkArrived(order({ status: "refunded" }))).toBe(false);
  });
  it("opens only a plain web tracking link", () => {
    expect(
      trackingHref(order({ trackingUrl: "https://track.test/AP123" }))
    ).toBe("https://track.test/AP123");
    expect(
      trackingHref(order({ trackingUrl: "javascript:alert(1)" }))
    ).toBeNull();
    expect(trackingHref(order({ trackingUrl: "not a url" }))).toBeNull();
    expect(trackingHref(order())).toBeNull();
  });
  it("orders again at the quantities ordered, never past stock", () => {
    const lines = orderAgainLines(order(), products);
    expect(lines).toEqual([{ variantId: 11, quantity: 4, stock: 4 }]);
    expect(addAtLeast({ 11: 1, 21: 2 }, lines)).toEqual({ 11: 4, 21: 2 });
    expect(addAtLeast({ 11: 4 }, lines)).toEqual({ 11: 4 });
  });
  it("orders again at the full quantity where the supplier shares only availability", () => {
    const lines = orderAgainLines(order(), availableOnly);
    expect(lines).toEqual([{ variantId: 11, quantity: 6, stock: LINE_CAP }]);
    expect(addAtLeast({ 11: 1 }, lines)).toEqual({ 11: 6 });
    const soldOut = availableOnly.map(p => ({
      ...p,
      variants: p.variants.map(v => ({ ...v, stock: 0 })),
    }));
    expect(orderAgainLines(order(), soldOut)).toEqual([]);
  });
  it("finds the newest order still being paid for or passed on", () => {
    const old = order({ id: 1, createdAt: new Date(now - 20 * DAY) });
    expect(orderInFlight([old], 1, now)).toBeNull();
    const paid = order({ id: 2 });
    expect(orderInFlight([old, paid], 1, now)?.id).toBe(2);
    const started = order({
      id: 3,
      status: "pending",
      createdAt: new Date(now - 10 * 60000),
    });
    expect(orderInFlight([paid, started], 1, now)?.id).toBe(3);
    expect(orderInFlight([paid, started], null, now)?.id).toBe(3);
    // a checkout closed here before paying is left out
    expect(orderInFlight([paid, started], 1, now, [3])?.id).toBe(2);
    // and shown again once the server records it paid
    expect(
      orderInFlight([paid, { ...started, status: "paid" }], 1, now, [3])?.id
    ).toBe(3);
    expect(orderInFlight([order({ status: "refunded" })], 1, now)).toBeNull();
  });
  it("treats a checkout left for over an hour as abandoned, not confirming", () => {
    const left = order({
      id: 4,
      status: "pending",
      createdAt: new Date(now - 2 * 3600000),
    });
    expect(awaitingPayment(left, now)).toBe(false);
    expect(awaitingPayment(left, now - 1.5 * 3600000)).toBe(true);
    expect(orderInFlight([left], 1, now)).toBeNull();
    expect(orderInFlight([order({ id: 2 }), left], null, now)?.id).toBe(2);
  });
  it("never shows a closed checkout as in flight, and looks past it to a recent payment", () => {
    const closed = order({
      id: 5,
      status: "abandoned",
      createdAt: new Date(now - 10 * 60000),
    });
    expect(awaitingPayment(closed, now)).toBe(false);
    expect(orderInFlight([closed], 1, now)).toBeNull();
    expect(orderInFlight([order({ id: 2 }), closed], 1, now)?.id).toBe(2);
  });
});

describe("the figure", () => {
  const rhythm = {
    supplierId: 1,
    supplierName: "Northside Supply",
    intervalDays: 29,
    dueAt: new Date(now + 9 * DAY).toISOString(),
    due: false,
    sampleOrders: 3,
  };
  it("counts down to a reorder only from a real rhythm", () => {
    expect(
      suppliesFigure({
        rhythm,
        trayCount: 0,
        traySubtotal: 0,
        currency: "AUD",
        chairHours: 23,
        nameSupplier: true,
        now,
      })
    ).toEqual({
      lead: "Reorder due in",
      value: "9 days",
      caption:
        "You restock from Northside Supply about every 29 days, going by 3 paid orders. 23 chair hours booked in the next 2 weeks.",
    });
    // one paid visit is not a rhythm
    expect(
      suppliesFigure({
        rhythm: { ...rhythm, sampleOrders: 1 },
        trayCount: 0,
        traySubtotal: 0,
        currency: "AUD",
        now,
      }).value
    ).toBe("empty");
  });
  it("falls back to the tray, then the last order", () => {
    expect(
      suppliesFigure({
        trayCount: 3,
        traySubtotal: 12200,
        currency: "AUD",
        now,
      })
    ).toMatchObject({ lead: "In your tray", value: "3 items" });
    const last = suppliesFigure({
      trayCount: 0,
      traySubtotal: 0,
      currency: "AUD",
      lastOrder: order(),
      now,
    });
    expect(last.lead).toBe("Last ordered");
    expect(last.caption).toContain("7 items from Northside Supply");
  });
});

describe("words", () => {
  it("counts with a word's own plural where it is not just an s", () => {
    expect(plural(1, "match", "matches")).toBe("1 match");
    expect(plural(3, "match", "matches")).toBe("3 matches");
    expect(plural(2, "item")).toBe("2 items");
  });
});

// lane b10-supplies-usual
describe("the reorder rhythm from chair hours", () => {
  const chair: Rhythm = {
    supplierId: 1,
    supplierName: "Northside Supply",
    intervalDays: 15,
    dueAt: new Date(now + 4 * DAY).toISOString(),
    due: false,
    sampleOrders: 1,
    basis: "chair_hours",
    coverHours: 40,
    coverFrom: "usual",
    usedHours: 12.4,
    bookedHours14: 20,
  };
  it("is usable from one order on the chair-hours basis, but the gaps between orders still need two", () => {
    expect(usableRhythm(chair)).toBe(chair);
    expect(
      usableRhythm({ ...chair, basis: "interval", sampleOrders: 1 })
    ).toBeNull();
    // older answers without a basis read as the interval
    expect(
      usableRhythm({ ...chair, basis: undefined, sampleOrders: 2 })
    ).not.toBeNull();
    expect(usableRhythm(null)).toBeNull();
  });
  it("says when a reorder is due and the chair hours booked in the next 2 weeks", () => {
    expect(rhythmLine(chair, now)).toBe(
      "Reorder due in 4 days · 20 chair hours booked in the next 2 weeks"
    );
    expect(rhythmLine({ ...chair, bookedHours14: 1 }, now)).toBe(
      "Reorder due in 4 days · 1 chair hour booked in the next 2 weeks"
    );
    expect(rhythmLine({ ...chair, due: true }, now)).toBe(
      "Reorder due now · 20 chair hours booked in the next 2 weeks"
    );
    // the hours are left out when the server could not read them
    expect(rhythmLine({ ...chair, bookedHours14: null }, now)).toBe(
      "Reorder due in 4 days"
    );
    expect(rhythmLine({ ...chair, basis: "interval" }, now)).toBeNull();
  });
  it("leads the figure with the date and says what it goes by", () => {
    expect(
      suppliesFigure({
        rhythm: chair,
        trayCount: 0,
        traySubtotal: 0,
        currency: "AUD",
        chairHours: 3,
        now,
      })
    ).toEqual({
      lead: "Reorder due in",
      value: "4 days",
      caption:
        "Your usual order lasts about 40 chair hours, and you have used 12 hours since your last order. 20 chair hours booked in the next 2 weeks.",
    });
    expect(
      suppliesFigure({
        rhythm: { ...chair, coverFrom: "learned", usedHours: null },
        trayCount: 0,
        traySubtotal: 0,
        currency: "AUD",
        nameSupplier: true,
        now,
      }).caption
    ).toBe(
      "Your orders from Northside Supply last about 40 chair hours. 20 chair hours booked in the next 2 weeks."
    );
  });
});

describe("the usual order", () => {
  const item = (over: Partial<UsualItem> = {}): UsualItem => ({
    variantId: 11,
    productId: 1,
    title: "Dynamic Black",
    variantTitle: "240 ml",
    priceCents: 3800,
    quantity: 4,
    available: true,
    stockExact: true,
    inventoryCount: 10,
    ...over,
  });
  it("reorders the available lines, brought down to an exact count, and counts what is left out", () => {
    const r = usualReorder([
      item(),
      item({ variantId: 12, quantity: 5, inventoryCount: 2 }),
      item({ variantId: 13, available: false, inventoryCount: 0 }),
      item({
        variantId: 14,
        quantity: 30,
        stockExact: false,
        inventoryCount: 1,
      }),
    ]);
    expect(r.lines.map(l => [l.variantId, l.quantity])).toEqual([
      [11, 4],
      [12, 2],
      [14, 30],
    ]);
    expect(r).toMatchObject({
      count: 36,
      subtotalCents: 36 * 3800,
      left: 1,
      fewer: 1,
    });
    expect(usualReorder([]).lines).toEqual([]);
  });
  it("knows when the tray already is the usual order", () => {
    const usual = [
      { variantId: 11, quantity: 4 },
      { variantId: 12, quantity: 1 },
    ];
    expect(
      trayIsUsual(usual, [
        { variantId: 12, quantity: 1 },
        { variantId: 11, quantity: 4 },
        { variantId: 13, quantity: 0 },
      ])
    ).toBe(true);
    expect(trayIsUsual(usual, [{ variantId: 11, quantity: 4 }])).toBe(false);
    expect(
      trayIsUsual(usual, [
        { variantId: 11, quantity: 3 },
        { variantId: 12, quantity: 1 },
      ])
    ).toBe(false);
    expect(trayIsUsual([], [])).toBe(false);
  });
  it("offers cover hours to pick from", () => {
    expect(COVER_HOURS).toContain(40);
  });

  const card = (over: Partial<Parameters<typeof UsualCard>[0]> = {}) => {
    const props = {
      supplierName: "Northside Supply",
      currency: "AUD",
      items: [
        item(),
        item({
          variantId: 12,
          title: "Round Liner",
          variantTitle: "Default Title",
          quantity: 2,
          available: false,
          inventoryCount: 0,
        }),
      ],
      coverHours: null,
      rhythm: null,
      now,
      onCoverHours: vi.fn(),
      onReorder: vi.fn(async () => ({ ok: true as const })),
      afterReorder: vi.fn(),
      ...over,
    };
    render(createElement(UsualCard, props));
    return props;
  };

  it("shows the usual lines, says which are sold out, and reorders through checkout", async () => {
    const props = card();
    expect(screen.getByRole("heading", { name: "Your usual" })).toBeTruthy();
    expect(screen.getByText("4 × Dynamic Black")).toBeTruthy();
    expect(screen.getByText("Sold out, left out of a reorder")).toBeTruthy();
    const slide = screen.getByRole("button", {
      name: /Slide to reorder your usual, A\$152\.00/,
    });
    expect(
      screen.getByText(/1 line sold out is left out\./).textContent
    ).toContain("nothing is paid until you confirm there");
    await act(async () => {
      fireEvent.keyDown(slide, { key: "Enter" });
    });
    expect(props.onReorder).toHaveBeenCalledTimes(1);
  });

  it("will not reorder when nothing in it is in stock", () => {
    const props = card({ items: [item({ available: false })] });
    const slide = screen.getByRole("button", {
      name: /Nothing in your usual is in stock/,
    });
    fireEvent.keyDown(slide, { key: "Enter" });
    expect(props.onReorder).not.toHaveBeenCalled();
    expect(
      screen.getByText("Northside Supply has none of these in stock right now.")
    ).toBeTruthy();
  });

  it("sets how many chair hours it lasts, and shows when it is due", () => {
    const props = card({
      coverHours: 40,
      rhythm: {
        supplierId: 1,
        supplierName: "Northside Supply",
        intervalDays: 15,
        dueAt: new Date(now + 4 * DAY).toISOString(),
        due: false,
        sampleOrders: 1,
        basis: "chair_hours",
        coverHours: 40,
        bookedHours14: 20,
      },
    });
    expect(
      screen.getByText(
        "Reorder due in 4 days · 20 chair hours booked in the next 2 weeks"
      )
    ).toBeTruthy();
    const group = screen.getByRole("group", {
      name: "How many chair hours your usual order lasts",
    });
    expect(group).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^60 h/ }));
    expect(props.onCoverHours).toHaveBeenCalledWith(60);
    fireEvent.click(screen.getByRole("button", { name: /Not sure/ }));
    expect(props.onCoverHours).toHaveBeenLastCalledWith(null);
  });

  it("does not save the hours again while a save is out", () => {
    const props = card({ saving: true });
    fireEvent.click(screen.getByRole("button", { name: /^20 h/ }));
    expect(props.onCoverHours).not.toHaveBeenCalled();
  });
});

describe("Make this my usual, on the tray", () => {
  const line: TrayLine = {
    productId: 1,
    variantId: 11,
    title: "Dynamic Black",
    option: "240 ml",
    priceCents: 3800,
    stock: 10,
    exact: true,
    stockText: "10 left",
    quantity: 2,
    imageUrl: null,
  };
  const tray = (over: Record<string, unknown> = {}) => {
    const props = {
      supplierName: "Northside Supply",
      currency: "AUD",
      caption: "At today’s prices",
      lines: [line],
      rates: [],
      hasZones: false,
      shipsToCountry: true,
      artistCountry: "AU",
      ratesLoading: false,
      ratesError: false,
      onRetryRates: vi.fn(),
      artistCurrency: "AUD",
      shipping: null,
      onShipping: vi.fn(),
      onQuantity: vi.fn(),
      onOpen: vi.fn(),
      onCheckout: vi.fn(async () => ({ ok: true as const })),
      afterCheckout: vi.fn(),
      onMakeUsual: vi.fn(),
      ...over,
    };
    render(createElement(TrayCard, props));
    return props;
  };
  it("saves the tray as the usual order", () => {
    const props = tray();
    fireEvent.click(screen.getByRole("button", { name: "Make this my usual" }));
    expect(props.onMakeUsual).toHaveBeenCalledTimes(1);
  });
  it("says so when the tray already is the usual", () => {
    tray({ isUsual: true });
    expect(screen.getByText("This tray is your usual order.")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Make this my usual" })
    ).toBeNull();
  });
  it("is disabled while the usual order is saving", () => {
    tray({ savingUsual: true });
    expect(
      (
        screen.getByRole("button", {
          name: "Saving your usual",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
  });
  it("is not offered with nothing in the tray", () => {
    tray({ lines: [{ ...line, quantity: 0 }] });
    expect(
      screen.queryByRole("button", { name: "Make this my usual" })
    ).toBeNull();
  });
});
