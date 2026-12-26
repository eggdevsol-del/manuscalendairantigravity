/* Supplies in Flow, the pure part: the tray as lines priced from today's catalogue, its costs worked out
   by the same rules the server charges with, the figure at the head of the screen and where an order is.
   No React and no API here, so every rule is tested on its own. */
import {
  MIN_PLATFORM_FEE_CENTS,
  PAYMENT_TIERS,
  calculateTransactionFees,
} from "@shared/fees";
import { withinSupplierEmailWindow } from "@shared/supplierOrderSend";
import { money } from "@/features/workspace/bookingPresentation";
import { formatAud } from "../money";
import {
  freeDelivery,
  matchOrderItem,
  type StoreProduct,
  type StoreVariant,
} from "../../design/supplyStore";

const DAY = 86400000;
const ms = (v: string | Date) => new Date(v).getTime();
export const plural = (n: number, word: string, many = `${word}s`) =>
  `${n} ${n === 1 ? word : many}`;
/** Shopify names the only option of a product "Default Title"; it is not worth showing. */
export const optionLabel = (name?: string | null) =>
  !name || name === "Default Title" ? "" : name;

/** Money in a supplier's or artist's currency: A$ words for Australian dollars, the app's formatter otherwise. */
export function supplyMoney(cents: number, currency = "AUD") {
  return currency.toUpperCase() === "AUD"
    ? formatAud(cents)
    : `${money(cents, currency.toUpperCase())} ${currency.toUpperCase()}`;
}

/* ---------------------------------------------------------------- stock */
/**
 * An option as the supplies screens use it. `exact` is the server's stockExact: the catalogue import gave
 * a real count. Without it the stored count says only whether the option is available (1) or not (0), so
 * it never limits how many can be ordered.
 */
export type SupplyVariant = StoreVariant & { exact?: boolean };
export type SupplyProduct = Omit<StoreProduct, "variants"> & {
  variants: SupplyVariant[];
};

/** The most one order line may ask for: the same cap checkout applies (server/domain/supplierCheckout.ts). */
export const LINE_CAP = 10000;

/** How many of an option one order can take: its count when exact, the line cap when only available. */
export const stockCap = (v: { stock: number; exact?: boolean }) =>
  v.stock <= 0 ? 0 : v.exact ? v.stock : LINE_CAP;

/** "In stock", "3 left" or "Sold out", in the supplier's own terms. */
export const stockText = (v: { stock: number; exact?: boolean }) =>
  v.stock <= 0 ? "Sold out" : v.exact ? `${v.stock} left` : "In stock";

/**
 * The most a tray line's bar runs to: the supplier's stock, kept to a length a finger can set one at a
 * time. A larger amount already in the tray widens it, so nothing is cut back by the bar itself; the
 * product sheet, with its plus and minus, goes further.
 */
export const BAR_MAX = 10;
export const SHEET_MAX = 50;
export const barMax = (stock: number, quantity = 0, most = BAR_MAX) =>
  Math.max(0, Math.min(stock, Math.max(most, quantity)));

/* ---------------------------------------------------------------- the tray */
export type TrayLine = {
  productId: number;
  variantId: number;
  title: string;
  option: string;
  priceCents: number;
  /** The most this order can take (stockCap): the count when exact, else the line cap. */
  stock: number;
  /** True when the supplier gave an exact count; false when only whether it is available. */
  exact: boolean;
  /** "In stock" or "N left". */
  stockText: string;
  /** 0 is a line taken out of this order: it stays in view until the page is left. */
  quantity: number;
  imageUrl: string | null;
};

/** The tray in catalogue order. Only ids and quantities are kept; prices and stock are today's. */
export function trayLines(
  products: SupplyProduct[],
  quantities: Record<number, number>
): TrayLine[] {
  return products.flatMap(p =>
    p.variants.flatMap(v =>
      v.id in quantities
        ? [
            {
              productId: p.id,
              variantId: v.id,
              title: p.title,
              option: optionLabel(v.name),
              priceCents: v.priceCents,
              stock: stockCap(v),
              exact: !!v.exact,
              stockText: stockText(v),
              quantity: Math.max(
                0,
                Math.min(quantities[v.id] || 0, stockCap(v))
              ),
              imageUrl: p.imageUrl,
            },
          ]
        : []
    )
  );
}

/**
 * A saved tray checked against today's catalogue: options no longer sold or out of stock leave it, and a
 * quantity above an exact count comes down to it. `changed` says whether anything moved.
 */
export function fitToStock(
  products: SupplyProduct[],
  quantities: Record<number, number>
) {
  const stock = new Map(
    products.flatMap(p => p.variants.map(v => [v.id, stockCap(v)] as const))
  );
  const next: Record<number, number> = {};
  let changed = false;
  for (const [key, qty] of Object.entries(quantities)) {
    const id = Number(key);
    const have = stock.get(id);
    if (have === undefined || (have <= 0 && qty > 0)) {
      changed = true;
      continue;
    }
    if (qty > have) changed = true;
    next[id] = Math.min(qty, have);
  }
  return { next, changed };
}

/** What a tray keeps between visits on this device: lines with something in them, nothing else. */
export const keptQuantities = (quantities: Record<number, number>) =>
  Object.fromEntries(
    Object.entries(quantities).filter(
      ([id, qty]) =>
        Number.isInteger(Number(id)) &&
        Number(id) > 0 &&
        Number.isInteger(qty) &&
        qty > 0
    )
  ) as Record<number, number>;

export const countOf = (lines: { quantity: number }[]) =>
  lines.reduce((n, l) => n + l.quantity, 0);
export const subtotalOf = (lines: { quantity: number; priceCents: number }[]) =>
  lines.reduce((n, l) => n + l.quantity * l.priceCents, 0);

/* ---------------------------------------------------------------- costs */
export type Rate = {
  name: string;
  priceCents: number;
  currency?: string | null;
  minOrderSubtotalCents: number | null;
  maxOrderSubtotalCents: number | null;
};

/** The rates an order of this size can use, as checkout offers them. */
export const eligibleRates = (rates: Rate[], subtotal: number) =>
  rates.filter(
    r =>
      (r.minOrderSubtotalCents === null ||
        subtotal >= r.minOrderSubtotalCents) &&
      (r.maxOrderSubtotalCents === null || subtotal <= r.maxOrderSubtotalCents)
  );

/** The booking fee's words: "Booking fee, 3.4% (min A$5)". */
export function feeLabel(currency = "AUD") {
  const pct = Math.round(PAYMENT_TIERS.free.platformFeeRate * 1000) / 10;
  const min = supplyMoney(MIN_PLATFORM_FEE_CENTS, currency).replace(
    /\.00(?= |$)/,
    ""
  );
  return `Booking fee, ${pct}% (min ${min})`;
}

export type SupplyCosts = {
  subtotalCents: number;
  /** The supplier has delivery zones but none reaches the artist's country: checkout would refuse. */
  notShipping: boolean;
  /** The rate checkout starts on: the one picked, else the cheapest this order qualifies for. */
  rate: Rate | null;
  /** Null when no rate applies here and checkout works shipping out. */
  shippingCents: number | null;
  /** Null when the supplier sells in another currency: the fee is charged on the converted amount. */
  feeCents: number | null;
  /** Null unless every part above is known. */
  totalCents: number | null;
  /** Free-delivery progress, only where the supplier's free rate starts at an order size. */
  free: ReturnType<typeof freeDelivery>;
  /** The artist pays in another currency, converted at checkout. */
  converted: boolean;
};

/**
 * The tray's costs as checkout will charge them (server/routers/supplierOrders.ts): the products at
 * today's prices, the shipping rate checkout starts on, and the platform fee from shared/fees on the
 * products. The fee rate and its minimum are the same on every plan, so the plan does not change it.
 * Prices are only converted when the supplier sells in another currency; then the fee and the total are
 * left to checkout rather than guessed.
 */
export function supplyCosts(input: {
  subtotalCents: number;
  rates: Rate[] | null;
  chosen?: string | null;
  supplierCurrency: string;
  artistCurrency?: string | null;
  /** From getShippingRates: false when the supplier set up no delivery zones, so delivery is free. */
  hasZones?: boolean | null;
  /** From getShippingRates: false when zones exist and none reaches the artist's country. */
  shipsToCountry?: boolean | null;
}): SupplyCosts {
  const { subtotalCents } = input;
  const noZones = input.hasZones === false;
  const notShipping = !noZones && input.shipsToCountry === false;
  const converted =
    !!input.artistCurrency &&
    input.artistCurrency.toUpperCase() !== input.supplierCurrency.toUpperCase();
  const eligible =
    input.rates && !noZones ? eligibleRates(input.rates, subtotalCents) : [];
  const rate =
    eligible.find(r => r.name === input.chosen) ??
    [...eligible].sort((a, b) => a.priceCents - b.priceCents)[0] ??
    null;
  // No zones: checkout charges nothing for delivery, whatever rate is named.
  const shippingCents = !subtotalCents
    ? 0
    : noZones
      ? 0
      : notShipping
        ? null
        : rate
          ? rate.priceCents
          : null;
  const feeCents = !subtotalCents
    ? 0
    : converted
      ? null
      : calculateTransactionFees(subtotalCents, "free").platformFeeCents;
  // progress only where free delivery has a threshold; free without one is just the Shipping line
  const reach =
    input.rates && !noZones && !notShipping
      ? freeDelivery(input.rates, subtotalCents)
      : null;
  const free = reach && reach.min > 0 ? reach : null;
  return {
    subtotalCents,
    notShipping,
    rate,
    shippingCents,
    feeCents,
    totalCents:
      shippingCents === null || feeCents === null
        ? null
        : subtotalCents + shippingCents + feeCents,
    free,
    converted,
  };
}

/** The free-delivery line: how far to go, or that this order has it. */
export function deliveryText(
  free: { min: number; short: number } | null,
  subtotal: number,
  currency: string
) {
  if (!free) return "";
  const short = (c: number) =>
    supplyMoney(c, currency).replace(/\.00(?= |$)/, "");
  if (!subtotal) return `Free delivery over ${short(free.min)}`;
  return free.short > 0
    ? `${short(free.short)} more for free delivery`
    : "Free delivery on this order";
}

/* ---------------------------------------------------------------- dates */
export const dayText = (v: string | Date, now = Date.now()) => {
  const d = new Date(v);
  const days = Math.round(
    (new Date(now).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) /
      DAY
  );
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d
    .toLocaleDateString("en-AU", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year:
        d.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
    })
    .replace(",", "");
};
export const dateText = (v: string | Date) =>
  new Date(v).toLocaleDateString("en-AU", { day: "numeric", month: "long" });

/* ---------------------------------------------------------------- orders */
export type FulfilmentStatus = "with_supplier" | "shipped" | "delivered";

export type SupplyOrder = {
  id: number;
  supplierId: number;
  status: string | null;
  createdAt: string | Date;
  subtotalCents: number;
  shippingCents: number;
  platformFeeCents: number;
  totalCents: number;
  currency: string;
  shopifyDraftOrderId?: string | null;
  shopifyDraftOrderName?: string | null;
  /** Where a paid order is after the hand-off; null when Tattoi did not hand it off. */
  fulfilmentStatus?: FulfilmentStatus | string | null;
  /** When the supplier was emailed the order. */
  supplierNotifiedAt?: string | Date | null;
  /**
   * For a paid order the supplier has not been told about: "waiting" while Tattoi's email to them is
   * queued, "off" while Tattoi cannot send email.
   */
  supplierEmail?: "waiting" | "off" | null;
  trackingNumber?: string | null;
  trackingUrl?: string | null;
  trackingCompany?: string | null;
  shippedAt?: string | Date | null;
  /** Only ever the supplier's own estimate; nothing is shown when it is missing. */
  estimatedDeliveryAt?: string | Date | null;
  deliveredAt?: string | Date | null;
  supplier?: {
    name: string;
    isActive?: number | null;
    merchantId?: number | null;
    contactEmail?: string | null;
  } | null;
  items: {
    id?: number;
    supplierProductId: number;
    variantId: number | null;
    productTitle: string;
    variantTitle: string | null;
    quantity: number;
    priceCents: number;
  }[];
};

export const ORDER_STEPS = [
  "Ordered",
  "Paid",
  "With supplier",
  "Shipped",
  "Delivered",
] as const;

/**
 * How long a pending checkout is treated as possibly paid, waiting on Stripe's confirmation. Applies only
 * to 'pending': the server closes an unpaid checkout after an hour and marks it 'abandoned', so an older
 * pending order is one whose close has not been heard yet, not one being paid.
 */
export const CHECKOUT_WAIT_MS = 60 * 60 * 1000;

export type OrderState = {
  label: string;
  tone: "paid" | "attention" | undefined;
  /** The step reached in `steps`, or null when there are no steps to show. */
  step: number | null;
  steps: readonly string[] | null;
  detail: string;
};

const validDate = (v: string | Date | null | undefined) =>
  v && Number.isFinite(ms(v)) ? new Date(v) : null;

/**
 * Where a paid order is after the hand-off, from what the server records: the stored state, else with
 * the supplier once their store has the draft or they were emailed, else null.
 */
export function fulfilmentOf(order: SupplyOrder): FulfilmentStatus | null {
  if (
    order.fulfilmentStatus === "delivered" ||
    order.fulfilmentStatus === "shipped" ||
    order.fulfilmentStatus === "with_supplier"
  )
    return order.fulfilmentStatus;
  // orders handed off before the state was stored: a store's draft, or the email sent
  return (order.supplier?.merchantId && order.shopifyDraftOrderId) ||
    order.supplierNotifiedAt
    ? "with_supplier"
    : null;
}

/** A tracking link the app may open: a plain web address, never anything else. */
export function trackingHref(order: SupplyOrder) {
  const url = order.trackingUrl;
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

/** The artist can say a paid order arrived until it is delivered. */
export const canMarkArrived = (order: SupplyOrder) =>
  order.status === "paid" && fulfilmentOf(order) !== "delivered";

/**
 * The artist can email a paid order to a supplier that has an email address, until it has been sent or
 * marked arrived, and only while the order is recent (the server's send window,
 * shared/supplierOrderSend.ts): an older one was arranged some other way. Not while that email is
 * already queued, or while Tattoi cannot send email.
 */
export const canEmailOrder = (order: SupplyOrder, now: number = Date.now()) =>
  order.status === "paid" &&
  !order.shopifyDraftOrderId &&
  !order.supplierNotifiedAt &&
  !order.supplierEmail &&
  !!order.supplier?.contactEmail?.trim() &&
  fulfilmentOf(order) === null &&
  withinSupplierEmailWindow(order.createdAt, now);

/**
 * Where an order is, from what the server records: pending, paid, abandoned, failed or refunded, and for
 * a paid order where it is after the hand-off: with the supplier (their store has the draft, or they were
 * emailed), shipped (read from their store, with tracking) or delivered (read from their store, or the
 * artist said it arrived). Every checkout starts as a pending order; one left unpaid closes as abandoned,
 * so pending only says checkout was started. An arrival date is shown only when the supplier gave one.
 */
export function orderState(order: SupplyOrder): OrderState {
  const supplier = order.supplier?.name || "the supplier";
  switch (order.status) {
    case "pending":
      return {
        label: "Checkout not finished",
        tone: undefined,
        step: null,
        steps: null,
        detail:
          "If you paid, this changes to Paid within a few minutes. If you closed checkout, nothing was charged.",
      };
    case "paid": {
      const stage = fulfilmentOf(order);
      if (stage === "delivered") {
        const on = validDate(order.deliveredAt);
        return {
          label: "Delivered",
          tone: "paid",
          step: ORDER_STEPS.length,
          steps: ORDER_STEPS,
          detail: on ? `Arrived ${dateText(on)}.` : "This order has arrived.",
        };
      }
      if (stage === "shipped") {
        const arrives = validDate(order.estimatedDeliveryAt);
        const by = order.trackingCompany
          ? ` with ${order.trackingCompany}`
          : "";
        const tracking = order.trackingNumber
          ? ` Tracking number ${order.trackingNumber}.`
          : "";
        return {
          label: arrives ? `Shipped · arrives ${dateText(arrives)}` : "Shipped",
          tone: "paid",
          step: 4,
          steps: ORDER_STEPS,
          detail: `${supplier} sent this order${by}.${tracking}${arrives ? ` They expect it to arrive ${dateText(arrives)}.` : ""}`,
        };
      }
      if (stage === "with_supplier")
        return {
          label: "With supplier",
          tone: "paid",
          step: 3,
          steps: ORDER_STEPS,
          detail: order.shopifyDraftOrderId
            ? `${supplier} has the order${order.shopifyDraftOrderName ? ` as ${order.shopifyDraftOrderName}` : ""}. Tracking shows here once their store marks it shipped.`
            : `${supplier} was emailed this order. Tap Arrived when it reaches you.`,
        };
      return order.supplierEmail === "waiting"
        ? {
            label: "Paid",
            tone: "paid",
            step: 2,
            steps: ORDER_STEPS,
            detail: `Payment is recorded and we are emailing ${supplier} this order. If it does not change to With supplier today, contact them yourself.`,
          }
        : {
            label: "Paid",
            tone: "paid",
            step: 2,
            steps: ORDER_STEPS,
            detail: `Payment is recorded. Tell ${supplier} yourself: Tattoi has not sent them this order.`,
          };
    }
    case "abandoned":
      return {
        label: "Checkout closed · Nothing was charged",
        tone: undefined,
        step: null,
        steps: null,
        detail:
          "Checkout closed before payment, so this order was not placed and nothing was charged.",
      };
    case "failed":
      return {
        label: "Payment failed",
        tone: "attention",
        step: null,
        steps: null,
        detail: "Nothing was charged for this order.",
      };
    case "refunded":
      return {
        label: "Refunded",
        tone: undefined,
        step: null,
        steps: null,
        detail: "This order was refunded.",
      };
    default:
      return {
        label: order.status
          ? order.status.charAt(0).toUpperCase() + order.status.slice(1)
          : "Unknown",
        tone: undefined,
        step: null,
        steps: null,
        detail: "",
      };
  }
}

/** A pending order young enough that its payment may still be on its way from Stripe. */
export const awaitingPayment = (order: SupplyOrder, now = Date.now()) =>
  order.status === "pending" && now - ms(order.createdAt) < CHECKOUT_WAIT_MS;

/**
 * An order's items matched to today's catalogue, at the quantity ordered. Only an exact count limits it;
 * an option that is just available takes the whole quantity again.
 */
export function orderAgainLines(order: SupplyOrder, products: SupplyProduct[]) {
  return order.items.flatMap(item => {
    const variant = matchOrderItem(products as StoreProduct[], item)
      ?.variant as SupplyVariant | undefined;
    const cap = variant ? stockCap(variant) : 0;
    return variant && cap > 0
      ? [
          {
            variantId: variant.id,
            quantity: Math.min(item.quantity, cap),
            stock: cap,
          },
        ]
      : [];
  });
}

/** Raise each option to at least the order's quantity, never past what it can take (`stock`, from stockCap). */
export function addAtLeast(
  quantities: Record<number, number>,
  lines: { variantId: number; quantity: number; stock: number }[]
) {
  const next = { ...quantities };
  for (const line of lines)
    next[line.variantId] = Math.min(
      Math.max(next[line.variantId] || 0, line.quantity),
      line.stock
    );
  return next;
}

/**
 * The newest order worth a status card: one paid in the last fortnight, or a checkout started in the
 * last hour that may still be confirming. `supplierId` null looks across every supplier; `skip` names
 * checkouts closed here before paying, left out while they are still pending.
 */
export function orderInFlight(
  orders: SupplyOrder[],
  supplierId: number | null,
  now = Date.now(),
  skip: readonly number[] = []
) {
  const newest = orders
    .filter(
      o =>
        (supplierId === null || o.supplierId === supplierId) &&
        // a closed checkout, or an older pending one, was left, not in flight
        o.status !== "abandoned" &&
        (o.status !== "pending" ||
          (awaitingPayment(o, now) && !skip.includes(o.id)))
    )
    .sort((a, b) => ms(b.createdAt) - ms(a.createdAt))[0];
  return newest &&
    (newest.status === "pending" || newest.status === "paid") &&
    now - ms(newest.createdAt) < 14 * DAY
    ? newest
    : null;
}

/* ---------------------------------------------------------------- the figure */
export type Rhythm = {
  supplierId: number;
  supplierName: string;
  intervalDays: number;
  dueAt: string | Date;
  due: boolean;
  sampleOrders: number;
  /** 'chair_hours' when the date comes from the hours a usual order covers; 'interval' (or missing) from the gaps between paid orders. */
  basis?: "interval" | "chair_hours" | null;
  /** Chair hours booked in the next two weeks, as the server read the calendar. Null or missing when unknown. */
  bookedHours14?: number | null;
  /** The chair hours the order covers (the usual order's, or learned), on the chair-hours basis. */
  coverHours?: number | null;
  coverFrom?: "usual" | "learned" | null;
  /** Chair hours used since the last order, on the chair-hours basis. */
  usedHours?: number | null;
};

/** A rhythm worth showing: the chair hours give a date from one order; the gaps between orders need two. */
export const usableRhythm = (r: Rhythm | null | undefined) =>
  r && (r.basis === "chair_hours" || r.sampleOrders >= 2) ? r : null;

/** Whole days until a rhythm's due date, never below 0. */
export const dueInDays = (r: Rhythm, now = Date.now()) =>
  r.due ? 0 : Math.max(0, Math.ceil((ms(r.dueAt) - now) / DAY));

/** "12 chair hours booked in the next 2 weeks" */
export const bookedText = (hours: number) =>
  `${plural(Math.round(hours), "chair hour")} booked in the next 2 weeks`;

/**
 * The one line for a supplier's rhythm: "Reorder due in 4 days · 12 chair hours booked in the next 2
 * weeks", "Reorder due now · ...", or null when there is no usable rhythm. The hours are left out when
 * the server could not read them.
 */
export function rhythmLine(r: Rhythm | null | undefined, now = Date.now()) {
  const rhythm = usableRhythm(r);
  if (!rhythm) return null;
  const days = dueInDays(rhythm, now);
  const due =
    days <= 0 ? "Reorder due now" : `Reorder due in ${plural(days, "day")}`;
  return rhythm.bookedHours14 != null
    ? `${due} · ${bookedText(rhythm.bookedHours14)}`
    : due;
}

/* ---------------------------------------------------------------- the usual order */
/** A line of the artist's usual order as supplierOrders.getUsualOrder returns it, priced today. */
export type UsualItem = {
  variantId: number;
  productId: number;
  title: string;
  variantTitle: string | null;
  priceCents: number;
  quantity: number;
  /** False when the option is sold out or the supplier stopped selling: left out of a reorder. */
  available: boolean;
  /** The count is exact: a reorder never asks for more than it. Otherwise it only says available. */
  stockExact: boolean;
  inventoryCount?: number | null;
};

/** The choices for how many chair hours a usual order lasts; 0 is "not sure", saved as none. */
export const COVER_HOURS = [10, 20, 30, 40, 60, 80] as const;

/**
 * What a one-slide reorder sends to checkout: the available lines at their usual quantity, brought down
 * to an exact count where the supplier gives one. Sold-out lines are left out and counted in `left`.
 */
export function usualReorder(items: UsualItem[]) {
  const lines = items.flatMap(item => {
    if (!item.available) return [];
    const cap =
      item.stockExact && item.inventoryCount != null
        ? Math.min(item.inventoryCount, LINE_CAP)
        : LINE_CAP;
    const quantity = Math.min(item.quantity, cap);
    return quantity > 0
      ? [
          {
            productId: item.productId,
            variantId: item.variantId,
            quantity,
            priceCents: item.priceCents,
          },
        ]
      : [];
  });
  return {
    lines,
    count: countOf(lines),
    subtotalCents: subtotalOf(lines),
    /** Lines left out: sold out, or no longer sold. */
    left: items.length - lines.length,
    /** Lines brought down to the supplier's exact count. */
    fewer: lines.filter(
      l =>
        l.quantity <
        (items.find(i => i.variantId === l.variantId)?.quantity ?? 0)
    ).length,
  };
}

/** Whether the tray holds exactly the usual order (same options, same quantities). */
export function trayIsUsual(
  usual: { variantId: number; quantity: number }[],
  tray: { variantId: number; quantity: number }[]
) {
  const inTray = tray.filter(l => l.quantity > 0);
  return (
    usual.length > 0 &&
    usual.length === inTray.length &&
    usual.every(
      u =>
        inTray.find(l => l.variantId === u.variantId)?.quantity === u.quantity
    )
  );
}

export type SupplyFigure = { lead: string; value: string; caption: string };

/**
 * The one big figure, from only what the server knows: when a reorder is due (from the chair hours the
 * usual order covers, or the gaps between two or more paid orders), else what is in the tray, else the
 * last order, else an empty tray.
 */
export function suppliesFigure(input: {
  rhythm?: Rhythm | null;
  trayCount: number;
  traySubtotal: number;
  currency: string | null;
  lastOrder?: SupplyOrder | null;
  chairHours?: number | null;
  /** Say which supplier the rhythm is with: on the directory, where there may be several. */
  nameSupplier?: boolean;
  now?: number;
}): SupplyFigure {
  const now = input.now ?? Date.now();
  const chair =
    input.chairHours != null
      ? ` ${plural(Math.round(input.chairHours), "chair hour")} booked in the next 2 weeks.`
      : "";
  // the gaps between paid orders need two visits; the chair hours a usual order covers need one
  const r = usableRhythm(input.rhythm);
  if (r) {
    const days = dueInDays(r, now);
    const from = input.nameSupplier ? ` from ${r.supplierName}` : "";
    const about =
      r.basis === "chair_hours" && r.coverHours
        ? `Your ${r.coverFrom === "learned" ? "orders" : "usual order"}${from} ${r.coverFrom === "learned" ? "last" : "lasts"} about ${plural(r.coverHours, "chair hour")}${r.usedHours != null ? `, and you have used ${plural(Math.round(r.usedHours), "hour")} since your last order` : ""}.`
        : `You restock${from} about every ${plural(r.intervalDays, "day")}, going by ${plural(r.sampleOrders, "paid order")}.`;
    // the server's count of booked hours when it gives one, else the calendar's here
    const booked =
      r.bookedHours14 != null ? ` ${bookedText(r.bookedHours14)}.` : chair;
    return days <= 0
      ? { lead: "Reorder due", value: "now", caption: about + booked }
      : {
          lead: "Reorder due in",
          value: plural(days, "day"),
          caption: about + booked,
        };
  }
  if (input.trayCount)
    return {
      lead: "In your tray",
      value: plural(input.trayCount, "item"),
      caption: input.currency
        ? `${supplyMoney(input.traySubtotal, input.currency)} at today’s prices, before delivery and fees.`
        : "Across suppliers in different currencies, before delivery and fees.",
    };
  if (input.lastOrder)
    return {
      lead: "Last ordered",
      value: dayText(input.lastOrder.createdAt, now),
      caption: `${plural(countOf(input.lastOrder.items), "item")} from ${input.lastOrder.supplier?.name || "your supplier"}, ${supplyMoney(input.lastOrder.totalCents, input.lastOrder.currency)} paid.${chair}`,
    };
  return {
    lead: "Your tray is",
    value: "empty",
    caption:
      "Pick what you need from a supplier. Nothing is paid until checkout.",
  };
}
