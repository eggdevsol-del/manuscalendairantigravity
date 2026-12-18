import {
  PRACTICE_ARTIST,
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
} from "./practiceBusinessControls";
import {
  calculateProjectDates,
  parseWorkSchedule,
} from "./bookingAvailability";
import { PRACTICE_CHAPTERS } from "./practice";
import { OutsideHoursError, unconfirmedOutsideHours } from "./businessHours";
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
  return s.booking.dates.map((date, i) => {
    // a sitting whose times appointments.update changed (Add an hour) keeps them
    const changed = s.sandbox?.sittingTimes?.[i + 1];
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
      sessionPlanId: 1,
      sessionIndex: i + 1,
      sessionTotal: count,
      projectName: s.sandbox?.projectName ?? "Botanical forearm",
      title: s.sandbox?.projectName ?? "Full-day tattoo",
      startsAt,
      endsAt,
      startTime: startsAt,
      endTime: endsAt,
      timeZone: s.sandbox?.timeZone ?? "Australia/Brisbane",
      status: arrival.done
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
      paidCents: splitCents(s.booking.paid, count, i),
      remainingCents:
        (preservePrices
          ? items[i].estimateCents
          : splitCents(s.booking.price, count, i)) -
        splitCents(s.booking.paid, count, i),
      depositCents: preserveDeposits
        ? items[i].depositCents
        : splitCents(s.booking.deposit, count, i),
      durationMinutes: changed
        ? Math.round((Date.parse(endsAt) - Date.parse(startsAt)) / 60000)
        : (s.sandbox?.plans?.[0]?.items?.[i]?.durationMinutes ?? 480),
      formsStatus: s.booking.forms,
      pendingRequest:
        s.booking.status === "awaiting final payment"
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
  lastMessage: null,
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
      addedAt: null,
      project: null,
      quoteSent: false,
      onWaitlist: false,
      hasLead: p.id === PRACTICE_CLIENT,
      hasPushSubscription: false,
      profileAvailable,
    };
  });
};
/** A refusal shaped as the server sends it, so the app reads its code as it would a live one. */
const refusal = (code: string, message: string) => ({
  error: { code: -32603, message, data: { code } },
});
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
    conversationId: own
      ? 1
      : 100 + people(s).findIndex((p: any) => p.id === id),
    sessions: own ? withoutArrival(practiceSessions(s)) : [],
    notes: notesOf(s, id),
    forms: [],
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
  if (BUSINESS_QUERIES.includes(path as any))
    return queryBusinessControl(s, path, input, {
      artist: { ...artist, ...box.artist },
      clients: people(s),
      sessions: practiceSessions(s),
      messages: messages(s),
      settings: { ...defaultSettings, ...box.settings },
    });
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
    case "artistSettings.getPublicByArtistId":
      return { ...defaultSettings, ...box.settings };
    case "conversations.getClients":
      return peopleList(s);
    case "conversations.getById":
      return conversation(s);
    case "conversations.list":
      return [conversation(s)];
    case "messages.list":
      return messages(s);
    case "quickActions.list":
      return box.quickActions ?? [];
    case "consultations.list":
      return (
        box.consultations ?? [
          {
            id: 1,
            clientName: s.client.name,
            clientId: PRACTICE_CLIENT,
            status: "pending",
            conversationId: 1,
            projectDescription: s.client.brief,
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
        sessions: ["proposal sent", "declined", "draft"].includes(
          s.booking.status
        )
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
      return (box.plans ?? []).map((plan: any) => ({
        ...plan,
        totalEstimateCents: s.booking.price,
        depositTotalCents: s.booking.deposit,
        status:
          s.booking.status === "proposal sent"
            ? "pending"
            : s.booking.status === "cancelled"
              ? "cancelled"
              : "accepted",
      }));
    case "sessionPlans.getById":
      return box.plans?.[0]
        ? {
            ...box.plans[0],
            totalEstimateCents: s.booking.price,
            depositTotalCents: s.booking.deposit,
            status:
              s.booking.status === "proposal sent"
                ? "pending"
                : s.booking.status === "cancelled"
                  ? "cancelled"
                  : "accepted",
          }
        : null;
    case "designBrief.get":
    case "designBrief.generate":
      return {
        brief: s.client.brief || "Black-and-grey botanical forearm design.",
        references: [],
      };
    case "reschedules.get": {
      // the artist's own proposal, as the server sends it: the client answers, so the artist sees it
      // waiting. Practice has no withdraw, so none is offered.
      const zone = box.settings?.timeZone ?? "Australia/Brisbane";
      const estimate = s.booking.proposedPrice ?? s.booking.price;
      return {
        id: 1,
        status: s.booking.proposedDate ? "pending" : "withdrawn",
        expiresAt: new Date(Date.now() + 24 * 3600000).toISOString(),
        isClient: false,
        initiator: "artist",
        canAnswer: false,
        canWithdraw: false,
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
      // no client asks to move a practice sitting
      return [];
    case "reschedules.freeStarts":
      return {
        timeZone: box.settings?.timeZone ?? "Australia/Brisbane",
        canAsk: false,
        reason: "Practice bookings move through your artist.",
        noticeHours: 72,
        starts: [],
      };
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
      data = mutateBusinessControl(s, path, raw, {
        artist: { ...artist, ...b.artist },
        clients: people(s),
        sessions: practiceSessions(s),
        messages: messages(s),
        settings: { ...defaultSettings, ...b.settings },
      });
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
      b.settings = { ...b.settings, ...raw };
      break;
    case "conversations.getOrCreate":
      data = conversation(s);
      break;
    case "conversations.createClient": {
      // as the server: email and phone are optional, and the answer is the new conversation
      const v = z
        .object({
          name: z.string().min(1),
          email: z.string().email().optional().nullable(),
          phone: z.string().optional().nullable(),
        })
        .parse(raw);
      const client = {
        id: `practice-client-${people(s).length}`,
        name: v.name,
        role: "client",
        email: v.email ?? null,
        phone: v.phone ?? null,
        bookings: 0,
        lifetimePaid: 0,
        inactiveDays: 0,
      };
      data = {
        id: 100 + people(s).length,
        artistId: PRACTICE_ARTIST,
        clientId: client.id,
      };
      b.clients = [...people(s), client];
      break;
    }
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
    case "sessionPlans.remind": {
      // as the server: the quote records when it was reminded; nothing is sent from practice
      const nudgedAt = new Date().toISOString();
      if (b.plans?.[0]) b.plans[0] = { ...b.plans[0], nudgedAt };
      s.notifications.push(
        "Push preview · Your quote is waiting. Pay the deposit to book the dates. No notification sent."
      );
      data = { nudgedAt };
      break;
    }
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
      }
      const plan = {
        id: 1,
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
        offer.planId = 1;
      }
      b.projectName = v.serviceName;
      b.plans = [plan];
      b.messageDetails ??= {};
      b.messageDetails[s.messages.length] = {
        messageType: "session_plan",
        metadata: { sessionPlanId: 1 },
      };
      s.messages.push({
        from: "Artist",
        text: `Practice proposal sent: ${v.sessions.length} sittings · $${s.booking.price / 100}`,
      });
      data = { sessionPlanId: 1, messageId: s.messages.length };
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
      // as the server: one reminder a sitting within 20 hours, the second refused calmly
      const id = String(Number(raw?.appointmentId) || 1);
      const reminded = (b.formsReminded ?? {}) as Record<string, string>;
      if (reminded[id])
        throw refusal(
          "TOO_MANY_REQUESTS",
          "You reminded them earlier today. Practice sends one reminder a sitting."
        );
      const at = new Date().toISOString();
      b.formsReminded = { ...reminded, [id]: at };
      data = { remindedAt: at };
      break;
    }
    case "appointments.update": {
      const id = Number(raw.id) || 1;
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
              a.status !== "cancelled" &&
              +new Date(a.startsAt) < +end &&
              +new Date(a.endsAt) > +start
          )
        )
          throw new Error("This time is already booked.");
        b.sittingTimes = {
          ...b.sittingTimes,
          [id]: { startsAt: start.toISOString(), endsAt: end.toISOString() },
        };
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
    case "appointments.cancelSession":
      // Cancel and refund is one step, as on the server: the deposit is refunded as Payments would
      // (refused when the amount shown is no longer what is left), then the sitting is cancelled
      if (raw?.refund) {
        const history = mutateBusinessControl(
          s,
          "payouts.refundTransaction",
          {
            ledgerId:
              (b.ledger ?? []).find((e: any) => e.type === "deposit")?.id ?? 1,
            expectedAmountCents: raw.refund.expectedRefundCents,
          },
          {
            artist: { ...artist, ...b.artist },
            clients: people(s),
            sessions: practiceSessions(s),
            messages: messages(s),
            settings: { ...defaultSettings, ...b.settings },
          }
        );
        s.booking.status = "cancelled";
        b.cancelledAt = new Date().toISOString();
        data = {
          success: true,
          refund: {
            status: history.status,
            amountCents: history.amountCents,
            currency: history.currency,
          },
        };
        break;
      }
      s.booking.status = "cancelled";
      b.cancelledAt = new Date().toISOString();
      break;
    case "appointments.cancelProjectSessions":
      s.booking.status = "cancelled";
      b.cancelledAt = new Date().toISOString();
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
        b.request = { firstSentAt: sentAt, sentAt, sendCount: 1 };
      }
      data = { id: 1, success: true };
      break;
    case "dashboard.resendPaymentRequest": {
      // the server's limits: an hour between sends and five sends in all; nothing reaches anyone
      if (s.booking.status !== "awaiting final payment")
        throw new Error("This link was closed. Send a new one.");
      const now = new Date();
      const last = b.request?.sentAt ? new Date(b.request.sentAt) : null;
      if (last && now.getTime() - last.getTime() < 60 * 60 * 1000) {
        const next = new Date(last.getTime() + 60 * 60 * 1000);
        const at = new Intl.DateTimeFormat("en-AU", {
          timeZone: b.timeZone ?? "Australia/Brisbane",
          hour: "numeric",
          minute: "2-digit",
        }).format(next);
        throw new Error(
          `This link was sent less than an hour ago. You can send it again from ${at}.`
        );
      }
      const sendCount = (b.request?.sendCount ?? 1) + 1;
      if (sendCount > 5)
        throw new Error(
          "This link has been sent 5 times. Message them in the thread instead."
        );
      const sentAt = now.toISOString();
      b.request = {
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
      if (
        sessions.some(
          a =>
            a.id !== selected.id &&
            +new Date(a.startsAt) < end &&
            +new Date(a.endsAt) > +start
        )
      )
        throw new Error("That slot is already booked.");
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
