import { PRACTICE_CLIENT } from "./practiceFixtures";
import {
  PAYMENT_TIERS,
  calculateTransactionFees,
  resolvePaymentTier,
} from "./fees";
import { addDays, dayKeyOf } from "./freeTime";
import { getBusinessTimezone } from "./utils/timezone";
import {
  addSittingMoney,
  bookQuote,
  bookSittings,
  isBooked,
  openRequest,
  paymentRequests,
  planMoney,
  practiceSessions,
  quoteStatus,
  setQuoteMoney,
  setQuoteStatus,
  setRequests,
  setSittingPrice,
  settleBooking,
} from "./practiceSittings";
import { importInputSchema } from "./importData";
import { quoteOffer, offerEligibility } from "./offerRules";
import { z } from "zod";
import type { PracticeState } from "./practice";
import { PRACTICE_REFERENCE } from "./practiceMedia";
import {
  PracticeRefusal,
  WORDS,
  acceptProposal,
  artistBoard,
  changeArtistPlan,
  closeProposal,
  conversationStatus,
  freeSlots,
  joinWaitlist,
  liveMoves,
  planStatus,
  publicOpenings,
  recordManualPayment,
  revisedPrice,
  sendLink,
  takeAsMove,
  waitlistList,
} from "./practiceTwins";
import { cancellationPolicyOf } from "./cancellationPolicy";
import { normalisePublicSlug, slugProblem } from "./publicSlug";
import { supplierRecommendations } from "./reorderDue";
export const BUSINESS_QUERIES = [
  "dashboard.getArtistOverview",
  "dashboard.getUpcomingWeek",
  "dashboardTasks.getBusinessTasks",
  "dashboardTasks.getSettings",
  "dashboardTasks.shouldShowWeeklySnapshot",
  "dashboardTasks.getWeeklySnapshot",
  "dashboardTasks.getQuickStats",
  "appointments.getArtistCalendar",
  "appointments.getStudioCalendar",
  "appointments.freeSlots",
  "sessionPlans.artistBoard",
  "booking.publicOpenings",
  "payouts.ledgerHistory",
  "safety.conversationStatus",
  "appointments.getByConversation",
  "appointments.getProposalForAppointment",
  "funnel.getLeads",
  "funnel.getLead",
  "funnel.getFunnelSettings",
  "funnel.checkSlugAvailability",
  "portfolio.list",
  "payouts.earningsBreakdown",
  "payouts.nextPayout",
  "payouts.payoutHistory",
  "payouts.refundPreview",
  "suppliers.getSuppliers",
  "suppliers.getSupplier",
  "suppliers.getSupplierProducts",
  "supplierOrders.getSupplierOrders",
  "supplierOrders.getShippingRates",
  "supplierOrders.getSupplierOrderStatus",
  "supplierOrders.getReorderRecommendations",
  "storefront.getProducts",
  "storefront.getSeminars",
  "storefront.getOrders",
  "storefront.refundPreview",
  "storefront.getPurchases",
  "storefront.getArtistStorefront",
  "studios.getCurrentStudio",
  "studios.getStudioMembers",
  "studios.getPendingInvites",
  "billing.subscriptionStatus",
  "billing.artistOffer",
  "billing.studioOffer",
  "promotions.getAvailableForBooking",
  "appointments.getClientCalendar",
  "sessionPlans.offerOptions",
  "offers.deliveries",
  "messages.references",
  "policies.getByType",
  "policies.cancellation",
  "booking.getCalendarIndicators",
  "aftercare.getForBooking",
  // batch 9: the practice client never checks in and the practice artist has made no reports
  "aftercare.checkIns",
  "safety.myReports",
  "notifications.list",
  "instagram.getLatestImport",
  "instagram.getImportStatus",
  "instagram.verifyUsername",
  "waitlist.list",
  "waitlist.slotAudience",
  "artistSettings.matchClientsByLocation",
  "clientProfile.getClientProfile",
  "clientProfile.getClientNotes",
  "aftercare.getTemplate",
  "policies.list",
  "paymentMethodSettings.get",
  "notificationTemplates.list",
  "savedDays.list",
] as const;
export const BUSINESS_MUTATIONS = [
  "savedDays.save",
  "savedDays.forget",
  "practice.clientOutcome",
  "practice.guideProgress",
  "forms.signForm",
  "forms.signForms",
  "projects.setProjectName",
  "offers.retryDelivery",
  "appointments.batchUpdateClientPrices",
  "appointments.resolveMysteryAppointments",
  "messages.requestBalance",
  "messages.requestAdditional",
  "artistSettings.getStripeAccountLink",
  "sessionPlans.setOffer",
  "sessionPlans.cancelOfferCheckout",
  "dashboardTasks.completeTask",
  "dashboardTasks.dismissWeeklySnapshot",
  "dashboardTasks.updateSettings",
  "auth.updateProfile",
  "auth.completeOnboarding",
  "auth.deleteAccount",
  "consultations.update",
  "consultations.create",
  "quickActions.create",
  "quickActions.update",
  "quickActions.delete",
  "upload.uploadImage",
  "portfolio.create",
  "portfolio.bulkDelete",
  "funnel.updateFunnelSettings",
  "funnel.updateLeadStatus",
  "clientProfile.updateClientProfile",
  "clientProfile.deleteClientNote",
  "aftercare.updateTemplate",
  "policies.upsert",
  "policies.delete",
  "paymentMethodSettings.upsert",
  "notifications.create",
  "notifications.update",
  "notifications.delete",
  "notificationTemplates.create",
  "notificationTemplates.update",
  "notificationTemplates.delete",
  "storefront.createProduct",
  "storefront.updateProduct",
  "storefront.createSeminar",
  "storefront.updateOrderStatus",
  "storefront.dispatchOrder",
  "storefront.refundOrder",
  "studios.createStudio",
  "studios.inviteArtist",
  "studios.removeMember",
  "studios.respondToInvite",
  "billing.createArtistCheckoutSession",
  "billing.createCheckoutSession",
  "billing.createArtistPortalSession",
  "billing.createPortalSession",
  "suppliers.scrapeShopifyStore",
  "supplierOrders.createSupplierCheckout",
  "supplierOrders.sendOrderToSupplier",
  "supplierOrders.markSupplierOrderDelivered",
  "waitlist.offer",
  "waitlist.offerMany",
  "waitlist.offerSlot",
  "waitlist.withdrawOffer",
  "waitlist.leave",
  "waitlist.accept",
  "waitlist.join",
  "waitlist.takeAsMove",
  "billing.changeArtistPlan",
  "dashboard.recordManualPayment",
  "instagram.startImport",
  "instagram.stopImport",
  "dataImport.preview",
  "dataImport.commit",
  "payouts.refundTransaction",
  "artistSettings.testExternalCalendarUrl",
  "appointments.deleteProposal",
  "appointments.bookProject",
  "practice.completeExternal",
  "practice.recordAction",
  "practice.setStudioRole",
  "practice.saveCart",
] as const;
/** The most people one last-minute slot goes to (server/domain/waitlist.ts MAX_SLOT_PEOPLE). */
const MAX_SLOT_PEOPLE = 50;
/**
 * The practice clients a last-minute slot would go to, as waitlist.slotAudience filters them:
 * hasUpcoming true keeps people with a confirmed or pending sitting still to come, false those with
 * none, left out everyone.
 */
const slotAudienceOf = (c: Context, input: any) => {
  const now = Date.now();
  const booked = new Set(
    c.sessions
      .filter(
        a =>
          ["confirmed", "pending"].includes(a.status) &&
          Date.parse(a.startsAt ?? a.startTime) > now
      )
      .map(a => a.clientId)
  );
  return c.clients.filter(p =>
    input?.hasUpcoming === undefined
      ? true
      : input.hasUpcoming === booked.has(p.id)
  );
};
/** When a practice waitlist offer closes, as the server works it out. */
const offerExpiry = (raw: any) => {
  const start = Date.parse(raw?.startsAt ?? "");
  const open = Date.now() + (Number(raw?.expiresInHours) || 24) * 3600000;
  return new Date(
    Number.isFinite(start) ? Math.min(start, open) : open
  ).toISOString();
};
type Context = {
  artist: any;
  clients: any[];
  sessions: any[];
  messages: any[];
  settings: any;
};
const day = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Brisbane" }).format(
    new Date()
  );
const fixtureProducts = () => [
  {
    id: 1,
    supplierId: 1,
    title: "Cartridge needles",
    description: "Cartridge needles for daily studio use",
    category: "Cartridges",
    imageUrl: PRACTICE_REFERENCE,
    priceCents: 3000,
    inventoryCount: 10,
    isActive: 1,
    fulfillmentType: "delivery",
    shippingCents: 1000,
    variants: [
      {
        id: 1,
        title: "Round liner · 10 pack",
        name: "Round liner · 10 pack",
        priceCents: 3000,
        inventoryCount: 10,
      },
      {
        id: 2,
        title: "Magnum · 10 pack",
        name: "Magnum · 10 pack",
        priceCents: 3500,
        inventoryCount: 8,
      },
    ],
  },
];
/** The practice shop's one order: three packs and their delivery. */
const PRACTICE_ORDER_CENTS = 10000;
const storeOrderFees = (c: Context) => {
  const { platformFeeCents, artistFeeCents } = calculateTransactionFees(
    PRACTICE_ORDER_CENTS,
    resolvePaymentTier(c.settings?.subscriptionTier)
  );
  return { platformFeeCents, artistFeeCents };
};
const practiceStoreOrder = (s: PracticeState, c: Context, orderId: unknown) => {
  const order = queryBusinessControl(s, "storefront.getOrders", {}, c).find(
    (o: any) => o.id === orderId
  );
  if (!order) throw new PracticeRefusal("NOT_FOUND", "Order not found.");
  return order;
};
const saveStoreOrder = (s: PracticeState, c: Context, order: any) => {
  const rows = queryBusinessControl(s, "storefront.getOrders", {}, c);
  (s.sandbox ??= {}).storeOrders = rows.map((o: any) =>
    o.id === order.id ? order : o
  );
};
const supplier = {
  id: 1,
  name: "Studio Tattoo Supply",
  description: "Tattoo equipment and studio supplies",
  currency: "AUD",
  logoUrl: PRACTICE_REFERENCE,
  bannerUrl: PRACTICE_REFERENCE,
  imageUrl: PRACTICE_REFERENCE,
  websiteUrl: "https://example.test",
  isActive: 1,
};
/* ---- Supplies sample data: the practice supplier's shelves, shipping rates and order rows, shaped as
   suppliers.getSupplierProducts, supplierOrders.getShippingRates and supplierOrders.getSupplierOrders
   return them. The first product is the shop fixture, kept first so the practice tours still use it. */
const supplyVariant = (
  id: number,
  title: string,
  priceCents: number,
  inventoryCount: number
) => ({ id, title, name: title, priceCents, inventoryCount });
const supplyProduct = (
  id: number,
  title: string,
  category: string,
  variants: ReturnType<typeof supplyVariant>[]
) => ({
  id,
  supplierId: 1,
  title,
  description: `${title} for studio use`,
  category,
  imageUrl: null,
  priceCents: variants[0].priceCents,
  inventoryCount: variants.reduce((n, v) => n + v.inventoryCount, 0),
  isActive: 1,
  fulfillmentType: "delivery",
  variants,
});
const supplierFixtureProducts = () => [
  ...fixtureProducts(),
  supplyProduct(2, "Lining black ink", "Ink", [
    supplyVariant(21, "120 ml", 1900, 12),
    supplyVariant(22, "240 ml", 3400, 6),
  ]),
  supplyProduct(3, "Grey wash set", "Ink", [
    supplyVariant(31, "Default Title", 6400, 3),
  ]),
  supplyProduct(4, "Second skin film", "Aftercare", [
    supplyVariant(41, "15 cm × 2 m", 3200, 20),
    supplyVariant(42, "15 cm × 10 m", 8900, 4),
  ]),
  supplyProduct(5, "Aftercare balm", "Aftercare", [
    supplyVariant(51, "50 g", 1600, 25),
  ]),
  supplyProduct(6, "Nitrile gloves", "Studio", [
    supplyVariant(61, "Medium, box of 100", 2200, 40),
    supplyVariant(62, "Large, box of 100", 2200, 0),
  ]),
  supplyProduct(7, "Ink caps", "Studio", [
    supplyVariant(71, "Box of 1000", 900, 60),
  ]),
];
/* ---- lane b10-supplies-usual: the practice artist's usual order, kept in sandbox.supplyUsual by supplier
   id as { items: [{ variantId, quantity }], coverHours }. practiceUsualOrder and savePracticeUsualOrder
   answer supplierOrders.getUsualOrder and setUsualOrder as the server does; the practice controls call
   them. Nothing is ordered from it: reordering still opens the practice checkout. */
type PracticeUsual = {
  items: { variantId: number; quantity: number }[];
  coverHours: number | null;
};
const usualInput = z.object({
  supplierId: z.number().int().positive(),
  items: z
    .array(
      z.object({
        variantId: z.number().int().positive(),
        quantity: z.number().int().min(1).max(10000),
      })
    )
    .max(100),
  coverHours: z.number().int().min(1).max(2000).nullable().optional(),
});
const practiceSupplierProducts = (s: PracticeState) =>
  (s.sandbox?.supplierProducts ?? supplierFixtureProducts()) as any[];
/** supplierOrders.getUsualOrder: empty until saved; out-of-stock options flagged, not dropped. */
export function practiceUsualOrder(s: PracticeState, input: any) {
  const supplierId = Number(input?.supplierId);
  const saved = (s.sandbox?.supplyUsual?.[supplierId] ??
    null) as PracticeUsual | null;
  if (!saved) return { items: [], coverHours: null };
  const products =
    supplierId === supplier.id ? practiceSupplierProducts(s) : [];
  return {
    items: saved.items.flatMap(item => {
      const product = products.find((p: any) =>
        p.variants.some((v: any) => v.id === item.variantId)
      );
      const variant = product?.variants.find(
        (v: any) => v.id === item.variantId
      );
      return product && variant
        ? [
            {
              variantId: variant.id,
              productId: product.id,
              title: product.title,
              variantTitle: variant.title,
              priceCents: variant.priceCents,
              quantity: item.quantity,
              available: variant.inventoryCount > 0,
              // the practice shelves give exact counts unless a row says otherwise
              stockExact:
                variant.stockExact == null || variant.stockExact === 1,
              inventoryCount: variant.inventoryCount,
            },
          ]
        : [];
    }),
    coverHours: saved.coverHours ?? null,
  };
}
/** supplierOrders.setUsualOrder: replaces the whole usual order, with the server's refusals. */
export function savePracticeUsualOrder(s: PracticeState, raw: any) {
  const parsed = usualInput.safeParse(raw);
  if (!parsed.success)
    throw new PracticeRefusal(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Check the order and try again."
    );
  const input = parsed.data;
  if (new Set(input.items.map(i => i.variantId)).size !== input.items.length)
    throw new PracticeRefusal(
      "BAD_REQUEST",
      "Combine duplicate variants into one line."
    );
  if (input.supplierId !== supplier.id)
    throw new PracticeRefusal(
      "NOT_FOUND",
      "This supplier is no longer available for new orders."
    );
  const ids = new Set(
    practiceSupplierProducts(s).flatMap((p: any) =>
      p.variants.map((v: any) => v.id)
    )
  );
  if (input.items.some(i => !ids.has(i.variantId)))
    throw new PracticeRefusal(
      "BAD_REQUEST",
      "Some of these items aren’t in this supplier’s catalogue any more. Refresh and try again."
    );
  const b = (s.sandbox ??= {});
  const before = b.supplyUsual?.[input.supplierId] as PracticeUsual | undefined;
  b.supplyUsual = {
    ...(b.supplyUsual ?? {}),
    [input.supplierId]: {
      items: input.items.map(i => ({
        variantId: i.variantId,
        quantity: i.quantity,
      })),
      coverHours:
        input.coverHours === undefined
          ? (before?.coverHours ?? null)
          : input.coverHours,
    },
  };
  return { saved: input.items.length };
}
/** The practice reorder suggestions, worked out by the server's rule from the practice record. */
function practiceReorderRecommendations(s: PracticeState, c: Context) {
  const usual = (s.sandbox?.supplyUsual ?? {}) as Record<string, PracticeUsual>;
  return supplierRecommendations(s.sandbox?.supplyOrders ?? [], new Date(), {
    coverHoursBySupplier: Object.fromEntries(
      Object.entries(usual).map(([id, u]) => [Number(id), u?.coverHours])
    ),
    sittings: c.sessions.map((a: any) => {
      const start = Date.parse(a.startsAt ?? a.startTime);
      return {
        start,
        minutes: (Date.parse(a.endsAt ?? a.endTime) - start) / 60000,
        status: a.status,
      };
    }),
  });
}
/** Standard delivery up to A$149.99, free from A$150, as supplier shipping zones set them. */
const supplyRates = [
  {
    name: "Standard delivery",
    priceCents: 1000,
    currency: "AUD",
    minOrderSubtotalCents: null,
    maxOrderSubtotalCents: 14999,
  },
  {
    name: "Free delivery",
    priceCents: 0,
    currency: "AUD",
    minOrderSubtotalCents: 15000,
    maxOrderSubtotalCents: null,
  },
];
/** The rates that fit a subtotal, cheapest first, as getShippingRates' `eligible`. */
const supplyRatesFitting = (subtotal: number) =>
  supplyRates
    .filter(
      r =>
        (r.minOrderSubtotalCents === null ||
          subtotal >= r.minOrderSubtotalCents) &&
        (r.maxOrderSubtotalCents === null ||
          subtotal <= r.maxOrderSubtotalCents)
    )
    .sort((a, b) => a.priceCents - b.priceCents);
const supplyRateFor = (subtotal: number, name?: string) => {
  const fits = supplyRatesFitting(subtotal);
  // As the server: no name takes the cheapest rate that fits; a name that no longer fits is refused.
  const rate = name ? fits.find(r => r.name === name) : fits[0];
  if (!rate)
    throw new PracticeRefusal(
      "CONFLICT",
      "That delivery option no longer applies. Choose another."
    );
  return rate;
};
/* ---- end of Supplies sample data */
/**
 * What Pro and Studio cost, from the shared price list the server charges from (PAYMENT_TIERS), in the
 * shapes billing.artistOffer and billing.studioOffer send.
 */
const artistPlanOffer = {
  amountCents: PAYMENT_TIERS.pro.subscriptionPriceCents,
  currency: "aud",
};
const studioPlanOffer = {
  amountCents: PAYMENT_TIERS.top.subscriptionPriceCents,
  currency: "aud",
  interval: "month",
  intervalCount: 1,
};
const entity = (rows: any[], raw: any) => ({
  ...raw,
  id: raw.id ?? Math.max(0, ...rows.map(r => Number(r.id) || 0)) + 1,
});
function requireManager(s: PracticeState) {
  if (!["owner", "manager"].includes(s.sandbox?.studio?.role ?? "owner"))
    throw new Error(
      "Only a practice studio owner or manager can manage the team."
    );
}
/** The practice artist's cancellation policy as a client reads it: their own words, or the standard. */
export const practiceCancellationPolicy = (s: PracticeState) =>
  cancellationPolicyOf(
    ((s.sandbox?.policies ?? []) as any[]).find(
      p => p.policyType === "cancellation"
    )
  );
/** One client's notes, newest first, as the server orders them. */
export const notesOf = (s: PracticeState, clientId: string) =>
  ((s.sandbox?.notes ?? []) as any[])
    .filter(n => (n.clientId ?? PRACTICE_CLIENT) === clientId)
    .sort((a, b) =>
      String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""))
    );

/** A card payment as the ledger keeps it: the booking fee on top, the plan fee and what is kept. */
function cardRow(
  s: PracticeState,
  c: Pick<Context, "settings">,
  o: {
    id: number;
    type: "deposit" | "balance";
    amountCents: number;
    sittings: { id: number; sessionIndex: number; projectName: string }[];
    createdAt: string;
  }
) {
  const tier = resolvePaymentTier(c.settings.subscriptionTier);
  const fees = calculateTransactionFees(o.amountCents, tier);
  const ids = o.sittings.map(a => a.id);
  return {
    id: o.id,
    type: o.type,
    amountCents: o.amountCents,
    currency: "aud",
    clientName: s.client.name,
    clientId: PRACTICE_CLIENT,
    appointmentId: ids[0] ?? null,
    sessionIndex: o.sittings[0]?.sessionIndex ?? 1,
    bookingId: ids.length === 1 ? ids[0] : null,
    bookingIds: ids,
    projectName: o.sittings[0]?.projectName ?? "Botanical forearm",
    stripePaymentId: "practice_payment",
    platformFeeCents: fees.platformFeeCents,
    artistFeeCents: fees.artistFeeCents,
    netCents: o.amountCents - fees.artistFeeCents,
    payoutStatus: "pending",
    paymentMethod: "card",
    tier,
    metadata: null,
    originalLedgerId: null,
    stripePayoutId: null,
    payoutArrivalDate: null,
    payoutPaidAt: null,
    isSupplyPurchase: false,
    createdAt: o.createdAt,
    refundedCents: 0,
    refundedFeeCents: 0,
    refundable: true,
  };
}

/**
 * The practice ledger as payouts.ledgerHistory and payoutHistory send it: one row for each payment and
 * refund. Until the first change it is worked out from the booking: the card deposit, and anything paid
 * past it as a balance of its own. A plan deposit names every sitting it paid for.
 */
export function practiceLedger(s: PracticeState, c: Context): any[] {
  const b = s.sandbox ?? {};
  if (b.ledger) return b.ledger;
  const paid = s.booking.paid;
  const deposit = Math.min(paid, s.booking.deposit);
  // paid the morning of the first sitting, or now while that is still to come, so the same payment
  // does not move to a new time each time the list is read
  const day = Date.parse(`${s.booking.dates[0]}T08:30:00+10:00`);
  const at = (after: number) =>
    new Date(
      Math.min(Date.now(), Number.isFinite(day) ? day + after : Infinity)
    ).toISOString();
  const sittings = c.sessions;
  return [
    ...(deposit > 0
      ? [
          cardRow(s, c, {
            id: 1,
            type: "deposit",
            amountCents: deposit,
            sittings,
            createdAt: at(0),
          }),
        ]
      : []),
    ...(paid > deposit
      ? [
          cardRow(s, c, {
            id: 2,
            type: "balance",
            amountCents: paid - deposit,
            sittings: sittings.filter(a => a.paidCents > a.depositCents),
            createdAt: at(60000),
          }),
        ]
      : []),
  ];
}

/** Writes a card payment into the ledger, after everything already in it. */
function recordCardPayment(
  s: PracticeState,
  c: Pick<Context, "settings">,
  ledger: any[],
  o: Omit<Parameters<typeof cardRow>[2], "id" | "createdAt">
) {
  if (o.amountCents <= 0) return;
  s.sandbox ??= {};
  s.sandbox.ledger = [
    ...ledger,
    cardRow(s, c, {
      ...o,
      id: Math.max(0, ...ledger.map(e => Number(e.id) || 0)) + 1,
      createdAt: new Date().toISOString(),
    }),
  ];
}

const SALES = ["deposit", "balance", "store_order", "voucher_sale"];
/** Cash and bank transfers never went through Tattoi: no plan fee, and no part of a payout. */
const throughTattoi = (e: any) =>
  !["cash", "bank"].includes(e.paymentMethod ?? "") &&
  !String(e.stripePaymentId ?? "").startsWith("manual_") &&
  !e.isSupplyPurchase;
/** Card money not yet paid out: sales less the plan fee, and refunds with their fee given back. */
export const payoutCents = (ledger: any[]) =>
  ledger
    .filter(
      e =>
        throughTattoi(e) &&
        e.payoutStatus === "pending" &&
        ["deposit", "balance", "store_order", "refund"].includes(e.type)
    )
    .reduce((sum, e) => sum + e.amountCents - (e.artistFeeCents ?? 0), 0);

/** payouts.earningsBreakdown from the ledger, as server/services/dailyEarnings.ts adds it up. */
function earningsOf(ledger: any[], input: any, now = Date.now()) {
  const period = ["7d", "30d", "90d", "all"].includes(input?.period)
    ? (input.period as string)
    : "30d";
  let timeZone = "UTC";
  try {
    if (input?.timeZone) {
      new Intl.DateTimeFormat("en", { timeZone: input.timeZone });
      timeZone = input.timeZone;
    }
  } catch {
    throw new PracticeRefusal("BAD_REQUEST", "Choose a valid time zone.");
  }
  const dayOf = (at: number) => dayKeyOf(at, timeZone);
  const count = period === "all" ? 0 : Number(period.slice(0, -1));
  // today and the days before it, on the clock asked for
  const days = Array.from({ length: count }, (_, i) =>
    addDays(dayOf(now), i - count + 1)
  );
  const rows = ledger.filter(
    e =>
      throughTattoi(e) && (!count || dayOf(Date.parse(e.createdAt)) >= days[0])
  );
  const sum = (list: any[], read: (e: any) => number) =>
    list.reduce((n, e) => n + read(e), 0);
  const total = (list: any[]) => {
    const sales = list.filter(e => SALES.includes(e.type));
    const refunds = list.filter(e => e.type === "refund");
    const grossCents = sum(sales, e => e.amountCents);
    const artistFeeCents = sum(
      [...sales, ...refunds],
      e => e.artistFeeCents ?? 0
    );
    const refundsCents = sum(refunds, e => Math.abs(e.amountCents));
    return {
      grossCents,
      platformFeeCents: sum(sales, e => e.platformFeeCents ?? 0),
      artistFeeCents,
      refundsCents,
      disputesCents: 0,
      netCents: grossCents - artistFeeCents - refundsCents,
      transactionCount: sales.length,
    };
  };
  return {
    period,
    daily: days.map(date => ({
      date,
      netCents: total(rows.filter(e => dayOf(Date.parse(e.createdAt)) === date))
        .netCents,
    })),
    timeZone,
    ...total(rows),
  };
}

/** projects.setProjectName: the plan's own sittings take the name; the rest keep theirs. */
export function renameProject(s: PracticeState, raw: any) {
  const name = String(raw?.name ?? raw?.projectName ?? "").trim();
  if (!name) return;
  const b = (s.sandbox ??= {});
  const planId = Number(raw?.sessionPlanId) || null;
  const plan = b.plans?.[0];
  if (plan && (!planId || plan.id === planId)) plan.projectName = name;
  if (!planId || !plan || plan.id === planId) b.projectName = name;
  for (const row of (b.sittings ?? []) as any[])
    if (!planId || row.planId === planId || (row.planId === null && !plan)) {
      row.projectName = name;
      row.title = name;
    }
}

/** One page of the practice ledger, newest first, with the cursor the next page starts after. */
function ledgerPage(
  ledger: any[],
  input: { from?: unknown; to?: unknown; cursor?: unknown; limit?: unknown }
) {
  const at = (e: any) => Date.parse(e.createdAt ?? "");
  const from = input?.from ? Date.parse(String(input.from)) : -Infinity;
  const to = input?.to ? Date.parse(String(input.to)) : Infinity;
  const sorted = ledger
    .filter(e => Number.isFinite(at(e)) && at(e) >= from && at(e) < to)
    .sort((x, y) => at(y) - at(x) || y.id - x.id);
  let start = 0;
  if (input?.cursor !== undefined && input.cursor !== null) {
    const id = Number(/^practice-(\d+)$/.exec(String(input.cursor))?.[1]);
    const index = sorted.findIndex(e => e.id === id);
    if (index < 0)
      throw new PracticeRefusal("BAD_REQUEST", "Refresh payment history");
    start = index + 1;
  }
  const limit = Math.min(100, Math.max(1, Number(input?.limit) || 50));
  const entries = sorted.slice(start, start + limit);
  return {
    entries,
    nextCursor:
      start + limit < sorted.length
        ? `practice-${entries[entries.length - 1].id}`
        : null,
  };
}

/**
 * What payouts.refundPreview offers for a ledger row: what is left of the charge, the booking fee the
 * client paid included (amountCents). Asked about one sitting (appointmentId), also that sitting's
 * share, worked out as server/domain/refunds.ts sittingRefundShare does: its deposit not yet given
 * back plus its part of the booking fee, capped at what is left; everything left when the charge paid
 * for that sitting alone. Cancel and refund sends exactly the share.
 */
function refundPreviewOf(entry: any, c: Context, appointmentId?: number) {
  const D = Math.max(0, entry.amountCents);
  const C = D + Math.max(0, entry.platformFeeCents ?? 0);
  const recorded = Math.max(0, entry.refundedCents ?? 0);
  const refunded = recorded + Math.max(0, entry.refundedFeeCents ?? 0);
  const remaining = recorded >= D ? 0 : Math.max(0, C - refunded);
  const ids: number[] = entry.bookingIds ?? [];
  const at = appointmentId === undefined ? -1 : ids.indexOf(appointmentId);
  if (at < 0) return { amountCents: remaining, share: null };
  // each sitting's part of the deposit, as the plan items weigh it
  const deposits = ids.map(
    id => c.sessions.find(a => a.id === id)?.depositCents ?? 0
  );
  const total = deposits.reduce((sum, cents) => sum + cents, 0);
  const deposit =
    total > 0 ? Math.round((D * deposits[at]) / total) : D / ids.length;
  const already = Math.max(0, entry.refundedBySitting?.[ids[at]] ?? 0);
  const toFull = Math.max(0, D - recorded);
  let shareCents: number;
  let baseCents: number;
  if (ids.length === 1) {
    shareCents = remaining;
    baseCents = remaining > 0 ? Math.min(toFull, Math.max(0, D - already)) : 0;
  } else {
    const owed = Math.max(0, Math.min(deposit, D) - already);
    if (owed <= 0 || D <= 0) {
      shareCents = 0;
      baseCents = 0;
    } else if (recorded + owed >= D) {
      shareCents = remaining;
      baseCents = Math.min(owed, toFull);
    } else {
      const needed = Math.max(
        0,
        Math.round(((recorded + owed) * C) / D) - refunded
      );
      shareCents = Math.min(needed, remaining);
      baseCents = shareCents < needed ? Math.min(owed, toFull) : owed;
    }
  }
  baseCents = Math.max(0, Math.min(baseCents, shareCents));
  const artistFee = Math.max(0, entry.artistFeeCents ?? 0);
  const artistFeeReversalCents =
    D > 0 ? Math.min(artistFee, Math.round((artistFee * baseCents) / D)) : 0;
  return {
    amountCents: remaining,
    share: {
      appointmentId: ids[at],
      shareCents,
      baseCents,
      feeCents: shareCents - baseCents,
      artistFeeReversalCents,
      payoutReductionCents: baseCents - artistFeeReversalCents,
      wholeCharge: ids.length === 1,
    },
  };
}

export function queryBusinessControl(
  s: PracticeState,
  path: string,
  input: any,
  c: Context
): any {
  const b = s.sandbox ?? {},
    sessions = c.sessions,
    paid = s.booking.paid;
  const ledger = practiceLedger(s, c);
  switch (path) {
    case "appointments.getClientCalendar":
      return c.sessions;
    case "promotions.getAvailableForBooking":
      return [];
    case "messages.references":
      return c.messages.filter(m => m.messageType === "image");
    case "policies.getByType":
      return (
        (b.policies ?? []).find((p: any) => p.type === input.type) ?? {
          content: "Studio policy",
          depositPercentage: 25,
        }
      );
    case "policies.cancellation":
      return practiceCancellationPolicy(s);
    case "booking.getCalendarIndicators":
      return [];
    case "aftercare.getForBooking":
      return { content: b.aftercare ?? "Aftercare overview" };
    case "aftercare.checkIns":
      // the practice client never checks in, so a sitting has none, as a real one starts
      return [];
    case "safety.myReports":
      // a practice report is never stored (safety.report), so there is none to read back
      return [];
    case "sessionPlans.offerOptions":
      return {
        choices: (b.issued ?? []).map((o: any) => ({
          id: o.id,
          name: o.rules.name,
          reason: null,
        })),
        applied: b.appliedOffer ?? null,
        checkoutStarted: !!b.offerCheckout,
      };
    case "offers.deliveries":
      return (
        b.deliveries ?? [
          {
            id: 1,
            channel: "push",
            status: "failed",
            attempts: 1,
            error: "Simulated delivery failure. Practise retry.",
          },
        ]
      );
    case "dashboard.getUpcomingWeek": {
      // as the server: confirmed sittings from today for seven days, not yet over, each with its own
      // money, on the clock asked for
      const timeZone = getBusinessTimezone(input?.timeZone);
      const now = Date.now();
      const dates = Array.from({ length: 7 }, (_, i) =>
        addDays(dayKeyOf(now, timeZone), i)
      );
      const week = (isBooked(s) ? sessions : [])
        .map(a => ({
          ...a,
          date: dayKeyOf(Date.parse(a.startsAt), timeZone),
          startTime: a.startsAt,
          clientName: s.client.name,
        }))
        .filter(
          a =>
            a.status === "confirmed" &&
            Date.parse(a.endsAt) > now &&
            dates.includes(a.date)
        );
      return {
        dates,
        sittings: week,
        currency: "AUD",
        estimateCents: week.reduce((sum, a) => sum + a.estimateCents, 0),
        remainingCents: week.reduce((sum, a) => sum + a.remainingCents, 0),
      };
    }
    case "dashboard.getArtistOverview":
      return {
        // as the server: the first confirmed sitting that starts from now on, never one already
        // started, finished, cancelled or still waiting for its deposit
        nextAppointment:
          sessions
            .filter(
              (a: any) =>
                a.status === "confirmed" &&
                !["proposal sent", "declined", "draft", "withdrawn"].includes(
                  s.booking.status
                ) &&
                Date.parse(a.startsAt ?? a.startTime) >= Date.now()
            )
            .sort(
              (a: any, b: any) =>
                Date.parse(a.startsAt ?? a.startTime) -
                Date.parse(b.startsAt ?? b.startTime)
            )[0] ?? null,
        appointments: sessions,
        upcomingAppointments: sessions,
        clients: c.clients,
        totalRevenue: paid / 100,
      };
    case "dashboardTasks.getBusinessTasks":
      return {
        tasks: b.tasks ?? [
          {
            taskType: "lead_follow_up",
            taskTier: "tier1",
            title: "Follow up with Alex Taylor",
            context: "Botanical forearm enquiry",
            priorityScore: 90,
            priorityLevel: "high",
            relatedEntityId: "1",
            clientId: c.clients[0].id,
            clientName: s.client.name,
            actionType: "in_app",
            deepLink: "/chat/1",
            conversationId: 1,
          },
        ],
        summary: { total: 1 },
        stats: {},
        businessName: "Taylor Studio",
      };
    case "dashboardTasks.getSettings":
      return {
        businessName: "Taylor Studio",
        businessEmail: "artist@example.test",
        ...b.taskSettings,
      };
    case "dashboardTasks.shouldShowWeeklySnapshot":
      return { show: !b.snapshotDismissed, shouldShow: !b.snapshotDismissed };
    case "dashboardTasks.getWeeklySnapshot":
      return {
        completedTasks: b.completedTasks?.length ?? 0,
        bookings: sessions.length,
        revenue: paid / 100,
        completionRate: 100,
      };
    case "dashboardTasks.getQuickStats":
      return {
        totalClients: c.clients.length,
        upcomingAppointments: sessions.length,
        revenue: paid / 100,
      };
    case "appointments.getArtistCalendar":
    case "appointments.getStudioCalendar":
    case "appointments.getByConversation": {
      // as the server: a quote's dates are not sittings until its deposit, cancelled sittings only
      // when asked for since a time, and only what starts inside the window asked for
      const since = input?.includeCancelledSince
        ? +new Date(input.includeCancelledSince)
        : null;
      const start = input?.startDate ? +new Date(input.startDate) : -Infinity;
      const end = input?.endDate ? +new Date(input.endDate) : Infinity;
      const calendar = path !== "appointments.getByConversation";
      const moves = liveMoves(s, c);
      const shown = (a: any) => {
        if (
          calendar &&
          ["proposal sent", "declined", "draft", "withdrawn"].includes(
            s.booking.status
          )
        )
          return false;
        const at = Date.parse(a.startsAt ?? a.startTime);
        if (calendar && !(at >= start && at <= end)) return false;
        if (a.status !== "cancelled" || !calendar) return true;
        return (
          since !== null &&
          Number.isFinite(since) &&
          Date.parse(b.cancelledAt ?? "") >= since
        );
      };
      return sessions
        .filter(shown)
        .map(a => ({
          ...a,
          clientName: s.client.name,
          serviceName: a.title,
          price: a.estimateCents / 100,
          totalExpectedAmountCents: a.estimateCents,
          totalPaidAmountCents: a.paidCents,
          remainingBalanceCents: a.remainingCents,
          depositPaid: a.paidCents >= a.depositCents ? 1 : 0,
          appointmentType: "tattoo",
          createdAt: new Date().toISOString(),
          // when a cancelled sitting was cancelled, so the calendar can say today's cancellations
          ...(a.status === "cancelled" && b.cancelledAt
            ? { updatedAt: b.cancelledAt }
            : {}),
          client: c.clients[0],
          // a balance checkout the client started: practice has none open
          hasOpenBalance: false,
          // the newest move request still waiting on the sitting, as the server's calendar sends it
          pendingMove: (() => {
            const m = moves
              .filter(x => x.appointmentId === a.id)
              .sort((x, y) => y.id - x.id)[0];
            return m
              ? {
                  id: m.id,
                  initiator: m.initiator,
                  startsAt: m.startsAt,
                  endsAt: m.endsAt,
                  expiresAt: m.expiresAt,
                }
              : null;
          })(),
        }))
        .concat(
          (b.personalAppointments ?? []).filter((p: any) => {
            const at = Date.parse(p.startTime ?? p.startsAt ?? "");
            return (
              !calendar || !Number.isFinite(at) || (at >= start && at <= end)
            );
          })
        );
    }
    case "appointments.getProposalForAppointment":
      return null;
    case "funnel.getLeads":
      return {
        leads: [
          {
            id: 1,
            clientName: s.client.name,
            clientEmail: "alex@example.test",
            projectType: "full-day",
            projectDescription:
              s.client.brief || "Black and grey botanical forearm",
            consultationId: 1,
            status: b.leadStatus ?? "new",
            createdAt: new Date().toISOString(),
          },
        ],
        total: 1,
      };
    case "funnel.getLead":
      return {
        id: 1,
        clientName: s.client.name,
        clientEmail: "alex@example.test",
        clientPhone: "0400 000 000",
        conversationId: 1,
        stylePreferences: ["Black and grey"],
        referenceImages: [PRACTICE_REFERENCE],
        bodyPlacementImages: [],
        projectType: "full-day",
        projectDescription: "Botanical forearm enquiry",
        consultationId: 1,
        status: b.leadStatus ?? "new",
        references: [PRACTICE_REFERENCE],
        createdAt: new Date().toISOString(),
      };
    case "funnel.getFunnelSettings":
      return { publicSlug: "practice-artist", funnelEnabled: 1, ...b.funnel };
    case "funnel.checkSlugAvailability": {
      // as the server (server/services/publicSlug.ts slugStatus): the artist's own name first, then
      // the format and reserved words; "taken" stands in for another artist's name
      const slug = normalisePublicSlug(String(input?.slug ?? ""));
      const own = normalisePublicSlug(
        String(b.funnel?.publicSlug ?? "practice-artist")
      );
      if (slug === own) return { available: true, reason: "own" };
      const problem = slugProblem(slug);
      if (problem) return { available: false, reason: problem };
      if (slug === "taken") return { available: false, reason: "taken" };
      return { available: true };
    }
    case "portfolio.list":
      return (
        b.portfolio ?? [
          {
            id: 1,
            description: "Botanical artwork",
            imageUrl: PRACTICE_REFERENCE,
            displayUrl: PRACTICE_REFERENCE,
            mediaType: "image",
            likes: 0,
          },
        ]
      );
    case "payouts.earningsBreakdown":
      return earningsOf(ledger, input);
    case "payouts.nextPayout": {
      const netCents = payoutCents(ledger);
      // as the server: with no bank connected there is no payout to name and nothing available, only
      // the pending sum; once connected, the payout is what the artist keeps, never the gross charge
      if (!b.bankConnected)
        return {
          connected: false,
          pendingAmountCents: netCents,
          nextPayoutAmountCents: null,
          nextPayoutArrivalDate: null,
          nextPayoutStatus: null,
          currency: "aud",
        };
      return {
        connected: true,
        pendingAmountCents: 0,
        availableAmountCents: Math.max(0, netCents),
        nextPayoutAmountCents: netCents > 0 ? netCents : null,
        nextPayoutArrivalDate: null,
        nextPayoutStatus: null,
        currency: "aud",
      };
    }
    case "payouts.payoutHistory": {
      // with no bank connected the server sends the ledger alone; practice never has Stripe payouts
      const page = ledgerPage(ledger, {
        from: input?.from,
        to: input?.to,
        cursor: input?.entriesCursor,
        limit: input?.limit ?? 20,
      });
      return {
        connected: !!b.bankConnected,
        payouts: [],
        entries: page.entries,
        hasMore: page.nextCursor !== null,
        entriesNextCursor: page.nextCursor,
        total: ledger.length,
      };
    }
    case "payouts.ledgerHistory":
      return ledgerPage(ledger, input ?? {});
    case "payouts.refundPreview": {
      const entry = ledger.find((r: any) => r.id === input.ledgerId);
      if (!entry) throw new PracticeRefusal("NOT_FOUND", "Payment not found.");
      // as the server: what is left of the charge, the booking fee the client paid included; a
      // refund row, cash and bank transfers have nothing to give back here
      const refundable =
        ["deposit", "balance", "store_order", "voucher_sale"].includes(
          entry.type
        ) && !String(entry.stripePaymentId ?? "").startsWith("manual_");
      const preview = refundable
        ? refundPreviewOf(entry, c, input?.appointmentId)
        : { amountCents: 0, share: null };
      const ids: number[] = entry.bookingIds ?? [];
      return {
        eligible: preview.amountCents > 0,
        canRefund: preview.amountCents > 0,
        amountCents: preview.amountCents,
        shareCents: preview.share?.shareCents ?? null,
        share: preview.share,
        currency: "aud",
        alreadyRefundedCents:
          (entry.refundedCents ?? 0) + (entry.refundedFeeCents ?? 0),
        sessionCount: ids.length,
        appointmentIds: ids,
        ledgerId: entry.id,
        clientName: s.client.name,
      };
    }
    case "suppliers.getSuppliers":
      return [supplier];
    case "suppliers.getSupplier":
      return supplier;
    case "suppliers.getSupplierProducts":
      return b.supplierProducts ?? supplierFixtureProducts();
    case "supplierOrders.getSupplierOrders":
      return b.supplyOrders ?? [];
    case "supplierOrders.getShippingRates":
      return {
        rates: supplyRates,
        hasZones: true,
        shipsToCountry: true,
        eligible:
          typeof input?.subtotalCents === "number"
            ? supplyRatesFitting(input.subtotalCents)
            : [...supplyRates].sort((a, b) => a.priceCents - b.priceCents),
        artistCountry: "AU",
        artistCurrency: "AUD",
      };
    case "supplierOrders.getSupplierOrderStatus": {
      const order = b.supplyOrders?.find((o: any) => o.id === input.orderId);
      return {
        success: order?.status === "paid",
        status: order?.status ?? "pending",
        shopifyDraftOrderId: order?.shopifyDraftOrderId ?? null,
        shopifyDraftOrderName: order?.shopifyDraftOrderName ?? null,
        // where the order is after the hand-off, as the server's readSupplierOrderStatus adds it
        fulfilmentStatus: order?.fulfilmentStatus ?? null,
        supplierNotifiedAt: order?.supplierNotifiedAt ?? null,
        trackingNumber: order?.trackingNumber ?? null,
        trackingUrl: order?.trackingUrl ?? null,
        trackingCompany: order?.trackingCompany ?? null,
        shippedAt: order?.shippedAt ?? null,
        estimatedDeliveryAt: order?.estimatedDeliveryAt ?? null,
        deliveredAt: order?.deliveredAt ?? null,
      };
    }
    case "supplierOrders.getReorderRecommendations":
      // The server's own rule (shared/reorderDue.ts): with the hours the usual order covers, the due
      // date walks the practice sittings; otherwise two paid visits give the interval; one gives none.
      return practiceReorderRecommendations(s, c);
    case "storefront.getProducts":
      return b.products ?? fixtureProducts();
    case "storefront.getSeminars":
      return b.events ?? [];
    case "storefront.getOrders":
      return (
        b.storeOrders ?? [
          {
            id: 1,
            buyerName: s.client.name,
            buyerEmail: "alex@example.test",
            status: "paid",
            refunded: false,
            currency: "AUD",
            totalAmountCents: PRACTICE_ORDER_CENTS,
            shippingCostCents: 1000,
            ...storeOrderFees(c),
            fulfillmentMethod: "delivery",
            shippingAddress: JSON.stringify({
              address: {
                line1: "12 Example Street",
                city: "Brisbane",
                state: "QLD",
                postal_code: "4000",
                country: "AU",
              },
            }),
            carrier: null,
            trackingNumber: null,
            dispatchedAt: null,
            createdAt: new Date().toISOString(),
            items: [
              {
                id: 1,
                productName: "Cartridge needles",
                quantity: 3,
                priceAtPurchaseCents: 3000,
              },
            ],
          },
        ]
      );
    case "storefront.refundPreview": {
      const order = practiceStoreOrder(s, c, input?.orderId);
      if (order.status === "cancelled")
        throw new PracticeRefusal(
          "CONFLICT",
          "This order has already been refunded."
        );
      return {
        amountCents: order.totalAmountCents + order.platformFeeCents,
        currency: order.currency,
        alreadyRefundedCents: 0,
        fromSellerCents: order.totalAmountCents - order.artistFeeCents,
        sent: order.status === "fulfilled",
      };
    }
    case "storefront.getPurchases":
      return queryBusinessControl(s, "storefront.getOrders", {}, c);
    case "storefront.getArtistStorefront":
      return {
        products: b.products ?? fixtureProducts(),
        seminars: b.events ?? [],
        artist: c.artist,
      };
    case "studios.getCurrentStudio":
      return b.studio ?? null;
    case "studios.getStudioMembers":
      return b.members ?? [];
    case "studios.getPendingInvites":
      return (
        b.invites ?? [
          {
            id: 1,
            studio: {
              id: "practice-invited-studio",
              name: "Harbour Studio",
            },
            studioId: "practice-invited-studio",
            studioName: "Harbour Studio",
            role: "artist",
            invitedBy: "Studio owner",
            createdAt: new Date().toISOString(),
          },
        ]
      );
    case "billing.subscriptionStatus":
      return {
        tier: b.subscription ?? "free",
        tierLabel: b.subscription === "pro" ? "Pro" : "Free",
        status: b.subscription ? "active" : null,
        hasSubscription: !!b.subscription,
        // set once billing.changeArtistPlan has read the practice period
        renewalDate: b.subscriptionPeriodEnd ?? null,
        cancelAtPeriodEnd: !!b.subscriptionCancelling,
      };
    case "billing.artistOffer":
      return artistPlanOffer;
    case "billing.studioOffer":
      return studioPlanOffer;
    case "notifications.list":
    case "notificationTemplates.list":
      return b.notificationTemplates ?? [];
    case "instagram.getLatestImport":
    case "instagram.getImportStatus":
      return b.instagram ?? null;
    case "instagram.verifyUsername":
      return {
        exists: true,
        valid: true,
        username: input?.username ?? "practice_artist",
        fullName: "Alex Artist",
        profilePicUrl: PRACTICE_REFERENCE,
        isPrivate: false,
        postCount: 3,
        followersCount: 100,
      };
    case "appointments.freeSlots":
      return freeSlots(s, c, input);
    case "sessionPlans.artistBoard":
      return artistBoard(s, input);
    case "booking.publicOpenings":
      return publicOpenings(s, c, input);
    case "safety.conversationStatus":
      return conversationStatus(s);
    case "waitlist.list":
      return waitlistList(
        b.waitlist ?? [
          {
            name: s.client.name,
            conversationId: 1,
            id: 1,
            clientId: c.clients[0].id,
            clientName: s.client.name,
            client: c.clients[0],
            status: "waiting",
            preferredDays: JSON.stringify(["monday", "tuesday"]),
            notes: "Client available for a full day",
            note: "Client available for a full day",
            serviceName: "Full-day tattoo",
            durationHint: 480,
            source: "waitlist",
            createdAt: new Date().toISOString(),
          },
        ]
      );
    case "waitlist.slotAudience":
      return {
        count: slotAudienceOf(c, input).length,
        max: MAX_SLOT_PEOPLE,
      };
    case "artistSettings.matchClientsByLocation":
      return {
        clients: c.clients.filter(p => !input.city || p.city === input.city),
        total: c.clients.length,
      };
    case "clientProfile.getClientProfile":
      return { ...c.clients[0], ...b.clientProfile };
    case "clientProfile.getClientNotes":
      return notesOf(s, input?.clientId ?? PRACTICE_CLIENT);
    case "aftercare.getTemplate":
      return {
        template:
          b.aftercare ?? "Practice aftercare wording. Not medical advice.",
      };
    case "policies.list":
      return b.policies ?? [];
    case "paymentMethodSettings.get":
      return b.paymentMethods ?? { cash: true, card: true, bankTransfer: true };
    case "savedDays.list":
      return Object.fromEntries(
        Object.entries((b.savedDays ?? {}) as Record<string, string>).filter(
          ([, day]) => day >= (input?.today ?? "")
        )
      );
    default:
      throw new Error(`Unregistered practice query: ${path}`);
  }
}
/**
 * Gives back what is left of a ledger row (payouts.refundTransaction), or one sitting's share of its
 * deposit (appointmentId, as Cancel and refund sends it). Refused when the amount the
 * artist saw is no longer what is left. Writes the refund row the server's webhook writes, beside the
 * payment it gave back, and takes it off what the booking has paid.
 */
export function refundLedgerRow(
  s: PracticeState,
  c: Context,
  raw: { ledgerId: number; expectedAmountCents: number; appointmentId?: number }
) {
  const b = (s.sandbox ??= {});
  const ledger = practiceLedger(s, c);
  const entry = ledger.find((e: any) => e.id === raw.ledgerId);
  if (!entry) throw new PracticeRefusal("NOT_FOUND", "Payment not found.");
  const preview = refundPreviewOf(entry, c, raw.appointmentId);
  const ids: number[] = entry.bookingIds ?? [];
  // the whole of what is left, or the sitting's share; the base given back per sitting, by weight
  const whole = raw.appointmentId === undefined;
  if (!whole && !preview.share)
    throw new PracticeRefusal("BAD_REQUEST", WORDS.noCardDeposit);
  const amountCents = whole ? preview.amountCents : preview.share!.shareCents;
  const baseCents = whole
    ? Math.max(0, entry.amountCents - (entry.refundedCents ?? 0))
    : preview.share!.baseCents;
  const share = {
    amountCents,
    baseCents: preview.amountCents > 0 ? baseCents : 0,
    feeCents: amountCents - (preview.amountCents > 0 ? baseCents : 0),
  };
  if (share.amountCents <= 0 || share.amountCents !== raw.expectedAmountCents)
    throw new PracticeRefusal("CONFLICT", WORDS.refundChanged);
  const artistFee = whole
    ? Math.max(
        0,
        (entry.artistFeeCents ?? 0) -
          Math.round(
            ((entry.artistFeeCents ?? 0) * (entry.refundedCents ?? 0)) /
              Math.max(1, entry.amountCents)
          )
      )
    : preview.share!.artistFeeReversalCents;
  const bySitting: Record<number, number> = {
    ...(entry.refundedBySitting ?? {}),
  };
  if (whole)
    for (const id of ids)
      bySitting[id] = c.sessions.find(a => a.id === id)?.depositCents ?? 0;
  else
    bySitting[raw.appointmentId!] =
      (bySitting[raw.appointmentId!] ?? 0) + share.baseCents;
  const id = Math.max(0, ...ledger.map((e: any) => Number(e.id) || 0)) + 1;
  const sittings = raw.appointmentId
    ? [raw.appointmentId]
    : (entry.bookingIds ?? []);
  b.ledger = [
    ...ledger.map((e: any) =>
      e.id === entry.id
        ? {
            ...e,
            refundedCents: (e.refundedCents ?? 0) + share.baseCents,
            refundedFeeCents: (e.refundedFeeCents ?? 0) + share.feeCents,
            refundedBySitting: bySitting,
          }
        : e
    ),
    {
      ...entry,
      id,
      type: "refund",
      amountCents: -share.baseCents,
      platformFeeCents: -share.feeCents,
      artistFeeCents: -artistFee,
      netCents: -(share.baseCents - artistFee),
      bookingId: sittings.length === 1 ? sittings[0] : null,
      bookingIds: sittings,
      originalLedgerId: entry.id,
      payoutStatus: "pending",
      createdAt: new Date().toISOString(),
      refundedCents: 0,
      refundedFeeCents: 0,
      refundedBySitting: {},
      refundable: false,
    },
  ];
  if (raw.appointmentId)
    addSittingMoney(s, raw.appointmentId, -share.baseCents);
  else {
    // the whole charge: taken off the sittings it paid for, by their deposits, to the cent
    let left = share.baseCents;
    const paidFor = c.sessions.filter(a => ids.includes(a.id));
    const weight = paidFor.reduce((sum, a) => sum + a.depositCents, 0);
    paidFor.forEach((a, i) => {
      const cents =
        i === paidFor.length - 1
          ? left
          : Math.min(
              left,
              a.paidCents,
              Math.round(
                weight > 0
                  ? (share.baseCents * a.depositCents) / weight
                  : share.baseCents / paidFor.length
              )
            );
      left -= cents;
      if (cents) addSittingMoney(s, a.id, -cents);
    });
  }
  b.refunds = (b.refunds ?? 0) + share.baseCents;
  return {
    success: true,
    status: "succeeded",
    amountCents: share.amountCents,
    currency: "aud",
  };
}

export function mutateBusinessControl(
  s: PracticeState,
  path: string,
  raw: any,
  c: Context
): any {
  s.sandbox ??= {};
  const b = s.sandbox;
  switch (path) {
    case "forms.signForm":
      s.booking.forms = "signed";
      return { success: true };
    case "forms.signForms": {
      // as the server's forms.signForms: the practice sitting has one form (id 1), signed with
      // everything else pending or not at all
      const { formIds } = z
        .object({ formIds: z.array(z.number().int()).min(1).max(5) })
        .parse(raw);
      if (s.booking.forms === "not issued" || formIds.some(id => id !== 1))
        throw new PracticeRefusal("NOT_FOUND", "Form not found");
      if (s.booking.forms === "signed")
        throw new PracticeRefusal(
          "CONFLICT",
          "These forms are already signed. Contact your artist to record an amendment."
        );
      s.booking.forms = "signed";
      return { signed: new Set(formIds).size };
    }
    case "practice.guideProgress": {
      const value = z
        .object({
          chapterId: z.string().max(80),
          cursor: z.number().int().min(0).max(500),
        })
        .parse(raw);
      if (value.chapterId !== s.chapterId)
        throw new Error(
          "The active practice guide changed. Reload before continuing."
        );
      b.guide = value;
      return { success: true };
    }
    case "practice.clientOutcome": {
      const outcome = z
        .enum([
          "deposit",
          "forms",
          "balance",
          "approve",
          "decline",
          "reference",
          "offer",
        ])
        .parse(raw.outcome);
      if (outcome === "deposit") {
        if (quoteStatus(s) !== "proposal sent")
          throw new Error("Send a quote first.");
        // as accepting a quote does: a quote whose hold ran out cannot be paid
        if (planStatus(s) === "lapsed")
          throw new PracticeRefusal("CONFLICT", WORDS.lapsed);
        const ledger = practiceLedger(s, c);
        const plan = b.plans?.[0];
        const { deposit } = planMoney(s, plan);
        if (b.quote) {
          // the booked sittings, what is paid on them and any link out all stay as they were
          const ids = bookQuote(s);
          recordCardPayment(s, c, ledger, {
            type: "deposit",
            amountCents: deposit,
            sittings: practiceSessions(s).filter(a => ids.includes(a.id)),
          });
        } else {
          s.booking.paid = s.booking.deposit;
          s.booking.status = "confirmed";
          // a payment list already started keeps its rows and gains this deposit
          if (b.ledger)
            recordCardPayment(s, c, ledger, {
              type: "deposit",
              amountCents: deposit,
              sittings: practiceSessions(s),
            });
        }
        if (plan) {
          plan.status = "confirmed";
          plan.requiresDeposit = false;
        }
        for (const offer of b.issued ?? [])
          if (offer.planId === (plan?.id ?? 1)) offer.status = "confirmed";
      }
      if (outcome === "offer") {
        const offer = b.issued?.find(
          (item: any) => item.clientId === PRACTICE_CLIENT
        );
        const available = offer || b.issued?.[0];
        if (!available) throw new Error("Issue a practice offer first.");
        available.status = "discussing";
        available.purchaseRequired = false;
        if (available.rules.funding === "sale")
          s.voucher = { balance: available.rules.value, owner: s.client.name };
        s.messages.push({
          from: "Client",
          text: `I’d like to use ${available.rules.name} for a new booking.`,
        });
      }
      if (outcome === "reference") {
        s.client.reference = true;
        s.client.brief =
          "Black-and-grey botanical forearm tattoo, full-day sitting, with Alex’s shared reference.";
        s.messages.push({
          from: "Client",
          text: "Here is my reference image.",
        });
      }
      if (outcome === "forms") s.booking.forms = "signed";
      if (outcome === "balance") {
        const link = paymentRequests(s)
          .filter(r => openRequest(s, r.appointmentId)?.id === r.id)
          .at(-1);
        const sitting = c.sessions.find(a => a.id === link?.appointmentId);
        if (!link || !sitting)
          throw new Error("Request the final balance first.");
        const ledger = practiceLedger(s, c);
        const amountCents = Math.min(
          link.amountCents,
          Math.max(0, sitting.remainingCents)
        );
        // the payment is a row of its own beside the deposit, on the sitting the link was for
        addSittingMoney(s, sitting.id, amountCents);
        recordCardPayment(s, c, ledger, {
          type: "balance",
          amountCents,
          sittings: [sitting],
        });
        setRequests(
          s,
          paymentRequests(s).map(r =>
            r.id === link.id
              ? {
                  ...r,
                  status: "paid" as const,
                  paidAt: new Date().toISOString(),
                }
              : r
          )
        );
        settleBooking(s);
      }
      if (outcome === "approve" || outcome === "decline") {
        if (
          s.booking.status !== "change awaiting client approval" ||
          !s.booking.proposedDate
        )
          throw new Error("Request a reschedule first.");
        if (outcome === "approve") acceptProposal(s, c);
        else closeProposal(s, "declined");
      }
      s.messages.push({
        from: "Client",
        text: `Simulated client outcome: ${outcome}`,
      });
      s.notifications.push(
        `Practice ${outcome} confirmation · Push/SMS preview only`
      );
      return { success: true };
    }
    case "projects.setProjectName":
      renameProject(s, raw);
      return { success: true };
    case "offers.retryDelivery":
      b.deliveries = [
        { id: raw.id, channel: "push", status: "accepted", attempts: 2 },
      ];
      s.notifications.push("Retried mock promotion notification");
      return { success: true };
    case "sessionPlans.cancelOfferCheckout":
      b.offerCheckout = false;
      return { success: true };
    case "sessionPlans.setOffer": {
      // as the server: an offer goes on a quote still waiting for its deposit, never on a paid sitting
      if (planStatus(s) !== "pending")
        throw new PracticeRefusal("BAD_REQUEST", WORDS.planNotPending);
      const currentItems = b.plans?.[0]?.items ?? c.sessions;
      b.originalPrices ??= currentItems.map((i: any) => i.estimateCents);
      b.originalDeposits ??= currentItems.map((i: any) => i.depositCents);
      const originalItems = currentItems.map((i: any, index: number) => ({
        ...i,
        estimateCents: b.originalPrices[index],
        depositCents: b.originalDeposits[index],
      }));
      if (!raw.offerId) {
        setQuoteMoney(
          s,
          originalItems.reduce(
            (sum: number, i: any) => sum + i.estimateCents,
            0
          ),
          originalItems.reduce((sum: number, i: any) => sum + i.depositCents, 0)
        );
        if (b.plans?.[0]) b.plans[0].items = originalItems;
        b.appliedOffer = null;
        return { success: true };
      }
      const offer = b.issued?.find((o: any) => o.id === raw.offerId);
      if (!offer) throw new Error("Practice offer not found.");
      const items = originalItems;
      const reason = offerEligibility(
        offer.rules,
        offer.issuedAt,
        new Date().toISOString(),
        items.map((i: any) => i.startsAt),
        Date.now(),
        "Australia/Brisbane"
      );
      if (reason) throw new Error(reason);
      const quote = quoteOffer(offer.rules, offer.remainingValue, items);
      b.appliedOffer = {
        offerId: raw.offerId,
        discountCents: quote.discountCents,
        creditCents: quote.creditCents,
      };
      const price = quote.items.reduce(
        (n: number, i: any) => n + i.estimateCents,
        0
      );
      const deposit = quote.items.reduce(
        (n: number, i: any) => n + i.depositCents,
        0
      );
      setQuoteMoney(s, price, deposit);
      if (b.plans?.[0]) {
        b.plans[0].items = quote.items;
        b.plans[0].totalEstimateCents = price;
        b.plans[0].depositTotalCents = deposit;
      }
      return { success: true };
    }

    case "messages.requestBalance": {
      // as the server: the first sitting with something left to pay
      const owing = c.sessions
        .filter(
          a =>
            a.remainingCents > 0 && !["cancelled", "no-show"].includes(a.status)
        )
        .sort((x, y) => Date.parse(x.startsAt) - Date.parse(y.startsAt))[0];
      if (!owing || !isBooked(s))
        throw new PracticeRefusal(
          "BAD_REQUEST",
          "No sittings have a remaining balance."
        );
      if (!openRequest(s, owing.id)) sendLink(s, owing, owing.remainingCents);
      s.notifications.push("Practice payment request");
      return { success: true };
    }
    case "messages.requestAdditional": {
      const { amountDollars } = z
        .object({ amountDollars: z.number().positive() })
        .parse(raw);
      const paidUp = c.sessions.find(
        a =>
          a.paidCents > 0 &&
          a.remainingCents <= 0 &&
          !["cancelled", "no-show"].includes(a.status)
      );
      if (!paidUp)
        throw new PracticeRefusal(
          "BAD_REQUEST",
          "No fully-paid appointment found."
        );
      const extra = Math.round(amountDollars * 100);
      setSittingPrice(s, paidUp.id, paidUp.estimateCents + extra);
      sendLink(s, paidUp, extra);
      s.notifications.push("Practice payment request");
      return { success: true };
    }
    case "appointments.batchUpdateClientPrices": {
      // as the server: whole dollars for each sitting still to come, and the one being edited
      const now = Date.now();
      const rows = c.sessions.filter(
        a =>
          ["pending", "confirmed"].includes(a.status) &&
          (Date.parse(a.startsAt) >= now || a.id === raw?.appointmentId)
      );
      if (raw?.appointmentId && !rows.some(a => a.id === raw.appointmentId))
        throw new PracticeRefusal(
          "CONFLICT",
          "This session is no longer editable."
        );
      const prices = rows.map(a => revisedPrice(raw?.price, a.paidCents));
      rows.forEach((a, i) => setSittingPrice(s, a.id, prices[i]));
      return { success: true };
    }
    case "appointments.resolveMysteryAppointments":
      return { success: true, resolved: 0 };
    case "artistSettings.getStripeAccountLink":
      return { url: "https://example.test/practice-stripe" };
    case "practice.recordAction": {
      const v = z
        .object({
          id: z.string().max(160),
          label: z.string().max(250),
          screen: z.string().max(250),
          kind: z.enum([
            "navigation",
            "input",
            "review",
            "mutation",
            "external",
          ]),
        })
        .parse(raw);
      b.actionProgress ??= {};
      b.actionProgress[v.id] = { ...v, at: new Date().toISOString() };
      return { success: true };
    }
    case "practice.saveCart":
      b.cart = z
        .record(z.string(), z.number().int().min(0).max(100))
        .parse(raw.quantities);
      return { success: true };
    case "practice.setStudioRole":
      if (!b.studio) throw new Error("Create or join a practice studio first.");
      if (b.studio)
        b.studio.role = z.enum(["owner", "manager", "artist"]).parse(raw.role);
      return { success: true };
    case "practice.completeExternal": {
      for (const order of b.supplyOrders ?? [])
        if (order.status === "pending") {
          order.status = "paid";
          // as the Stripe webhook does: only a supplier with a merchant store is passed a draft order
          // (server/services/supplierFulfilment.ts); the practice supplier has none
          if (order.supplier?.merchantId) {
            order.shopifyDraftOrderId = `practice-draft-${order.id}`;
            order.shopifyDraftOrderName = `#D${1000 + order.id}`;
          }
          b.supplierProducts ??= supplierFixtureProducts();
          for (const item of order.items) {
            const variant = b.supplierProducts
              .flatMap((p: any) => p.variants)
              .find((v: any) => v.id === item.variantId);
            if (variant) variant.inventoryCount -= item.quantity;
          }
        }
      if (b.pendingSubscription) {
        b.subscription = b.pendingSubscription;
        b.settings = { ...b.settings, subscriptionTier: b.subscription };
        delete b.pendingSubscription;
      }
      if (b.studioCheckout && b.studio) {
        b.studio.subscriptionStatus = "active";
        b.studio.stripeSubscriptionId = "practice_subscription";
        delete b.studioCheckout;
      }
      s.notifications.push(
        "Simulated payment confirmation · No charge or external notification"
      );
      return { success: true };
    }
    case "dashboardTasks.completeTask":
      b.completedTasks = [...(b.completedTasks ?? []), raw.taskType];
      b.tasks = [];
      return { success: true };
    case "dashboardTasks.dismissWeeklySnapshot":
      b.snapshotDismissed = true;
      return { success: true };
    case "dashboardTasks.updateSettings":
      b.taskSettings = { ...b.taskSettings, ...raw };
      return { success: true };
    case "auth.updateProfile":
      b.artist = { ...b.artist, ...raw };
      return { ...c.artist, ...b.artist };
    case "auth.completeOnboarding":
      b.onboarded = true;
      return { success: true };
    case "auth.deleteAccount":
      b.removalPreview = true;
      return { success: true };
    case "upload.uploadImage":
      return {
        url: PRACTICE_REFERENCE,
        key: "practice-fixture",
        width: 400,
        height: 500,
      };
    case "portfolio.create": {
      const rows =
        b.portfolio ?? queryBusinessControl(s, "portfolio.list", {}, c);
      const row = entity(rows, {
        ...raw,
        imageUrl: PRACTICE_REFERENCE,
        displayUrl: PRACTICE_REFERENCE,
        mediaType: "image",
      });
      b.portfolio = [...rows, row];
      return row;
    }
    case "portfolio.bulkDelete":
      b.portfolio = (
        b.portfolio ?? queryBusinessControl(s, "portfolio.list", {}, c)
      ).filter((r: any) => !raw.ids.includes(r.id));
      return { success: true };
    case "funnel.updateFunnelSettings":
      if (raw.publicSlug === "taken")
        throw new Error("That practice slug is already used.");
      b.funnel = { ...b.funnel, ...raw };
      b.settings = { ...b.settings, ...raw };
      return { success: true };
    case "savedDays.save":
      b.savedDays = { ...b.savedDays };
      for (const key of raw.keys ?? []) b.savedDays[key] = raw.day;
      return { ok: true };
    case "savedDays.forget":
      b.savedDays = { ...b.savedDays };
      for (const key of raw.keys ?? []) delete b.savedDays[key];
      return { ok: true };
    case "funnel.updateLeadStatus":
      b.leadStatus = raw.status;
      return { success: true };
    case "clientProfile.updateClientProfile":
      b.clientProfile = { ...b.clientProfile, ...raw };
      if (raw.name) s.client.name = raw.name;
      if (raw.city) s.client.city = raw.city;
      return { success: true };
    case "clientProfile.deleteClientNote":
      b.notes = (b.notes ?? []).filter(
        (n: any) => n.id !== (raw.id ?? raw.noteId)
      );
      return { success: true };
    case "aftercare.updateTemplate":
      b.aftercare = raw.template ?? raw.content;
      return { success: true };
    case "policies.upsert": {
      // one row of each kind, as the server keeps them
      const rows = b.policies ?? [];
      const kept = rows.find((p: any) => p.policyType === raw.policyType);
      const row = entity(rows, {
        ...raw,
        enabled: raw.enabled === false ? 0 : 1,
        ...(kept ? { id: kept.id } : {}),
      });
      b.policies = [...rows.filter((p: any) => p.id !== row.id), row];
      return row;
    }
    case "policies.delete":
      // the id is the whole input, as the server takes it
      b.policies = (b.policies ?? []).filter(
        (p: any) => p.id !== (raw?.id ?? raw)
      );
      return true;
    case "quickActions.create":
    case "quickActions.update":
    case "notifications.create":
    case "notifications.update":
    case "notificationTemplates.create":
    case "notificationTemplates.update":
    case "consultations.create":
    case "consultations.update": {
      const key = path.startsWith("quickActions")
        ? "quickActions"
        : path.startsWith("consultations")
          ? "consultations"
          : "notificationTemplates";
      const rows = b[key] ?? [];
      const row = entity(rows, raw);
      b[key] = [...rows.filter((r: any) => r.id !== row.id), row];
      return row;
    }
    case "quickActions.delete":
    case "notifications.delete":
    case "notificationTemplates.delete": {
      const key = path.startsWith("quickActions")
        ? "quickActions"
        : "notificationTemplates";
      b[key] = (b[key] ?? []).filter((r: any) => r.id !== raw.id);
      return { success: true };
    }
    case "paymentMethodSettings.upsert":
      b.paymentMethods = { ...b.paymentMethods, ...raw };
      return { success: true };
    case "storefront.createProduct":
    case "storefront.updateProduct": {
      const v = z
        .object({
          title: z.string().trim().min(1),
          priceCents: z.number().int().nonnegative(),
          inventoryCount: z.number().int().nonnegative(),
        })
        .passthrough()
        .parse(raw);
      const rows = b.products ?? fixtureProducts();
      const row = entity(rows, {
        ...v,
        variants: raw.variants ?? [],
        imageUrl: PRACTICE_REFERENCE,
      });
      b.products = [...rows.filter((r: any) => r.id !== row.id), row];
      return row;
    }
    case "storefront.createSeminar": {
      const v = z
        .object({
          title: z.string().min(1),
          capacity: z.number().int().positive(),
          priceCents: z.number().int().nonnegative(),
        })
        .passthrough()
        .parse(raw);
      const row = entity(b.events ?? [], { ...v, ticketsSold: 0 });
      b.events = [...(b.events ?? []), row];
      return row;
    }
    case "storefront.updateOrderStatus":
    case "storefront.dispatchOrder": {
      // as the server: the seller's own paid order, sent once; tracking can be corrected after
      const v = z
        .object({
          orderId: z.number().int().positive(),
          status: z.enum(["fulfilled", "cancelled"]).optional(),
          carrier: z.string().trim().max(100).optional(),
          trackingNumber: z.string().trim().max(255).optional(),
        })
        .parse(raw);
      if (v.status === "cancelled")
        throw new PracticeRefusal(
          "PRECONDITION_FAILED",
          "Refund this order to cancel it."
        );
      const order = practiceStoreOrder(s, c, v.orderId);
      if (order.status === "cancelled")
        throw new PracticeRefusal(
          "CONFLICT",
          "This order was refunded, so there is nothing to send."
        );
      saveStoreOrder(s, c, {
        ...order,
        status: "fulfilled",
        carrier: v.carrier === undefined ? order.carrier : v.carrier || null,
        trackingNumber:
          v.trackingNumber === undefined
            ? order.trackingNumber
            : v.trackingNumber || null,
        dispatchedAt: order.dispatchedAt ?? new Date().toISOString(),
      });
      return { success: true };
    }
    case "storefront.refundOrder": {
      const v = z
        .object({
          orderId: z.number().int().positive(),
          expectedAmountCents: z.number().int().positive(),
        })
        .parse(raw);
      const due = queryBusinessControl(s, "storefront.refundPreview", v, c);
      if (due.amountCents !== v.expectedAmountCents)
        throw new PracticeRefusal(
          "CONFLICT",
          "The refundable amount changed. Review the latest amount before continuing."
        );
      saveStoreOrder(s, c, {
        ...practiceStoreOrder(s, c, v.orderId),
        status: "cancelled",
        refunded: true,
      });
      return { amountCents: due.amountCents, currency: due.currency };
    }
    case "studios.createStudio": {
      const name = z.string().trim().min(2).parse(raw.name);
      if (b.studio) throw new Error("Already in a practice studio.");
      b.studio = {
        id: "practice-studio",
        name,
        role: "owner",
        subscriptionStatus: null,
      };
      b.members = [
        {
          id: "practice-owner",
          userId: c.artist.id,
          user: c.artist,
          role: "owner",
          status: "active",
        },
      ];
      return b.studio;
    }
    case "studios.inviteArtist":
      requireManager(s);
      {
        const email = z
          .string()
          .email()
          .parse(raw.artistEmail ?? raw.email);
        if ((b.members ?? []).some((m: any) => m.user?.email === email))
          throw new Error("This practice artist already has an invitation.");
        const row = {
          id: `practice-member-${(b.members ?? []).length}`,
          userId: `practice-member-${(b.members ?? []).length}`,
          user: {
            id: `practice-member-${(b.members ?? []).length}`,
            name: "Practice team member",
            email,
          },
          role: z
            .enum(["artist", "manager", "apprentice"])
            .parse(raw.role ?? "artist"),
          status: "pending_invite",
        };
        b.members = [...(b.members ?? []), row];
        s.notifications.push(`Invitation preview to ${email} · No email sent`);
        return row;
      }
    case "studios.removeMember":
      requireManager(s);
      if (raw.userId === c.artist.id || raw.memberId === "practice-owner")
        throw new Error("The practice owner cannot remove themselves.");
      b.members = (b.members ?? []).filter(
        (m: any) => m.userId !== raw.userId && m.id !== raw.memberId
      );
      return { success: true };
    case "studios.respondToInvite": {
      const invite = (
        b.invites ?? queryBusinessControl(s, "studios.getPendingInvites", {}, c)
      ).find((i: any) => i.id === raw.inviteId);
      if (!invite) throw new Error("Practice invitation not found.");
      if (raw.response === "accept")
        b.studio = {
          id: invite.studioId,
          name: invite.studioName,
          role: "artist",
          subscriptionStatus: "active",
        };
      b.invites = [];
      return { success: true };
    }
    case "billing.createArtistCheckoutSession":
      b.pendingSubscription = raw.tier ?? "pro";
      return { clientSecret: "cs_practice_subscription" };
    case "billing.createCheckoutSession":
      requireManager(s);
      b.studioCheckout = true;
      return { clientSecret: "cs_practice_studio" };
    case "billing.createArtistPortalSession":
    case "billing.createPortalSession":
      return { url: "https://example.test/practice-billing" };
    case "suppliers.scrapeShopifyStore":
      b.supplierProducts = supplierFixtureProducts();
      return { supplierId: 1, imported: 1, success: true };
    case "supplierOrders.createSupplierCheckout": {
      const items = z
        .array(
          z.object({
            variantId: z.number().int().positive(),
            quantity: z.number().int().positive().max(100),
          })
        )
        .min(1)
        .parse(raw.items);
      if (new Set(items.map(i => i.variantId)).size !== items.length)
        throw new Error("Combine duplicate variants into a single quantity.");
      const products = b.supplierProducts ?? supplierFixtureProducts();
      const rows = items.map((i, n) => {
        const product = products.find((p: any) =>
          p.variants.some((v: any) => v.id === i.variantId)
        );
        const variant = product?.variants.find(
          (v: any) => v.id === i.variantId
        );
        if (!variant || variant.inventoryCount < i.quantity)
          throw new Error(
            "Practice stock changed. Reduce the quantity and retry."
          );
        return {
          id: n + 1,
          supplierProductId: product.id,
          variantId: variant.id,
          productTitle: product.title,
          variantTitle: variant.title,
          quantity: i.quantity,
          priceCents: variant.priceCents,
        };
      });
      const existing = (b.supplyOrders ?? []).find(
        (o: any) =>
          o.status === "pending" &&
          JSON.stringify(o.items) === JSON.stringify(rows)
      );
      if (existing)
        return {
          ...existing,
          orderId: existing.id,
          clientSecret: "cs_practice_supply",
          supplierCurrency: "AUD",
          exchangeRate: 1,
        };
      const subtotal = rows.reduce((n, i) => n + i.priceCents * i.quantity, 0),
        shippingRate = supplyRateFor(
          subtotal,
          typeof raw.shippingRateName === "string"
            ? raw.shippingRateName
            : undefined
        ),
        shipping = shippingRate.priceCents,
        fees = calculateTransactionFees(
          subtotal,
          resolvePaymentTier(c.settings.subscriptionTier)
        ),
        id = (b.supplyOrders?.length ?? 0) + 1;
      const order = {
        id,
        supplierId: 1,
        supplier,
        status: "pending",
        items: rows,
        subtotalCents: subtotal,
        platformFeeCents: fees.platformFeeCents,
        shippingCents: shipping,
        totalCents: subtotal + shipping + fees.platformFeeCents,
        currency: "AUD",
        shopifyDraftOrderId: null,
        shopifyDraftOrderName: null,
        createdAt: new Date().toISOString(),
      };
      b.supplyOrders = [...(b.supplyOrders ?? []), order];
      return {
        orderId: id,
        clientSecret: "cs_practice_supply",
        subtotalCents: subtotal,
        shippingCents: shipping,
        totalCents: subtotal + shipping + fees.platformFeeCents,
        platformFeeCents: fees.platformFeeCents,
        shippingRateName: shippingRate.name,
        supplierCurrency: "AUD",
        exchangeRate: 1,
        currency: "AUD",
        items: rows,
      };
    }
    case "supplierOrders.sendOrderToSupplier": {
      // a practice order never reaches a supplier; the refusal is the server's own shape
      const { orderId } = z
        .object({ orderId: z.number().int().positive() })
        .parse(raw);
      if (!(b.supplyOrders ?? []).some((o: any) => o.id === orderId))
        throw new PracticeRefusal(
          "NOT_FOUND",
          "This order could not be found."
        );
      throw new PracticeRefusal(
        "CONFLICT",
        "Practice orders are not sent to suppliers."
      );
    }
    case "supplierOrders.markSupplierOrderDelivered": {
      // as the server: the artist's own paid order, once; marking it again changes nothing
      const { orderId } = z
        .object({ orderId: z.number().int().positive() })
        .parse(raw);
      const order = (b.supplyOrders ?? []).find((o: any) => o.id === orderId);
      if (!order)
        throw new PracticeRefusal(
          "NOT_FOUND",
          "This order could not be found."
        );
      if (order.status !== "paid")
        throw new PracticeRefusal(
          "CONFLICT",
          "Only a paid order can be marked as arrived."
        );
      if (order.fulfilmentStatus !== "delivered") {
        const deliveredAt = new Date().toISOString();
        b.supplyOrders = b.supplyOrders.map((o: any) =>
          o.id === orderId
            ? { ...o, fulfilmentStatus: "delivered", deliveredAt }
            : o
        );
      }
      const stored = b.supplyOrders.find((o: any) => o.id === orderId);
      return {
        fulfilmentStatus: "delivered",
        deliveredAt: stored.deliveredAt,
      };
    }
    case "waitlist.offer":
      b.waitlist = [
        {
          id: 1,
          name: s.client.name,
          clientName: s.client.name,
          conversationId: 1,
          client: c.clients[0],
          clientId: c.clients[0].id,
          status: "offered",
          ...raw,
          // as the server: open for the hours chosen, never past the offered start
          expiresAt: offerExpiry(raw),
          offeredAt: new Date().toISOString(),
        },
      ];
      s.notifications.push("Practice waitlist offer · No message sent");
      return { success: true };
    case "waitlist.offerMany": {
      // as the server: one group for everyone sent it; anyone not waiting (or holding an offer whose
      // time has passed) is skipped and reported. Nothing reaches anyone.
      const rows: any[] = queryBusinessControl(s, "waitlist.list", {}, c);
      const ids: number[] = Array.isArray(raw?.ids) ? raw.ids.map(Number) : [];
      const offerGroupId = `practice-group-${Date.now()}`;
      const offeredAt = new Date().toISOString();
      const offered: number[] = [];
      const skipped: { id: number; reason: string }[] = [];
      const { ids: _ids, ...terms } = raw ?? {};
      const open = (r: any) =>
        r.status === "waiting" ||
        (r.status === "offered" &&
          !!r.expiresAt &&
          Date.parse(r.expiresAt) <= Date.now());
      for (const id of ids) {
        const row = rows.find(r => r.id === id);
        if (!row) skipped.push({ id, reason: "not_found" });
        else if (!open(row))
          skipped.push({
            id,
            reason: row.status === "offered" ? "live_offer" : "not_waiting",
          });
        else offered.push(id);
      }
      const expiresAt = offerExpiry(terms);
      b.waitlist = rows.map(r =>
        offered.includes(r.id)
          ? {
              ...r,
              ...terms,
              status: "offered",
              expiresAt,
              offerGroupId,
              offeredAt,
            }
          : r
      );
      if (offered.length)
        s.notifications.push(
          `Practice waitlist offer to ${offered.length} people · No message sent`
        );
      return { offerGroupId, offered, skipped };
    }
    case "waitlist.offerSlot": {
      // as the server: one group, one entry per person, shown to the artist as one row with its count
      // and discount (waitlist.list's slotGroupRows). Nothing reaches anyone.
      const people = slotAudienceOf(c, raw?.audience);
      if (!people.length)
        throw new Error("No one matches this audience. Choose another.");
      if (people.length > MAX_SLOT_PEOPLE)
        throw new Error(
          `This goes to more than ${MAX_SLOT_PEOPLE} people. Narrow who it goes to.`
        );
      const rows: any[] = queryBusinessControl(s, "waitlist.list", {}, c);
      const offerGroupId = `practice-slot-${Date.now()}`;
      const list = Number(raw?.listEstimateCents) || 0;
      const estimate = Number(raw?.estimateCents) || 0;
      b.waitlist = [
        ...rows,
        {
          id: Math.max(0, ...rows.map(r => Number(r.id) || 0)) + 1,
          conversationId: 1,
          name: `${people.length} ${people.length === 1 ? "person" : "people"}`,
          note: "",
          status: "offered",
          source: "slot_offer",
          startsAt: raw?.startsAt,
          durationMinutes: raw?.durationMinutes,
          estimateCents: estimate,
          depositCents: raw?.depositCents,
          listEstimateCents: list,
          serviceName: raw?.serviceName ?? null,
          expiresAt: offerExpiry(raw),
          expired: false,
          offerGroupId,
          offeredAt: new Date().toISOString(),
          slot: {
            count: people.length,
            paying: 0,
            listEstimateCents: list,
            discountCents: Math.max(0, list - estimate),
          },
        },
      ];
      s.notifications.push(
        `Practice last-minute time to ${people.length} people · No message sent`
      );
      return { offerGroupId, count: people.length };
    }
    case "waitlist.withdrawOffer": {
      // as the server: offered entries go back to waiting with their offer cleared; one already
      // paying is refused, and the thread is where its quote is withdrawn. A last-minute slot is
      // cancelled instead (its people never joined the waitlist), so it leaves the list.
      const rows: any[] = queryBusinessControl(s, "waitlist.list", {}, c);
      const mine = rows.filter(r =>
        raw?.offerGroupId
          ? r.offerGroupId === raw.offerGroupId
          : r.id === Number(raw?.id)
      );
      const stillPaying = mine.filter(r => r.status === "accepted").length;
      const open = mine.filter(r => r.status === "offered");
      if (!open.length)
        throw new Error(
          stillPaying
            ? "They have started paying; withdraw the quote in the thread instead."
            : "This offer has already closed."
        );
      const withdrawn = open.map(r => r.id);
      b.waitlist = rows.filter(
        r => !(withdrawn.includes(r.id) && r.source === "slot_offer")
      );
      b.waitlist = b.waitlist.map((r: any) =>
        withdrawn.includes(r.id)
          ? {
              ...r,
              status: "waiting",
              startsAt: null,
              durationMinutes: null,
              estimateCents: null,
              depositCents: null,
              expiresAt: null,
              offerGroupId: null,
              offeredAt: null,
            }
          : r
      );
      return { withdrawn, stillPaying };
    }
    case "waitlist.leave":
      b.waitlist = [];
      return { success: true };
    case "waitlist.accept": {
      // the client takes the offered time and pays its deposit: a sitting of its own, beside whatever
      // is already booked
      const rows: any[] = queryBusinessControl(s, "waitlist.list", {}, c);
      const entry = rows.find(
        r =>
          r.status === "offered" &&
          !r.expired &&
          r.startsAt &&
          (raw?.id === undefined || r.id === Number(raw.id))
      );
      if (!entry) throw new PracticeRefusal("CONFLICT", WORDS.offerGone);
      const ledger = practiceLedger(s, c);
      const start = Date.parse(entry.startsAt);
      const ids = bookSittings(s, [
        {
          planId: null,
          sessionIndex: 1,
          sessionTotal: 1,
          projectName: entry.serviceName ?? "Full-day tattoo",
          title: entry.serviceName ?? "Full-day tattoo",
          startsAt: new Date(start).toISOString(),
          endsAt: new Date(
            start + (Number(entry.durationMinutes) || 480) * 60000
          ).toISOString(),
          timeZone: getBusinessTimezone(c.settings?.timeZone),
          estimateCents: Number(entry.estimateCents) || 0,
          originalEstimateCents: null,
          depositCents: Number(entry.depositCents) || 0,
          paidCents: Number(entry.depositCents) || 0,
        },
      ]);
      recordCardPayment(s, c, ledger, {
        type: "deposit",
        amountCents: Number(entry.depositCents) || 0,
        sittings: practiceSessions(s).filter(a => ids.includes(a.id)),
      });
      b.waitlist = rows.filter(r => r.id !== entry.id);
      return { success: true, clientSecret: "cs_practice_waitlist" };
    }
    case "instagram.startImport":
      b.instagram = {
        id: 1,
        status: "completed",
        progress: 100,
        totalPosts: 3,
        processedPosts: 3,
        importedCount: 3,
        skippedCount: 0,
        createdAt: new Date().toISOString(),
      };
      b.portfolio = Array.from({ length: 3 }, (_, i) => ({
        id: i + 1,
        imageUrl: PRACTICE_REFERENCE,
        displayUrl: PRACTICE_REFERENCE,
        description: `Fictional Instagram tattoo ${i + 1}`,
        mediaType: "image",
      }));
      return { jobId: 1, id: 1 };
    case "instagram.stopImport":
      if (b.instagram) b.instagram.status = "cancelled";
      return { success: true };
    case "dataImport.preview": {
      const input = importInputSchema.parse(raw);
      return input.rows.map((r, i) => ({
        sourceRow: r.sourceRow ?? i + 2,
        index: i,
        name: r.name,
        status: !r.name
          ? "invalid"
          : i > 0 && r.email === input.rows[0].email
            ? "duplicate"
            : "new",
        detail: !r.name
          ? "Name required"
          : i > 0 && r.email === input.rows[0].email
            ? "Duplicate practice row"
            : "Ready for mock import",
      }));
    }
    case "dataImport.commit": {
      const input = importInputSchema.parse(raw);
      b.clients ??= structuredClone(c.clients);
      const rows = input.rows.map((r, i) => {
        const existing = b.clients.some(
          (p: any) => r.email && p.email === r.email
        );
        if (!existing)
          b.clients.push({
            id: `practice-import-${b.clients.length}`,
            name: r.name,
            email: r.email,
            phone: r.phone,
            role: "client",
            city: "Brisbane",
            bookings: 0,
            lifetimePaid: 0,
            inactiveDays: 0,
          });
        return {
          sourceRow: r.sourceRow ?? i + 2,
          index: i,
          name: r.name,
          status: existing ? "duplicate" : "imported",
          detail: existing
            ? "Already in practice clients"
            : "Added to private practice clients",
        };
      });
      return {
        rows,
        imported: rows.filter(r => r.status === "imported").length,
        skipped: rows.filter(r => r.status === "duplicate").length,
      };
    }
    case "payouts.refundTransaction":
      return refundLedgerRow(s, c, raw);
    case "waitlist.join": {
      const { result, rows } = joinWaitlist(
        s,
        c,
        queryBusinessControl(s, "waitlist.list", {}, c),
        raw
      );
      b.waitlist = rows;
      return result;
    }
    case "waitlist.takeAsMove": {
      const { result, rows } = takeAsMove(
        s,
        c,
        queryBusinessControl(s, "waitlist.list", {}, c),
        raw
      );
      b.waitlist = rows;
      return result;
    }
    case "billing.changeArtistPlan":
      // no Stripe: the practice plan only records the choice
      return changeArtistPlan(s, raw);
    case "dashboard.recordManualPayment":
      return recordManualPayment(s, c, raw, practiceLedger(s, c));
    case "artistSettings.testExternalCalendarUrl":
      return {
        success: true,
        eventCount: 1,
        message: "Fixture calendar reachable (simulation only)",
      };
    case "appointments.deleteProposal":
      // only a quote still waiting: a paid sitting is never taken back this way
      if (!["pending", "lapsed"].includes(planStatus(s) ?? ""))
        throw new PracticeRefusal("BAD_REQUEST", WORDS.planNotPending);
      setQuoteStatus(s, "withdrawn");
      return { success: true };
    case "appointments.bookProject":
      throw new Error(
        "Use the practice booking wizard to create this project with its scheduling and price rules."
      );
    default:
      throw new Error(`Unregistered practice mutation: ${path}`);
  }
}
