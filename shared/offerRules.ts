import { z } from "zod";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
/** Said wherever offers are switched off on the server, on screen and as its refusal. */
export const OFFERS_OFF = "Offers are not available right now.";
/**
 * An offer runs to the end of its last day, on the artist's calendar: the last second of the day this
 * instant falls on in their zone. Never earlier than the instant itself, so an offer saved with a time
 * partway through a day is only ever made longer.
 */
export function endOfOfferDay(expiresAt: string, timeZone: string): string {
  const day = formatInTimeZone(expiresAt, timeZone, "yyyy-MM-dd");
  const end = +fromZonedTime(`${day}T23:59:59`, timeZone);
  return new Date(Math.max(end, +new Date(expiresAt))).toISOString();
}
export const OFFER_TERMS =
  "Vouchers are non-refundable except where required by applicable law. Promotional discounts have no cash value and cannot be exchanged for cash.";
export const offerRulesSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(500).default(""),
    kind: z.enum(["discount", "voucher"]),
    allowStacking: z.boolean().optional(),
    funding: z.enum(["gift", "sale"]).optional(),
    validityYears: z.number().int().min(3).max(20).nullable().optional(),
    valueType: z.enum(["fixed", "percentage"]),
    value: z.number().finite().positive().max(10000000),
    availableHours: z.number().int().min(1).max(8760).nullable().optional(),
    currency: z.enum(["AUD", "NZD"]),
    eligibility: z.enum(["new", "unpaid"]).default("new"),
    expiresAt: z.string().datetime().nullable(),
    sittingMonths: z
      .array(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/))
      .max(72)
      .optional(),
    sittingFrom: z.string().datetime().nullable(),
    sittingUntil: z.string().datetime().nullable(),
    backgroundImageUrl: z
      .string()
      .url()
      .startsWith("https://")
      .or(z.literal(""))
      .default(""),
  })
  .superRefine((v, c) => {
    if (v.valueType === "fixed" && !Number.isSafeInteger(v.value))
      c.addIssue({ code: "custom", message: "Fixed values must use whole cents." });
    if (v.valueType === "percentage" && Math.abs(v.value * 100 - Math.round(v.value * 100)) > 1e-8)
      c.addIssue({ code: "custom", message: "Percentages support up to two decimal places." });
    if (v.kind === "voucher" && v.availableHours)
      c.addIssue({ code: "custom", message: "Limited availability applies to discounts only." });
    if (v.funding === "sale" && v.kind !== "voucher")
      c.addIssue({
        code: "custom",
        message: "Only gift vouchers can be sold.",
      });
    if (v.valueType === "percentage" && (v.value > 100 || v.kind === "voucher"))
      c.addIssue({
        code: "custom",
        message: "Vouchers use a fixed value; percentages cannot exceed 100.",
      });
    if (v.sittingFrom && v.sittingUntil && v.sittingFrom > v.sittingUntil)
      c.addIssue({
        code: "custom",
        message: "The sitting end must follow its start.",
      });
  });
export type OfferRules = z.infer<typeof offerRulesSchema>;
export const audienceSchema = z.object({
  clientIds: z.array(z.string().min(1).max(64)).max(1000).optional(),
  birthdayMonth: z.number().int().min(1).max(12).optional(),
  city: z.string().trim().min(1).max(255).optional(),
  clientId: z.string().min(1).max(64).optional(),
  minSpendCents: z.number().int().nonnegative().default(0),
  minBookings: z.number().int().nonnegative().default(0),
  inactiveDays: z.number().int().nonnegative().max(3650).default(0),
  /**
   * true: only clients with a confirmed or pending sitting still to come; false: only clients with
   * none ("people with nothing booked"). Left out: both.
   */
  hasUpcoming: z.boolean().optional(),
});
export type OfferAudience = z.infer<typeof audienceSchema>;
export function offerEligibility(
  r: OfferRules,
  published: string,
  created: string,
  starts: string[],
  now = Date.now(),
  timeZone = "UTC"
) {
  if (
    ![published, created, ...starts].every(d => Number.isFinite(+new Date(d)))
  )
    return "Booking dates could not be verified.";
  if (r.expiresAt && +new Date(r.expiresAt) <= now)
    return "This offer has expired.";
  if (r.eligibility === "new" && +new Date(created) < +new Date(published))
    return "Available for new bookings made after this offer was issued.";
  if (
    r.sittingMonths?.length &&
    starts.some(s => {
      const parts = new Intl.DateTimeFormat("en", {
        timeZone,
        year: "numeric",
        month: "2-digit",
      }).formatToParts(new Date(s));
      return !r.sittingMonths!.includes(
        `${parts.find(p => p.type === "year")!.value}-${parts.find(p => p.type === "month")!.value}`
      );
    })
  )
    return "These sittings fall outside the offer’s selected months.";
  if (
    starts.some(
      s =>
        (r.sittingFrom && +new Date(s) < +new Date(r.sittingFrom)) ||
        (r.sittingUntil && +new Date(s) > +new Date(r.sittingUntil))
    )
  )
    return "These sittings fall outside the offer’s dates.";
  return null;
}
/** Largest-remainder allocation keeps zero-value sittings at zero and conserves cents. */
export function allocateCents(total: number, weights: number[]) {
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    weights.some(w => !Number.isSafeInteger(w) || w < 0)
  )
    throw new Error("Invalid allocation amounts");
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(sum) || total > sum)
    throw new Error("Allocation exceeds available value");
  if (!sum) return weights.map(() => 0);
  const shares = weights.map(w => Math.floor((total * w) / sum));
  let left = total - shares.reduce((a, b) => a + b, 0);
  const order = weights
    .map((w, i) => ({ i, remainder: (total * w) % sum }))
    .filter(x => weights[x.i] > 0)
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    shares[i]++;
    left--;
  }
  return shares;
}
export function quoteOffer(
  r: OfferRules,
  remaining: number,
  items: { id: number; estimateCents: number; depositCents: number }[]
) {
  if (
    !items.length ||
    items.some(
      i =>
        !Number.isSafeInteger(i.estimateCents) ||
        i.estimateCents < 0 ||
        !Number.isSafeInteger(i.depositCents) ||
        i.depositCents < 0 ||
        i.depositCents > i.estimateCents
    )
  )
    throw new Error("Invalid booking amounts");
  const original = items.reduce((n, i) => n + i.estimateCents, 0);
  const amount = Math.min(
    original,
    r.valueType === "percentage"
      ? Math.round((original * Math.round(r.value * 100)) / 10000)
      : remaining
  );
  const shares = allocateCents(
    amount,
    items.map(i => i.estimateCents)
  );
  const adjusted = items.map((i, index) => {
    const discount = r.kind === "discount" ? shares[index] : 0;
    const creditCents = r.kind === "voucher" ? shares[index] : 0;
    const estimateCents = i.estimateCents - discount;
    const requiredDeposit = i.estimateCents
      ? Math.round((i.depositCents * estimateCents) / i.estimateCents)
      : 0;
    const depositCents = Math.max(0, requiredDeposit - creditCents);
    return { ...i, estimateCents, depositCents, creditCents };
  });
  return {
    amount,
    original,
    discountCents: r.kind === "discount" ? amount : 0,
    creditCents: r.kind === "voucher" ? amount : 0,
    items: adjusted,
    totalEstimateCents: adjusted.reduce((n, i) => n + i.estimateCents, 0),
    depositTotalCents: adjusted.reduce((n, i) => n + i.depositCents, 0),
  };
}

/** Snapshot the claim deadline when an offer is issued, not when its draft is saved. */
export function issuedOfferRules(rules: OfferRules, issuedAt: number): OfferRules {
  if (rules.kind !== "discount" || !rules.availableHours) return rules;
  const deadline = issuedAt + rules.availableHours * 3600000;
  return { ...rules, expiresAt: new Date(Math.min(deadline, rules.expiresAt ? +new Date(rules.expiresAt) : deadline)).toISOString() };
}
