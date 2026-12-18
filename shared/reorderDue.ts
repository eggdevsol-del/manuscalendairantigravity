/**
 * When supplies are due again. Suggestions only: nothing here orders or charges anything.
 *
 * Two ways to tell:
 * - chair hours: a usual order covers so many hours in the chair. The sittings since the last order
 *   (done and booked) are walked until those hours are used up (reorderDue, the Flow prototype's
 *   R.reorderDue). The hours come from the artist's usual order, or are learned from the hours booked
 *   between paid orders once there are two or more.
 * - interval: the median gap between paid orders, as before, when the hours are not known.
 *
 * Pure, with no server or browser imports, so the server and practice give the same answer.
 */

const DAY = 86400000;
/** The chair hours a day is assumed to use when nothing is booked to go by (the prototype's figure). */
export const DEFAULT_HOURS_PER_DAY = 3;
/** The look-ahead for "X chair hours booked in the next 2 weeks". */
export const BOOKED_AHEAD_DAYS = 14;

type Instant = number | string | Date;
const at = (value: Instant) =>
  typeof value === "number" ? value : new Date(value).getTime();
const startOfDay = (value: number) => {
  const d = new Date(value);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
/** Whole calendar days from b to a, in local time (the prototype's R.dayDiff). */
export const dayDiff = (a: number, b: number) =>
  Math.round((startOfDay(a) - startOfDay(b)) / DAY);

export type ReorderSitting = {
  start: Instant;
  minutes: number;
  /** When given, only confirmed and completed sittings count: cancelled, pending and no-shows do not. */
  status?: string | null;
};

export type ReorderDue = {
  /** When the usual order is expected to run out, in ms. */
  dueAt: number;
  /** Days from now to dueAt, never below 0. */
  days: number;
  /** Chair hours used since the last order, up to now. */
  usedHours: number;
  /** Chair hours booked from now through the next two weeks. */
  bookedHours14: number;
};

const COUNTED = new Set(["confirmed", "completed"]);
const counts = (s: ReorderSitting) =>
  (s.status == null || COUNTED.has(s.status)) &&
  Number.isFinite(at(s.start)) &&
  Number.isFinite(s.minutes) &&
  s.minutes > 0;

/**
 * The reorder-due estimate (prototype/tattoi-flow/js/core/rules.js R.reorderDue). The usual order covers
 * `coverHours` of chair time: the sittings since the last order are walked in time order until that is
 * used up, and the sitting that uses it up is when the order is due. When the booked sittings run out
 * first, the rest is extrapolated at the pace booked so far (or DEFAULT_HOURS_PER_DAY with nothing booked).
 */
export function reorderDue(o: {
  lastOrderAt: Instant;
  coverHours: number;
  sittings: ReorderSitting[];
  now: Instant;
}): ReorderDue {
  const lastOrderAt = at(o.lastOrderAt);
  const now = at(o.now);
  const list = o.sittings
    .filter(s => counts(s) && at(s.start) >= lastOrderAt)
    .map(s => ({ start: at(s.start), minutes: s.minutes }))
    .sort((a, b) => a.start - b.start);
  let used = 0;
  let total = 0;
  let b14 = 0;
  let dueAt: number | null = null;
  for (const s of list) {
    const h = s.minutes / 60;
    if (s.start < now) used += h;
    if (s.start >= now && s.start < now + BOOKED_AHEAD_DAYS * DAY) b14 += h;
    total += h;
    if (dueAt == null && total >= o.coverHours) dueAt = s.start;
  }
  if (dueAt == null) {
    const last = list.length ? list[list.length - 1].start : null;
    const perDay =
      total > 0 && last != null
        ? total / Math.max(1, (last - lastOrderAt) / DAY)
        : DEFAULT_HOURS_PER_DAY;
    dueAt = (last ?? now) + ((o.coverHours - total) / perDay) * DAY;
  }
  return {
    dueAt,
    days: Math.max(0, dayDiff(dueAt, now)),
    usedHours: used,
    bookedHours14: b14,
  };
}

/** Chair hours booked from `from` through the next two weeks (confirmed and completed sittings only). */
export function bookedHoursAhead(sittings: ReorderSitting[], from: Instant) {
  const start = at(from);
  return sittings
    .filter(
      s =>
        counts(s) &&
        at(s.start) >= start &&
        at(s.start) < start + BOOKED_AHEAD_DAYS * DAY
    )
    .reduce((n, s) => n + s.minutes / 60, 0);
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

/**
 * The chair hours one order lasted: the median of the hours booked between consecutive orders, in whole
 * hours. Null with fewer than two orders, or when the calendar shows under an hour between them (the
 * artist books elsewhere), so the interval estimate stays.
 */
export function learnCoverHours(
  orderTimes: Instant[],
  sittings: ReorderSitting[]
): number | null {
  const times = orderTimes
    .map(at)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (times.length < 2) return null;
  const counted = sittings.filter(counts);
  const spans = times
    .slice(1)
    .map((to, i) =>
      counted
        .filter(s => at(s.start) >= times[i] && at(s.start) < to)
        .reduce((n, s) => n + s.minutes / 60, 0)
    );
  const hours = Math.round(median(spans));
  return hours >= 1 ? hours : null;
}

/* ---------------------------------------------------------------- recommendations */
export type RecommendationOrder = {
  id: number;
  supplierId: number;
  status: string | null;
  createdAt: Date | string;
  supplier?: { name: string } | null;
  items: {
    supplierProductId: number;
    variantId: number | null;
    productTitle: string;
    variantTitle: string | null;
    quantity: number;
  }[];
};

export type RecommendationExtras = {
  /** Chair hours the artist's usual order with each supplier covers, by supplier id. */
  coverHoursBySupplier?: Record<number, number | null | undefined>;
  /** The artist's sittings around the orders and ahead, with their length in minutes. */
  sittings?: ReorderSitting[];
};

export type ReorderBasis = "interval" | "chair_hours";

export type ReorderRecommendation<O extends RecommendationOrder> = {
  supplierId: number;
  supplierName: string;
  orderId: number;
  /** Days from the last order to dueAt: the median gap, or the cycle the chair hours give. */
  intervalDays: number;
  dueAt: string;
  due: boolean;
  /** Paid visits to this supplier (same-day orders count once), up to the last seven. */
  sampleOrders: number;
  items: O["items"];
  /** 'chair_hours' when the due date comes from the hours a usual order covers, else 'interval'. */
  basis: ReorderBasis;
  /** The chair hours the order covers: the usual order's, or learned. Null on the interval basis. */
  coverHours: number | null;
  /** Where coverHours came from. */
  coverFrom: "usual" | "learned" | null;
  /** Chair hours used since the last order. Null on the interval basis. */
  usedHours: number | null;
  /** Chair hours booked in the next two weeks. Null when sittings were not given. */
  bookedHours14: number | null;
};

/**
 * Repeat-purchase suggestions per supplier, never automatic orders or an inventory prediction.
 * Only paid orders teach; a recent unfinished checkout holds the suggestion back. With cover hours
 * (the usual order's, or learned from two or more paid orders) the due date walks the chair hours
 * booked; otherwise it is the median gap between paid orders, which needs two or more. One paid order
 * and no cover hours gives no suggestion.
 */
export function supplierRecommendations<O extends RecommendationOrder>(
  orders: O[],
  now: Date = new Date(),
  extras: RecommendationExtras = {}
): ReorderRecommendation<O>[] {
  const groups = new Map<number, O[]>();
  for (const order of orders) {
    // Only paid orders teach the cadence; 'abandoned' checkouts charged nothing.
    if (
      order.status !== "paid" ||
      !order.items.length ||
      !Number.isFinite(+new Date(order.createdAt)) ||
      +new Date(order.createdAt) > +now
    )
      continue;
    groups.set(order.supplierId, [
      ...(groups.get(order.supplierId) || []),
      order,
    ]);
  }
  const sittings = extras.sittings;
  return [...groups]
    .flatMap(([supplierId, history]): ReorderRecommendation<O>[] => {
      history.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
      // Same-day purchases are one visit, not a zero-day replenishment cycle.
      const visits = history
        .filter(
          (order, i) =>
            i === 0 ||
            new Date(order.createdAt).toISOString().slice(0, 10) !==
              new Date(history[i - 1].createdAt).toISOString().slice(0, 10)
        )
        .slice(0, 7);
      const latest = visits[0];
      const lastAt = +new Date(latest.createdAt);
      // Suppress recent unfinished checkouts; abandoned carts must not stop future reminders.
      const pending = orders.some(
        o =>
          o.supplierId === supplierId &&
          o.status === "pending" &&
          +new Date(o.createdAt) >= Math.max(lastAt, +now - DAY)
      );
      if (pending) return [];

      const usual = extras.coverHoursBySupplier?.[supplierId];
      const fromUsual =
        typeof usual === "number" && Number.isFinite(usual) && usual > 0
          ? usual
          : null;
      const learned =
        fromUsual == null && sittings
          ? learnCoverHours(
              visits.map(v => v.createdAt),
              sittings
            )
          : null;
      const coverHours = fromUsual ?? learned;
      const base = {
        supplierId,
        supplierName: latest.supplier?.name || "Supplier",
        orderId: latest.id,
        sampleOrders: visits.length,
        items: latest.items,
      };

      if (coverHours != null) {
        const estimate = reorderDue({
          lastOrderAt: lastAt,
          coverHours,
          sittings: sittings ?? [],
          now: +now,
        });
        return [
          {
            ...base,
            intervalDays: Math.max(
              1,
              Math.round((estimate.dueAt - lastAt) / DAY)
            ),
            dueAt: new Date(estimate.dueAt).toISOString(),
            due: estimate.dueAt <= +now,
            basis: "chair_hours",
            coverHours,
            coverFrom: fromUsual != null ? "usual" : "learned",
            usedHours: estimate.usedHours,
            bookedHours14: estimate.bookedHours14,
          },
        ];
      }

      if (visits.length < 2) return [];
      const intervals = visits
        .slice(1)
        .map((order, i) =>
          Math.max(
            1,
            Math.round(
              (+new Date(visits[i].createdAt) - +new Date(order.createdAt)) /
                DAY
            )
          )
        );
      const intervalDays = Math.round(median(intervals));
      const dueAt = new Date(lastAt + intervalDays * DAY);
      return [
        {
          ...base,
          intervalDays,
          dueAt: dueAt.toISOString(),
          due: +dueAt <= +now,
          basis: "interval",
          coverHours: null,
          coverFrom: null,
          usedHours: null,
          bookedHours14: sittings ? bookedHoursAhead(sittings, +now) : null,
        },
      ];
    })
    .sort((a, b) => +new Date(a.dueAt) - +new Date(b.dueAt));
}

/**
 * The earliest paid order the recommendations read (the oldest of each supplier's last seven), so the
 * sittings loaded for them start there. Null when there are no paid orders.
 */
export function oldestRelevantOrderAt(
  orders: RecommendationOrder[],
  now: Date = new Date()
): Date | null {
  const bySupplier = new Map<number, number[]>();
  for (const o of orders) {
    const t = +new Date(o.createdAt);
    if (o.status !== "paid" || !Number.isFinite(t) || t > +now) continue;
    bySupplier.set(o.supplierId, [...(bySupplier.get(o.supplierId) || []), t]);
  }
  let oldest: number | null = null;
  for (const times of bySupplier.values()) {
    // one visit per day, as supplierRecommendations counts them
    const kept = times
      .sort((a, b) => b - a)
      .filter(
        (t, i, all) =>
          i === 0 ||
          new Date(t).toISOString().slice(0, 10) !==
            new Date(all[i - 1]).toISOString().slice(0, 10)
      )
      .slice(0, 7);
    const last = kept[kept.length - 1];
    if (oldest == null || last < oldest) oldest = last;
  }
  return oldest == null ? null : new Date(oldest);
}
