import {
  PRACTICE_ARTIST,
  PRACTICE_CHECK_INS,
  PRACTICE_CLIENT,
  PRACTICE_CLIENTS,
  PRACTICE_SETTINGS as defaultSettings,
  PRACTICE_ARTIST_PROFILE as artist,
} from "./practiceFixtures";
export {
  PRACTICE_ARTIST,
  PRACTICE_CLIENT,
  PRACTICE_CLIENTS,
} from "./practiceFixtures";
import {
  BUSINESS_QUERIES,
  BUSINESS_MUTATIONS,
  queryBusinessControl,
  mutateBusinessControl,
  notesOf,
  practiceCancellationPolicy,
} from "./practiceBusinessControls";
import {
  calculateProjectDates,
  parseWorkSchedule,
} from "./bookingAvailability";
import { PRACTICE_CHAPTERS } from "./practice";
import { calculateTransactionFees, resolvePaymentTier } from "./fees";
import { OutsideHoursError, unconfirmedOutsideHours } from "./businessHours";
import { healingDay, STANDARD_PLAN_DAYS } from "./healingDay";
import { isWallpaperId } from "./wallpapers";
/** Adapter for real artist controls. All operations terminate in the private practice record. */
import { z } from "zod";
import {
  offerRulesSchema,
  audienceSchema,
  quoteOffer,
  offerEligibility,
} from "./offerRules";
import { type PracticeState } from "./practice";
import { PRACTICE_REFERENCE } from "./practiceMedia";
export { PRACTICE_REFERENCE } from "./practiceMedia";
import {
  PracticeRefusal,
  WORDS,
  arrivalRefusal,
  askToMove,
  block,
  cancelProject,
  cancelRefusal,
  cancelSittings,
  cleanReason,
  closeMoves,
  conversationIdOf,
  createClient,
  formatWhen,
  freeStarts,
  getMove,
  isBooked,
  listMoves,
  markNoShow,
  planSignature,
  planStatus,
  practiceBusy,
  refundMoney,
  remindQuote,
  removeClient,
  resolveMove,
  setClientTag,
  tagsOf,
  threadLine,
  withdrawQuote,
} from "./practiceTwins";
import {
  refundLedgerRow,
  practiceLedger,
  practiceUsualOrder,
  savePracticeUsualOrder,
} from "./practiceBusinessControls";
export { PracticeRefusal } from "./practiceTwins";
import { clientGlance } from "./clientGlance";
import { getBusinessTimezone } from "./utils/timezone";
const confirmedKeys = (raw: any): string[] =>
  Array.isArray(raw?.confirmedOutsideHours)
    ? raw.confirmedOutsideHours.filter((k: unknown) => typeof k === "string")
    : [];
const splitCents = (total: number, count: number, index: number) =>
  Math.floor(total / count) + (index < total % count ? 1 : 0);
export const CONTROL_QUERIES = [
  ...BUSINESS_QUERIES,
  "artistSettings.getStripeConnectStatus",
  "artistSettings.getStripeOnboardingConfig",
  "artistSettings.getPayoutSchedule",
  "auth.me",
  "artistSettings.get",
  "artistSettings.getPublicByArtistId",
  "conversations.getClients",
  "conversations.getById",
  "conversations.list",
  "conversations.search",
  "messages.list",
  "quickActions.list",
  "consultations.list",
  "offers.conversation",
  "offers.list",
  "offers.audience",
  "offers.audienceClients",
  "offers.deliveryActivity",
  "projects.summary",
  "projects.clientWorkspace",
  "projects.clientConversationSummary",
  "booking.checkAvailability",
  "forms.getTemplates",
  "forms.getProcedureLogs",
  "forms.getPendingForms",
  "forms.getByAppointment",
  "sessionPlans.getByConversation",
  "sessionPlans.getById",
  "designBrief.get",
  "designBrief.generate",
  "reschedules.get",
  "reschedules.list",
  "reschedules.freeStarts",
  "clientProfile.getConsentForms",
  // batch 10: the artist's usual supply order
  "supplierOrders.getUsualOrder",
] as const;
export const CONTROL_MUTATIONS = [
  ...BUSINESS_MUTATIONS,
  "conversations.getOrCreate",
  "conversations.createClient",
  "conversations.markAsRead",
  "conversations.pinConsultation",
  "messages.send",
  "messages.markRead",
  "messages.updateMetadata",
  "messages.delete",
  "messages.declineProposal",
  "sessionPlans.create",
  "sessionPlans.decline",
  "sessionPlans.remind",
  "sessionPlans.withdraw",
  "reschedules.ask",
  "reschedules.resolve",
  "safety.block",
  "safety.unblock",
  "safety.report",
  "clientProfile.setClientTag",
  "conversations.removeClient",
  "artistSettings.refreshStripeConnectStatus",
  "artistSettings.connectStripe",
  "artistSettings.submitStripeOnboarding",
  "artistSettings.updatePayoutSchedule",
  "artistSettings.disconnectStripe",
  "artistSettings.upsert",
  "offers.save",
  "offers.archive",
  "offers.issue",
  "offers.declineConversation",
  "clientProfile.addClientNote",
  "projects.rename",
  "projects.nameProject",
  "forms.updateTemplates",
  "forms.remind",
  "appointments.update",
  "appointments.reschedule",
  "appointments.cancelSession",
  "appointments.cancelProjectSessions",
  "dashboard.requestPayment",
  "dashboard.resendPaymentRequest",
  "designBrief.generate",
  "designBrief.regenerate",
  // batch 10: the artist's usual supply order
  "supplierOrders.setUsualOrder",
] as const;
/** Booking states with the client in the chair: the server reads these as confirmed and arrived. */
const ARRIVED_STATES = ["arrived", "in progress", "in_progress"];
/**
 * What the server keeps for an arrival and a finish (appointments.clientArrived and actualStartTime;
 * a finish sets status completed and actualEndTime). Arrival stays recorded after the balance request
 * and the finish, as it does on the server; Undo clears clientArrived but, like the server, leaves the
 * start time. Practice tracks one sitting at a time: the one marked, else the first.
 */
function arrivalOf(s: PracticeState, id: number, startsAt: string) {
  const box = s.sandbox ?? {};
  const status = s.booking.status;
  const arrival = box.arrival as
    | { id: number; at: string; undone?: boolean }
    | undefined;
  const finished = box.finished as { id: number; at: string } | undefined;
  const inChair = ARRIVED_STATES.includes(status);
  const recorded = !!arrival && !arrival.undone;
  const arrived = inChair
    ? (recorded ? arrival!.id : 1) === id
    : recorded && arrival!.id === id && status !== "cancelled";
  const done =
    !!finished &&
    finished.id === id &&
    ["awaiting final payment", "completed"].includes(status);
  return {
    arrived,
    done,
    clientArrived: arrived ? 1 : 0,
    actualStartTime:
      arrival?.id === id ? arrival.at : arrived ? startsAt : null,
    actualEndTime: done ? finished!.at : null,
  };
}
/** Arrival and finish times: the server's calendar rows carry them, its project summary does not. */
const withoutArrival = (sessions: ReturnType<typeof practiceSessions>) =>
  sessions.map(
    ({ clientArrived, actualStartTime, actualEndTime, ...row }) => row
  );
export function practiceSessions(s: PracticeState) {
  const count = s.booking.dates.length;
  const items = s.sandbox?.plans?.[0]?.items ?? [];
  const preservePrices =
    items.length === count &&
    items.reduce((sum: number, item: any) => sum + item.estimateCents, 0) ===
      s.booking.price;
  const preserveDeposits =
    items.length === count &&
    items.reduce((sum: number, item: any) => sum + item.depositCents, 0) ===
      s.booking.deposit;
  // what was recorded or refunded on one sitting stays on that sitting; the rest is shared out
  const own = (s.sandbox?.sittingMoney ?? {}) as Record<string, number>;
  const shared =
    s.booking.paid -
    Object.values(own).reduce((sum, cents) => sum + (Number(cents) || 0), 0);
  const paidOf = (i: number) =>
    Math.max(0, splitCents(shared, count, i) + (Number(own[i + 1]) || 0));
  return s.booking.dates.map((date, i) => {
    // a sitting whose times appointments.update changed (Add an hour) keeps them
    const changed = s.sandbox?.sittingTimes?.[i + 1];
    // a sitting cancelled or marked a no-show on its own
    const override = s.sandbox?.sittingStatus?.[i + 1] as string | undefined;
    const startsAt =
      changed?.startsAt ??
      s.sandbox?.plans?.[0]?.items?.[i]?.startsAt ??
      `${date}T09:00:00+10:00`;
    const endsAt =
      changed?.endsAt ??
      s.sandbox?.plans?.[0]?.items?.[i]?.endsAt ??
      `${date}T17:00:00+10:00`;
    const arrival = arrivalOf(s, i + 1, startsAt);
    return {
      id: i + 1,
      artistId: PRACTICE_ARTIST,
      clientId: PRACTICE_CLIENT,
      conversationId: 1,
      sessionPlanId: s.sandbox?.plans?.[0]?.id ?? 1,
      sessionIndex: i + 1,
      sessionTotal: count,
      projectName: s.sandbox?.projectName ?? "Botanical forearm",
      title: s.sandbox?.projectName ?? "Full-day tattoo",
      startsAt,
      endsAt,
      startTime: startsAt,
      endTime: endsAt,
      timeZone: s.sandbox?.timeZone ?? "Australia/Brisbane",
      status: override
        ? override
        : arrival.done
        ? "completed"
        : [
              ...ARRIVED_STATES,
              "awaiting final payment",
              "change awaiting client approval",
            ].includes(s.booking.status)
          ? "confirmed"
          : s.booking.status === "completed"
            ? "completed"
            : s.booking.status === "cancelled" ||
                s.booking.status === "declined"
              ? "cancelled"
              : "confirmed",
      estimateCents: preservePrices
        ? items[i].estimateCents
        : splitCents(s.booking.price, count, i),
      expectedCents: preservePrices
        ? items[i].estimateCents
        : splitCents(s.booking.price, count, i),
      paidCents: paidOf(i),
      remainingCents:
        (preservePrices
          ? items[i].estimateCents
          : splitCents(s.booking.price, count, i)) - paidOf(i),
      depositCents: preserveDeposits
        ? items[i].depositCents
        : splitCents(s.booking.deposit, count, i),
      durationMinutes: changed
        ? Math.round((Date.parse(endsAt) - Date.parse(startsAt)) / 60000)
        : (s.sandbox?.plans?.[0]?.items?.[i]?.durationMinutes ?? 480),
      formsStatus: s.booking.forms,
      // the link is on the sitting it was sent for
      pendingRequest:
        s.booking.status === "awaiting final payment" &&
        (s.sandbox?.request?.appointmentId ?? 1) === i + 1
          ? {
              id: 1,
              amountCents: s.booking.price - s.booking.paid,
              expiresAt: null,
              // the artist's tracking, as projects.summary gives it: when it went and how often
              createdAt: s.sandbox?.request?.firstSentAt ?? null,
              lastSentAt: s.sandbox?.request?.sentAt ?? null,
              sendCount: s.sandbox?.request?.sendCount ?? 1,
              seenAt: null,
            }
          : null,
      clientArrived: arrival.clientArrived,
      actualStartTime: arrival.actualStartTime,
      actualEndTime: arrival.actualEndTime,
    };
  });
}
const conversation = (s: PracticeState) => ({
  id: 1,
  artistId: PRACTICE_ARTIST,
  clientId: PRACTICE_CLIENT,
  otherUser: { ...PRACTICE_CLIENTS[0], name: s.client.name },
  artist,
  client: PRACTICE_CLIENTS[0],
  unreadCount: 1,
  // as the server: the newest message, so the inbox and Home show its words, not a placeholder
  lastMessage: messages(s).at(-1) ?? null,
  pinnedConsultationId: null,
});
const encodeMetadata = (value: unknown) =>
  value == null
    ? null
    : typeof value === "string"
      ? value
      : JSON.stringify(value);
const messages = (s: PracticeState) =>
  s.messages.map((m, i) => ({
    id: i + 1,
    conversationId: 1,
    senderId: m.from === "Artist" ? PRACTICE_ARTIST : PRACTICE_CLIENT,
    content:
      s.client.reference && /reference|fixture/i.test(m.text)
        ? PRACTICE_REFERENCE
        : m.text,
    messageType:
      s.sandbox?.messageDetails?.[i]?.messageType ??
      (s.client.reference && /reference|fixture/i.test(m.text)
        ? "image"
        : "text"),
    createdAt: new Date(
      Date.now() - (s.messages.length - i) * 60000
    ).toISOString(),
    metadata: encodeMetadata(
      s.sandbox?.messageDetails?.[i]?.metadata ??
        (s.client.reference && /reference|fixture/i.test(m.text)
          ? { imageUrl: PRACTICE_REFERENCE }
          : null)
    ),
    readBy: JSON.stringify([PRACTICE_CLIENT, PRACTICE_ARTIST]),
    sender: m.from === "Artist" ? artist : PRACTICE_CLIENTS[0],
  }));
/**
 * conversations.search on the practice thread: written text only, newest first, matched as MySQL's
 * default collation does (ignoring case), with the server's snippet (server/routers/conversations.ts).
 */
const SNIPPET_MAX = 140;
function practiceSnippet(content: string, q: string) {
  const chars = Array.from(content.replace(/\s+/g, " ").trim());
  if (chars.length <= SNIPPET_MAX) return chars.join("");
  const lower = chars.map(c => c.toLowerCase());
  const needle = Array.from(q.trim().replace(/\s+/g, " ")).map(c =>
    c.toLowerCase()
  );
  const found = lower.findIndex((_, i) =>
    needle.every((c, j) => lower[i + j] === c)
  );
  const at = Math.max(0, found);
  let start = Math.max(
    0,
    Math.min(
      at - Math.floor((SNIPPET_MAX - needle.length) / 2),
      chars.length - SNIPPET_MAX
    )
  );
  let end = start + SNIPPET_MAX;
  const lead = start > 0;
  const tail = end < chars.length;
  if (lead) start += 1;
  if (tail) end -= 1;
  return `${lead ? "…" : ""}${chars.slice(start, end).join("").trim()}${tail ? "…" : ""}`;
}
function searchMessages(s: PracticeState, input: any) {
  const q = typeof input?.q === "string" ? input.q.trim() : "";
  const limit = input?.limit ?? 20;
  if (
    q.length < 2 ||
    q.length > 100 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50
  )
    throw new PracticeRefusal(
      "BAD_REQUEST",
      "Search for 2 to 100 characters, up to 50 results."
    );
  const needle = q.toLowerCase();
  return messages(s)
    .filter(
      m => m.messageType === "text" && m.content.toLowerCase().includes(needle)
    )
    .reverse()
    .slice(0, limit)
    .map(m => ({
      messageId: m.id,
      conversationId: m.conversationId,
      createdAt: m.createdAt,
      fromMe: m.senderId === PRACTICE_ARTIST,
      snippet: practiceSnippet(m.content, q),
    }));
}
const people = (s: PracticeState) =>
  (s.sandbox?.clients ?? PRACTICE_CLIENTS).map((p: any) =>
    p.id === PRACTICE_CLIENT
      ? {
          ...p,
          name: s.client.name,
          city: s.client.city,
          ...s.sandbox?.clientProfile,
        }
      : p
  );
/* ---------------------------------------------------------------- People sample data
   conversations.getClients and projects.clientWorkspace as the server shapes them: tlv in whole
   dollars, and contact details held back (profileAvailable false) for someone who has not yet
   replied, booked or paid. Sam Chen is that person here. */
const HELD_BACK = new Set(["practice-sam"]);
/** A note id not used before: one past the highest, so a removal never frees an id for reuse. */
const nextNoteId = (notes: any[]) =>
  `practice-note-${
    notes.reduce((top: number, n: any) => {
      const k = Number(/^practice-note-(\d+)$/.exec(String(n.id))?.[1] ?? 0);
      return Math.max(top, k);
    }, 0) + 1
  }`;
const peopleList = (s: PracticeState) => {
  // as the server: a confirmed sitting that has not started yet
  const now = Date.now();
  const upcoming = new Set(
    practiceSessions(s)
      .filter(a => a.status === "confirmed" && Date.parse(a.startsAt) > now)
      .map(a => a.clientId)
  );
  return people(s).map((p: any) => {
    const profileAvailable = !HELD_BACK.has(p.id);
    return {
      id: p.id,
      name: p.name,
      email: profileAvailable ? (p.email ?? null) : null,
      phone: profileAvailable ? (p.phone ?? null) : null,
      city: profileAvailable ? (p.city ?? null) : null,
      country: null,
      gender: null,
      birthday: profileAvailable ? (p.birthday ?? null) : null,
      avatar: p.avatar ?? null,
      tlv: Math.round((p.lifetimePaid ?? 0) / 100),
      sittings: p.bookings ?? 0,
      hasUpcoming: upcoming.has(p.id),
      // conversations.getClients' People fields; practice has no unconfirmed booking, quote or
      // waitlist place of its own to report here
      hasPendingBooking: false,
      addedAt: p.addedAt ?? null,
      project: null,
      quoteSent: false,
      onWaitlist: false,
      hasLead: p.id === PRACTICE_CLIENT,
      hasPushSubscription: false,
      profileAvailable,
      // the artist's own private tags (clientProfile.setClientTag); never sent to a client
      tags: tagsOf(s, p.id),
    };
  });
};
/** A refusal shaped as the server sends it, so the app reads its code as it would a live one. */
const refusal = (
  code: ConstructorParameters<typeof PracticeRefusal>[0],
  message: string
) => new PracticeRefusal(code, message);
/**
 * projects.clientWorkspace's At a glance facts for the practice client, from the practice records as
 * the server reads its own (shared/clientGlance): the request, the quote, booked sittings, the open
 * link, a move they asked for and who wrote last. Someone else in the list has only their records.
 */
const practiceGlance = (
  s: PracticeState,
  id: string,
  profileAvailable: boolean
) => {
  const own = id === PRACTICE_CLIENT;
  const box = s.sandbox ?? {};
  const now = Date.now();
  const thread = own ? messages(s) : [];
  // as the server: there are sittings only once the quote is accepted
  const sittings = own && isBooked(s) ? practiceSessions(s) : [];
  const finished = box.finished as { id: number; at: string } | undefined;
  return clientGlance({
    now,
    timeZone: getBusinessTimezone(
      box.settings?.timeZone ??
        (defaultSettings as { timeZone?: string }).timeZone
    ),
    profileAvailable,
    artistId: PRACTICE_ARTIST,
    clientId: id,
    // the practice request (funnel.getLead)
    leads: own
      ? [
          {
            id: 1,
            status: box.leadStatus ?? "new",
            stylePreferences: ["Black and grey"],
            estimatedSize: null,
            placement: null,
            projectDescription:
              s.client.brief || "Black and grey botanical forearm",
            createdAt: null,
          },
        ]
      : [],
    firstClientText:
      thread.find(m => m.senderId === id && m.messageType === "text")
        ?.content ?? null,
    plans: own
      ? ((box.plans ?? []) as any[]).map((plan: any) => ({
          id: plan.id,
          status: planStatus(s, plan, now) ?? "pending",
          expiresAt: plan.expiresAt ?? null,
          createdAt: plan.createdAt ?? null,
          acceptedAt: plan.acceptedAt ?? null,
          source: plan.source ?? "quote",
        }))
      : [],
    sittings: sittings.map(a => ({
      id: a.id,
      startTime: a.startsAt,
      endTime: a.endsAt,
      status: a.status,
      paidCents: a.paidCents,
      remainingCents: Math.max(0, a.remainingCents),
      completedAt: finished?.id === a.id ? finished.at : null,
      sessionPlanId: a.sessionPlanId,
    })),
    // as clientWorkspace's forms: practice issues none of its own
    forms: [],
    paymentLinks: sittings
      .filter(a => a.pendingRequest)
      .map(a => ({
        id: a.pendingRequest!.id,
        status: "pending",
        amountCents: a.pendingRequest!.amountCents,
        expiresAt: a.pendingRequest!.expiresAt,
        createdAt: a.pendingRequest!.createdAt,
        lastSentAt: a.pendingRequest!.lastSentAt,
        seenAt: a.pendingRequest!.seenAt,
      })),
    moves: own
      ? ((box.moves ?? []) as any[]).map((move: any) => ({
          id: move.id,
          appointmentId: move.appointmentId,
          status: move.status,
          initiator: move.initiator ?? "client",
          startsAt: move.startsAt,
          expiresAt: move.expiresAt,
        }))
      : [],
    messages: thread.map(m => ({
      id: m.id,
      senderId: m.senderId,
      messageType: m.messageType,
      createdAt: m.createdAt,
    })),
  });
};
const clientWorkspace = (s: PracticeState, input: any) => {
  const id = input?.clientId ?? PRACTICE_CLIENT;
  const found = peopleList(s).find((p: any) => p.id === id);
  const own = id === PRACTICE_CLIENT;
  // the server answers only for someone the artist has a conversation with
  if (!found && !own)
    throw refusal("FORBIDDEN", "This client is not in your client list.");
  return {
    client: own
      ? PRACTICE_CLIENTS[0]
      : found && {
          id: found.id,
          name: found.name,
          email: found.email,
          phone: found.phone,
          avatar: found.avatar,
          birthday: found.birthday,
        },
    profileAvailable: found?.profileAvailable ?? own,
    tags: tagsOf(s, id),
    keptEmail: found?.email ?? null,
    // stays put when someone else is removed (practiceTwins.conversationIdOf)
    conversationId: conversationIdOf({ clients: people(s) }, id),
    sessions: own ? withoutArrival(practiceSessions(s)) : [],
    notes: notesOf(s, id),
    forms: [],
    glance: practiceGlance(s, id, found?.profileAvailable ?? own),
  };
};
/**
 * projects.clientConversationSummary for practice: a fixed sample of the AI summary, so the card
 * shows how it reads. Practice never calls the AI. Null for anyone but the practice client, and when
 * their details are held back, as the server answers.
 */
const practiceConversationSummary = (s: PracticeState, input: any) => {
  const id = input?.clientId ?? PRACTICE_CLIENT;
  const found = peopleList(s).find((p: any) => p.id === id);
  const own = id === PRACTICE_CLIENT;
  if (!found && !own)
    throw refusal("FORBIDDEN", "This client is not in your client list.");
  if (!own || (found?.profileAvailable ?? own) === false) return null;
  const firstName = (s.client.name || "").trim().split(/\s+/)[0] || "They";
  // only what the seeded practice thread says, as the real summary may only say what the messages do
  return {
    idea: "A black and grey botanical tattoo on the forearm.",
    points: ["Hoping to do it in one full-day sitting"],
    next: `Artist and ${firstName} to talk through the design in the thread`,
    writtenAt: new Date(Date.now() - 4 * 60_000).toISOString(),
  };
};
const audience = (s: PracticeState, raw: unknown) => {
  const f = audienceSchema.parse(raw ?? {});
  return people(s).filter(
    (c: any) =>
      (!f.clientIds || f.clientIds.includes(c.id)) &&
      (!f.clientId || f.clientId === c.id) &&
      c.lifetimePaid >= f.minSpendCents &&
      c.bookings >= f.minBookings &&
      c.inactiveDays >= f.inactiveDays &&
      (!f.city || c.city === f.city) &&
      (!f.birthdayMonth || c.birthdayMonth === f.birthdayMonth)
  );
};
/** What every twin reads: the practice artist, people, sittings, thread and settings. */
const contextOf = (s: PracticeState) => {
  const box = s.sandbox ?? {};
  return {
    artist: { ...artist, ...box.artist },
    clients: people(s),
    sessions: practiceSessions(s),
    messages: messages(s),
    settings: { ...defaultSettings, ...box.settings },
  };
};
/** An instant as ISO, or null when it is missing or not a time (the server's isoOrNull). */
const isoOrNull = (value: unknown) => {
  if (value == null || value === "") return null;
  const at = new Date(value as string);
  return Number.isFinite(+at) ? at.toISOString() : null;
};
/**
 * A quote as the server reads it back: the current one, or one it replaced, with its deadline as
 * sessionPlans.withDeadline gives it (expiresAt as ISO, null when nothing is held; lapsed when closed
 * as lapsed or its hold has run out).
 */
const planView = (s: PracticeState, plan: any) => {
  const status = planStatus(s, plan);
  const depositTotalCents =
    plan === s.sandbox?.plans?.[0] ? s.booking.deposit : plan.depositTotalCents;
  return {
    ...plan,
    totalEstimateCents:
      plan === s.sandbox?.plans?.[0]
        ? s.booking.price
        : plan.totalEstimateCents,
    depositTotalCents,
    // as sessionPlans.create stores it: the client's booking fee on the deposit, on the artist's plan
    platformFeeCents:
      plan.platformFeeCents ??
      calculateTransactionFees(
        depositTotalCents ?? 0,
        resolvePaymentTier(
          ({ ...defaultSettings, ...s.sandbox?.settings } as any)
            .subscriptionTier
        )
      ).platformFeeCents,
    status,
    expiresAt: isoOrNull(plan.expiresAt),
    lapsed: status === "lapsed",
  };
};
/* ---------------------------------------------------------------- batch 6 to 10 reads
   What sessionPlans.getById, aftercare.checkIns and supplierOrders.getUsualOrder add, worked out from
   the practice record alone. */
const sum = (rows: number[]) => rows.reduce((n, cents) => n + cents, 0);
/**
 * The offer on the current quote as getById's offerSummary sends it: the price and deposit before the
 * offer, whole and per sitting (matched by item id), and what it took off. Null with no offer on it,
 * and for a quote it replaced.
 */
function offerSummaryOf(s: PracticeState, plan: any) {
  const b = s.sandbox ?? {};
  const applied = b.appliedOffer;
  if (!applied || plan !== b.plans?.[0]) return null;
  const items: any[] = plan.items ?? [];
  const prices: unknown[] = b.originalPrices ?? [];
  const deposits: unknown[] = b.originalDeposits ?? [];
  const cents = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : null;
  const whole = (rows: unknown[]) =>
    rows.length === items.length && rows.every(v => cents(v) !== null)
      ? sum(rows as number[])
      : null;
  return {
    offerId: applied.offerId,
    originalTotalEstimateCents: whole(prices),
    discountCents: applied.discountCents ?? 0,
    creditCents: applied.creditCents ?? 0,
    originalDepositTotalCents: whole(deposits),
    items: items.map((item, i) => ({
      id: item.id,
      originalDepositCents: cents(deposits[i]),
      depositCents: item.depositCents,
    })),
  };
}
/**
 * The client's forms still to sign for the current quote's sittings, as getById counts them: only once
 * the deposit has booked them, and only on a sitting still to come. Practice issues one form, on the
 * first sitting.
 */
function unsignedFormsOf(s: PracticeState, plan: any) {
  if (plan !== s.sandbox?.plans?.[0] || !isBooked(s))
    return { unsignedFormCount: 0, unsignedFormAppointmentId: null };
  const now = Date.now();
  const waiting =
    s.booking.forms === "issued"
      ? practiceSessions(s).filter(
          a =>
            a.id === 1 &&
            ["pending", "confirmed"].includes(a.status) &&
            Date.parse(a.startsAt) > now
        )
      : [];
  return {
    unsignedFormCount: waiting.length,
    unsignedFormAppointmentId: waiting[0]?.id ?? null,
  };
}
/** The quote that replaced a withdrawn one in a single step (its message names replacesPlanId). */
function replacedByOf(s: PracticeState, plan: any): number | null {
  if (planStatus(s, plan) !== "withdrawn") return null;
  const details = Object.values(s.sandbox?.messageDetails ?? {}) as any[];
  const found = details.find(
    d =>
      d?.metadata?.type === "session_plan" &&
      d.metadata.replacesPlanId === plan.id
  );
  return found?.metadata?.sessionPlanId ?? null;
}
/** sessionPlans.getById: the plan view with everything the pay and thread screens read. */
const planDetail = (s: PracticeState, plan: any) => ({
  ...planView(s, plan),
  offerSummary: offerSummaryOf(s, plan),
  cancellationPolicy: practiceCancellationPolicy(s),
  replacedBy: replacedByOf(s, plan),
  ...unsignedFormsOf(s, plan),
});
const DAY_MS = 86400000;
/**
 * aftercare.checkIns on a practice sitting: the fixture check-ins once it is finished, only for the
 * healing days that have come, oldest first, each stamped on its own day. A sitting not finished (or
 * cancelled) has none, as a real one starts.
 */
function practiceCheckIns(s: PracticeState, input: any) {
  const id = input?.appointmentId;
  if (!Number.isInteger(id) || id < 1)
    throw refusal("BAD_REQUEST", "Choose a sitting.");
  const sitting = practiceSessions(s).find(a => a.id === id);
  if (!sitting) throw refusal("NOT_FOUND", "This sitting could not be found.");
  if (sitting.status !== "completed") return [];
  const now = new Date();
  const healing = healingDay(
    {
      actualEndTime: sitting.actualEndTime,
      endTime: sitting.endsAt,
      timeZone: sitting.timeZone,
    },
    STANDARD_PLAN_DAYS,
    now
  );
  if (!healing) return [];
  return PRACTICE_CHECK_INS.filter(row => row.day <= healing.day).map(row => ({
    day: row.day,
    state: row.state,
    note: row.note,
    createdAt: new Date(
      Math.min(+now, +healing.finishedAt + (row.day - 1) * DAY_MS + 60 * 60000)
    ).toISOString(),
  }));
}
/**
 * supplierOrders.getUsualOrder: lane b10-supplies-usual's twin (sandbox.supplyUsual) answers it, the same
 * record its reorder suggestions read cover hours from. A missing or invalid supplier is refused first,
 * as the server's input check does.
 */
function usualOrderOf(s: PracticeState, input: any) {
  const supplierId = input?.supplierId;
  if (!Number.isInteger(supplierId) || supplierId < 1)
    throw refusal("BAD_REQUEST", "Choose a supplier.");
  return practiceUsualOrder(s, { supplierId });
}
/** Switches the server stores as 1 or 0 from a number; anything else is refused as the server would. */
const ZERO_ONE_KEYS = ["showStudioAddress", "emailSupplierOrders"] as const;
export function queryPracticeControl(
  s: PracticeState,
  path: string,
  input: any
): any {
  if (!CONTROL_QUERIES.includes(path as any))
    throw new Error(
      `This control is not connected to practice: ${path}. No live request was made.`
    );
  const box = s.sandbox ?? {};
  // batch 10's reads answer here first, whatever the shared business list holds for them
  if (path === "aftercare.checkIns") return practiceCheckIns(s, input);
  if (path === "supplierOrders.getUsualOrder") return usualOrderOf(s, input);
  if (BUSINESS_QUERIES.includes(path as any))
    return queryBusinessControl(s, path, input, contextOf(s));
  switch (path) {
    case "artistSettings.getStripeConnectStatus":
      return {
        connected: !!box.bankConnected,
        accountType: "custom",
        statusAvailable: true,
        pendingVerification: !!box.bankConnected && !box.bankVerified,
        chargesEnabled: !!box.bankVerified,
        payoutsEnabled: !!box.bankVerified,
      };
    case "artistSettings.getStripeOnboardingConfig":
      return { publishableKey: null };
    case "artistSettings.getPayoutSchedule":
      return {
        interval: "daily",
        weeklyAnchor: "monday",
        monthlyAnchor: 1,
        delayDays: 2,
        availableBalance: s.booking.paid,
        pendingBalance: 0,
        currency: "aud",
        bankLast4: "0000",
        bankName: "Bank",
        ...box.payoutSchedule,
      };
    case "auth.me":
      return { ...artist, ...box.artist };
    case "artistSettings.get":
      return { ...defaultSettings, ...box.settings };
    case "artistSettings.getPublicByArtistId": {
      // the practice artist is the only one here, and reads their own page: the full booking shape,
      // with their own wallpaper whether or not it is shared (getPublicByArtistId for self)
      if (input?.artistId !== undefined && input.artistId !== PRACTICE_ARTIST)
        return null;
      const settings = { ...defaultSettings, ...box.settings } as any;
      return {
        businessName: settings.businessName ?? null,
        displayName: settings.displayName ?? null,
        businessAddress: settings.businessAddress ?? null,
        depositAmount: settings.depositAmount ?? null,
        depositPercentage: settings.depositPercentage ?? 25,
        rescheduleNoticePeriodHours: settings.rescheduleNoticePeriodHours ?? 72,
        services: settings.services,
        businessCountry: settings.businessCountry ?? "AU",
        autoSendDepositInfo: settings.autoSendDepositInfo ?? 0,
        travelDates: settings.travelDates ?? JSON.stringify([]),
        wallpaper: isWallpaperId(settings.wallpaper)
          ? settings.wallpaper
          : null,
      };
    }
    case "conversations.getClients":
      return peopleList(s);
    case "conversations.getById":
      return conversation(s);
    case "conversations.list":
      return [conversation(s)];
    case "conversations.search":
      return searchMessages(s, input);
    case "messages.list":
      return messages(s);
    case "quickActions.list":
      return box.quickActions ?? [];
    case "consultations.list":
      // as the server: the request's consultation row with the client joined on, linked to its
      // lead (funnel.getLeads names it as consultationId), so the inbox shows the request once
      return (
        box.consultations ?? [
          {
            id: 1,
            artistId: PRACTICE_ARTIST,
            clientId: PRACTICE_CLIENT,
            conversationId: 1,
            subject: "Full-day tattoo",
            description: s.client.brief || "Black and grey botanical forearm",
            status: "pending",
            leadId: 1,
            viewed: 0,
            createdAt: new Date().toISOString(),
            client: {
              id: PRACTICE_CLIENT,
              name: s.client.name,
              avatar: null,
              city: s.client.city ?? null,
              bio: null,
              role: "client",
            },
          },
        ]
      );
    case "offers.list":
      return { enabled: true, campaigns: box.campaigns ?? [] };
    case "offers.audienceClients":
      return people(s);
    case "offers.audience": {
      const list = audience(s, input);
      return {
        count: list.length,
        pushCount: list.length,
        smsCount: list.length,
        pushAvailable: true,
        smsAvailable: true,
      };
    }
    case "offers.deliveryActivity":
      return [];
    case "offers.conversation":
      return { enabled: true, offers: box.issued ?? [] };
    case "projects.summary":
      return {
        conversationId: 1,
        artist,
        client: { ...PRACTICE_CLIENTS[0], name: s.client.name },
        location: "Taylor Studio",
        sessions: [
          "proposal sent",
          "declined",
          "draft",
          "withdrawn",
        ].includes(s.booking.status)
          ? []
          : withoutArrival(practiceSessions(s)),
        plans: box.plans ?? [],
        payments: s.booking.paid
          ? [
              {
                id: 1,
                appointmentId: 1,
                amountCents: s.booking.paid,
                type: "deposit",
                method: "simulated",
                createdAt: new Date().toISOString(),
              },
            ]
          : [],
        // the payment history as the server sends it: the card deposit and the sitting it pays for,
        // so Refund and Cancel and refund work on it (ledger row 1, practice payouts)
        history: s.booking.paid
          ? [
              {
                id: 1,
                type: "deposit",
                amountCents: s.booking.paid,
                method: "card",
                createdAt: new Date().toISOString(),
                sittingIds: [1],
              },
            ]
          : [],
        forms:
          s.booking.forms === "signed"
            ? [
                {
                  id: 1,
                  appointmentId: 1,
                  status: "signed",
                  formType: "medical",
                  content: "Signed medical form",
                },
              ]
            : [],
        briefs: [
          {
            id: 1,
            content: s.client.brief,
            images: s.client.reference ? [PRACTICE_REFERENCE] : [],
          },
        ],
        media: s.client.reference
          ? [{ id: 1, url: PRACTICE_REFERENCE, messageId: 1, type: "image" }]
          : [],
        references: s.client.reference
          ? [{ id: 1, url: PRACTICE_REFERENCE, messageId: 1, type: "image" }]
          : [],
        reschedules: [],
        messages: messages(s),
      };
    case "projects.clientWorkspace":
      return clientWorkspace(s, input);
    case "projects.clientConversationSummary":
      return practiceConversationSummary(s, input);
    case "forms.getTemplates":
      return (
        box.templates ?? {
          medicalTemplate: "Medical information and consent",
          consentTemplate: "Consent to the agreed tattoo procedure",
        }
      );
    case "forms.getProcedureLogs":
      return [
        {
          id: 1,
          appointmentId: 1,
          clientName: "Alex Taylor",
          artistLicenceNumber: "DEMO",
          date: s.booking.dates[0],
          amountPaid: s.booking.paid,
          paymentMethod: "Card",
          procedureDetails:
            s.booking.procedure || "Botanical forearm procedure",
        },
      ];
    case "forms.getPendingForms":
    case "forms.getByAppointment":
      return s.booking.forms === "not issued"
        ? []
        : [
            {
              id: 1,
              appointmentId: 1,
              clientId: PRACTICE_CLIENT,
              formType: "medical_release",
              content: box.templates?.medicalTemplate ?? "Medical release",
              status: s.booking.forms,
              signature: s.booking.forms === "signed" ? "Alex Taylor" : null,
            },
          ];
    case "sessionPlans.getByConversation":
      // newest first, as the server orders them: the current quote, then the ones it replaced
      return [
        ...(box.plans ?? []),
        ...[...(box.pastPlans ?? [])].reverse(),
      ].map((plan: any) => planView(s, plan));
    case "sessionPlans.getById": {
      const id = Number(input?.sessionPlanId);
      const plan =
        [...(box.plans ?? []), ...(box.pastPlans ?? [])].find(
          (p: any) => p.id === id
        ) ?? (Number.isFinite(id) && id > 0 ? null : box.plans?.[0]);
      return plan ? planDetail(s, plan) : null;
    }
    case "designBrief.get":
    case "designBrief.generate":
      return {
        brief: s.client.brief || "Black-and-grey botanical forearm design.",
        references: [],
      };
    case "reschedules.get": {
      // a client's ask: the artist agrees or declines
      if (Number(input?.id) !== 1) {
        const asked = getMove(s, Number(input?.id));
        if (!asked) throw refusal("FORBIDDEN", "Not yours to read.");
        return asked;
      }
      // the artist's own proposal, as the server sends it: the client answers, so the artist sees it
      // waiting, and may withdraw it while it waits.
      const zone = box.settings?.timeZone ?? "Australia/Brisbane";
      const estimate = s.booking.proposedPrice ?? s.booking.price;
      return {
        id: 1,
        status: s.booking.proposedDate ? "pending" : "withdrawn",
        expiresAt: new Date(Date.now() + 24 * 3600000).toISOString(),
        isClient: false,
        initiator: "artist",
        canAnswer: false,
        canWithdraw: !!s.booking.proposedDate,
        terms: {
          kind: "reschedule",
          oldStart: s.booking.dates[0],
          newStart: s.booking.proposedDate ?? s.booking.dates[0],
          timeZone: zone,
          sessionIndex: 1,
          oldEstimateCents: s.booking.price,
          estimateCents: estimate,
          paidCents: s.booking.paid,
          remainingCents: Math.max(0, estimate - s.booking.paid),
          removedDiscountCents: Math.max(0, estimate - s.booking.price),
        },
      };
    }
    case "reschedules.list":
      return listMoves(s, contextOf(s));
    case "reschedules.freeStarts":
      return freeStarts(s, contextOf(s), input);
    case "clientProfile.getConsentForms":
      return queryPracticeControl(s, "forms.getByAppointment", {});
    case "booking.checkAvailability": {
      const v = z
        .object({
          startDate: z.coerce.date(),
          serviceDuration: z.number().int().min(1).max(480),
          sittings: z.number().int().min(1).max(52),
          frequency: z.enum([
            "single",
            "weekly",
            "biweekly",
            "monthly",
            "consecutive",
          ]),
          completedBy: z.coerce.date().optional(),
        })
        .parse(input);
      const schedule = parseWorkSchedule(
        box.settings?.workSchedule ?? defaultSettings.workSchedule
      );
      const rules = box.issued?.find((o: any) => o.id === input.offerId)?.rules;
      const dates = calculateProjectDates({
        serviceDuration: v.serviceDuration,
        sittings: v.sittings,
        frequency: v.frequency,
        startDate: v.startDate,
        completedBy: v.completedBy,
        sittingMonths: rules?.sittingMonths,
        workSchedule: schedule,
        existingAppointments: practiceSessions(s).map(a => ({
          startTime: new Date(a.startsAt),
          endTime: new Date(a.endsAt),
        })),
        timeZone: input.timeZone ?? "Australia/Brisbane",
      });
      return { dates: dates.map(d => d.toISOString()) };
    }
  }
}
export function mutatePracticeControl(
  original: PracticeState,
  path: string,
  raw: any
): { state: PracticeState; data: any } {
  if (!CONTROL_MUTATIONS.includes(path as any))
    throw new Error(
      `This action is not connected to practice: ${path}. No live request was made.`
    );
  if (
    [
      "conversations.markAsRead",
      "messages.markRead",
      "conversations.pinConsultation",
    ].includes(path)
  )
    return { state: original, data: { success: true } };
  const s = structuredClone(original);
  s.sandbox ??= {};
  const b = s.sandbox;
  let data: any = { success: true };
  switch (path) {
    default:
      data = mutateBusinessControl(s, path, raw, contextOf(s));
      break;
    case "artistSettings.refreshStripeConnectStatus":
      data = queryPracticeControl(
        s,
        "artistSettings.getStripeConnectStatus",
        {}
      );
      break;
    case "sessionPlans.withdraw":
      data = withdrawQuote(s, raw);
      break;
    case "reschedules.ask":
      data = askToMove(s, contextOf(s), raw);
      break;
    case "reschedules.resolve":
      data = resolveMove(s, contextOf(s), raw);
      break;
    case "safety.block":
      data = block(s, raw, true);
      break;
    case "safety.unblock":
      data = block(s, raw, false);
      break;
    case "supplierOrders.setUsualOrder":
      data = savePracticeUsualOrder(s, raw);
      break;
    case "safety.report":
      // nothing is stored or sent from practice: the answer is the one a real report gets
      s.notifications.push("Report preview · Nothing was sent.");
      data = { received: true };
      break;
    case "clientProfile.setClientTag":
      data = setClientTag(s, contextOf(s), raw);
      break;
    case "conversations.removeClient":
      data = removeClient(s, contextOf(s), raw);
      break;
    case "artistSettings.connectStripe":
      b.bankConnected = true;
      data = { accountType: "custom" };
      break;
    case "artistSettings.submitStripeOnboarding":
      b.bankVerified = true;
      break;
    case "artistSettings.disconnectStripe":
      b.bankConnected = false;
      b.bankVerified = false;
      break;
    case "artistSettings.updatePayoutSchedule":
      b.payoutSchedule = z
        .object({
          interval: z.enum(["daily", "weekly", "monthly", "manual"]),
          weeklyAnchor: z.string().optional(),
          monthlyAnchor: z.number().int().min(1).max(31).optional(),
        })
        .parse(raw);
      break;
    case "artistSettings.upsert":
      // the new settings are checked as the server's input checks them: a wallpaper from the list or
      // null, a share switch, and the studio address and supply-order email as 1 or 0
      if (
        raw?.wallpaper !== undefined &&
        raw.wallpaper !== null &&
        !isWallpaperId(raw.wallpaper)
      )
        throw refusal("BAD_REQUEST", "Choose one of the wallpapers.");
      if (
        raw?.shareWallpaper !== undefined &&
        typeof raw.shareWallpaper !== "boolean"
      )
        throw refusal("BAD_REQUEST", "Turn sharing on or off.");
      for (const key of ZERO_ONE_KEYS)
        if (raw?.[key] !== undefined && raw[key] !== 0 && raw[key] !== 1)
          throw refusal("BAD_REQUEST", "Turn this on or off.");
      // the reminder hour is a whole hour of the artist's day, as the server checks it
      if (
        raw?.reminderHour !== undefined &&
        !(
          Number.isInteger(raw.reminderHour) &&
          raw.reminderHour >= 0 &&
          raw.reminderHour <= 23
        )
      )
        throw refusal("BAD_REQUEST", "Choose an hour from 0 to 23.");
      b.settings = { ...b.settings, ...raw };
      // switches are kept as the server keeps them, 1 or 0, whichever way the screen sends them
      for (const key of [
        "publicOpenings",
        "remindQuote",
        "remindForms",
        "remindAftercare",
        "sendAutomatedReminders",
        "funnelEnabled",
        "shareWallpaper",
      ])
        if (typeof raw?.[key] === "boolean") b.settings[key] = raw[key] ? 1 : 0;
      break;
    case "conversations.getOrCreate":
      data = conversation(s);
      break;
    case "conversations.createClient":
      // as the server: email and phone are optional, and the answer is the new conversation, or with
      // checkDuplicates the person already there
      data = createClient(s, contextOf(s), raw);
      break;
    case "messages.send": {
      const v = z
        .object({ content: z.string().trim().min(1).max(4000) })
        .parse(raw);
      s.messages.push({ from: "Artist", text: v.content });
      b.messageDetails ??= {};
      b.messageDetails[s.messages.length - 1] = {
        messageType: raw.messageType ?? "text",
        metadata:
          raw.messageType === "image"
            ? { imageUrl: PRACTICE_REFERENCE }
            : (raw.metadata ?? null),
      };
      if (raw.messageType === "image") s.client.reference = true;
      data = messages(s).at(-1);
      s.notifications.push(
        "Push preview · Artist sent a practice message. No notification sent."
      );
      break;
    }
    case "messages.delete":
      s.messages = s.messages.filter((_, i) => i + 1 !== raw.messageId);
      break;
    case "messages.updateMetadata":
      b.metadata = raw.metadata;
      break;
    case "messages.declineProposal":
    case "sessionPlans.decline":
      s.booking.status = "declined";
      break;
    case "sessionPlans.remind":
      // as the server: the quote records when it was reminded; nothing is sent from practice
      data = remindQuote(s, raw, contextOf(s));
      break;
    case "sessionPlans.create": {
      const v = z
        .object({
          serviceName: z.string().min(1),
          sessions: z
            .array(
              z.object({
                startsAt: z.string().datetime(),
                durationMinutes: z.number().int().min(1).max(480),
                estimateCents: z.number().int().nonnegative(),
                depositCents: z.number().int().nonnegative(),
              })
            )
            .min(1)
            .max(52),
        })
        .parse(raw);
      const timeZone = z
        .string()
        .refine(zone => {
          try {
            new Intl.DateTimeFormat("en", { timeZone: zone });
            return true;
          } catch {
            return false;
          }
        }, "Invalid practice time zone")
        .parse(raw.scheduling?.timeZone ?? "Australia/Brisbane");
      // Same rule as the real app: a sitting outside hours books only once that sitting is confirmed.
      const outside = unconfirmedOutsideHours(
        b.settings?.workSchedule ?? defaultSettings.workSchedule,
        timeZone,
        v.sessions.map((a, i) => ({
          start: a.startsAt,
          end: new Date(+new Date(a.startsAt) + a.durationMinutes * 60000),
          sessionIndex: i + 1,
        })),
        confirmedKeys(raw)
      );
      if (outside.length) throw new OutsideHoursError(outside);
      b.timeZone = timeZone;
      for (let i = 0; i < v.sessions.length; i++) {
        const a = v.sessions[i];
        if (a.depositCents > a.estimateCents)
          throw new Error("Deposit cannot exceed estimate.");
        if (+new Date(a.startsAt) <= Date.now())
          throw new Error("Choose future dates.");
        if (
          v.sessions.some(
            (other, j) =>
              j !== i &&
              +new Date(other.startsAt) <
                +new Date(a.startsAt) + a.durationMinutes * 60000 &&
              +new Date(other.startsAt) + other.durationMinutes * 60000 >
                +new Date(a.startsAt)
          )
        )
          throw new Error("Sittings overlap.");
      }
      // as the server: the same quote sent again is the one already sent; a quote replaces only the
      // one the artist chose to update (replacesPlanId), and only while it waits or has lapsed
      const current = b.plans?.[0];
      const currentStatus = planStatus(s, current);
      const replaces =
        raw?.replacesPlanId === undefined || raw?.replacesPlanId === null
          ? null
          : z.number().int().positive().parse(raw.replacesPlanId);
      if (
        current &&
        !raw.offerId &&
        (currentStatus === "pending" || currentStatus === "accepted") &&
        planSignature(current.items ?? []) === planSignature(v.sessions)
      ) {
        data = {
          sessionPlanId: current.id,
          messageId: current.messageId ?? null,
        };
        break;
      }
      if (
        replaces !== null &&
        (!current ||
          current.id !== replaces ||
          !["pending", "lapsed"].includes(currentStatus ?? ""))
      )
        throw refusal("CONFLICT", WORDS.replaced);
      if (
        replaces === null &&
        current &&
        currentStatus === "pending" &&
        current.expiresAt &&
        v.sessions.some(a =>
          (current.items ?? []).some(
            (i: any) =>
              +new Date(i.startsAt) <
                +new Date(a.startsAt) + a.durationMinutes * 60000 &&
              +new Date(i.startsAt) + i.durationMinutes * 60000 >
                +new Date(a.startsAt)
          )
        )
      )
        throw refusal("CONFLICT", WORDS.heldForOther);
      const planId = replaces !== null ? current.id + 1 : (current?.id ?? 1);
      if (replaces !== null)
        b.pastPlans = [
          ...(b.pastPlans ?? []),
          {
            ...current,
            totalEstimateCents: s.booking.price,
            depositTotalCents: s.booking.deposit,
            status: currentStatus === "lapsed" ? "lapsed" : "withdrawn",
            lapsedAt:
              currentStatus === "lapsed"
                ? (current.lapsedAt ?? current.expiresAt ?? null)
                : null,
          },
        ];
      // a new quote's sittings start afresh: nothing cancelled, moved or paid on the old dates carries
      delete b.sittingStatus;
      delete b.sittingTimes;
      delete b.sittingMoney;
      delete b.moves;
      s.booking.dates = v.sessions.map(a =>
        new Intl.DateTimeFormat("en-CA", {
          timeZone: timeZone,
        }).format(new Date(a.startsAt))
      );
      s.booking.price = v.sessions.reduce((sum, a) => sum + a.estimateCents, 0);
      s.booking.deposit = v.sessions.reduce(
        (sum, a) => sum + a.depositCents,
        0
      );
      s.booking.paid = 0;
      s.booking.status = "proposal sent";
      b.originalPrices = v.sessions.map(a => a.estimateCents);
      b.originalDeposits = v.sessions.map(a => a.depositCents);
      const offer = b.issued?.find((o: any) => o.id === raw.offerId);
      let applied: {
        offerId: number;
        discountCents: number;
        creditCents: number;
      } | null = null;
      if (offer) {
        const reason = offerEligibility(
          offer.rules,
          offer.issuedAt,
          new Date().toISOString(),
          v.sessions.map(a => a.startsAt),
          Date.now(),
          timeZone
        );
        if (reason) throw new Error(reason);
        const q = quoteOffer(
          offer.rules,
          offer.remainingValue,
          v.sessions.map((a, i) => ({ ...a, id: i + 1, sessionIndex: i + 1 }))
        );
        s.booking.price = q.items.reduce((sum, a) => sum + a.estimateCents, 0);
        s.booking.deposit = q.items.reduce((sum, a) => sum + a.depositCents, 0);
        v.sessions = v.sessions.map((a, i) => ({ ...a, ...q.items[i] }));
        applied = {
          offerId: offer.id,
          discountCents: q.discountCents,
          creditCents: q.creditCents,
        };
      }
      // the offer this quote carries, as the server's offer application records it; a new quote
      // without one carries none
      b.appliedOffer = applied;
      const messageId = s.messages.length + 1;
      const plan = {
        id: planId,
        messageId,
        createdAt: new Date().toISOString(),
        artist,
        client: PRACTICE_CLIENTS[0],
        conversationId: 1,
        projectName: v.serviceName,
        status: "pending",
        totalEstimateCents: s.booking.price,
        depositTotalCents: s.booking.deposit,
        items: v.sessions.map((a, i) => ({
          ...a,
          endsAt: new Date(
            +new Date(a.startsAt) + a.durationMinutes * 60000
          ).toISOString(),
          id: i + 1,
          sessionIndex: i + 1,
        })),
        requiresDeposit: true,
        // as the server: while the artist holds quoted dates, until the hold ends or the first sitting
        expiresAt: (() => {
          const hours = Number(
            ({ ...defaultSettings, ...b.settings } as any).quoteHoldHours
          );
          if (!(hours > 0)) return null;
          const first = Math.min(...v.sessions.map(a => +new Date(a.startsAt)));
          return new Date(
            Math.min(Date.now() + hours * 3600000, first)
          ).toISOString();
        })(),
        nudgedAt: null,
      };
      if (offer) {
        offer.status = "awaiting_deposit";
        offer.planId = planId;
      }
      b.projectName = v.serviceName;
      b.plans = [plan];
      b.messageDetails ??= {};
      b.messageDetails[s.messages.length] = {
        messageType: "session_plan",
        metadata: {
          type: "session_plan",
          sessionPlanId: planId,
          serviceName: v.serviceName,
          replacesPlanId: replaces ?? undefined,
          expiresAt: plan.expiresAt ?? undefined,
        },
      };
      s.messages.push({
        from: "Artist",
        text: `Practice proposal sent: ${v.sessions.length} sittings · $${s.booking.price / 100}`,
      });
      data = { sessionPlanId: planId, messageId };
      if (replaces !== null)
        threadLine(s, "Quote updated", {
          type: "session_plan_replaced",
          sessionPlanId: replaces,
          replacedBy: planId,
        });
      break;
    }
    case "offers.save": {
      const rules = offerRulesSchema.parse(raw.rules);
      const campaign = { id: raw.id ?? (b.campaigns?.length ?? 0) + 1, rules };
      b.campaigns = [
        ...(b.campaigns ?? []).filter((c: any) => c.id !== campaign.id),
        campaign,
      ];
      data = campaign;
      break;
    }
    case "offers.archive":
      b.campaigns = (b.campaigns ?? []).filter((c: any) => c.id !== raw.id);
      break;
    case "offers.issue": {
      const c = b.campaigns?.find((c: any) => c.id === raw.id);
      if (!c) throw new Error("Create the practice campaign first.");
      const list = audience(s, raw.filters);
      if (list.length !== raw.expectedCount)
        throw new Error("Audience changed. Review recipients again.");
      b.issued = list.map((person: any, i: number) => ({
        id: i + 1,
        rules: c.rules,
        remainingValue: c.rules.value,
        issuedAt: new Date().toISOString(),
        status: "available",
        clientId: person.id,
        purchaseRequired: c.rules.funding === "sale",
      }));
      s.notifications.push(
        `Preview only · ${list.length} offers issued · Push ${!!raw.channels?.push} · SMS ${!!raw.channels?.sms}`
      );
      data = { issued: list.length, skipped: 0 };
      break;
    }
    case "offers.declineConversation":
      b.issued = [];
      break;
    case "clientProfile.addClientNote":
      b.notes = [
        {
          // the server's note ids are strings, which deleteClientNote takes back
          id: nextNoteId(b.notes ?? []),
          clientId: raw.clientId ?? PRACTICE_CLIENT,
          note: raw.note ?? raw.content,
          createdAt: new Date().toISOString(),
        },
        ...(b.notes ?? []),
      ];
      break;
    case "projects.rename":
    case "projects.nameProject":
      b.projectName = raw.name;
      data = { projectName: raw.name };
      break;
    case "forms.updateTemplates":
      b.templates = { ...b.templates, ...raw };
      break;
    case "forms.remind": {
      // as the server: a confirmed sitting not yet started, with forms still to sign, reminded once
      // in 20 hours; the second is refused calmly
      const sitting = practiceSessions(s).find(
        a => a.id === Number(raw?.appointmentId)
      );
      if (!sitting)
        throw refusal("NOT_FOUND", "That sitting is no longer here.");
      if (!isBooked(s) || sitting.status !== "confirmed")
        throw refusal("BAD_REQUEST", WORDS.formsConfirmed);
      if (Date.parse(sitting.startsAt) <= Date.now())
        throw refusal("BAD_REQUEST", WORDS.formsStarted);
      if (s.booking.forms !== "issued")
        throw refusal("CONFLICT", WORDS.formsSigned);
      const id = String(sitting.id);
      const reminded = (b.formsReminded ?? {}) as Record<string, string>;
      const last = Date.parse(reminded[id] ?? "");
      if (Number.isFinite(last) && Date.now() - last < 20 * 3600000) {
        const zone = contextOf(s).settings.timeZone;
        throw refusal(
          "TOO_MANY_REQUESTS",
          `You reminded them at ${formatWhen(last, zone, "time")} on ${formatWhen(last, zone, "day")}.`
        );
      }
      const at = new Date().toISOString();
      b.formsReminded = { ...reminded, [id]: at };
      // the thread line the server posts, on the sitting's own clock; practice has one form to sign
      threadLine(
        s,
        `Reminder sent: 1 form to sign before the sitting on ${formatWhen(sitting.startsAt, sitting.timeZone, "dayTime")}.`,
        { type: "forms_reminder", appointmentId: sitting.id, pendingForms: 1 }
      );
      s.notifications.push(
        "Push preview · Your forms are waiting. Sign them before your sitting. No notification sent."
      );
      data = { remindedAt: at };
      break;
    }
    case "appointments.update": {
      const id = Number(raw.id) || 1;
      const sittingNow = practiceSessions(s).find(a => a.id === id);
      if (raw.depositPaid !== undefined)
        throw refusal("BAD_REQUEST", WORDS.depositFlag);
      // a no-show has its own guarded path, as on the server
      if (raw.status === "no-show") {
        data = markNoShow(s, contextOf(s), raw);
        break;
      }
      if (sittingNow && raw.status && raw.status !== sittingNow.status) {
        if (raw.status === "cancelled")
          throw refusal("BAD_REQUEST", WORDS.useCancel);
        if (sittingNow.status === "cancelled")
          throw refusal("BAD_REQUEST", WORDS.cancelledStays);
      }
      if (
        sittingNow &&
        raw.clientArrived !== undefined &&
        Number(raw.clientArrived) === 1
      ) {
        // Arrived only on the sitting's own day, for a booked sitting
        const arriving = {
          ...sittingNow,
          status: raw.status ?? sittingNow.status,
        };
        const refused = arrivalRefusal(s, arriving);
        if (refused) throw refusal("BAD_REQUEST", refused);
      }
      if (raw.startTime || raw.endTime) {
        // a new start or end (Add an hour), checked as the server does: still after the start, and
        // clear of the practice's other sittings
        const sitting = practiceSessions(s).find(a => a.id === id);
        if (!sitting) throw new Error("Practice sitting not found.");
        const start = new Date(raw.startTime ?? sitting.startsAt);
        const end = new Date(raw.endTime ?? sitting.endsAt);
        if (!(+end > +start))
          throw new Error("Choose an end after the start.");
        if (
          practiceSessions(s).some(
            a =>
              a.id !== id &&
              !["cancelled", "no-show"].includes(a.status) &&
              +new Date(a.startsAt) < +end &&
              +new Date(a.endsAt) > +start
          )
        )
          throw refusal("CONFLICT", "This time is already booked.");
        b.sittingTimes = {
          ...b.sittingTimes,
          [id]: { startsAt: start.toISOString(), endsAt: end.toISOString() },
        };
        // the artist's own change answers a move request still waiting on it
        closeMoves(s, id);
      }
      if (raw.status) s.booking.status = raw.status;
      if (raw.clientArrived) {
        // the server stores clientArrived = 1 and the arrival time; status stays confirmed
        s.booking.status = "arrived";
        b.arrival = {
          id,
          at: raw.actualStartTime ?? new Date().toISOString(),
        };
      } else if (
        raw.clientArrived !== undefined &&
        raw.clientArrived !== null
      ) {
        // Undo of Arrived: the server sets clientArrived = 0 and leaves actualStartTime
        if (b.arrival?.id === id) b.arrival = { ...b.arrival, undone: true };
        else if (!b.arrival)
          b.arrival = { id, at: new Date().toISOString(), undone: true };
        if (ARRIVED_STATES.includes(s.booking.status))
          s.booking.status = "confirmed";
      }
      if (raw.status === "completed" || raw.actualEndTime)
        b.finished = { id, at: raw.actualEndTime ?? new Date().toISOString() };
      break;
    }
    case "appointments.cancelSession": {
      // one sitting, refused as the server refuses it (not booked, or the client has checked in).
      // Cancel and refund is one step: that sitting's share of the card deposit is refunded as
      // Payments would (refused when the amount shown is no longer what is left), then it is cancelled
      const ctx = contextOf(s);
      const sitting = ctx.sessions.find(
        a => a.id === Number(raw?.appointmentId)
      );
      if (!sitting) throw refusal("NOT_FOUND", "Sitting not found.");
      const refused = isBooked(s)
        ? cancelRefusal(sitting)
        : "This sitting cannot be cancelled.";
      if (refused) throw refusal("CONFLICT", refused);
      const reason = cleanReason(raw?.reason);
      let refund: {
        status: string;
        amountCents: number;
        currency: string;
      } | null = null;
      if (raw?.refund) {
        const deposit = practiceLedger(s, ctx).find(
          (e: any) =>
            e.type === "deposit" &&
            !String(e.stripePaymentId ?? "").startsWith("manual_") &&
            (e.bookingIds ?? [e.appointmentId]).includes(sitting.id)
        );
        if (!deposit) throw refusal("BAD_REQUEST", WORDS.noCardDeposit);
        const sent = refundLedgerRow(s, ctx, {
          ledgerId: deposit.id,
          expectedAmountCents: raw.refund.expectedRefundCents,
          // the sitting's share: everything left when the deposit paid for it alone
          appointmentId: sitting.id,
        });
        refund = {
          status: sent.status,
          amountCents: sent.amountCents,
          currency: sent.currency,
        };
      }
      const closed = cancelSittings(s, ctx, [sitting.id], reason);
      const when = formatWhen(sitting.startsAt, sitting.timeZone);
      const line = refund
        ? `${sitting.title?.trim() || "Sitting"} on ${when} has been cancelled and refunded ${refundMoney(refund.amountCents, refund.currency)}.`
        : `${sitting.title?.trim() || "Sitting"} on ${when} has been cancelled.`;
      threadLine(s, closed ? `${line} The move request is closed.` : line, {
        type: "appointment_cancelled",
        appointmentId: sitting.id,
      });
      s.notifications.push(
        "Push preview · Sitting cancelled. No notification sent."
      );
      data = {
        success: true,
        cancelledCount: 1,
        appointmentId: sitting.id,
        linksClosed: 0,
        notified: true,
        refund,
      };
      break;
    }
    case "appointments.cancelProjectSessions":
      data = cancelProject(s, contextOf(s), raw);
      break;
    case "dashboard.requestPayment":
      s.booking.status = "awaiting final payment";
      // finishing with the request: the server sets status completed and actualEndTime
      if (raw.completeSession)
        b.finished = {
          id: Number(raw.appointmentId) || 1,
          at: new Date().toISOString(),
        };
      {
        const sentAt = new Date().toISOString();
        b.request = {
          appointmentId: Number(raw.appointmentId) || 1,
          firstSentAt: sentAt,
          sentAt,
          sendCount: 1,
        };
      }
      data = { id: 1, success: true };
      break;
    case "dashboard.resendPaymentRequest": {
      // the server's limits: an hour between sends and five sends in all; nothing reaches anyone
      if (s.booking.status === "completed" && s.booking.paid >= s.booking.price)
        throw refusal("CONFLICT", "Already paid.");
      if (s.booking.status !== "awaiting final payment")
        throw refusal("CONFLICT", "This link was closed. Send a new one.");
      const now = new Date();
      const last = b.request?.sentAt ? new Date(b.request.sentAt) : null;
      if (last && now.getTime() - last.getTime() < 60 * 60 * 1000) {
        const next = new Date(last.getTime() + 60 * 60 * 1000);
        throw refusal(
          "TOO_MANY_REQUESTS",
          `This link was sent less than an hour ago. You can send it again from ${formatWhen(next, contextOf(s).settings.timeZone ?? b.timeZone, "time")}.`
        );
      }
      const sendCount = (b.request?.sendCount ?? 1) + 1;
      if (sendCount > 5)
        throw refusal(
          "TOO_MANY_REQUESTS",
          "This link has been sent 5 times. Message them in the thread instead."
        );
      const sentAt = now.toISOString();
      b.request = {
        appointmentId: b.request?.appointmentId ?? 1,
        firstSentAt: b.request?.firstSentAt ?? sentAt,
        sentAt,
        sendCount,
      };
      s.notifications.push(
        "Push preview · A new payment link for your sitting. No notification sent."
      );
      data = {
        paymentUrl: "https://www.tattoi.app/pay/practice",
        expiresAt: new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString(),
        lastSentAt: sentAt,
        sendCount,
      };
      break;
    }
    case "appointments.reschedule": {
      const start = z.coerce.date().parse(raw.newStartTime);
      if (start <= new Date()) throw new Error("Choose a future time.");
      const sessions = practiceSessions(s);
      const selected = sessions.find(
        a => a.id === (raw.appointmentId ?? raw.id)
      );
      if (!selected) throw new Error("Practice sitting not found.");
      const end = +start + selected.durationMinutes * 60000;
      const outside = unconfirmedOutsideHours(
        b.settings?.workSchedule ?? defaultSettings.workSchedule,
        selected.timeZone,
        [{ start, end: new Date(end), sessionIndex: selected.sessionIndex }],
        confirmedKeys(raw)
      );
      if (outside.length) throw new OutsideHoursError(outside);
      // as the server's writers check it: other sittings, held moves, held quotes and live offers;
      // never the sitting's own time or its own move request
      if (
        practiceBusy(s, contextOf(s), {
          excludeAppointmentId: selected.id,
        }).some(r => r.start < end && r.end > +start)
      )
        throw refusal("CONFLICT", "That slot is already booked.");
      b.rescheduleIndex = selected.sessionIndex - 1;
      b.rescheduleStart = start.toISOString();
      const repriced =
        s.booking.price -
        selected.estimateCents +
        (b.originalPrices?.[selected.sessionIndex - 1] ??
          Math.round(selected.estimateCents / 0.8));
      s.booking.proposedDate = new Intl.DateTimeFormat("en-CA", {
        timeZone: selected.timeZone,
      }).format(start);
      const promo = b.issued?.[0];
      if (
        promo &&
        offerEligibility(
          promo.rules,
          promo.issuedAt,
          new Date().toISOString(),
          [start.toISOString()],
          Date.now(),
          selected.timeZone
        ) &&
        !raw.allowOutsideOfferDates
      ) {
        if (!raw.requestApproval) {
          data = {
            requiresApproval: true,
            terms: {
              oldEstimateCents: s.booking.price,
              estimateCents: repriced,
              paidCents: s.booking.paid,
              remainingCents: repriced - s.booking.paid,
            },
          };
          break;
        }
        s.booking.proposedPrice = repriced;
      }
      if (s.booking.proposedPrice !== undefined) {
        s.booking.status = "change awaiting client approval";
        data = { requiresApproval: false, requestId: 1 };
      } else {
        s.booking.dates[selected.sessionIndex - 1] = s.booking.proposedDate!;
        if (b.plans?.[0]?.items?.[selected.sessionIndex - 1]) {
          const item = b.plans[0].items[selected.sessionIndex - 1];
          item.startsAt = start.toISOString();
          item.endsAt = new Date(end).toISOString();
        }
        delete s.booking.proposedDate;
        s.booking.status = "confirmed";
        // the artist's own move answers a move request still waiting on the sitting
        closeMoves(s, selected.id);
        s.notifications.push("Reschedule confirmation · Push/SMS preview only");
        data = { requiresApproval: false, success: true };
      }
      break;
    }
    case "designBrief.generate":
    case "designBrief.regenerate":
      s.client.brief =
        "Design brief: black-and-grey botanical forearm design, reference discussed in Messages.";
      data = { brief: s.client.brief };
      break;
  }
  const chapter = PRACTICE_CHAPTERS.find(c => c.id === s.chapterId);
  const current = chapter?.steps[s.cursor];
  if (path === "sessionPlans.create" && chapter) {
    const accept = chapter.steps.findIndex(step => step.id === "accept");
    if (accept >= 0) s.cursor = accept;
  } else if (path === "messages.send" && current?.id === "message") s.cursor++;
  else if (path === "offers.save" && current?.id === "create") s.cursor++;
  else if (
    path === "offers.issue" &&
    ["send", "recipient"].includes(current?.id ?? "")
  )
    s.cursor++;
  else if (
    path === "dashboard.requestPayment" &&
    ["finish", "balance-request"].includes(current?.id ?? "")
  )
    s.cursor++;
  else if (
    path === "appointments.reschedule" &&
    current?.id === "date" &&
    !data.requiresApproval
  )
    s.cursor++;
  if (
    chapter &&
    s.cursor >= chapter.steps.length &&
    !s.completed.includes(chapter.id)
  )
    s.completed.push(chapter.id);
  if (
    !path.startsWith("practice.recordAction") &&
    !path.startsWith("practice.saveCart")
  )
    s.checkpoints = [
      ...(original.checkpoints ?? []),
      { ...structuredClone(original), checkpoints: [] },
    ].slice(-30);
  b.lastAction = path;
  b.actions = [...(b.actions ?? []), path].slice(-200);
  s.revision++;
  return { state: s, data };
}
